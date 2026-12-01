import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const sqliteAvailable = (() => { try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; } catch { return false; } })();

(sqliteAvailable ? describe : describe.skip)("AgroHub auth concurrency", () => {
  let directory: string;
  let previousDbPath: string | undefined;
  let previousSmtpHost: string | undefined;
  let auth: typeof import("./agrohub-auth");
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;

  beforeEach(async () => {
    previousDbPath = process.env.AGROHUB_DB_PATH;
    previousSmtpHost = process.env.AGROHUB_SMTP_HOST;
    directory = mkdtempSync(join(tmpdir(), "agrohub-auth-concurrency-"));
    process.env.AGROHUB_DB_PATH = join(directory, "auth.sqlite");
    delete process.env.AGROHUB_SMTP_HOST;
    vi.resetModules();
    auth = await import("./agrohub-auth");
    db = await (await import("./db")).getDb();
  });

  afterEach(() => {
    if (previousDbPath === undefined) delete process.env.AGROHUB_DB_PATH;
    else process.env.AGROHUB_DB_PATH = previousDbPath;
    if (previousSmtpHost === undefined) delete process.env.AGROHUB_SMTP_HOST;
    else process.env.AGROHUB_SMTP_HOST = previousSmtpHost;
    rmSync(directory, { recursive: true, force: true });
  });

  it("keeps concurrent initial-owner registrations to one pending account", async () => {
    const schema = await import("../drizzle/schema");
    const sentTo: string[] = [];
    const deliver = auth.overrideVerificationMailerForTests(async recipient => { sentTo.push(recipient); });
    const results = await Promise.allSettled([
      auth.registerFirstOwner({ name: "Titular A", email: `owner-a-${randomUUID()}@test.invalid`, password: "SyntheticPasswordA123!", farmName: "Fazenda A" }),
      auth.registerFirstOwner({ name: "Titular B", email: `owner-b-${randomUUID()}@test.invalid`, password: "SyntheticPasswordB123!", farmName: "Fazenda B" }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(sentTo).toHaveLength(1);
    const pendingOwners = await db.select().from(schema.agrohubUsers).where((await import("drizzle-orm")).and(
      (await import("drizzle-orm")).eq(schema.agrohubUsers.role, "owner"),
      (await import("drizzle-orm")).isNull(schema.agrohubUsers.emailVerifiedAt),
    ));
    expect(pendingOwners).toHaveLength(1);
    expect(await db.select().from(schema.agrohubWorkspaces)).toHaveLength(0);

    const pendingOwner = pendingOwners[0]!;
    await expect(auth.registerFirstOwner({
      name: "Titular substituto", email: `replacement-${randomUUID()}@test.invalid`, password: "SyntheticPasswordC123!", farmName: "Outra fazenda",
    })).rejects.toThrow("cadastro inicial pendente");
    await db.update(schema.agrohubUsers).set({ emailVerificationExpiresAt: new Date(Date.now() - 1) })
      .where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, pendingOwner.id));
    const replacementEmail = `replacement-${randomUUID()}@test.invalid`;
    await expect(auth.registerFirstOwner({
      name: "Titular substituto", email: replacementEmail, password: "SyntheticPasswordC123!", farmName: "Outra fazenda",
    })).resolves.toMatchObject({ verificationRequired: true });
    expect(await db.select().from(schema.agrohubUsers)).toMatchObject([{ email: replacementEmail, active: false }]);
    expect(sentTo).toHaveLength(2);
    deliver();
  }, 30000);

  it("does not rotate or resend the initial-owner verification link during its cooldown", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const email = `owner-cooldown-${randomUUID()}@test.invalid`;
    const tokens: string[] = [];
    const restoreMailer = auth.overrideVerificationMailerForTests(async (_recipient, token) => { tokens.push(token); });

    await auth.registerFirstOwner({ name: "Titular", email, password: "SyntheticPassword123!", farmName: "Fazenda" });
    const [first] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.email, email));
    const bcrypt = (await import("bcryptjs")).default;
    const hashSpy = vi.spyOn(bcrypt, "hash");
    try {
      await auth.registerFirstOwner({ name: "Titular", email, password: "SyntheticPassword123!", farmName: "Fazenda" });
      expect(hashSpy).not.toHaveBeenCalled();
    } finally {
      hashSpy.mockRestore();
    }
    const [second] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.email, email));

    restoreMailer();
    expect(tokens).toHaveLength(1);
    expect(second?.emailVerificationTokenHash).toBe(auth.hashAgroToken(tokens[0]!));
    expect(second?.emailVerificationSentAt).toEqual(first?.emailVerificationSentAt);
  }, 30000);

  it("consumes a verification token only once under concurrent requests", async () => {
    const schema = await import("../drizzle/schema");
    const tokens: string[] = [];
    const restoreMailer = auth.overrideVerificationMailerForTests(async (_recipient, token) => { tokens.push(token); });
    await auth.registerFirstOwner({ name: "Titular", email: "owner@test.invalid", password: "SyntheticPassword123!", farmName: "Fazenda" });
    restoreMailer();
    const request = { hostname: "localhost" } as never;
    const response = { cookie: vi.fn() } as never;
    const results = await Promise.allSettled([
      auth.verifyAgroEmail(tokens[0]!, request, response),
      auth.verifyAgroEmail(tokens[0]!, request, response),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(await db.select().from(schema.agrohubWorkspaces)).toHaveLength(1);
    expect(await db.select().from(schema.agrohubSessions)).toHaveLength(1);
  });

  it("sends at most one verification resend inside the cooldown under concurrency", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const email = `resend-${randomUUID()}@test.invalid`;
    const restoreMailer = auth.overrideVerificationMailerForTests(async () => undefined);
    await auth.registerFirstOwner({ name: "Titular", email, password: "SyntheticPassword123!", farmName: "Fazenda" });
    restoreMailer();
    const [user] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.email, email));
    expect(user).toBeTruthy();
    await db.update(schema.agrohubUsers).set({ emailVerificationSentAt: new Date(Date.now() - 61_000) })
      .where(eq(schema.agrohubUsers.id, user!.id));
    const deliveredTokens: string[] = [];
    const deliver = auth.overrideVerificationMailerForTests(async (_recipient, token) => { deliveredTokens.push(token); });
    const results = await Promise.all([
      auth.resendAgroEmailVerification(email),
      auth.resendAgroEmailVerification(email),
    ]);
    deliver();
    expect(results).toEqual([{ success: true }, { success: true }]);
    expect(deliveredTokens).toHaveLength(1);
    const [updated] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, user!.id));
    expect(updated?.emailVerificationTokenHash).toBe(auth.hashAgroToken(deliveredTokens[0]!));
  }, 30000);

  it("returns the generic resend response when local mail delivery fails and clears only its own token", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const email = `resend-failure-${randomUUID()}@test.invalid`;
    const initialMailer = auth.overrideVerificationMailerForTests(async () => undefined);
    await auth.registerFirstOwner({ name: "Titular", email, password: "SyntheticPassword123!", farmName: "Fazenda" });
    initialMailer();
    const [user] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.email, email));
    await db.update(schema.agrohubUsers).set({ emailVerificationSentAt: new Date(Date.now() - 61_000) })
      .where(eq(schema.agrohubUsers.id, user!.id));

    const failingMailer = auth.overrideVerificationMailerForTests(async () => { throw new Error("synthetic SMTP outage"); });
    try {
      await expect(auth.resendAgroEmailVerification(email)).resolves.toEqual({ success: true });
      await vi.waitFor(async () => {
        const [updated] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, user!.id));
        expect(updated).toMatchObject({ emailVerificationTokenHash: null, emailVerificationExpiresAt: null, emailVerificationSentAt: null });
      });
    } finally {
      failingMailer();
    }
  }, 30000);
});
