import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const sqliteAvailable = (() => { try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; } catch { return false; } })();

(sqliteAvailable ? describe : describe.skip)("local media route", () => {
  const originalDbPath = process.env.AGROHUB_DB_PATH;
  const originalUploadsDir = process.env.AGROHUB_UPLOADS_DIR;
  const testDir = mkdtempSync(join(tmpdir(), "agrohub-media-scope-"));
  const workspaceId = randomUUID(); const otherWorkspaceId = randomUUID();
  const farmId = randomUUID(); const otherFarmId = randomUUID(); const userId = randomUUID();
  const fieldId = randomUUID(); const occurrenceId = randomUUID(); const photoId = randomUUID(); const sessionToken = randomUUID();
  const objectKey = `occurrences/${occurrenceId}/fixture.jpg`;
  let server: ReturnType<typeof express.application.listen> | undefined;
  let mediaUrl = "";
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let hashAgroToken = (_token: string) => "";

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(testDir, "media.sqlite");
    process.env.AGROHUB_UPLOADS_DIR = join(testDir, "uploads");
    vi.resetModules();
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    db = await (await import("./db")).getDb();
    hashAgroToken = auth.hashAgroToken;

    await db.insert(schema.agrohubUsers).values({ id: userId, name: "Operador sintético", email: "media-scope@example.test", passwordHash: "test-only-hash", role: "admin", active: true });
    await db.insert(schema.agrohubWorkspaces).values([
      { id: workspaceId, name: "Workspace autorizado", createdBy: userId },
      { id: otherWorkspaceId, name: "Workspace privado", createdBy: userId },
    ]);
    await db.insert(schema.agrohubFarms).values([
      { id: farmId, name: "Fazenda autorizada", createdBy: userId, workspaceId },
      { id: otherFarmId, name: "Fazenda privada", createdBy: userId, workspaceId: otherWorkspaceId },
    ]);
    await db.update(schema.agrohubUsers).set({ workspaceId, farmId }).where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, userId));
    await db.insert(schema.agrohubMemberships).values({ userId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: userId })
      .onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId], set: { role: "admin", defaultFarmId: farmId } });
    await db.insert(schema.agrohubSessions).values({
      tokenHash: auth.hashAgroToken(sessionToken), userId, workspaceId, farmId: otherFarmId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.insert(schema.agrohubFields).values({
      id: fieldId, workspaceId: otherWorkspaceId, farmId: otherFarmId, name: "Talhão privado", areaHectares: 2, crop: "Soja",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]],
    });
    await db.insert(schema.agrohubOccurrences).values({
      id: occurrenceId, workspaceId: otherWorkspaceId, farmId: otherFarmId, fieldId, userId, severity: "low",
      phenology: "V1", symptoms: ["Clorose"], capturedAt: new Date(), syncStatus: "synced",
    });
    await db.insert(schema.agrohubPhotos).values({
      id: photoId, workspaceId: otherWorkspaceId, occurrenceId, objectKey, sha256: "a".repeat(64),
    });
    const uploadsDir = process.env.AGROHUB_UPLOADS_DIR;
    mkdirSync(join(uploadsDir, "occurrences", occurrenceId), { recursive: true });
    writeFileSync(join(uploadsDir, objectKey), Buffer.from("synthetic private photo"));

    const app = express();
    (await import("./local-media")).registerLocalMediaRoutes(app);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
    mediaUrl = `http://127.0.0.1:${address.port}/api/media/${photoId}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (originalDbPath === undefined) delete process.env.AGROHUB_DB_PATH; else process.env.AGROHUB_DB_PATH = originalDbPath;
    if (originalUploadsDir === undefined) delete process.env.AGROHUB_UPLOADS_DIR; else process.env.AGROHUB_UPLOADS_DIR = originalUploadsDir;
    rmSync(testDir, { recursive: true, force: true });
  });

  it("does not serve a photo when the session workspace and selected farm disagree", async () => {
    const response = await fetch(mediaUrl, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(response.status).toBe(403);
  });

  it("does not serve a photo to an operational member without an assignment to its field", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    await db.insert(schema.agrohubMemberships).values({
      userId, workspaceId: otherWorkspaceId, role: "user", defaultFarmId: otherFarmId, joinedBy: userId,
    }).onConflictDoUpdate({
      target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
      set: { role: "user", defaultFarmId: otherFarmId },
    });
    await db.update(schema.agrohubSessions).set({ workspaceId: otherWorkspaceId, farmId: otherFarmId })
      .where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(sessionToken)));

    const response = await fetch(mediaUrl, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(response.status).toBe(404);
  });

  it("serves the same photo when the session has valid access to its workspace and farm", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubMemberships).values({ userId, workspaceId: otherWorkspaceId, role: "admin", defaultFarmId: otherFarmId, joinedBy: userId })
      .onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId], set: { role: "admin", defaultFarmId: otherFarmId } });
    await db.update(schema.agrohubSessions).set({ workspaceId: otherWorkspaceId, farmId: otherFarmId })
      .where((await import("drizzle-orm")).eq(schema.agrohubSessions.tokenHash, hashAgroToken(sessionToken)));

    const response = await fetch(mediaUrl, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("synthetic private photo");
  });

  it("rechecks membership in the media read snapshot after the scope preflight", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const authorization = await import("./agrohub-authorization");
    const originalCheck = authorization.isAgroWorkspaceScopeValid;
    const scopeSpy = vi.spyOn(authorization, "isAgroWorkspaceScopeValid").mockImplementation(async actor => {
      const valid = await originalCheck(actor);
      if (valid) {
        await db.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, userId), eq(schema.agrohubMemberships.workspaceId, otherWorkspaceId),
        ));
      }
      return valid;
    });

    try {
      const response = await fetch(mediaUrl, { headers: { cookie: `agrohub_session=${sessionToken}` } });
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("synthetic private photo");
    } finally {
      scopeSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({
        userId, workspaceId: otherWorkspaceId, role: "admin", defaultFarmId: otherFarmId, joinedBy: userId,
      }).onConflictDoUpdate({
        target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
        set: { role: "admin", defaultFarmId: otherFarmId },
      });
    }
  });

  it("does not stream a photo if the session is revoked after the first authorization snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    await db.insert(schema.agrohubMemberships).values({
      userId, workspaceId: otherWorkspaceId, role: "admin", defaultFarmId: otherFarmId, joinedBy: userId,
    }).onConflictDoUpdate({
      target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
      set: { role: "admin", defaultFarmId: otherFarmId },
    });
    await db.update(schema.agrohubSessions).set({ workspaceId: otherWorkspaceId, farmId: otherFarmId })
      .where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(sessionToken)));

    const originalTransaction = db.transaction.bind(db);
    const rawDb = (db as unknown as { $client: { exec: (statement: string) => void } }).$client;
    let revoked = false;
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      const result = originalTransaction(callback as never, config as never);
      if (!revoked) {
        revoked = true;
        rawDb.exec(`DELETE FROM agrohub_sessions WHERE token_hash = '${hashAgroToken(sessionToken)}'`);
      }
      return result;
    }) as typeof db.transaction);

    try {
      const response = await fetch(mediaUrl, { headers: { cookie: `agrohub_session=${sessionToken}` } });
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain("synthetic private photo");
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubSessions).values({
        tokenHash: hashAgroToken(sessionToken), userId, workspaceId: otherWorkspaceId, farmId: otherFarmId,
        expiresAt: new Date(Date.now() + 60_000),
      }).onConflictDoUpdate({
        target: [schema.agrohubSessions.tokenHash],
        set: { userId, workspaceId: otherWorkspaceId, farmId: otherFarmId, expiresAt: new Date(Date.now() + 60_000) },
      });
    }
  });

  it("does not serve a photo symlinked outside the uploads directory", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const uploadsDir = process.env.AGROHUB_UPLOADS_DIR!;
    const outsideFile = join(testDir, "outside-photo.jpg");
    const linkedObjectKey = `occurrences/${occurrenceId}/linked.jpg`;
    const linkedPath = join(uploadsDir, linkedObjectKey);
    writeFileSync(outsideFile, "synthetic outside secret");
    symlinkSync(outsideFile, linkedPath);
    await db.update(schema.agrohubPhotos).set({ objectKey: linkedObjectKey }).where(eq(schema.agrohubPhotos.id, photoId));

    try {
      const response = await fetch(mediaUrl, { headers: { cookie: `agrohub_session=${sessionToken}` } });
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("synthetic outside secret");
    } finally {
      await db.update(schema.agrohubPhotos).set({ objectKey }).where(eq(schema.agrohubPhotos.id, photoId));
      rmSync(linkedPath, { force: true });
      rmSync(outsideFile, { force: true });
    }
  });

  it("does not persist a photo through a symlinked occurrence directory", async () => {
    const { persistOccurrencePhotoFiles } = await import("./local-media");
    const uploadsDir = process.env.AGROHUB_UPLOADS_DIR!;
    const linkedOccurrenceId = randomUUID();
    const outsideDir = join(testDir, "outside-upload-target");
    const linkedDir = join(uploadsDir, "occurrences", linkedOccurrenceId);
    mkdirSync(outsideDir);
    symlinkSync(outsideDir, linkedDir, "dir");

    await expect(persistOccurrencePhotoFiles(linkedOccurrenceId, [
      `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString("base64")}`,
    ])).rejects.toThrow("Diretório de mídia fora do caminho permitido.");
    expect(readdirSync(outsideDir)).toEqual([]);
  });

  it("does not remove a file through a symlinked occurrence directory", async () => {
    const { removeLocalMediaFiles } = await import("./local-media");
    const uploadsDir = process.env.AGROHUB_UPLOADS_DIR!;
    const linkedOccurrenceId = randomUUID();
    const outsideDir = join(testDir, "outside-remove-target");
    const linkedDir = join(uploadsDir, "occurrences", linkedOccurrenceId);
    const outsidePhoto = join(outsideDir, "photo.jpg");
    mkdirSync(outsideDir);
    writeFileSync(outsidePhoto, "keep this synthetic file");
    symlinkSync(outsideDir, linkedDir, "dir");

    await expect(removeLocalMediaFiles([`occurrences/${linkedOccurrenceId}/photo.jpg`]))
      .rejects.toThrow("Diretório de mídia fora do caminho permitido.");
    expect(existsSync(outsidePhoto)).toBe(true);
    expect(readFileSync(outsidePhoto, "utf8")).toBe("keep this synthetic file");
  });

  it("denies a photo when farms.read is explicitly revoked", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId: otherWorkspaceId, farmId: otherFarmId, userId,
      capability: "farms.read", allowed: false, changedBy: userId,
    });

    const response = await fetch(mediaUrl, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(response.status).toBe(403);
  });

  it("denies a photo when occurrences.read is explicitly revoked", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId: otherWorkspaceId, farmId: otherFarmId, userId,
      capability: "occurrences.read", allowed: false, changedBy: userId,
    });

    const response = await fetch(mediaUrl, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(response.status).toBe(403);
  });
});
