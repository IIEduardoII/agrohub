import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const sqliteAvailable = (() => { try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; } catch { return false; } })();

(sqliteAvailable ? describe : describe.skip)("local offline map packages", () => {
  const originalDbPath = process.env.AGROHUB_DB_PATH;
  const originalMapsDir = process.env.AGROHUB_MAPS_DIR;
  const testDir = mkdtempSync(join(tmpdir(), "agrohub-offline-maps-"));
  const mapsDir = join(testDir, "maps");
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const farmId = randomUUID();
  const otherFarmId = randomUUID();
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const sessionToken = randomUUID();
  const otherSessionToken = randomUUID();
  const mbtilesPath = join(testDir, "fixture.mbtiles");
  const mbtilesBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/hHkAAAAASUVORK5CYII=", "base64");
  const details = { source: "Fixture de teste CC0", license: "CC0 1.0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/", attribution: "Fixture cartográfica de teste" };
  let server: ReturnType<typeof express.application.listen> | undefined;
  let baseUrl = "";
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let packageId = "";

  function createMbtiles(path: string, metadata: Record<string, string> = {}) {
    const Database = require("better-sqlite3") as new (path: string) => {
      exec(sql: string): void;
      prepare(sql: string): { run(...values: unknown[]): unknown };
      close(): void;
    };
    const sqlite = new Database(path);
    sqlite.exec("CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)");
    const insert = sqlite.prepare("INSERT INTO metadata (name, value) VALUES (?, ?)");
    for (const [key, value] of Object.entries({ name: "Fixture rural", format: "png", bounds: "-55,-20,-54,-19", minzoom: "1", maxzoom: "1", ...metadata })) insert.run(key, value);
    const zoom = Number(metadata.minzoom ?? 1);
    const edge = zoom === 22 ? 2 ** zoom - 1 : 0;
    sqlite.prepare("INSERT INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, 0, ?)").run(zoom, edge, mbtilesBytes);
    sqlite.close();
  }

  async function upload(bytes = readFileSync(mbtilesPath), uploadDetails = details) {
    return fetch(`${baseUrl}/api/offline-maps`, {
      method: "POST",
      headers: {
        cookie: `agrohub_session=${sessionToken}`,
        "content-type": "application/vnd.sqlite3",
        "x-agrohub-map-details": Buffer.from(JSON.stringify(uploadDetails)).toString("base64url"),
      },
      body: bytes,
    });
  }

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(testDir, "auth.sqlite");
    process.env.AGROHUB_MAPS_DIR = mapsDir;
    vi.resetModules();
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    db = await (await import("./db")).getDb();
    await db.insert(schema.agrohubUsers).values([
      { id: userId, name: "Owner sintético", email: "maps-owner@example.test", passwordHash: "test-only", role: "owner", active: true },
      { id: otherUserId, name: "Admin sintético", email: "maps-admin@example.test", passwordHash: "test-only", role: "admin", active: true },
    ]);
    await db.insert(schema.agrohubWorkspaces).values([
      { id: workspaceId, name: "Workspace de mapas", createdBy: userId },
      { id: otherWorkspaceId, name: "Workspace isolado", createdBy: otherUserId },
    ]);
    await db.insert(schema.agrohubFarms).values([
      { id: farmId, name: "Fazenda de mapas", workspaceId, createdBy: userId },
      { id: otherFarmId, name: "Fazenda isolada", workspaceId: otherWorkspaceId, createdBy: otherUserId },
    ]);
    await db.update(schema.agrohubUsers).set({ workspaceId, farmId }).where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, userId));
    await db.update(schema.agrohubUsers).set({ workspaceId: otherWorkspaceId, farmId: otherFarmId }).where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, otherUserId));
    await db.insert(schema.agrohubMemberships).values([
      { userId, workspaceId, role: "owner", defaultFarmId: farmId, joinedBy: userId },
      { userId: otherUserId, workspaceId: otherWorkspaceId, role: "admin", defaultFarmId: otherFarmId, joinedBy: otherUserId },
    ]).onConflictDoNothing();
    await db.insert(schema.agrohubSessions).values([
      { tokenHash: auth.hashAgroToken(sessionToken), userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000) },
      { tokenHash: auth.hashAgroToken(otherSessionToken), userId: otherUserId, workspaceId: otherWorkspaceId, farmId: otherFarmId, expiresAt: new Date(Date.now() + 60_000) },
    ]);
    createMbtiles(mbtilesPath);
    const app = express();
    (await import("./offline-map-packages")).registerOfflineMapRoutes(app);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Offline map test server did not bind a TCP port.");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    (await import("./db")).closeDb();
    if (originalDbPath === undefined) delete process.env.AGROHUB_DB_PATH; else process.env.AGROHUB_DB_PATH = originalDbPath;
    if (originalMapsDir === undefined) delete process.env.AGROHUB_MAPS_DIR; else process.env.AGROHUB_MAPS_DIR = originalMapsDir;
    rmSync(testDir, { recursive: true, force: true });
  });

  it("imports only a validated raster MBTiles file and records license, bounds, zoom and hash", async () => {
    const response = await upload();
    expect(response.status).toBe(201);
    const pack = await response.json() as { id: string; format: string; sha256: string; bounds: number[]; minZoom: number; maxZoom: number; license: string };
    packageId = pack.id;
    expect(pack).toMatchObject({ format: "png", bounds: [-55, -20, -54, -19], minZoom: 1, maxZoom: 1, license: "CC0 1.0" });
    expect(pack.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(existsSync(join(mapsDir, workspaceId, packageId, "tiles.mbtiles"))).toBe(true);
  });

  it("lists only the authenticated workspace package and serves XYZ tiles from the MBTiles TMS row", async () => {
    const listResponse = await fetch(`${baseUrl}/api/offline-maps`, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(listResponse.status).toBe(200);
    expect(listResponse.headers.get("cache-control")).toBe("private, no-store");
    expect(await listResponse.json()).toEqual([expect.objectContaining({ id: packageId, name: "Fixture rural", attribution: details.attribution })]);
    const tile = await fetch(`${baseUrl}/api/offline-maps/${packageId}/1/0/1`, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(tile.status).toBe(200);
    expect(tile.headers.get("content-type")).toBe("image/png");
    expect(tile.headers.get("x-content-type-options")).toBe("nosniff");
    expect(tile.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await tile.arrayBuffer())).toEqual(mbtilesBytes);
  });

  it("does not return tile bytes when the session is revoked after authorization preflight", async () => {
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    const drizzle = await import("drizzle-orm");
    const revokedDuringReadToken = randomUUID();
    const revokedDuringReadHash = auth.hashAgroToken(revokedDuringReadToken);
    await db.insert(schema.agrohubSessions).values({
      tokenHash: revokedDuringReadHash, userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000),
    });

    const transaction = Reflect.get(db, "transaction") as (...args: unknown[]) => unknown;
    Reflect.set(db, "transaction", (...args: unknown[]) => {
      const result = Reflect.apply(transaction, db, args);
      db.delete(schema.agrohubSessions).where(drizzle.eq(schema.agrohubSessions.tokenHash, revokedDuringReadHash)).run();
      return result;
    });
    try {
      const response = await fetch(`${baseUrl}/api/offline-maps/${packageId}/1/0/1`, {
        headers: { cookie: `agrohub_session=${revokedDuringReadToken}` },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")).not.toBe("image/png");
      expect(Buffer.from(await response.arrayBuffer())).not.toEqual(mbtilesBytes);
    } finally {
      Reflect.set(db, "transaction", transaction);
    }
  });

  it.each(["/api/offline-maps", "/api/offline-maps/storage"])("does not return map metadata if access is revoked during the read of %s", async path => {
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    const drizzle = await import("drizzle-orm");
    const revokedDuringReadToken = randomUUID();
    const revokedDuringReadHash = auth.hashAgroToken(revokedDuringReadToken);
    await db.insert(schema.agrohubSessions).values({
      tokenHash: revokedDuringReadHash, userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000),
    });

    const transaction = Reflect.get(db, "transaction") as (...args: unknown[]) => unknown;
    Reflect.set(db, "transaction", (...args: unknown[]) => {
      const result = Reflect.apply(transaction, db, args);
      db.delete(schema.agrohubSessions).where(drizzle.eq(schema.agrohubSessions.tokenHash, revokedDuringReadHash)).run();
      return result;
    });
    try {
      const response = await fetch(`${baseUrl}${path}`, { headers: { cookie: `agrohub_session=${revokedDuringReadToken}` } });
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(packageId);
    } finally {
      Reflect.set(db, "transaction", transaction);
    }
  });

  it("reports approximate workspace package usage and available filesystem space to managers", async () => {
    const response = await fetch(`${baseUrl}/api/offline-maps/storage`, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const storage = await response.json() as { availableBytes: number; usedBytes: number; maxPackageBytes: number };
    expect(storage).toMatchObject({
      availableBytes: expect.any(Number),
      usedBytes: readFileSync(mbtilesPath).length,
      maxPackageBytes: 512 * 1024 * 1024,
    });
    expect(storage.availableBytes).toBeGreaterThan(0);
  });

  it("does not expose a package across workspaces or to an anonymous request", async () => {
    const anonymous = await fetch(`${baseUrl}/api/offline-maps`);
    expect(anonymous.status).toBe(401);
    const list = await fetch(`${baseUrl}/api/offline-maps`, { headers: { cookie: `agrohub_session=${otherSessionToken}` } });
    expect(await list.json()).toEqual([]);
    const tile = await fetch(`${baseUrl}/api/offline-maps/${packageId}/1/0/1`, { headers: { cookie: `agrohub_session=${otherSessionToken}` } });
    expect(tile.status).toBe(404);
  });

  it("requires an active workspace manager before accepting an upload", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId: otherWorkspaceId, farmId: otherFarmId, userId: otherUserId,
      capability: "team.manage", allowed: false, changedBy: otherUserId,
    });
    const denied = await fetch(`${baseUrl}/api/offline-maps`, {
      method: "POST", headers: { cookie: `agrohub_session=${otherSessionToken}`, "content-type": "application/vnd.sqlite3", "x-agrohub-map-details": Buffer.from(JSON.stringify(details)).toString("base64url") },
      body: readFileSync(mbtilesPath),
    });
    expect(denied.status).toBe(403);
    const storage = await fetch(`${baseUrl}/api/offline-maps/storage`, { headers: { cookie: `agrohub_session=${otherSessionToken}` } });
    expect(storage.status).toBe(403);
  });

  it("rechecks that the session is still active inside the authorization transaction", async () => {
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    const drizzle = await import("drizzle-orm");
    const revokedDuringPreflightToken = randomUUID();
    const revokedDuringPreflightHash = auth.hashAgroToken(revokedDuringPreflightToken);
    await db.insert(schema.agrohubSessions).values({
      tokenHash: revokedDuringPreflightHash, userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000),
    });

    const transaction = Reflect.get(db, "transaction") as (...args: unknown[]) => unknown;
    Reflect.set(db, "transaction", (...args: unknown[]) => {
      db.delete(schema.agrohubSessions).where(drizzle.eq(schema.agrohubSessions.tokenHash, revokedDuringPreflightHash)).run();
      return Reflect.apply(transaction, db, args);
    });
    try {
      const response = await fetch(`${baseUrl}/api/offline-maps`, { headers: { cookie: `agrohub_session=${revokedDuringPreflightToken}` } });
      expect(response.status).toBe(401);
    } finally {
      Reflect.set(db, "transaction", transaction);
    }
  });

  it("does not publish an uploaded package if the session is revoked after preflight", async () => {
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    const drizzle = await import("drizzle-orm");
    const revokedAfterPreflightToken = randomUUID();
    const revokedAfterPreflightHash = auth.hashAgroToken(revokedAfterPreflightToken);
    await db.insert(schema.agrohubSessions).values({
      tokenHash: revokedAfterPreflightHash, userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000),
    });

    const transaction = Reflect.get(db, "transaction") as (...args: unknown[]) => unknown;
    Reflect.set(db, "transaction", (...args: unknown[]) => {
      const result = Reflect.apply(transaction, db, args);
      db.delete(schema.agrohubSessions).where(drizzle.eq(schema.agrohubSessions.tokenHash, revokedAfterPreflightHash)).run();
      return result;
    });
    try {
      const response = await fetch(`${baseUrl}/api/offline-maps`, {
        method: "POST",
        headers: {
          cookie: `agrohub_session=${revokedAfterPreflightToken}`,
          "content-type": "application/vnd.sqlite3",
          "x-agrohub-map-details": Buffer.from(JSON.stringify(details)).toString("base64url"),
        },
        body: readFileSync(mbtilesPath),
      });
      expect(response.status).toBe(401);
      expect(readdirSync(join(mapsDir, workspaceId)).filter(name => name.startsWith(".staging-")).sort()).toEqual([]);
      expect(readdirSync(join(mapsDir, workspaceId)).filter(name => /^[0-9a-f-]{36}$/i.test(name)).sort()).toEqual([packageId]);
    } finally {
      Reflect.set(db, "transaction", transaction);
    }
  });

  it("does not delete a package if the manager session is revoked after preflight", async () => {
    const schema = await import("../drizzle/schema");
    const auth = await import("./agrohub-auth");
    const drizzle = await import("drizzle-orm");
    const revokedAfterPreflightToken = randomUUID();
    const revokedAfterPreflightHash = auth.hashAgroToken(revokedAfterPreflightToken);
    await db.insert(schema.agrohubSessions).values({
      tokenHash: revokedAfterPreflightHash, userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000),
    });

    const transaction = Reflect.get(db, "transaction") as (...args: unknown[]) => unknown;
    Reflect.set(db, "transaction", (...args: unknown[]) => {
      const result = Reflect.apply(transaction, db, args);
      db.delete(schema.agrohubSessions).where(drizzle.eq(schema.agrohubSessions.tokenHash, revokedAfterPreflightHash)).run();
      return result;
    });
    try {
      const response = await fetch(`${baseUrl}/api/offline-maps/${packageId}`, {
        method: "DELETE", headers: { cookie: `agrohub_session=${revokedAfterPreflightToken}` },
      });
      expect(response.status).toBe(401);
      expect(existsSync(join(mapsDir, workspaceId, packageId))).toBe(true);
    } finally {
      Reflect.set(db, "transaction", transaction);
    }
  });

  it("rejects missing license metadata, non-MBTiles files, and external tile types without leaving staging files", async () => {
    expect((await upload(readFileSync(mbtilesPath), { source: "Fonte", license: "", attribution: "Atribuição" })).status).toBe(400);
    expect((await upload(Buffer.from("not a database"))).status).toBe(400);
    const vectorPath = join(testDir, "vector.mbtiles");
    createMbtiles(vectorPath, { format: "pbf" });
    expect((await upload(readFileSync(vectorPath))).status).toBe(400);
    expect(readdirSync(join(mapsDir, workspaceId)).filter(name => name.startsWith(".staging-")).sort()).toEqual([]);
  });

  it("rejects mismatched attribution and Web Mercator bounds", async () => {
    const withWrongAttribution = join(testDir, "attribution.mbtiles");
    createMbtiles(withWrongAttribution, { attribution: "Attribution different" });
    expect((await upload(readFileSync(withWrongAttribution))).status).toBe(400);
    const withBadBounds = join(testDir, "bounds.mbtiles");
    createMbtiles(withBadBounds, { bounds: "-55,-89,-54,-19" });
    expect((await upload(readFileSync(withBadBounds))).status).toBe(400);
    const withInvertedBounds = join(testDir, "inverted-bounds.mbtiles");
    createMbtiles(withInvertedBounds, { bounds: "-55,-20,-56,-19" });
    expect((await upload(readFileSync(withInvertedBounds))).status).toBe(400);
  });

  it("serves 7-digit XYZ coordinates at zoom 22 and permits only scoped package deletion", async () => {
    const highZoomPath = join(testDir, "high-zoom.mbtiles");
    createMbtiles(highZoomPath, { minzoom: "22", maxzoom: "22" });
    const uploadResponse = await upload(readFileSync(highZoomPath));
    expect(uploadResponse.status).toBe(201);
    const highZoomPackage = await uploadResponse.json() as { id: string };
    const edgeTile = await fetch(`${baseUrl}/api/offline-maps/${highZoomPackage.id}/22/4194303/4194303`, { headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(edgeTile.status).toBe(200);

    const crossWorkspaceDelete = await fetch(`${baseUrl}/api/offline-maps/${packageId}`, { method: "DELETE", headers: { cookie: `agrohub_session=${otherSessionToken}` } });
    expect(crossWorkspaceDelete.status).toBe(403);
    const anonymousDelete = await fetch(`${baseUrl}/api/offline-maps/${packageId}`, { method: "DELETE" });
    expect(anonymousDelete.status).toBe(401);
    const ownerDelete = await fetch(`${baseUrl}/api/offline-maps/${packageId}`, { method: "DELETE", headers: { cookie: `agrohub_session=${sessionToken}` } });
    expect(ownerDelete.status).toBe(204);
    expect(existsSync(join(mapsDir, workspaceId, packageId))).toBe(false);
  });
});
