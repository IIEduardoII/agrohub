import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, statfs, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import Database from "better-sqlite3";
import type { Express, Request, Response } from "express";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_USER_CAPABILITIES } from "@shared/permissions";
import { agrohubFarms, agrohubMemberships, agrohubSessions, agrohubUserPermissions, agrohubUsers } from "../drizzle/schema";
import { getAgroToken, getAgroUserForRequest, hashAgroToken } from "./agrohub-auth";
import { getDb } from "./db";

const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;
const MAX_TILE_BYTES = 4 * 1024 * 1024;
const PACKAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FORMATS = ["png", "jpg", "jpeg", "webp"] as const;

const uploadDetailsSchema = z.object({
  source: z.string().trim().min(1).max(300),
  license: z.string().trim().min(1).max(120),
  licenseUrl: z.string().trim().url().max(1000).optional().or(z.literal("")),
  attribution: z.string().trim().min(1).max(500),
}).strict();

export type OfflineMapPackage = {
  id: string;
  name: string;
  source: string;
  license: string;
  licenseUrl: string | null;
  attribution: string;
  bounds: [number, number, number, number];
  minZoom: number;
  maxZoom: number;
  format: typeof FORMATS[number];
  sha256: string;
  bytes: number;
  importedAt: string;
};

type RouteActor = { id: string; role: string; farmId: string | null; workspaceId: string | null };
type AuthorizationResult = { actor: RouteActor; status: "ok" } | { status: "unauthorized" | "forbidden" | "unavailable" };
type AuthorizationFailure = Exclude<AuthorizationResult["status"], "ok">;

class RouteAuthorizationError extends Error {
  constructor(readonly status: AuthorizationFailure) {
    super("A autorização mudou antes da operação ser concluída.");
  }
}

function dataRoot() {
  return resolve(process.env.AGROHUB_MAPS_DIR || "./data/maps");
}

function workspaceRoot(workspaceId: string) {
  return resolve(dataRoot(), workspaceId.toLowerCase());
}

function isWithin(parent: string, child: string) {
  const path = relative(parent, child);
  return path === "" || (!isAbsolute(path) && !path.startsWith(`..${sep}`) && path !== "..");
}

