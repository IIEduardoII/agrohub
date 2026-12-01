import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const sqliteAvailable = (() => { try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; } catch { return false; } })();

(sqliteAvailable ? describe : describe.skip)("private occurrence document route", () => {
  const previousDbPath = process.env.AGROHUB_DB_PATH;
  const previousUploadsDir = process.env.AGROHUB_UPLOADS_DIR;
  const testDir = join(tmpdir(), `agrohub-document-route-${randomUUID()}`);
  const workspaceId = randomUUID(); const farmId = randomUUID(); const fieldId = randomUUID();
  const userId = randomUUID(); const occurrenceId = randomUUID(); const sessionToken = randomUUID();
  const documentBytes = Buffer.from("%PDF-1.7\nprivate synthetic PDF\n");
  const documentId = createHash("sha256").update(`${occurrenceId}:${createHash("sha256").update(documentBytes).digest("hex")}:laudo sintético.pdf`).digest("hex");
  const sha256 = createHash("sha256").update(documentBytes).digest("hex");
  const objectKey = `occurrence-documents/${occurrenceId}/${documentId}.pdf`;
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let server: ReturnType<typeof express.application.listen> | undefined;
  let url = "";
  let tokenHash = (_token: string) => "";

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(testDir, "documents.sqlite");
    process.env.AGROHUB_UPLOADS_DIR = join(testDir, "uploads");
    await mkdir(testDir, { recursive: true });
    vi.resetModules();
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    tokenHash = auth.hashAgroToken;
    db = await (await import("./db")).getDb();
    await db.insert(schema.agrohubUsers).values({ id: userId, name: "Administradora sintética", email: "documents@example.test", passwordHash: "test-only", role: "admin", active: true });
    await db.insert(schema.agrohubWorkspaces).values({ id: workspaceId, name: "Espaço sintético", createdBy: userId });
    await db.insert(schema.agrohubFarms).values({ id: farmId, workspaceId, name: "Fazenda sintética", createdBy: userId });
    await db.update(schema.agrohubUsers).set({ workspaceId, farmId }).where(eq(schema.agrohubUsers.id, userId));
    await db.update(schema.agrohubMemberships).set({ role: "admin" }).where(and(
      eq(schema.agrohubMemberships.userId, userId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
    ));
    await db.insert(schema.agrohubFields).values({
      id: fieldId, workspaceId, farmId, name: "Talhão sintético", areaHectares: 1, crop: "Soja",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]],
    });
    await db.insert(schema.agrohubOccurrences).values({
      id: occurrenceId, workspaceId, farmId, fieldId, userId, severity: "low", phenology: "V1",
      symptoms: [], capturedAt: new Date(), syncStatus: "synced",
    });
    await db.insert(schema.agrohubSessions).values({
      tokenHash: tokenHash(sessionToken), userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000),
    });
    await db.insert(schema.agrohubOccurrenceDocuments).values({
      id: documentId, workspaceId, occurrenceId, objectKey, displayName: "laudo sintético.pdf",
      sizeBytes: documentBytes.length, sha256,
    });
    await mkdir(join(process.env.AGROHUB_UPLOADS_DIR!, "occurrence-documents", occurrenceId), { recursive: true });
    await writeFile(join(process.env.AGROHUB_UPLOADS_DIR!, objectKey), documentBytes);
    const app = express();
    (await import("./local-documents")).registerOccurrenceDocumentRoutes(app);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
    url = `http://127.0.0.1:${address.port}/api/documents/${documentId}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    if (db) await (await import("./db")).closeDb();
    await rm(testDir, { recursive: true, force: true });
    if (previousDbPath === undefined) delete process.env.AGROHUB_DB_PATH; else process.env.AGROHUB_DB_PATH = previousDbPath;
    if (previousUploadsDir === undefined) delete process.env.AGROHUB_UPLOADS_DIR; else process.env.AGROHUB_UPLOADS_DIR = previousUploadsDir;
  });

  it("returns a valid private PDF only to an authorized active session", async () => {
    const denied = await fetch(url);
    expect(denied.status).toBe(401);
    const response = await fetch(url, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toContain("attachment;");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(documentBytes);
  });

  it("does not serve an individually trashed PDF", async () => {
    const schema = await import("../drizzle/schema");
    await db.update(schema.agrohubOccurrenceDocuments).set({ deletedAt: new Date() }).where(eq(schema.agrohubOccurrenceDocuments.id, documentId));
    const response = await fetch(url, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("private synthetic PDF");
    await db.update(schema.agrohubOccurrenceDocuments).set({ deletedAt: null }).where(eq(schema.agrohubOccurrenceDocuments.id, documentId));
  });

  it("does not serve an occurrence after its read capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId, farmId, userId, capability: "occurrences.read", allowed: false, changedBy: userId,
    });
    const response = await fetch(url, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("private synthetic PDF");
  });

  it("rechecks the session immediately before returning the document bytes", async () => {
    const schema = await import("../drizzle/schema");
    await db.delete(schema.agrohubUserPermissions).where(and(eq(schema.agrohubUserPermissions.userId, userId), eq(schema.agrohubUserPermissions.capability, "occurrences.read")));
    const originalTransaction = db.transaction.bind(db);
    const rawDb = (db as unknown as { $client: { exec: (statement: string) => void } }).$client;
    let revoked = false;
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      const result = originalTransaction(callback as never, config as never);
      if (!revoked) { revoked = true; rawDb.exec(`DELETE FROM agrohub_sessions WHERE token_hash = '${tokenHash(sessionToken)}'`); }
      return result;
    }) as typeof db.transaction);
    try {
      const response = await fetch(url, { headers: { cookie: `agrohub_session=${sessionToken}` } });
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain("private synthetic PDF");
    } finally {
      transactionSpy.mockRestore();
    }
  });
});
