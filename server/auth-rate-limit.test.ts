import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("persistent local login attempt limiter", () => {
  const previousPath = process.env.AGROHUB_DB_PATH;
  const testDir = mkdtempSync(join(tmpdir(), "agrohub-login-limit-"));
  const databasePath = join(testDir, "login-limits.sqlite");
  let rateLimit: typeof import("./auth-rate-limit");
  let database: typeof import("./db");

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = databasePath;
    vi.resetModules();
    database = await import("./db");
    rateLimit = await import("./auth-rate-limit");
    await database.getDb();
  });

  afterAll(() => {
    database.closeDb();
    if (previousPath === undefined) delete process.env.AGROHUB_DB_PATH;
    else process.env.AGROHUB_DB_PATH = previousPath;
    rmSync(testDir, { recursive: true, force: true });
  });

  it("reserves a bounded number of concurrent attempts and persists hashed buckets across service restarts", async () => {
    const ip = "198.51.100.71";
    const email = " Person@Example.Test ";
    const now = new Date("2026-01-01T00:00:00.000Z");
    const parallel = await Promise.all(Array.from({ length: 20 }, () => rateLimit.reserveLoginAttempt(ip, email, now)));
    expect(parallel.filter(Boolean)).toHaveLength(10);
    expect(await rateLimit.reserveLoginAttempt(ip, "other@example.test", now)).toBe(true);
    expect(await rateLimit.reserveLoginAttempt("192.0.2.71", email, now)).toBe(true);
    const schema = await import("../drizzle/schema");
    const rows = await (await database.getDb())!.select().from(schema.agrohubLoginAttempts);
    expect(rows).toHaveLength(5);
    expect(JSON.stringify(rows)).not.toContain(ip);
    expect(JSON.stringify(rows)).not.toContain("person@example.test");

    database.closeDb();
    vi.resetModules();
    database = await import("./db");
    rateLimit = await import("./auth-rate-limit");
    expect(await rateLimit.reserveLoginAttempt(ip, email, now)).toBe(false);
  });

  it("expires both buckets after 15 minutes and preserves the IP-wide limit after clearing one pair", async () => {
    const ip = "198.51.100.72";
    const email = "person@example.test";
    const now = new Date("2026-02-01T00:00:00.000Z");
    for (let attempt = 0; attempt < 10; attempt += 1) expect(await rateLimit.reserveLoginAttempt(ip, email, now)).toBe(true);
    expect(await rateLimit.reserveLoginAttempt(ip, email, now)).toBe(false);
    await rateLimit.completeSuccessfulLogin(ip, email);
    expect(await rateLimit.reserveLoginAttempt(ip, email, now)).toBe(true);
    for (let attempt = 0; attempt < 49; attempt += 1) expect(await rateLimit.reserveLoginAttempt(ip, `other-${attempt}@example.test`, now)).toBe(true);
    expect(await rateLimit.reserveLoginAttempt(ip, "last@example.test", now)).toBe(true);
    expect(await rateLimit.reserveLoginAttempt(ip, "fresh@example.test", now)).toBe(false);
    expect(await rateLimit.reserveLoginAttempt(ip, "fresh@example.test", new Date(now.getTime() + 15 * 60 * 1000))).toBe(true);
  });

  it("limits initial-owner registrations independently from login attempts", async () => {
    const ip = "203.0.113.73";
    const email = "owner@example.test";
    const now = new Date("2026-03-01T00:00:00.000Z");
    const parallel = await Promise.all(Array.from({ length: 20 }, () => rateLimit.reserveRegistrationAttempt(ip, email, now)));

    expect(parallel.filter(Boolean)).toHaveLength(10);
    expect(await rateLimit.reserveRegistrationAttempt(ip, email, now)).toBe(false);
    expect(await rateLimit.reserveLoginAttempt(ip, email, now)).toBe(true);
  });

  it("limits verification resends per IP and IP/email while keeping other auth purposes separate", async () => {
    const ip = "203.0.113.76";
    const email = "resend@example.test";
    const now = new Date("2026-03-02T00:00:00.000Z");

    await expect(Promise.all(Array.from({ length: 20 }, () => rateLimit.reserveVerificationResendAttempt(ip, email, now))))
      .rejects.toBeInstanceOf((await import("./auth-rate-limit")).VerificationResendRateLimitError);
    await expect(rateLimit.reserveVerificationResendAttempt(ip, email, now))
      .rejects.toBeInstanceOf((await import("./auth-rate-limit")).VerificationResendRateLimitError);
    for (let attempt = 0; attempt < 50; attempt += 1) {
      await expect(rateLimit.reserveVerificationResendAttempt(ip, `other-${attempt}@example.test`, now)).resolves.toBeUndefined();
    }
    await expect(rateLimit.reserveVerificationResendAttempt(ip, "last@example.test", now))
      .rejects.toBeInstanceOf((await import("./auth-rate-limit")).VerificationResendRateLimitError);
    expect(await rateLimit.reserveLoginAttempt(ip, email, now)).toBe(true);
  });

  it("keeps independent hashed IP buckets for public token endpoints", async () => {
    const ip = "203.0.113.78";
    const now = new Date("2026-03-03T00:00:00.000Z");
    const purposes = ["email-verification", "invite-acceptance", "password-reset"] as const;

    for (const purpose of purposes) {
      const parallel = await Promise.all(Array.from({ length: 70 }, () => rateLimit.reservePublicTokenAttempt(ip, purpose, now)));
      expect(parallel.filter(Boolean)).toHaveLength(60);
      expect(await rateLimit.reservePublicTokenAttempt(ip, purpose, now)).toBe(false);
    }

    expect(await rateLimit.reserveLoginAttempt(ip, "same-ip@example.test", now)).toBe(true);
    const schema = await import("../drizzle/schema");
    const rows = await (await database.getDb())!.select().from(schema.agrohubLoginAttempts);
    expect(JSON.stringify(rows)).not.toContain(ip);
  });

  it("continues enforcing login buckets persisted by the previous key format", async () => {
    const ip = "203.0.113.74";
    const email = "legacy@example.test";
    const now = new Date("2026-04-01T00:00:00.000Z");
    const schema = await import("../drizzle/schema");
    const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
    await (await database.getDb())!.insert(schema.agrohubLoginAttempts).values([
      { keyHash: sha256(`ip:${ip}`), attempts: 1, createdAt: now, expiresAt: new Date(now.getTime() + 60_000) },
      { keyHash: sha256(`pair:${ip}:${email}`), attempts: 10, createdAt: now, expiresAt: new Date(now.getTime() + 60_000) },
    ]);

    expect(await rateLimit.reserveLoginAttempt(ip, email, now)).toBe(false);
    expect(await rateLimit.reserveRegistrationAttempt(ip, email, now)).toBe(true);
  });

  it("applies the registration limit in the public tRPC endpoint before the owner handler", async () => {
    const ip = "203.0.113.75";
    const email = "endpoint-owner@example.test";
    const auth = await import("./agrohub-auth");
    const { appRouter } = await import("./routers");
    const sentTo: string[] = [];
    const restoreMailer = auth.overrideVerificationMailerForTests(async recipient => { sentTo.push(recipient); });
    const caller = appRouter.createCaller({
      req: { ip, socket: { remoteAddress: ip } } as never,
      res: {} as never,
      user: null,
      agroUser: null,
    });

    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await expect(caller.agroAuth.registerOwner({
          name: "Titular sintético", email, password: "SyntheticPassword123!", farmName: "Fazenda sintética",
        })).resolves.toMatchObject({ verificationRequired: true });
      }
      await expect(caller.agroAuth.registerOwner({
        name: "Titular sintético", email, password: "SyntheticPassword123!", farmName: "Fazenda sintética",
      })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
      expect(sentTo).toEqual([email]);
    } finally {
      restoreMailer();
    }
  }, 30000);

  it("applies the resend rate limit in the public tRPC endpoint before email delivery", async () => {
    const ip = "203.0.113.77";
    const email = "unknown-resend@example.test";
    const auth = await import("./agrohub-auth");
    const { appRouter } = await import("./routers");
    const sentTo: string[] = [];
    const restoreMailer = auth.overrideVerificationMailerForTests(async recipient => { sentTo.push(recipient); });
    const caller = appRouter.createCaller({
      req: { ip, socket: { remoteAddress: ip } } as never,
      res: {} as never,
      user: null,
      agroUser: null,
    });

    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await expect(caller.agroAuth.resendVerification({ email })).resolves.toEqual({ success: true });
      }
      await expect(caller.agroAuth.resendVerification({ email })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
      expect(sentTo).toEqual([]);
    } finally {
      restoreMailer();
    }
  }, 30000);

  it.each([
    ["email verification", (caller: ReturnType<typeof import("./routers").appRouter.createCaller>) => caller.agroAuth.verifyEmail({ token: "A".repeat(43) })],
    ["invitation acceptance", (caller: ReturnType<typeof import("./routers").appRouter.createCaller>) => caller.agroAuth.acceptInvite({ token: "B".repeat(43), name: "Nome Sintético", sector: "Campo", password: "SyntheticPassword123!" })],
    ["password reset", (caller: ReturnType<typeof import("./routers").appRouter.createCaller>) => caller.agroAuth.resetPassword({ token: "C".repeat(43), password: "SyntheticPassword123!" })],
  ])("applies the public IP limiter before %s token processing", async (_label, callEndpoint) => {
    const ip = "203.0.113.79";
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller({
      req: { ip, socket: { remoteAddress: ip } } as never,
      res: {} as never,
      user: null,
      agroUser: null,
    });

    for (let attempt = 0; attempt < 60; attempt += 1) {
      await expect(callEndpoint(caller)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(callEndpoint(caller)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  }, 30000);
});