async function ensureSafeDirectory(path: string, parent?: string) {
  await mkdir(path, { recursive: true, mode: 0o750 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Diretório de mapas inválido.");
  const canonical = await realpath(path);
  if (parent) {
    const canonicalParent = await realpath(parent);
    if (!isWithin(canonicalParent, canonical)) throw new Error("Diretório de mapas fora da raiz permitida.");
  }
  return canonical;
}

function parseMetadataValue(db: Database.Database, key: string) {
  const row = db.prepare("SELECT value FROM metadata WHERE name = ? LIMIT 1").get(key) as { value?: unknown } | undefined;
  return typeof row?.value === "string" ? row.value : "";
}

function parseBounds(value: string): [number, number, number, number] {
  const values = value.split(",").map(Number);
  if (values.length !== 4 || values.some(value => !Number.isFinite(value))) throw new Error("O pacote MBTiles precisa declarar bounds válidos.");
  const [west, south, east, north] = values;
  if (west! < -180 || west! > 180 || east! < -180 || east! > 180 || west! >= east! || south! < -85.051129 || north! > 85.051129 || south! >= north!) {
    throw new Error("Os limites do pacote estão fora da projeção Web Mercator ou são inválidos.");
  }
  return [west!, south!, east!, north!];
}

function readPackageDatabase(filePath: string, details: z.infer<typeof uploadDetailsSchema>, bytes: number, sha256: string): Omit<OfflineMapPackage, "id" | "importedAt"> {
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    db.pragma("query_only = ON");
    db.pragma("trusted_schema = OFF");
    const integrity = db.pragma("quick_check") as { quick_check: string }[];
    if (integrity.length !== 1 || integrity[0]?.quick_check !== "ok") throw new Error("O arquivo MBTiles não passou na verificação SQLite.");
    const table = db.prepare("SELECT type FROM sqlite_master WHERE name = 'metadata' AND type = 'table' LIMIT 1").get();
    if (!table) throw new Error("O arquivo não contém metadados MBTiles.");
    const tiles = db.prepare("SELECT type FROM sqlite_master WHERE name = 'tiles' AND type = 'table' LIMIT 1").get();
    if (!tiles) throw new Error("O arquivo não contém a tabela de tiles MBTiles.");
    const format = parseMetadataValue(db, "format").toLowerCase();
    if (!FORMATS.includes(format as typeof FORMATS[number])) throw new Error("Este pacote precisa conter tiles raster PNG, JPEG ou WebP; tiles vetoriais PBF ainda não são compatíveis.");
    const name = parseMetadataValue(db, "name").trim().slice(0, 120);
    if (!name) throw new Error("O pacote MBTiles precisa declarar um nome.");
    const bounds = parseBounds(parseMetadataValue(db, "bounds"));
    const minZoom = Number(parseMetadataValue(db, "minzoom"));
    const maxZoom = Number(parseMetadataValue(db, "maxzoom"));
    if (!Number.isInteger(minZoom) || !Number.isInteger(maxZoom) || minZoom < 0 || maxZoom > 22 || minZoom > maxZoom) {
      throw new Error("Os níveis de zoom declarados pelo pacote são inválidos (0–22).");
    }
    const invalidTile = db.prepare(`SELECT 1 AS invalid FROM tiles
      WHERE zoom_level < ? OR zoom_level > ? OR tile_column < 0 OR tile_row < 0
        OR tile_column >= (1 << zoom_level) OR tile_row >= (1 << zoom_level)
      LIMIT 1`).get(minZoom, maxZoom);
    if (invalidTile) throw new Error("O pacote contém coordenadas de tile fora do nível de zoom declarado.");
    const tile = db.prepare("SELECT tile_data FROM tiles LIMIT 1").get() as { tile_data?: Buffer } | undefined;
    if (!tile?.tile_data || !Buffer.isBuffer(tile.tile_data) || tile.tile_data.length === 0 || tile.tile_data.length > MAX_TILE_BYTES) {
      throw new Error("O pacote não contém um tile raster válido ou excede 4 MiB por tile.");
    }
    const data = tile.tile_data;
    const validImage = format === "png"
      ? data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : format === "webp"
        ? data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP"
        : data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    if (!validImage) throw new Error("Os bytes do tile não correspondem ao formato raster declarado.");
    const attribution = details.attribution.trim();
    const mbtilesAttribution = parseMetadataValue(db, "attribution").trim();
    if (mbtilesAttribution && mbtilesAttribution !== attribution) throw new Error("A atribuição informada deve coincidir com a atribuição gravada nos metadados MBTiles.");
    return {
      name, source: details.source, license: details.license, licenseUrl: details.licenseUrl || null,
      attribution, bounds, minZoom, maxZoom, format: format as typeof FORMATS[number], sha256, bytes,
    };
  } catch (error) {
    if (error instanceof Error && /^(O |Este |Os |A |Atribuição)/.test(error.message)) throw error;
    throw new Error("O arquivo não é um pacote MBTiles raster válido.");
  } finally {
    db.close();
  }
}

async function hashFile(path: string) {
  const { createReadStream } = await import("node:fs");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function importPackage(workspaceId: string, request: Request, details: z.infer<typeof uploadDetailsSchema>) {
  const root = dataRoot();
  await ensureSafeDirectory(root);
  const ownerDirectory = await ensureSafeDirectory(workspaceRoot(workspaceId), root);
  const length = Number(request.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_PACKAGE_BYTES) {
    throw new Error("O arquivo precisa ter entre 1 byte e 512 MiB.");
  }
  const filesystem = await statfs(ownerDirectory, { bigint: true });
  if (BigInt(length) > filesystem.bavail * filesystem.bsize) throw new Error("Espaço insuficiente no volume local para receber este pacote.");
  const stagingDirectory = await mkdtemp(resolve(ownerDirectory, ".staging-"));
  const tempFile = resolve(stagingDirectory, "tiles.mbtiles");
  let bytes = 0;
  try {
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_PACKAGE_BYTES || bytes > length) callback(new Error("O upload excedeu o tamanho declarado ou o limite de 512 MiB."));
        else callback(null, chunk);
      },
    });
    await pipeline(request, meter, createWriteStream(tempFile, { flags: "wx", mode: 0o600 }));
    if (bytes !== length) throw new Error("O upload foi interrompido antes de ser concluído.");
    const sha256 = await hashFile(tempFile);
    const validated = readPackageDatabase(tempFile, details, bytes, sha256);
    const id = randomUUID();
    const importedAt = new Date().toISOString();
    const manifest: OfflineMapPackage = { id, importedAt, ...validated };
    await writeFile(resolve(stagingDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o640 });
    const target = resolve(ownerDirectory, id);
    await requireCurrentAuthorization(request, true);
    await rename(stagingDirectory, target);
    return manifest;
  } catch (error) {
    await rm(stagingDirectory, { recursive: true, force: true });
    throw error;
  }
}

