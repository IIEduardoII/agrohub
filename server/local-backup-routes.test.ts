import { createHash, randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("local backup route authorization", () => {
  const originalEnv = {
    db: process.env.AGROHUB_DB_PATH,
    data: process.env.AGROHUB_DATA_DIR,
    uploads: process.env.AGROHUB_UPLOADS_DIR,
    backups: process.env.AGROHUB_BACKUPS_DIR,
  };
  const testDir = mkdtempSync(join(tmpdir(), "agrohub-backup-route-scope-"));
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const farmId = randomUUID();
  const otherFarmId = randomUUID();
  const userId = randomUUID();
  const workspaceOwnerId = randomUUID();
  const inactiveUserId = randomUUID();
  const sessionToken = randomUUID();
  const revalidationToken = randomUUID();
  const workspaceOwnerToken = randomUUID();
  const inactiveUserToken = randomUUID();
  const backupId = `20261112T041400Z-${randomUUID()}`;
  let server: ReturnType<typeof express.application.listen> | undefined;
  let baseUrl = "";
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let restartRequests = 0;

  beforeAll(async () => {
    process.env.AGROHUB_DATA_DIR = testDir;
    process.env.AGROHUB_DB_PATH = join(testDir, "db", "agrohub.sqlite");
    process.env.AGROHUB_UPLOADS_DIR = join(testDir, "uploads");
    process.env.AGROHUB_BACKUPS_DIR = join(testDir, "backups");
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    db = await (await import("./db")).getDb();
    await db.insert(schema.agrohubUsers).values({
      id: userId, name: "Titular sintético", email: "backup-scope@example.test", passwordHash: "test-only-hash",
      role: "owner", active: true,
    });
    await db.insert(schema.agrohubUsers).values({
      id: workspaceOwnerId, name: "Titular de workspace sintético", email: "workspace-backup-scope@example.test",
      passwordHash: "test-only-hash", role: "user", active: true,
    });
    await db.insert(schema.agrohubUsers).values({
      id: inactiveUserId, name: "Conta inativa sintética", email: "inactive-backup-scope@example.test",
      passwordHash: "test-only-hash", role: "user", active: false,
    });
    await db.insert(schema.agrohubWorkspaces).values([
      { id: workspaceId, name: "Workspace da sessão", createdBy: userId },
      { id: otherWorkspaceId, name: "Workspace da fazenda", createdBy: userId },
    ]);
    await db.insert(schema.agrohubFarms).values([
      { id: farmId, name: "Fazenda autorizada", createdBy: userId, workspaceId },
      { id: otherFarmId, name: "Fazenda incompatível", createdBy: userId, workspaceId: otherWorkspaceId },
    ]);
    await db.update(schema.agrohubUsers).set({ workspaceId, farmId })
      .where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, userId));
    await db.insert(schema.agrohubMemberships).values({
      userId, workspaceId, role: "owner", defaultFarmId: farmId, joinedBy: userId,
    }).onConflictDoUpdate({
      target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
      set: { role: "owner", defaultFarmId: farmId },
    });
    await db.insert(schema.agrohubMemberships).values({
      userId: workspaceOwnerId, workspaceId, role: "owner", defaultFarmId: farmId, joinedBy: userId,
    });
    await db.insert(schema.agrohubInstallationOwner).values({ id: "primary", ownerUserId: userId });
    await db.insert(schema.agrohubSessions).values({
      tokenHash: auth.hashAgroToken(sessionToken), userId, workspaceId, farmId: otherFarmId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.insert(schema.agrohubSessions).values({
      tokenHash: auth.hashAgroToken(revalidationToken), userId, workspaceId, farmId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.insert(schema.agrohubSessions).values({
      tokenHash: auth.hashAgroToken(workspaceOwnerToken), userId: workspaceOwnerId, workspaceId, farmId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.insert(schema.agrohubSessions).values({
      tokenHash: auth.hashAgroToken(inactiveUserToken), userId: inactiveUserId, workspaceId, farmId,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const app = express();
    app.use(express.json());
    (await import("./local-backups")).registerLocalBackupRoutes(app, () => { restartRequests += 1; });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (originalEnv.db === undefined) delete process.env.AGROHUB_DB_PATH; else process.env.AGROHUB_DB_PATH = originalEnv.db;
    if (originalEnv.data === undefined) delete process.env.AGROHUB_DATA_DIR; else process.env.AGROHUB_DATA_DIR = originalEnv.data;
    if (originalEnv.uploads === undefined) delete process.env.AGROHUB_UPLOADS_DIR; else process.env.AGROHUB_UPLOADS_DIR = originalEnv.uploads;
    if (originalEnv.backups === undefined) delete process.env.AGROHUB_BACKUPS_DIR; else process.env.AGROHUB_BACKUPS_DIR = originalEnv.backups;
    rmSync(testDir, { recursive: true, force: true });
  });

  it("blocks downloads when the authenticated workspace and selected farm disagree", async () => {
    const response = await fetch(`${baseUrl}/api/local-backups/${backupId}/database`, {
      headers: { cookie: `agrohub_session=${sessionToken}` },
    });
    expect(response.status).toBe(403);
  });

  it("blocks restore and leaves no cross-scope audit event for an invalid session", async () => {
    const response = await fetch(`${baseUrl}/api/local-backups/${backupId}/restore`, {
      method: "POST",
      headers: { cookie: `agrohub_session=${sessionToken}`, "content-type": "application/json", "x-agrohub-action": "restore" },
      body: JSON.stringify({ confirmation: "RESTAURAR", groups: ["database"] }),
    });
    const events = await db.select().from((await import("../drizzle/schema")).agrohubAudit);
    expect(events).toHaveLength(0);
    expect(response.status).toBe(403);
  });

  it("blocks a valid workspace owner from downloading or restoring installation backups", async () => {
    const download = await fetch(`${baseUrl}/api/local-backups/${backupId}/database`, {
      headers: { cookie: `agrohub_session=${workspaceOwnerToken}` },
    });
    const restore = await fetch(`${baseUrl}/api/local-backups/${backupId}/restore`, {
      method: "POST",
      headers: { cookie: `agrohub_session=${workspaceOwnerToken}`, "content-type": "application/json", "x-agrohub-action": "restore" },
      body: JSON.stringify({ confirmation: "RESTAURAR", groups: ["database"] }),
    });
    const events = await db.select().from((await import("../drizzle/schema")).agrohubAudit);

    expect(download.status).toBe(403);
    expect(restore.status).toBe(403);
    expect(events).toHaveLength(0);
  });

  it("blocks unauthenticated and inactive accounts before backup side effects", async () => {
    const anonymous = await fetch(`${baseUrl}/api/local-backups/${backupId}/database`);
    const inactiveDownload = await fetch(`${baseUrl}/api/local-backups/${backupId}/database`, {
      headers: { cookie: `agrohub_session=${inactiveUserToken}` },
    });
    const inactiveRestore = await fetch(`${baseUrl}/api/local-backups/${backupId}/restore`, {
      method: "POST",
      headers: { cookie: `agrohub_session=${inactiveUserToken}`, "content-type": "application/json", "x-agrohub-action": "restore" },
      body: JSON.stringify({ confirmation: "RESTAURAR", groups: ["database"] }),
    });
    const events = await db.select().from((await import("../drizzle/schema")).agrohubAudit);

    expect(anonymous.status).toBe(401);
    expect(inactiveDownload.status).toBe(401);
    expect(inactiveRestore.status).toBe(401);
    expect(events).toHaveLength(0);
  });

  it("detects that the installation-owner session was revoked during an operation", async () => {
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    const { revalidateLocalBackupOwner } = await import("./local-backups");
    const req = { headers: { cookie: `agrohub_session=${revalidationToken}` } } as never;

    expect(await revalidateLocalBackupOwner(req, userId)).toBeNull();
    await db.delete(schema.agrohubSessions).where((await import("drizzle-orm")).eq(
      schema.agrohubSessions.tokenHash, auth.hashAgroToken(revalidationToken),
    ));
    expect(await revalidateLocalBackupOwner(req, userId)).toBe(401);
  });

  it("streams an authorized artifact and rejects a symlinked artifact without exposing its target", async () => {
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    await db.update(schema.agrohubSessions).set({ farmId })
      .where((await import("drizzle-orm")).eq(schema.agrohubSessions.tokenHash, auth.hashAgroToken(sessionToken)));
    const backupDirectory = join(testDir, "backups", "manual", backupId);
    mkdirSync(backupDirectory, { recursive: true });
    const databaseArtifact = Buffer.from("synthetic database download");
    const outsideArtifact = Buffer.from("synthetic private backup outside root");
    const outsidePath = join(testDir, "outside-media.tar.gz");
    writeFileSync(join(backupDirectory, "database.sqlite"), databaseArtifact);
    writeFileSync(outsidePath, outsideArtifact);
    symlinkSync(outsidePath, join(backupDirectory, "media.tar.gz"));
    writeFileSync(join(backupDirectory, "manifest.json"), JSON.stringify({
      id: backupId,
      kind: "manual",
      createdAt: new Date().toISOString(),
      databaseBytes: databaseArtifact.length,
      databaseSha256: createHash("sha256").update(databaseArtifact).digest("hex"),
      mediaBytes: outsideArtifact.length,
      mediaSha256: createHash("sha256").update(outsideArtifact).digest("hex"),
    }));

    const download = await fetch(`${baseUrl}/api/local-backups/${backupId}/database`, {
      headers: { cookie: `agrohub_session=${sessionToken}` },
    });
    expect(download.status).toBe(200);
    expect(download.headers.get("cache-control")).toBe("private, no-store");
    expect(await download.text()).toBe("synthetic database download");

    const symlinkDownload = await fetch(`${baseUrl}/api/local-backups/${backupId}/media`, {
      headers: { cookie: `agrohub_session=${sessionToken}` },
    });
    expect(symlinkDownload.status).toBe(409);
    expect(await symlinkDownload.text()).not.toContain("synthetic private backup outside root");
  });

  it("rechecks installation-owner authorization before streaming or queuing a restore", async () => {
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    const { createLocalBackup } = await import("./local-backups");
    const uploadDirectory = join(testDir, "uploads");
    mkdirSync(uploadDirectory, { recursive: true });
    const backup = await createLocalBackup({
      databasePath: join(testDir, "db", "agrohub.sqlite"),
      uploadsDir: uploadDirectory,
      backupRoot: join(testDir, "backups"),
      verifierPath: resolve(process.cwd(), "scripts/verify-sqlite.py"),
      kind: "manual",
    });
    const downloadToken = randomUUID();
    const restoreToken = randomUUID();
    const downloadHash = auth.hashAgroToken(downloadToken);
    const restoreHash = auth.hashAgroToken(restoreToken);
    await db.insert(schema.agrohubSessions).values([
      { tokenHash: downloadHash, userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000) },
      { tokenHash: restoreHash, userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000) },
    ]);
    const rawDb = (db as unknown as { $client: { exec: (statement: string) => void } }).$client;

    rawDb.exec(`CREATE TRIGGER revoke_download_owner AFTER INSERT ON agrohub_audit
      WHEN NEW.entity_type = 'backup' AND NEW.action = 'downloaded' AND NEW.entity_id = '${backup.id}'
      BEGIN DELETE FROM agrohub_sessions WHERE token_hash = '${downloadHash}'; END;`);
    const download = await fetch(`${baseUrl}/api/local-backups/${backup.id}/database`, {
      headers: { cookie: `agrohub_session=${downloadToken}` },
    });
    expect(download.status).toBe(401);
    expect(download.headers.get("content-type")).toMatch(/text\/plain/);
    rawDb.exec("DROP TRIGGER revoke_download_owner");

    rawDb.exec(`CREATE TRIGGER revoke_restore_owner AFTER INSERT ON agrohub_audit
      WHEN NEW.entity_type = 'backup' AND NEW.action = 'restore_requested' AND NEW.entity_id = '${backup.id}'
      BEGIN DELETE FROM agrohub_sessions WHERE token_hash = '${restoreHash}'; END;`);
    const restore = await fetch(`${baseUrl}/api/local-backups/${backup.id}/restore`, {
      method: "POST",
      headers: { cookie: `agrohub_session=${restoreToken}`, "content-type": "application/json", "x-agrohub-action": "restore" },
      body: JSON.stringify({ confirmation: "RESTAURAR", groups: ["database"] }),
    });
    expect(restore.status).toBe(401);
    expect(restartRequests).toBe(0);
    expect(readdirSync(join(testDir, "backups")).filter(name => name === "restore-pending.json")).toEqual([]);
    expect(readdirSync(join(testDir, "backups", "manual")).sort()).toEqual([backupId, backup.id].sort());
    rawDb.exec("DROP TRIGGER revoke_restore_owner");
  });
});
