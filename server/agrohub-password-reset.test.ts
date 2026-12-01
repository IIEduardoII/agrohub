import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const sqliteAvailable = (() => { try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; } catch { return false; } })();

(sqliteAvailable ? describe : describe.skip)("AgroHub local password recovery", () => {
  let directory: string;
  let previousDbPath: string | undefined;
  let previousSmtpHost: string | undefined;
  let auth: typeof import("./agrohub-auth");
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;

  beforeEach(async () => {
    previousDbPath = process.env.AGROHUB_DB_PATH;
    previousSmtpHost = process.env.AGROHUB_SMTP_HOST;
    directory = mkdtempSync(join(tmpdir(), "agrohub-password-reset-"));
    process.env.AGROHUB_DB_PATH = join(directory, "auth.sqlite");
    process.env.AGROHUB_SMTP_HOST = "smtp-synthetic.invalid";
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

  async function createVerifiedOwner(email: string) {
    const verificationTokens: string[] = [];
    const restoreMailer = auth.overrideVerificationMailerForTests(async (_recipient, token) => { verificationTokens.push(token); });
    await auth.registerFirstOwner({ name: "Titular sintético", email, password: "OldSyntheticPassword123!", farmName: "Fazenda sintética" });
    restoreMailer();
    const cookie = vi.fn();
    const user = await auth.verifyAgroEmail(verificationTokens[0]!, { hostname: "localhost" } as never, { cookie } as never);
    return { user: user!, sessionToken: String(cookie.mock.calls[0]?.[1]) };
  }

  it("rejects an invalid reset token before calculating a password hash", async () => {
    const bcryptModule = (await import("bcryptjs")).default;
    const hashSpy = vi.spyOn(bcryptModule, "hash");
    try {
      await expect(auth.resetAgroPassword({
        token: "invalid-synthetic-reset-token-00000000000000000000000000000000",
        password: "SyntheticPassword123!",
      })).rejects.toThrow("Link inválido ou expirado");
      expect(hashSpy).not.toHaveBeenCalled();
    } finally {
      hashSpy.mockRestore();
    }
  });

  it("returns the same result for unknown, unconfirmed and confirmed accounts without storing a raw token", async () => {
    const schema = await import("../drizzle/schema");
    const tokens: string[] = [];
    const recipients: string[] = [];
    const restoreResetMailer = auth.overridePasswordResetMailerForTests(async (recipient, token) => { recipients.push(recipient); tokens.push(token); });
    const registered = await createVerifiedOwner(`verified-${randomUUID()}@test.invalid`);
    const unverifiedEmail = `pending-${randomUUID()}@test.invalid`;
    await db.insert(schema.agrohubUsers).values({
      id: randomUUID(), name: "Conta pendente", email: unverifiedEmail,
      passwordHash: await bcrypt.hash("PendingSyntheticPassword123!", 4), role: "user", active: false,
    });
    const caller = (await import("./routers")).appRouter.createCaller({ req: {} as never, res: {} as never, user: null, agroUser: null });
    await expect(caller.agroAuth.requestPasswordReset({ email: `missing-${randomUUID()}@test.invalid` })).resolves.toEqual({ success: true });
    await expect(caller.agroAuth.requestPasswordReset({ email: unverifiedEmail })).resolves.toEqual({ success: true });
    await expect(caller.agroAuth.requestPasswordReset({ email: registered.user.email })).resolves.toEqual({ success: true });
    expect(recipients).toEqual([registered.user.email]);
    expect(tokens).toHaveLength(1);
    const [stored] = await db.select().from(schema.agrohubUsers).where((await import("drizzle-orm")).eq(schema.agrohubUsers.email, registered.user.email));
    expect(stored?.passwordResetTokenHash).toBe(auth.hashAgroToken(tokens[0]!));
    expect(stored?.passwordResetTokenHash).not.toBe(tokens[0]);
    expect(auth.toPublicUser(stored!)).not.toHaveProperty("passwordResetTokenHash");
    restoreResetMailer();
  }, 30000);

  it("limits concurrent requests, expires tokens, consumes once, changes password and revokes every session", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const email = `owner-${randomUUID()}@test.invalid`;
    const { user, sessionToken } = await createVerifiedOwner(email);
    const tokens: string[] = [];
    const restoreResetMailer = auth.overridePasswordResetMailerForTests(async (_recipient, token) => { tokens.push(token); });
    const requests = await Promise.all([
      auth.requestAgroPasswordReset(email),
      auth.requestAgroPasswordReset(email),
    ]);
    expect(requests).toEqual([{ success: true }, { success: true }]);
    expect(tokens).toHaveLength(1);
    await db.insert(schema.agrohubSessions).values({ tokenHash: auth.hashAgroToken("other-session"), userId: user.id, workspaceId: user.workspaceId!, farmId: user.farmId!, expiresAt: new Date(Date.now() + 60_000) });
    const oldSessions = await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.userId, user.id));
    expect(oldSessions).toHaveLength(2);
    const token = tokens[0]!;
    const results = await Promise.allSettled([
      auth.resetAgroPassword({ token, password: "NewSyntheticPassword456!" }),
      auth.resetAgroPassword({ token, password: "AnotherSyntheticPassword789!" }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    const [updated] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, user.id));
    expect(updated?.passwordResetTokenHash).toBeNull();
    expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.userId, user.id))).toHaveLength(0);
    expect(await auth.getAgroUserForRequest({ header: () => undefined, headers: { cookie: `agrohub_session=${sessionToken}` } } as never)).toBeNull();
    const newPasswords = ["NewSyntheticPassword456!", "AnotherSyntheticPassword789!"];
    const acceptedPassword = (await bcrypt.compare(newPasswords[0]!, updated!.passwordHash)) ? newPasswords[0]! : newPasswords[1]!;
    expect(await bcrypt.compare(newPasswords[0]!, updated!.passwordHash) || await bcrypt.compare(newPasswords[1]!, updated!.passwordHash)).toBe(true);
    const oldLogin = (await import("./routers")).appRouter.createCaller({ req: { ip: "198.51.100.44", socket: { remoteAddress: "198.51.100.44" }, headers: {} } as never, res: {} as never, user: null, agroUser: null });
    await expect(oldLogin.agroAuth.login({ email, password: "OldSyntheticPassword123!" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const newLogin = (await import("./routers")).appRouter.createCaller({ req: { ip: "198.51.100.45", socket: { remoteAddress: "198.51.100.45" }, headers: {} } as never, res: { cookie: vi.fn() } as never, user: null, agroUser: null });
    await expect(newLogin.agroAuth.login({ email, password: acceptedPassword })).resolves.toMatchObject({ id: user.id });

    await auth.requestAgroPasswordReset(email);
    const [current] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, user.id));
    await db.update(schema.agrohubUsers).set({ passwordResetExpiresAt: new Date(Date.now() - 1) }).where(eq(schema.agrohubUsers.id, user.id));
    await expect(auth.resetAgroPassword({ token: tokens[1]!, password: "ExpiredSyntheticPassword123!" })).rejects.toThrow("Link inválido ou expirado");
    expect(current?.passwordResetTokenHash).toBe(auth.hashAgroToken(tokens[1]!));
    restoreResetMailer();
  }, 30000);
});