function normalizeManifest(value: unknown, directoryId: string): OfflineMapPackage | null {
  const schema = z.object({
    id: z.string().regex(PACKAGE_ID), name: z.string().min(1).max(120), source: z.string().min(1).max(300),
    license: z.string().min(1).max(120), licenseUrl: z.string().url().nullable(), attribution: z.string().min(1).max(500),
    bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]), minZoom: z.number().int().min(0).max(22),
    maxZoom: z.number().int().min(0).max(22), format: z.enum(FORMATS), sha256: z.string().regex(/^[0-9a-f]{64}$/),
    bytes: z.number().int().positive().max(MAX_PACKAGE_BYTES), importedAt: z.string().datetime(),
  }).strict();
  const parsed = schema.safeParse(value);
  if (!parsed.success || parsed.data.id !== directoryId || parsed.data.minZoom > parsed.data.maxZoom) return null;
  return parsed.data;
}

async function listPackages(workspaceId: string): Promise<OfflineMapPackage[]> {
  const root = dataRoot();
  try {
    const safeRoot = await realpath(root);
    const directory = workspaceRoot(workspaceId);
    const directoryInfo = await lstat(directory);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) return [];
    const safeDirectory = await realpath(directory);
    if (!isWithin(safeRoot, safeDirectory)) return [];
    const entries = await readdir(safeDirectory, { withFileTypes: true });
    const packages: OfflineMapPackage[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !PACKAGE_ID.test(entry.name)) continue;
      try {
        const packageDirectory = resolve(safeDirectory, entry.name);
        const manifestPath = resolve(packageDirectory, "manifest.json");
        const manifestInfo = await lstat(manifestPath);
        if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) continue;
        const manifest = normalizeManifest(JSON.parse(await readFile(manifestPath, "utf8")), entry.name);
        if (manifest) packages.push(manifest);
      } catch { /* Ignore incomplete or locally corrupted packages. */ }
    }
    return packages.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
  } catch { return []; }
}

async function packageStorage(workspaceId: string) {
  const root = await ensureSafeDirectory(dataRoot());
  const filesystem = await statfs(root, { bigint: true });
  const packages = await listPackages(workspaceId);
  const asSafeNumber = (value: bigint) => Number(value > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : value);
  return {
    availableBytes: asSafeNumber(filesystem.bavail * filesystem.bsize),
    usedBytes: asSafeNumber(packages.reduce((total, item) => total + BigInt(item.bytes), 0n)),
    maxPackageBytes: MAX_PACKAGE_BYTES,
  };
}

async function removePackage(workspaceId: string, packageId: string, request: Request) {
  if (!PACKAGE_ID.test(packageId)) return false;
  const root = dataRoot();
  const safeRoot = await realpath(root);
  const workspaceDirectory = workspaceRoot(workspaceId);
  const workspaceInfo = await lstat(workspaceDirectory);
  if (!workspaceInfo.isDirectory() || workspaceInfo.isSymbolicLink()) return false;
  const safeWorkspace = await realpath(workspaceDirectory);
  if (!isWithin(safeRoot, safeWorkspace)) return false;
  const packageDirectory = resolve(safeWorkspace, packageId);
  const packageInfo = await lstat(packageDirectory);
  if (!packageInfo.isDirectory() || packageInfo.isSymbolicLink() || !isWithin(safeWorkspace, await realpath(packageDirectory))) return false;
  const entries = await readdir(packageDirectory, { withFileTypes: true });
  if (entries.length !== 2 || !entries.some(entry => entry.name === "manifest.json" && entry.isFile()) || !entries.some(entry => entry.name === "tiles.mbtiles" && entry.isFile())) return false;
  for (const name of ["manifest.json", "tiles.mbtiles"]) {
    const fileInfo = await lstat(resolve(packageDirectory, name));
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) return false;
  }
  await requireCurrentAuthorization(request, true);
  await rm(packageDirectory, { recursive: true, force: false });
  return true;
}

