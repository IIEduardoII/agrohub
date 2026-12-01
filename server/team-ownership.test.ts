import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const sqliteAvailable = (() => { try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; } catch { return false; } })();
const previousDbPath = process.env.AGROHUB_DB_PATH;
const testDir = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "agrohub-owner-transfer-"));
const workspaceId = randomUUID(); const farmId = randomUUID();
const primaryId = randomUUID(); const otherOwnerId = randomUUID(); const administratorId = randomUUID();
const inactiveId = randomUUID(); const externalId = randomUUID(); const externalWorkspaceId = randomUUID(); const externalFarmId = randomUUID();
const creatorId = randomUUID(); const creatorWorkspaceId = randomUUID(); const creatorFarmId = randomUUID(); const creatorSessionToken = randomUUID();
const actor = (id: string, role: "owner" | "admin" | "user") => ({ id, name: id, email: `${id}@ownership.test`, role, farmId, workspaceId, active: true, emailVerifiedAt: new Date(), createdAt: new Date() });

(sqliteAvailable ? describe : describe.skip)("workspace ownership transfer", () => {
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let appRouter: (typeof import("./routers"))["appRouter"];
  const callerFor = (agroUser: ReturnType<typeof actor>) => appRouter.createCaller({ req: {} as never, res: {} as never, user: null, agroUser });

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(testDir, "ownership.sqlite");
    vi.resetModules();
    const schema = await import("../drizzle/schema");
    db = await (await import("./db")).getDb();
    appRouter = (await import("./routers")).appRouter;
    const primary = actor(primaryId, "owner");
    const otherOwner = actor(otherOwnerId, "owner");
    const administrator = actor(administratorId, "admin");
    const inactive = actor(inactiveId, "user");
    const external = actor(externalId, "user");
    const creator = actor(creatorId, "owner");
    await db.insert(schema.agrohubUsers).values([
      ...[primary, otherOwner, administrator, inactive, external, creator].map((user, index) => ({
        id: user.id, name: user.name, email: user.email, passwordHash: "synthetic-only", role: user.role,
        active: index !== 3, emailVerifiedAt: index === 3 ? null : new Date(),
      })),
    ]);
    await db.insert(schema.agrohubWorkspaces).values([
      { id: workspaceId, name: "Workspace sintético", createdBy: primaryId },
      { id: externalWorkspaceId, name: "Outro workspace", createdBy: primaryId },
      { id: creatorWorkspaceId, name: "Workspace criador", createdBy: creatorId },
    ]);
    await db.insert(schema.agrohubFarms).values([
      { id: farmId, workspaceId, name: "Fazenda sintética", createdBy: primaryId },
      { id: externalFarmId, workspaceId: externalWorkspaceId, name: "Outra fazenda", createdBy: primaryId },
      { id: creatorFarmId, workspaceId: creatorWorkspaceId, name: "Fazenda criador", createdBy: creatorId },
    ]);
    await db.insert(schema.agrohubMemberships).values([
      { userId: primaryId, workspaceId, role: "owner", defaultFarmId: farmId, joinedBy: primaryId },
      { userId: otherOwnerId, workspaceId, role: "owner", defaultFarmId: farmId, joinedBy: primaryId },
      { userId: administratorId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: primaryId },
      { userId: inactiveId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: primaryId },
      { userId: externalId, workspaceId: externalWorkspaceId, role: "user", defaultFarmId: externalFarmId, joinedBy: primaryId },
      { userId: creatorId, workspaceId: creatorWorkspaceId, role: "owner", defaultFarmId: creatorFarmId, joinedBy: creatorId },
    ]);
    await db.insert(schema.agrohubWorkspaceOwnership).values({ workspaceId, primaryOwnerId: primaryId });
    await db.insert(schema.agrohubWorkspaceOwnership).values([
      { workspaceId: externalWorkspaceId, primaryOwnerId: primaryId },
      { workspaceId: creatorWorkspaceId, primaryOwnerId: creatorId },
    ]);
    await db.insert(schema.agrohubSessions).values({
      tokenHash: createHash("sha256").update(creatorSessionToken).digest("hex"), userId: creatorId,
      workspaceId: creatorWorkspaceId, farmId: creatorFarmId, expiresAt: new Date(Date.now() + 60_000),
    });
  });

  afterAll(() => {
    if (previousDbPath === undefined) delete process.env.AGROHUB_DB_PATH;
    else process.env.AGROHUB_DB_PATH = previousDbPath;
    rmSync(testDir, { recursive: true, force: true });
  });

  it("rejects non-primary, self, mismatched, inactive, and cross-workspace transfers without changing ownership", async () => {
    const schema = await import("../drizzle/schema");
    const transfer = callerFor(actor(primaryId, "owner")).team.transferOwnership;
    await expect(callerFor(actor(otherOwnerId, "owner")).team.transferOwnership({ userId: administratorId, confirmationEmail: `${administratorId}@ownership.test` }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(transfer({ userId: administratorId, confirmationEmail: "wrong@ownership.test" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(transfer({ userId: primaryId, confirmationEmail: `${primaryId}@ownership.test` })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(transfer({ userId: inactiveId, confirmationEmail: `${inactiveId}@ownership.test` })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(transfer({ userId: externalId, confirmationEmail: `${externalId}@ownership.test` })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db.select().from(schema.agrohubWorkspaceOwnership).where(eq(schema.agrohubWorkspaceOwnership.workspaceId, workspaceId)))
      .toMatchObject([{ primaryOwnerId: primaryId }]);
    expect(await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.action, "ownership_transferred"))).toHaveLength(0);
  });

  it("sets the creator as primary when a workspace is created", async () => {
    const schema = await import("../drizzle/schema");
    const caller = appRouter.createCaller({
      req: { headers: { cookie: `agrohub_session=${creatorSessionToken}` } } as never,
      res: {} as never, user: null, agroUser: { ...actor(creatorId, "owner"), workspaceId: creatorWorkspaceId, farmId: creatorFarmId },
    });
    const created = await caller.workspace.create({ name: "Novo espaço sintético", farmName: "Nova fazenda sintética" });
    expect(await db.select().from(schema.agrohubWorkspaceOwnership).where(eq(schema.agrohubWorkspaceOwnership.workspaceId, created.workspaceId)))
      .toMatchObject([{ primaryOwnerId: creatorId }]);
  });

  it("does not create a workspace after the owner membership and session move to another workspace", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = randomUUID(); const newWorkspaceName = `stale-owner-${randomUUID()}`;
    await db.insert(schema.agrohubMemberships).values({
      userId: otherOwnerId, workspaceId: externalWorkspaceId, role: "admin", defaultFarmId: externalFarmId, joinedBy: primaryId,
    });
    await db.insert(schema.agrohubSessions).values({
      tokenHash: hashAgroToken(token), userId: otherOwnerId, workspaceId, farmId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const staleOwnerCaller = appRouter.createCaller({
      req: { headers: { cookie: `agrohub_session=${token}` } } as never, res: {} as never, user: null,
      agroUser: { ...actor(otherOwnerId, "owner"), workspaceId, farmId },
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.update(schema.agrohubMemberships).set({ role: "admin" })
          .where(and(eq(schema.agrohubMemberships.userId, otherOwnerId), eq(schema.agrohubMemberships.workspaceId, workspaceId))).run();
        tx.update(schema.agrohubSessions).set({ workspaceId: externalWorkspaceId, farmId: externalFarmId })
          .where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token))).run();
        tx.update(schema.agrohubUsers).set({ workspaceId: externalWorkspaceId, farmId: externalFarmId, role: "admin" })
          .where(eq(schema.agrohubUsers.id, otherOwnerId)).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(staleOwnerCaller.workspace.create({ name: newWorkspaceName, farmName: "Fazenda sem autorização" }))
        .rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await db.select().from(schema.agrohubWorkspaces).where(eq(schema.agrohubWorkspaces.name, newWorkspaceName))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(eq(schema.agrohubAudit.action, "created"), eq(schema.agrohubAudit.userId, otherOwnerId)))).toEqual([]);
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token))))
        .toMatchObject([{ workspaceId: externalWorkspaceId, farmId: externalFarmId }]);
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token)));
      await db.update(schema.agrohubUsers).set({ workspaceId, farmId, role: "owner" }).where(eq(schema.agrohubUsers.id, otherOwnerId));
      const [unexpectedWorkspace] = await db.select({ id: schema.agrohubWorkspaces.id }).from(schema.agrohubWorkspaces)
        .where(eq(schema.agrohubWorkspaces.name, newWorkspaceName)).limit(1);
      if (unexpectedWorkspace) {
        await db.delete(schema.agrohubAudit).where(eq(schema.agrohubAudit.workspaceId, unexpectedWorkspace.id));
        await db.delete(schema.agrohubWorkspaceOwnership).where(eq(schema.agrohubWorkspaceOwnership.workspaceId, unexpectedWorkspace.id));
        await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.workspaceId, unexpectedWorkspace.id));
        await db.delete(schema.agrohubFarms).where(eq(schema.agrohubFarms.workspaceId, unexpectedWorkspace.id));
        await db.delete(schema.agrohubWorkspaces).where(eq(schema.agrohubWorkspaces.id, unexpectedWorkspace.id));
      }
      await db.update(schema.agrohubMemberships).set({ role: "owner", defaultFarmId: farmId })
        .where(and(eq(schema.agrohubMemberships.userId, otherOwnerId), eq(schema.agrohubMemberships.workspaceId, workspaceId)));
      await db.delete(schema.agrohubMemberships).where(and(eq(schema.agrohubMemberships.userId, otherOwnerId), eq(schema.agrohubMemberships.workspaceId, externalWorkspaceId)));
    }
  });

  it("does not transfer ownership to a target deactivated before the transaction", async () => {
    const schema = await import("../drizzle/schema");
    const targetId = randomUUID();
    const targetEmail = `${targetId}@ownership.test`;
    await db.insert(schema.agrohubUsers).values({ id: targetId, name: "Alvo temporário", email: targetEmail, passwordHash: "synthetic-only", role: "user", active: true, emailVerifiedAt: new Date() });
    await db.insert(schema.agrohubMemberships).values({ userId: targetId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: primaryId });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => { tx.update(schema.agrohubUsers).set({ active: false }).where(eq(schema.agrohubUsers.id, targetId)).run(); });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(actor(primaryId, "owner")).team.transferOwnership({ userId: targetId, confirmationEmail: targetEmail }))
        .rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await db.select().from(schema.agrohubWorkspaceOwnership).where(eq(schema.agrohubWorkspaceOwnership.workspaceId, workspaceId)))
        .toMatchObject([{ primaryOwnerId: primaryId }]);
      expect(await db.select({ action: schema.agrohubAudit.action }).from(schema.agrohubAudit).where(eq(schema.agrohubAudit.action, "ownership_transferred")))
        .toEqual([]);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("rejects a transfer when another request changes the primary owner after preflight", async () => {
    const schema = await import("../drizzle/schema");
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.update(schema.agrohubWorkspaceOwnership).set({ primaryOwnerId: otherOwnerId })
          .where(eq(schema.agrohubWorkspaceOwnership.workspaceId, workspaceId)).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(actor(primaryId, "owner")).team.transferOwnership({
        userId: administratorId,
        confirmationEmail: `${administratorId}@ownership.test`,
      })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await db.select().from(schema.agrohubWorkspaceOwnership).where(eq(schema.agrohubWorkspaceOwnership.workspaceId, workspaceId)))
        .toMatchObject([{ primaryOwnerId: otherOwnerId }]);
      expect(await db.select({ action: schema.agrohubAudit.action }).from(schema.agrohubAudit)
        .where(eq(schema.agrohubAudit.action, "ownership_transferred"))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.update(schema.agrohubWorkspaceOwnership).set({ primaryOwnerId: primaryId })
        .where(eq(schema.agrohubWorkspaceOwnership.workspaceId, workspaceId));
    }
  });

  it("rejects a transfer when the actor loses the owner role after preflight", async () => {
    const schema = await import("../drizzle/schema");
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.update(schema.agrohubMemberships).set({ role: "admin" })
          .where(eq(schema.agrohubMemberships.userId, primaryId)).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(actor(primaryId, "owner")).team.transferOwnership({
        userId: administratorId,
        confirmationEmail: `${administratorId}@ownership.test`,
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubWorkspaceOwnership).where(eq(schema.agrohubWorkspaceOwnership.workspaceId, workspaceId)))
        .toMatchObject([{ primaryOwnerId: primaryId }]);
      expect(await db.select().from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, administratorId)))
        .toMatchObject([{ role: "admin" }]);
      expect(await db.select({ action: schema.agrohubAudit.action }).from(schema.agrohubAudit)
        .where(eq(schema.agrohubAudit.action, "ownership_transferred"))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.update(schema.agrohubMemberships).set({ role: "owner" }).where(eq(schema.agrohubMemberships.userId, primaryId));
    }
  });

  it("transfers atomically, promotes the target, audits the change, and limits owner removal to the new primary", async () => {
    const schema = await import("../drizzle/schema");
    const primaryCaller = callerFor(actor(primaryId, "owner"));
    await expect(primaryCaller.team.transferOwnership({ userId: administratorId, confirmationEmail: `${administratorId}@ownership.test` }))
      .resolves.toMatchObject({ success: true, primaryOwnerId: administratorId });
    expect(await db.select().from(schema.agrohubWorkspaceOwnership).where(eq(schema.agrohubWorkspaceOwnership.workspaceId, workspaceId)))
      .toMatchObject([{ primaryOwnerId: administratorId }]);
    expect(await db.select({ role: schema.agrohubMemberships.role }).from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, administratorId)))
      .toMatchObject([{ role: "owner" }]);
    expect(await db.select({ role: schema.agrohubMemberships.role }).from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, primaryId)))
      .toMatchObject([{ role: "owner" }]);
    expect(await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.action, "ownership_transferred")))
      .toMatchObject([{ userId: primaryId, workspaceId, entityId: workspaceId, details: { previousPrimaryOwnerId: primaryId, newPrimaryOwnerId: administratorId } }]);

    await expect(primaryCaller.team.removeMembership({ userId: administratorId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const newPrimaryCaller = callerFor(actor(administratorId, "owner"));
    await expect(newPrimaryCaller.team.removeMembership({ userId: primaryId })).resolves.toMatchObject({ success: true, deactivated: true });
    expect(await db.select().from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, primaryId))).toHaveLength(0);
  });
});
