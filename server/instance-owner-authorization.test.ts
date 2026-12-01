import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("installation owner authorization", () => {
  const previousDbPath = process.env.AGROHUB_DB_PATH;
  const previousDataDir = process.env.AGROHUB_DATA_DIR;
  const previousBackupsDir = process.env.AGROHUB_BACKUPS_DIR;
  const previousUploadsDir = process.env.AGROHUB_UPLOADS_DIR;
  const testDir = mkdtempSync(join(tmpdir(), "agrohub-installation-owner-"));
  const dbPath = join(testDir, "data", "db", "agrohub.sqlite");
  const backupsDir = join(testDir, "data", "backups");
  const instanceOwnerId = randomUUID();
  const transferredOwnerId = randomUUID();
  const workspaceId = randomUUID();
  const farmId = randomUUID();
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let appRouter: (typeof import("./routers"))["appRouter"];

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = dbPath;
    process.env.AGROHUB_DATA_DIR = join(testDir, "data");
    process.env.AGROHUB_BACKUPS_DIR = backupsDir;
    process.env.AGROHUB_UPLOADS_DIR = join(testDir, "data", "uploads");
    const schema = await import("../drizzle/schema");
    db = await (await import("./db")).getDb();
    appRouter = (await import("./routers")).appRouter;
    await db.insert(schema.agrohubUsers).values([
      { id: instanceOwnerId, name: "Titular da instalação", email: "instance-owner@example.test", passwordHash: "synthetic", role: "user", active: true },
      { id: transferredOwnerId, name: "Titular transferido", email: "workspace-owner@example.test", passwordHash: "synthetic", role: "owner", active: true },
    ]);
    await db.insert(schema.agrohubWorkspaces).values({ id: workspaceId, name: "Workspace transferido", createdBy: instanceOwnerId });
    await db.insert(schema.agrohubFarms).values({ id: farmId, name: "Fazenda sintética", workspaceId, createdBy: instanceOwnerId });
    await db.insert(schema.agrohubMemberships).values([
      { userId: instanceOwnerId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: instanceOwnerId },
      { userId: transferredOwnerId, workspaceId, role: "owner", defaultFarmId: farmId, joinedBy: instanceOwnerId },
    ]);
    await db.insert(schema.agrohubInstallationOwner).values({ id: "primary", ownerUserId: instanceOwnerId });
  });

  afterAll(async () => {
    (await import("./db")).closeDb();
    if (previousDbPath === undefined) delete process.env.AGROHUB_DB_PATH;
    else process.env.AGROHUB_DB_PATH = previousDbPath;
    if (previousDataDir === undefined) delete process.env.AGROHUB_DATA_DIR;
    else process.env.AGROHUB_DATA_DIR = previousDataDir;
    if (previousBackupsDir === undefined) delete process.env.AGROHUB_BACKUPS_DIR;
    else process.env.AGROHUB_BACKUPS_DIR = previousBackupsDir;
    if (previousUploadsDir === undefined) delete process.env.AGROHUB_UPLOADS_DIR;
    else process.env.AGROHUB_UPLOADS_DIR = previousUploadsDir;
    rmSync(testDir, { recursive: true, force: true });
  });

  it("keeps installation backup access with the bootstrap owner after a workspace role transfer", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const { isInstanceOwner } = await import("./local-backups");
    const { TRPCError } = await import("@trpc/server");
    const workspaceOwner = {
      id: transferredOwnerId, name: "Titular transferido", email: "workspace-owner@example.test",
      role: "owner" as const, farmId, workspaceId, active: true, createdAt: new Date(),
    };
    const installationOwner = {
      ...workspaceOwner, id: instanceOwnerId, name: "Titular da instalação", email: "instance-owner@example.test",
      role: "user" as const,
    };
    const ownerToken = randomUUID();
    const transferredToken = randomUUID();
    await db.insert(schema.agrohubSessions).values([
      { tokenHash: hashAgroToken(ownerToken), userId: instanceOwnerId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000) },
      { tokenHash: hashAgroToken(transferredToken), userId: transferredOwnerId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000) },
    ]);
    const callerFor = (agroUser: typeof workspaceOwner | typeof installationOwner, token: string) => appRouter.createCaller({
      req: { headers: { cookie: `agrohub_session=${token}` } } as never, res: {} as never, user: null, agroUser,
    });

    expect(await isInstanceOwner(instanceOwnerId)).toBe(true);
    expect(await isInstanceOwner(transferredOwnerId)).toBe(false);
    expect(await callerFor(installationOwner, ownerToken).localBackups.canManage()).toBe(true);
    expect(await callerFor(workspaceOwner, transferredToken).localBackups.canManage()).toBe(false);
    await expect(callerFor(installationOwner, ownerToken).localBackups.list()).resolves.toEqual([]);
    await expect(callerFor(workspaceOwner, transferredToken).localBackups.list()).rejects.toMatchObject<Partial<TRPCError>>({ code: "FORBIDDEN" });
    expect((await db.select({ role: schema.agrohubUsers.role }).from(schema.agrohubUsers)
      .where(eq(schema.agrohubUsers.id, transferredOwnerId)).limit(1))[0]?.role).toBe("owner");
  });

  it("does not create or audit a backup for a workspace owner who is not the installation owner", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const { TRPCError } = await import("@trpc/server");
    const token = randomUUID();
    const workspaceOwner = {
      id: transferredOwnerId, name: "Titular transferido", email: "workspace-owner@example.test",
      role: "owner" as const, farmId, workspaceId, active: true, createdAt: new Date(),
    };
    await db.insert(schema.agrohubSessions).values({
      tokenHash: hashAgroToken(token), userId: transferredOwnerId, workspaceId, farmId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const caller = appRouter.createCaller({
      req: { headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null, agroUser: workspaceOwner,
    });

    try {
      await expect(caller.localBackups.create()).rejects.toMatchObject<Partial<TRPCError>>({ code: "FORBIDDEN" });
      expect(existsSync(backupsDir)).toBe(false);
      expect(await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.action, "created_manual"))).toEqual([]);
      expect((await db.select({ role: schema.agrohubUsers.role }).from(schema.agrohubUsers)
        .where(eq(schema.agrohubUsers.id, transferredOwnerId)).limit(1))[0]?.role).toBe("owner");
    } finally {
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token)));
    }
  });

  it("creates and audits a manual backup for the active installation owner", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = randomUUID();
    const installationOwner = {
      id: instanceOwnerId, name: "Titular da instalação", email: "instance-owner@example.test",
      role: "user" as const, farmId, workspaceId, active: true, createdAt: new Date(),
    };
    await db.insert(schema.agrohubSessions).values({
      tokenHash: hashAgroToken(token), userId: instanceOwnerId, workspaceId, farmId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const caller = appRouter.createCaller({
      req: { headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null, agroUser: installationOwner,
    });

    try {
      const backup = await caller.localBackups.create();
      const artifactDirectory = join(backupsDir, "manual", backup.id);
      expect(backup.kind).toBe("manual");
      expect(existsSync(join(artifactDirectory, "database.sqlite"))).toBe(true);
      expect(existsSync(join(artifactDirectory, "media.tar.gz"))).toBe(true);
      expect(existsSync(join(artifactDirectory, "manifest.json"))).toBe(true);
      expect(await caller.localBackups.list()).toHaveLength(1);
      expect(await db.select({ action: schema.agrohubAudit.action, entityId: schema.agrohubAudit.entityId })
        .from(schema.agrohubAudit).where(eq(schema.agrohubAudit.action, "created_manual")))
        .toEqual([{ action: "created_manual", entityId: backup.id }]);
    } finally {
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token)));
    }
  });

  it("backfills the oldest workspace creator and enforces the singleton migration constraint", () => {
    const sqlite = new Database(":memory:");
    try {
      sqlite.pragma("foreign_keys = ON");
      sqlite.exec("CREATE TABLE agrohub_users (id TEXT PRIMARY KEY); CREATE TABLE agrohub_workspaces (id TEXT PRIMARY KEY, created_by TEXT NOT NULL REFERENCES agrohub_users(id), created_at INTEGER NOT NULL);");
      sqlite.prepare("INSERT INTO agrohub_users (id) VALUES (?)").run("bootstrap-owner");
      sqlite.prepare("INSERT INTO agrohub_users (id) VALUES (?)").run("later-owner");
      const workspace = sqlite.prepare("INSERT INTO agrohub_workspaces (id, created_by, created_at) VALUES (?, ?, ?)");
      workspace.run("later-workspace", "later-owner", 200);
      workspace.run("initial-workspace", "bootstrap-owner", 100);
      const migration = readFileSync(join(process.cwd(), "drizzle/0019_installation_owner.sql"), "utf8");
      for (const statement of migration.split("--> statement-breakpoint")) sqlite.exec(statement);
      expect(sqlite.prepare("SELECT id, owner_user_id FROM agrohub_installation_owner").all()).toEqual([
        { id: "primary", owner_user_id: "bootstrap-owner" },
      ]);
      expect(() => sqlite.prepare("INSERT INTO agrohub_installation_owner (id, owner_user_id) VALUES ('secondary', 'later-owner')").run()).toThrow();
    } finally {
      sqlite.close();
    }
  });
});