async function requireCurrentAuthorization(request: Request, manage: boolean) {
  const authorization = await authorize(request, manage);
  if (authorization.status !== "ok") throw new RouteAuthorizationError(authorization.status);
}

async function authorize(request: Request, manage: boolean): Promise<AuthorizationResult> {
  const token = getAgroToken(request);
  if (!token) return { status: "unauthorized" };
  const actor = await getAgroUserForRequest(request);
  if (!actor) return { status: "unauthorized" };
  if (!actor.workspaceId || !actor.farmId) return { status: "forbidden" };
  const db = await getDb();
  if (!db) return { status: "unavailable" };
  const tokenHash = hashAgroToken(token);
  return db.transaction(tx => {
    const [session] = tx.select({ tokenHash: agrohubSessions.tokenHash }).from(agrohubSessions)
      .where(and(eq(agrohubSessions.tokenHash, tokenHash), eq(agrohubSessions.userId, actor.id), gt(agrohubSessions.expiresAt, new Date())))
      .limit(1).all();
    if (!session) return { status: "unauthorized" as const };
    const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
      .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
      .where(and(eq(agrohubMemberships.userId, actor.id), eq(agrohubMemberships.workspaceId, actor.workspaceId!), eq(agrohubUsers.active, true)))
      .limit(1).all();
    const [farm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms)
      .where(and(eq(agrohubFarms.id, actor.farmId!), eq(agrohubFarms.workspaceId, actor.workspaceId!), isNull(agrohubFarms.archivedAt)))
      .limit(1).all();
    if (!membership || membership.role !== actor.role || !farm) return { status: "forbidden" as const };
    if (membership.role === "owner") return { actor, status: "ok" as const };
    const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
      .from(agrohubUserPermissions).where(and(
        eq(agrohubUserPermissions.workspaceId, actor.workspaceId!), eq(agrohubUserPermissions.farmId, actor.farmId!),
        eq(agrohubUserPermissions.userId, actor.id),
      )).all();
    const can = (capability: "farms.read" | "team.manage") => overrides.find(item => item.capability === capability)?.allowed
      ?? (membership.role === "admin" || DEFAULT_USER_CAPABILITIES.includes(capability));
    return can("farms.read") && (!manage || can("team.manage"))
      ? { actor, status: "ok" as const }
      : { status: "forbidden" as const };
  });
}

function sendAuthorizationError(response: Response, status: AuthorizationResult["status"]) {
  if (status === "unauthorized") response.sendStatus(401);
  else if (status === "unavailable") response.sendStatus(503);
  else response.sendStatus(403);
}

function safeAttribution(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function registerOfflineMapRoutes(app: Express) {
  app.get("/api/offline-maps", async (request, response) => {
    try {
      const authorization = await authorize(request, false);
      if (authorization.status !== "ok") return sendAuthorizationError(response, authorization.status);
      const packages = await listPackages(authorization.actor.workspaceId!);
      const currentAuthorization = await authorize(request, false);
      if (currentAuthorization.status !== "ok") return sendAuthorizationError(response, currentAuthorization.status);
      response.set("Cache-Control", "private, no-store");
      return response.json(packages);
    } catch { return response.sendStatus(500); }
  });

  app.get("/api/offline-maps/storage", async (request, response) => {
    try {
      const authorization = await authorize(request, true);
      if (authorization.status !== "ok") return sendAuthorizationError(response, authorization.status);
      const storage = await packageStorage(authorization.actor.workspaceId!);
      const currentAuthorization = await authorize(request, true);
      if (currentAuthorization.status !== "ok") return sendAuthorizationError(response, currentAuthorization.status);
      response.set("Cache-Control", "private, no-store");
      return response.json(storage);
    } catch { return response.sendStatus(503); }
  });

  app.post("/api/offline-maps", async (request, response) => {
    try {
      const authorization = await authorize(request, true);
      if (authorization.status !== "ok") return sendAuthorizationError(response, authorization.status);
      if (request.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/vnd.sqlite3") return response.sendStatus(415);
      const header = request.get("x-agrohub-map-details") || "";
      if (header.length > 8000) return response.status(400).json({ message: "Os dados do pacote excedem o limite." });
      let detailsValue: unknown;
      try { detailsValue = JSON.parse(Buffer.from(header, "base64url").toString("utf8")); }
      catch { return response.status(400).json({ message: "Informe origem, licença e atribuição válidas para o pacote." }); }
      const details = uploadDetailsSchema.safeParse(detailsValue);
      if (!details.success) return response.status(400).json({ message: "Informe origem, licença e atribuição válidas para o pacote." });
      const pack = await importPackage(authorization.actor.workspaceId!, request, details.data);
      return response.status(201).json(pack);
    } catch (error) {
      if (error instanceof RouteAuthorizationError) return sendAuthorizationError(response, error.status);
      const message = error instanceof Error ? error.message : "Não foi possível validar o pacote offline.";
      const status = /espaço insuficiente/i.test(message) ? 507 : /512 MiB|excedeu o tamanho/.test(message) ? 413 : 400;
      return response.status(status).json({ message });
    }
  });

  app.delete("/api/offline-maps/:packageId", async (request, response) => {
    try {
      const authorization = await authorize(request, true);
      if (authorization.status !== "ok") return sendAuthorizationError(response, authorization.status);
      const removed = await removePackage(authorization.actor.workspaceId!, request.params.packageId!, request);
      return removed ? response.sendStatus(204) : response.sendStatus(404);
    } catch (error) {
      if (error instanceof RouteAuthorizationError) return sendAuthorizationError(response, error.status);
      return response.sendStatus(404);
    }
  });

  app.get("/api/offline-maps/:packageId/:z/:x/:y", async (request, response) => {
    let database: Database.Database | undefined;
    try {
      const authorization = await authorize(request, false);
      if (authorization.status !== "ok") return sendAuthorizationError(response, authorization.status);
      const { packageId } = request.params;
      const coordinates = [request.params.z, request.params.x, request.params.y].map((value, index) =>
        new RegExp(index === 0 ? "^\\d{1,2}$" : "^\\d{1,7}$").test(value) ? Number(value) : NaN,
      );
      if (!PACKAGE_ID.test(packageId!) || coordinates.some(value => !Number.isSafeInteger(value))) return response.sendStatus(404);
      const [zLevel, x, y] = coordinates as [number, number, number];
      const pack = (await listPackages(authorization.actor.workspaceId!)).find(item => item.id === packageId);
      if (!pack || zLevel! < pack.minZoom || zLevel! > pack.maxZoom || zLevel! > 22 || x! >= 2 ** zLevel! || y! >= 2 ** zLevel!) return response.sendStatus(404);
      const workspaceDirectory = await realpath(workspaceRoot(authorization.actor.workspaceId!));
      const packageDirectory = resolve(workspaceDirectory, packageId!);
      const packageInfo = await lstat(packageDirectory);
      if (!packageInfo.isDirectory() || packageInfo.isSymbolicLink() || !isWithin(workspaceDirectory, await realpath(packageDirectory))) return response.sendStatus(404);
      const tilePath = resolve(packageDirectory, "tiles.mbtiles");
      const tileInfo = await lstat(tilePath);
      if (!tileInfo.isFile() || tileInfo.isSymbolicLink()) return response.sendStatus(404);
      database = new Database(tilePath, { readonly: true, fileMustExist: true });
      database.pragma("query_only = ON");
      database.pragma("trusted_schema = OFF");
      const tmsY = (2 ** zLevel!) - 1 - y!;
      const row = database.prepare("SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 1")
        .get(zLevel!, x!, tmsY) as { tile_data?: Buffer } | undefined;
      database.close(); database = undefined;
      if (!row?.tile_data || !Buffer.isBuffer(row.tile_data) || row.tile_data.length === 0 || row.tile_data.length > MAX_TILE_BYTES) return response.sendStatus(404);
      const currentAuthorization = await authorize(request, false);
      if (currentAuthorization.status !== "ok") return sendAuthorizationError(response, currentAuthorization.status);
      const contentType = pack.format === "jpg" || pack.format === "jpeg" ? "image/jpeg" : `image/${pack.format}`;
      response.set({ "Content-Type": contentType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
      return response.send(row.tile_data);
    } catch {
      database?.close();
      return response.sendStatus(404);
    }
  });
}

export function offlineMapTileAttribution(packageInfo: OfflineMapPackage) {
  return safeAttribution(packageInfo.attribution);
}
