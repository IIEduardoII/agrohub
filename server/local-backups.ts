import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, createReadStream, createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile, type FileHandle } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import Database from "better-sqlite3";
import type { Express } from "express";
import { and, eq, isNotNull } from "drizzle-orm";
import { agrohubAudit, agrohubInstallationOwner, agrohubUsers } from "../drizzle/schema";
import { getAgroUserForRequest } from "./agrohub-auth";
import { isAgroWorkspaceScopeValid } from "./agrohub-authorization";
import { getDb } from "./db";

const execFileAsync = promisify(execFile);
const ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f-]{8,64}$/;
const LEGACY_ID_PATTERN = /^legacy-\d{8}T\d{6}Z$/;
const MAX_AUTO_BACKUPS = 7;
let automaticBackupRunning = false;
let restoreQueued = false;

class BackupAuthorizationError extends Error {
  constructor(readonly status: 401 | 403) {
    super("A autorização do backup não está mais ativa.");
  }
}

type PendingRestore = {
  id: string;
  databasePath: string;
  uploadsDir: string;
  stagedDatabasePath: string;
  stagedUploadsDir: string;
  restoreDatabase?: boolean;
  restoreMedia?: boolean;
};

export type LocalBackupRestoreGroups = { database: boolean; media: boolean };

export type LocalBackupKind = "manual" | "automatic";
export type LocalBackupManifest = {
  id: string;
  kind: LocalBackupKind;
  createdAt: string;
  databaseBytes: number;
  databaseSha256: string;
  mediaBytes: number;
  mediaSha256: string;
  legacy?: boolean;
};

type CreateLocalBackupOptions = {
  databasePath: string;
  uploadsDir: string;
  backupRoot: string;
  verifierPath: string;
  kind: LocalBackupKind;
  beforePublish?: () => Promise<void>;
};

function digest(filePath: string) {
  return new Promise<string>((resolveDigest, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("end", () => resolveDigest(hash.digest("hex")));
  });
}

function isManifest(value: unknown): value is LocalBackupManifest {
  if (!value || typeof value !== "object") return false;
  const manifest = value as Partial<LocalBackupManifest>;
  return typeof manifest.id === "string" && (ID_PATTERN.test(manifest.id) || LEGACY_ID_PATTERN.test(manifest.id))
    && (manifest.kind === "manual" || manifest.kind === "automatic")
    && typeof manifest.createdAt === "string" && Number.isFinite(Date.parse(manifest.createdAt))
    && Number.isSafeInteger(manifest.databaseBytes) && Number(manifest.databaseBytes) > 0
    && Number.isSafeInteger(manifest.mediaBytes) && Number(manifest.mediaBytes) > 0
    && typeof manifest.databaseSha256 === "string" && /^[a-f0-9]{64}$/.test(manifest.databaseSha256)
    && typeof manifest.mediaSha256 === "string" && /^[a-f0-9]{64}$/.test(manifest.mediaSha256);
}

function backupDirectory(root: string, kind: LocalBackupKind, id: string) {
  if (!ID_PATTERN.test(id)) throw new Error("Backup inválido.");
  const base = resolve(root, kind);
  const directory = resolve(base, id);
  if (!directory.startsWith(`${base}${sep}`)) throw new Error("Backup inválido.");
  return directory;
}

async function removeBackupCreatedByAttempt(backupRoot: string, manifest: LocalBackupManifest) {
  const root = await realpath(backupRoot).catch(() => null);
  if (!root || manifest.kind !== "manual" || !ID_PATTERN.test(manifest.id)) return;
  const kindRoot = resolve(root, manifest.kind);
  const directory = backupDirectory(root, manifest.kind, manifest.id);
  const [kindInfo, directoryInfo, canonicalKindRoot, canonicalDirectory] = await Promise.all([
    lstat(kindRoot).catch(() => null),
    lstat(directory).catch(() => null),
    realpath(kindRoot).catch(() => null),
    realpath(directory).catch(() => null),
  ]);
  if (!kindInfo?.isDirectory() || kindInfo.isSymbolicLink()
      || !directoryInfo?.isDirectory() || directoryInfo.isSymbolicLink()
      || canonicalKindRoot !== kindRoot || canonicalDirectory !== directory) return;
  const relativePath = relative(root, canonicalDirectory);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) return;

  let saved: unknown;
  try { saved = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")); }
  catch { return; }
  if (!isManifest(saved) || saved.id !== manifest.id || saved.kind !== manifest.kind
      || saved.createdAt !== manifest.createdAt || saved.databaseBytes !== manifest.databaseBytes
      || saved.databaseSha256 !== manifest.databaseSha256 || saved.mediaBytes !== manifest.mediaBytes
      || saved.mediaSha256 !== manifest.mediaSha256) return;

  await rm(directory, { recursive: true, force: true });
}

async function verifyArtifact(filePath: string, expectedBytes: number, expectedHash: string) {
  let file;
  try { file = await open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)); }
  catch { throw new Error("Falha de integridade do backup."); }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== expectedBytes) throw new Error("Falha de integridade do backup.");
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false, start: 0 })) hash.update(chunk);
    if (hash.digest("hex") !== expectedHash) throw new Error("Falha de integridade do backup.");
  } finally { await file.close(); }
}

async function verifyContainedArtifact(backupRoot: string, filePath: string, expectedBytes: number, expectedHash: string) {
  const root = await realpath(backupRoot).catch(() => null);
  const canonicalPath = await realpath(filePath).catch(() => null);
  const fileInfo = await lstat(filePath).catch(() => null);
  if (!root || !canonicalPath || !fileInfo?.isFile()) throw new Error("Falha de integridade do backup.");
  const relativePath = relative(root, canonicalPath);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error("Falha de integridade do backup.");
  }
  await verifyArtifact(canonicalPath, expectedBytes, expectedHash);
  return canonicalPath;
}

async function openVerifiedContainedArtifact(backupRoot: string, filePath: string, expectedBytes: number, expectedHash: string) {
  const root = await realpath(backupRoot).catch(() => null);
  const canonicalPath = await realpath(filePath).catch(() => null);
  const fileInfo = await lstat(filePath).catch(() => null);
  if (!root || !canonicalPath || !fileInfo?.isFile()) throw new Error("Falha de integridade do backup.");
  const relativePath = relative(root, canonicalPath);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error("Falha de integridade do backup.");
  }

  let file: FileHandle;
  try { file = await open(canonicalPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)); }
  catch { throw new Error("Falha de integridade do backup."); }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== expectedBytes) throw new Error("Falha de integridade do backup.");
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    if (hash.digest("hex") !== expectedHash) throw new Error("Falha de integridade do backup.");
    return { file, filePath: canonicalPath, size: info.size, sha256: expectedHash };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function copyVerifiedLocalBackupArtifact(
  artifact: Awaited<ReturnType<typeof openVerifiedContainedArtifact>>,
  destination: string,
) {
  const hash = createHash("sha256");
  let bytes = 0;
  let destinationCreated = false;
  const target = createWriteStream(destination, { flags: "wx", mode: 0o600 });
  target.once("open", () => { destinationCreated = true; });
  const verifyWhileCopying = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > artifact.size) return callback(new Error("Falha de integridade do backup."));
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      artifact.file.createReadStream({ autoClose: false, start: 0 }),
      verifyWhileCopying,
      target,
    );
    if (bytes !== artifact.size || hash.digest("hex") !== artifact.sha256) {
      throw new Error("Falha de integridade do backup.");
    }
  } catch (error) {
    if (destinationCreated) await rm(destination, { force: true }).catch(() => undefined);
    throw error;
  }
}

function verifySqliteFile(filePath: string) {
  const database = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    return database.pragma("integrity_check", { simple: true }) === "ok"
      && (database.pragma("foreign_key_check") as unknown[]).length === 0;
  } finally { database.close(); }
}

async function makeLegacyManifest(backupRoot: string, timestamp: string): Promise<LocalBackupManifest | null> {
  const id = `legacy-${timestamp}`;
  const databasePath = resolve(backupRoot, `agrohub-${timestamp}.sqlite`);
  const mediaPath = resolve(backupRoot, `agrohub-${timestamp}-media.tar.gz`);
  const root = resolve(backupRoot);
  if (!databasePath.startsWith(`${root}${sep}`) || !mediaPath.startsWith(`${root}${sep}`)) return null;
  try {
    const [databaseInfo, mediaInfo] = await Promise.all([stat(databasePath), stat(mediaPath)]);
    if (!databaseInfo.isFile() || !mediaInfo.isFile() || !verifySqliteFile(databasePath)) return null;
    await execFileAsync("tar", ["-tzf", mediaPath], { timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
    const [databaseSha256, mediaSha256] = await Promise.all([digest(databasePath), digest(mediaPath)]);
    const createdAt = `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}T${timestamp.slice(9, 11)}:${timestamp.slice(11, 13)}:${timestamp.slice(13, 15)}.000Z`;
    return { id, kind: "manual", createdAt, databaseBytes: databaseInfo.size, databaseSha256, mediaBytes: mediaInfo.size, mediaSha256, legacy: true };
  } catch { return null; }
}

export async function createLocalBackup(options: CreateLocalBackupOptions): Promise<LocalBackupManifest> {
  const createdAt = new Date();
  const id = `${createdAt.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}-${randomUUID()}`;
  await mkdir(options.backupRoot, { recursive: true, mode: 0o750 });
  const canonicalRoot = await realpath(options.backupRoot);
  const configuredKindRoot = resolve(canonicalRoot, options.kind);
  await mkdir(configuredKindRoot, { recursive: true, mode: 0o750 });
  const kindInfo = await lstat(configuredKindRoot);
  const canonicalKindRoot = await realpath(configuredKindRoot);
  const kindRelative = relative(canonicalRoot, canonicalKindRoot);
  if (!kindInfo.isDirectory() || kindInfo.isSymbolicLink() || !kindRelative || kindRelative === ".."
      || kindRelative.startsWith(`..${sep}`) || isAbsolute(kindRelative)) {
    throw new Error("Diretório de backup fora do caminho permitido.");
  }
  const kindRoot = canonicalKindRoot;
  const destination = resolve(kindRoot, id);
  if (!destination.startsWith(`${kindRoot}${sep}`)) throw new Error("Backup inválido.");
  const staging = resolve(kindRoot, `.${id}.tmp`);
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { mode: 0o700 });
  try {
    const databaseCopy = join(staging, "database.sqlite");
    const source = new Database(resolve(options.databasePath), { timeout: 5000 });
    try {
      source.pragma("busy_timeout = 5000");
      source.exec(`VACUUM INTO '${databaseCopy.replaceAll("'", "''")}'`);
    } finally {
      source.close();
    }
    if (!verifySqliteFile(databaseCopy)) throw new Error("A cópia SQLite não passou nas verificações de integridade.");

    const mediaArchive = join(staging, "media.tar.gz");
    await mkdir(options.uploadsDir, { recursive: true });
    await execFileAsync("tar", ["-czf", mediaArchive, "-C", resolve(options.uploadsDir), "."], { timeout: 120_000 });
    const [databaseInfo, mediaInfo, databaseSha256, mediaSha256] = await Promise.all([
      stat(databaseCopy), stat(mediaArchive), digest(databaseCopy), digest(mediaArchive),
    ]);
    const manifest: LocalBackupManifest = {
      id, kind: options.kind, createdAt: createdAt.toISOString(),
      databaseBytes: databaseInfo.size, databaseSha256, mediaBytes: mediaInfo.size, mediaSha256,
    };
    await writeFile(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await options.beforePublish?.();
    await rename(staging, destination);
    await verifyArtifact(join(destination, "database.sqlite"), manifest.databaseBytes, manifest.databaseSha256);
    await verifyArtifact(join(destination, "media.tar.gz"), manifest.mediaBytes, manifest.mediaSha256);
    if (options.kind === "automatic") await pruneAutomaticBackups(options.backupRoot, MAX_AUTO_BACKUPS);
    return manifest;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

async function isContainedRegularPath(rootPath: string, targetPath: string, kind: "file" | "directory") {
  const [root, target, info] = await Promise.all([
    realpath(rootPath).catch(() => null),
    realpath(targetPath).catch(() => null),
    lstat(targetPath).catch(() => null),
  ]);
  if (!root || !target || !info || info.isSymbolicLink()) return false;
  const targetRelative = relative(root, target);
  if (!targetRelative || targetRelative === ".." || targetRelative.startsWith(`..${sep}`) || isAbsolute(targetRelative)) return false;
  return kind === "file" ? info.isFile() : info.isDirectory();
}

async function isSafeRestoreDirectoryTree(rootPath: string, targetPath: string): Promise<boolean> {
  if (!await isContainedRegularPath(rootPath, targetPath, "directory")) return false;
  try {
    for (const entry of await readdir(targetPath, { withFileTypes: true })) {
      const path = join(targetPath, entry.name);
      const info = await lstat(path);
      if (info.isSymbolicLink()) return false;
      if (info.isDirectory()) {
        if (!await isSafeRestoreDirectoryTree(rootPath, path)) return false;
      } else if (!info.isFile()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function listLocalBackups(backupRoot: string): Promise<LocalBackupManifest[]> {
  const backups: LocalBackupManifest[] = [];
  for (const kind of ["manual", "automatic"] as const) {
    const root = resolve(backupRoot, kind);
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue;
      try {
        const manifest = JSON.parse(await readFile(join(root, entry.name, "manifest.json"), "utf8")) as unknown;
        if (isManifest(manifest) && manifest.id === entry.name && manifest.kind === kind) backups.push(manifest);
      } catch { /* Ignore incomplete/corrupt entries; artifact retrieval revalidates every file. */ }
    }
  }
  const legacyFiles = await readdir(backupRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of legacyFiles) {
    if (!entry.isFile()) continue;
    const match = /^agrohub-(\d{8}T\d{6}Z)\.sqlite$/.exec(entry.name);
    if (!match) continue;
    const legacy = await makeLegacyManifest(backupRoot, match[1]);
    if (legacy) backups.push(legacy);
  }
  return backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getLocalBackupArtifact(backupRoot: string, id: string, artifact: "database" | "media") {
  if (LEGACY_ID_PATTERN.test(id)) {
    const timestamp = id.slice("legacy-".length);
    const legacy = await makeLegacyManifest(backupRoot, timestamp);
    if (!legacy) throw new Error("Backup inválido ou inexistente.");
    const filePath = resolve(backupRoot, artifact === "database" ? `agrohub-${timestamp}.sqlite` : `agrohub-${timestamp}-media.tar.gz`);
    return verifyContainedArtifact(backupRoot, filePath,
      artifact === "database" ? legacy.databaseBytes : legacy.mediaBytes,
      artifact === "database" ? legacy.databaseSha256 : legacy.mediaSha256);
  }
  if (!ID_PATTERN.test(id)) throw new Error("Backup inválido.");
  for (const kind of ["manual", "automatic"] as const) {
    const directory = backupDirectory(backupRoot, kind, id);
    let manifest: unknown;
    try { manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")) as unknown; }
    catch { continue; }
    if (!isManifest(manifest) || manifest.id !== id || manifest.kind !== kind) continue;
    const isDatabase = artifact === "database";
    const filePath = join(directory, isDatabase ? "database.sqlite" : "media.tar.gz");
    return verifyContainedArtifact(backupRoot, filePath,
      isDatabase ? manifest.databaseBytes : manifest.mediaBytes,
      isDatabase ? manifest.databaseSha256 : manifest.mediaSha256);
  }
  throw new Error("Backup inválido ou inexistente.");
}

export async function openLocalBackupArtifact(backupRoot: string, id: string, artifact: "database" | "media") {
  if (LEGACY_ID_PATTERN.test(id)) {
    const timestamp = id.slice("legacy-".length);
    const legacy = await makeLegacyManifest(backupRoot, timestamp);
    if (!legacy) throw new Error("Backup inválido ou inexistente.");
    const filePath = resolve(backupRoot, artifact === "database" ? `agrohub-${timestamp}.sqlite` : `agrohub-${timestamp}-media.tar.gz`);
    return openVerifiedContainedArtifact(backupRoot, filePath,
      artifact === "database" ? legacy.databaseBytes : legacy.mediaBytes,
      artifact === "database" ? legacy.databaseSha256 : legacy.mediaSha256);
  }
  if (!ID_PATTERN.test(id)) throw new Error("Backup inválido.");
  for (const kind of ["manual", "automatic"] as const) {
    const directory = backupDirectory(backupRoot, kind, id);
    let manifest: unknown;
    try { manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")) as unknown; }
    catch { continue; }
    if (!isManifest(manifest) || manifest.id !== id || manifest.kind !== kind) continue;
    const isDatabase = artifact === "database";
    const filePath = join(directory, isDatabase ? "database.sqlite" : "media.tar.gz");
    return openVerifiedContainedArtifact(backupRoot, filePath,
      isDatabase ? manifest.databaseBytes : manifest.mediaBytes,
      isDatabase ? manifest.databaseSha256 : manifest.mediaSha256);
  }
  throw new Error("Backup inválido ou inexistente.");
}

function safeRestoreArchive(archivePath: string): Promise<"uploads-root" | "contents"> {
  const listing = execFileAsync("tar", ["-tzf", archivePath], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
  const details = execFileAsync("tar", ["-tvzf", archivePath], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
  return Promise.all([listing, details]).then(([names, entries]) => {
    const paths = names.stdout.split("\n").filter(Boolean);
    const types = entries.stdout.split("\n").filter(Boolean);
    if (!paths.length || paths.length !== types.length || types.some(line => !line.startsWith("-") && !line.startsWith("d"))) {
      throw new Error("O arquivo de fotos contém tipos de entrada não permitidos.");
    }
    const normalizedPaths = paths.map(name => name.replace(/^\.\//, "").replace(/\/$/, ""));
    const hasUploadsRoot = normalizedPaths.some(name => name === "uploads" || name.startsWith("uploads/"));
    if (hasUploadsRoot && normalizedPaths.some(name => name && name !== "uploads" && !name.startsWith("uploads/"))) {
      throw new Error("O arquivo de fotos mistura caminhos incompatíveis.");
    }
    for (const name of paths) {
      const normalized = name.replace(/^\.\//, "").replace(/\/$/, "");
      if (name.startsWith("/") || name.includes("\\") || normalized.split("/").some(part => part === "..") || (normalized && normalized !== "." && normalized.includes(":"))) {
        throw new Error("O arquivo de fotos contém um caminho inválido.");
      }
    }
    if (hasUploadsRoot) return "uploads-root";
    return "contents";
  });
}

async function restoreUploadContents(uploadsDir: string, oldUploadsDir: string, planPath: string) {
  let originalNames: string[];
  try { originalNames = JSON.parse(await readFile(planPath, "utf8")) as string[]; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error("Plano de recuperação da mídia inválido.");
  }
  if (!Array.isArray(originalNames) || originalNames.some(name => typeof name !== "string" || !name || name === "." || name === ".." || name.includes("/") || name.includes("\\"))) {
    throw new Error("Plano de recuperação da mídia contém um caminho inválido.");
  }
  await mkdir(uploadsDir, { recursive: true });
  const originalSet = new Set(originalNames);
  const activeEntries = await readdir(uploadsDir, { withFileTypes: true });
  for (const entry of activeEntries) {
    const activePath = join(uploadsDir, entry.name);
    const oldPath = join(oldUploadsDir, entry.name);
    if (!originalSet.has(entry.name) || await lstat(oldPath).then(() => true).catch(() => false)) {
      await rm(activePath, { recursive: true, force: true });
    }
  }
  for (const name of originalNames) {
    const oldPath = join(oldUploadsDir, name);
    const activePath = join(uploadsDir, name);
    if (await lstat(oldPath).then(() => true).catch(() => false)) await rename(oldPath, activePath);
    else if (!(await lstat(activePath).then(() => true).catch(() => false))) throw new Error("A mídia original não está disponível para rollback.");
  }
}

export async function prepareLocalBackupRestore(options: CreateLocalBackupOptions & {
  backupId: string;
  groups?: LocalBackupRestoreGroups;
  beforeQueue?: () => Promise<void>;
}) {
  if (restoreQueued) throw new Error("Já existe uma restauração aguardando reinício.");
  const groups = options.groups ?? { database: true, media: true };
  if (!groups.database && !groups.media) throw new Error("Selecione ao menos um grupo para restaurar.");
  restoreQueued = true;
  let stageRoot: string | null = null;
  let markerTempPath: string | null = null;
  let databaseArtifact: Awaited<ReturnType<typeof openLocalBackupArtifact>> | null = null;
  let mediaArtifact: Awaited<ReturnType<typeof openLocalBackupArtifact>> | null = null;
  let preRestore: LocalBackupManifest | null = null;
  try {
    const current = await listLocalBackups(options.backupRoot);
    if (!current.some(item => item.id === options.backupId)) throw new Error("Backup inválido ou inexistente.");
    databaseArtifact = groups.database ? await openLocalBackupArtifact(options.backupRoot, options.backupId, "database") : null;
    mediaArtifact = groups.media ? await openLocalBackupArtifact(options.backupRoot, options.backupId, "media") : null;
    if (!groups.database && !verifySqliteFile(options.databasePath)) throw new Error("O banco atual não passou nas verificações de integridade.");

    const id = `${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}-${randomUUID()}`;
    const configured = getLocalBackupRoot();
    if (configured.databasePath !== resolve(options.databasePath) || configured.backupRoot !== resolve(options.backupRoot) || configured.uploadsDir !== resolve(options.uploadsDir)) {
      throw new Error("Os caminhos do backup mudaram durante a preparação da restauração.");
    }
    const dataRoot = configured.dataRoot;
    stageRoot = resolve(configured.backupRoot, "restore-stage", id);
    const stagedDatabasePath = join(stageRoot, "database.sqlite");
    const stagedMediaArchive = join(stageRoot, "media.tar.gz");
    const stagedUploadsDir = join(stageRoot, "uploads");
    const markerPath = join(configured.backupRoot, "restore-pending.json");
    markerTempPath = `${markerPath}.${id}.tmp`;
    await mkdir(stageRoot, { recursive: true, mode: 0o700 });
    if (databaseArtifact) {
      await copyVerifiedLocalBackupArtifact(databaseArtifact, stagedDatabasePath);
      if (!verifySqliteFile(stagedDatabasePath)) throw new Error("O banco preparado para restauração não passou na verificação.");
    }
    if (mediaArtifact) {
      await copyVerifiedLocalBackupArtifact(mediaArtifact, stagedMediaArchive);
      const archiveLayout = await safeRestoreArchive(stagedMediaArchive);
      if (archiveLayout === "contents") await mkdir(stagedUploadsDir, { mode: 0o700 });
      await execFileAsync("tar", ["--no-same-owner", "--no-same-permissions", "-xzf", stagedMediaArchive, "-C", archiveLayout === "uploads-root" ? stageRoot : stagedUploadsDir], { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
      if (!(await stat(stagedUploadsDir).catch(() => null))?.isDirectory()) throw new Error("O arquivo de fotos não contém a pasta uploads.");
    }
    preRestore = await createLocalBackup({
      databasePath: options.databasePath,
      uploadsDir: options.uploadsDir,
      backupRoot: options.backupRoot,
      verifierPath: options.verifierPath,
      kind: "manual",
    });
    await options.beforeQueue?.();
    const marker: PendingRestore = {
      id, databasePath: resolve(options.databasePath), uploadsDir: resolve(options.uploadsDir), stagedDatabasePath, stagedUploadsDir,
      restoreDatabase: groups.database, restoreMedia: groups.media,
    };
    await writeFile(markerTempPath, `${JSON.stringify(marker)}\n`, { mode: 0o600, flag: "wx" });
    await rename(markerTempPath, markerPath);
    return { id, preRestoreBackupId: preRestore.id };
  } catch (error) {
    restoreQueued = false;
    if (markerTempPath) await rm(markerTempPath, { force: true }).catch(() => undefined);
    if (stageRoot) await rm(stageRoot, { recursive: true, force: true }).catch(() => undefined);
    if (preRestore) await removeBackupCreatedByAttempt(options.backupRoot, preRestore).catch(() => undefined);
    throw error;
  } finally {
    if (databaseArtifact) await databaseArtifact.file.close().catch(() => undefined);
    if (mediaArtifact) await mediaArtifact.file.close().catch(() => undefined);
  }
}

export async function applyPendingLocalBackupRestore() {
  const { databasePath, dataRoot, backupRoot } = getLocalBackupRoot();
  const markerPath = join(backupRoot, "restore-pending.json");
  let marker: PendingRestore;
  try { marker = JSON.parse(await readFile(markerPath, "utf8")) as PendingRestore; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error("Restauração pendente inválida; o serviço não abriu o banco para proteger os dados.");
  }
  const restoreDatabase = marker.restoreDatabase ?? true;
  const restoreMedia = marker.restoreMedia ?? true;
  if (!restoreDatabase && !restoreMedia) throw new Error("Restauração pendente sem grupos selecionados; o serviço não abriu o banco.");
  const expectedDatabase = databasePath;
  const expectedUploads = resolve(process.env.AGROHUB_UPLOADS_DIR || join(dataRoot, "uploads"));
  const stageRoot = resolve(backupRoot, "restore-stage", marker.id);
  const stagedDatabasePath = join(stageRoot, "database.sqlite");
  const stagedUploadsDir = join(stageRoot, "uploads");
  const rollbackRoot = join(backupRoot, "restore-stage", `${marker.id}-rollback`);
  const oldDatabasePath = join(rollbackRoot, "database.sqlite");
  const oldUploadsDir = join(rollbackRoot, "uploads");
  const uploadsPlanPath = join(rollbackRoot, "uploads-plan.json");
  const restoreStageRoot = join(backupRoot, "restore-stage");
  const restoreStageRootValid = await isContainedRegularPath(backupRoot, restoreStageRoot, "directory");
  const stageRootValid = restoreStageRootValid && await isContainedRegularPath(restoreStageRoot, stageRoot, "directory");
  if (!ID_PATTERN.test(marker.id) || resolve(marker.databasePath) !== expectedDatabase || resolve(marker.uploadsDir) !== expectedUploads
    || resolve(marker.stagedDatabasePath) !== stagedDatabasePath || resolve(marker.stagedUploadsDir) !== stagedUploadsDir
    || !stagedDatabasePath.startsWith(`${resolve(backupRoot)}${sep}`)) {
    throw new Error("Restauração pendente fora do escopo permitido; o serviço não abriu o banco.");
  }
  const currentDatabaseInfo = restoreDatabase ? await lstat(databasePath).catch(() => null) : null;
  if ((currentDatabaseInfo && !await isContainedRegularPath(dataRoot, databasePath, "file"))
    || (restoreMedia && !await isContainedRegularPath(dataRoot, expectedUploads, "directory"))) {
    throw new Error("Dados atuais fora do caminho permitido; o serviço não abriu o banco.");
  }
  const rollbackRootInfo = await lstat(rollbackRoot).catch(() => null);
  if (rollbackRootInfo) {
    if (!restoreStageRootValid || rollbackRootInfo.isSymbolicLink() || !rollbackRootInfo.isDirectory()
      || !await isContainedRegularPath(restoreStageRoot, rollbackRoot, "directory")) {
      throw new Error("Diretório de rollback fora do caminho permitido; o serviço não abriu o banco.");
    }
    const oldDatabaseInfo = restoreDatabase ? await lstat(oldDatabasePath).catch(() => null) : null;
    if (oldDatabaseInfo && !await isContainedRegularPath(rollbackRoot, oldDatabasePath, "file")) {
      throw new Error("Banco de rollback inválido; o serviço não abriu o banco.");
    }
    if (restoreMedia) {
      const oldUploadsInfo = await lstat(oldUploadsDir).catch(() => null);
      if (oldUploadsInfo && !await isContainedRegularPath(rollbackRoot, oldUploadsDir, "directory")) {
        throw new Error("Diretório de mídia de rollback inválido; o serviço não abriu o banco.");
      }
      const uploadsPlanInfo = await lstat(uploadsPlanPath).catch(() => null);
      if (uploadsPlanInfo && !await isContainedRegularPath(rollbackRoot, uploadsPlanPath, "file")) {
        throw new Error("Plano de mídia de rollback inválido; o serviço não abriu o banco.");
      }
    }
    if (restoreDatabase && oldDatabaseInfo) {
      await rm(databasePath, { force: true });
      await rename(oldDatabasePath, databasePath);
    }
    if (restoreMedia) await restoreUploadContents(expectedUploads, oldUploadsDir, uploadsPlanPath);
    if (restoreDatabase) {
      await rm(`${databasePath}-wal`, { force: true });
      await rm(`${databasePath}-shm`, { force: true });
    }
    await rm(markerPath, { force: true });
    await rm(stageRoot, { recursive: true, force: true });
    await rm(rollbackRoot, { recursive: true, force: true });
    restoreQueued = false;
    return false;
  }
  const stagedDatabaseValid = !restoreDatabase || (stageRootValid
    && await isContainedRegularPath(stageRoot, stagedDatabasePath, "file")
    && await Promise.resolve().then(() => verifySqliteFile(stagedDatabasePath)).catch(() => false));
  const stagedUploadsValid = !restoreMedia || (stageRootValid && await isSafeRestoreDirectoryTree(stageRoot, stagedUploadsDir));
  if (!stagedDatabaseValid || !stagedUploadsValid) {
    await rm(markerPath, { force: true });
    if (stageRootValid) await rm(stageRoot, { recursive: true, force: true });
    restoreQueued = false;
    return false;
  }
  if (!restoreDatabase && !verifySqliteFile(databasePath)) throw new Error("O banco atual não passou na verificação antes da restauração de mídia.");

  await mkdir(rollbackRoot, { recursive: false, mode: 0o700 });
  await mkdir(dirname(databasePath), { recursive: true });
  if (restoreMedia && !(await stat(expectedUploads).catch(() => null))?.isDirectory()) throw new Error("A pasta de fotos atual não está disponível para restauração segura.");
  let movedDatabase = false;
  let installedDatabase = false;
  try {
    if (restoreDatabase) {
      if (await stat(databasePath).catch(() => null)) { await rename(databasePath, oldDatabasePath); movedDatabase = true; }
      await rm(`${databasePath}-wal`, { force: true });
      await rm(`${databasePath}-shm`, { force: true });
    }
    if (restoreMedia) {
      await mkdir(oldUploadsDir, { recursive: true, mode: 0o700 });
      const originalNames = (await readdir(expectedUploads, { withFileTypes: true })).map(entry => entry.name);
      await writeFile(uploadsPlanPath, JSON.stringify(originalNames), { flag: "wx", mode: 0o600 });
      for (const name of originalNames) await rename(join(expectedUploads, name), join(oldUploadsDir, name));
      for (const entry of await readdir(stagedUploadsDir, { withFileTypes: true })) await rename(join(stagedUploadsDir, entry.name), join(expectedUploads, entry.name));
    }
    if (restoreDatabase) {
      await rename(stagedDatabasePath, databasePath); installedDatabase = true;
      if (!verifySqliteFile(databasePath)) throw new Error("O banco restaurado falhou na verificação final.");
    }
    await rm(markerPath, { force: true });
    restoreQueued = false;
    await rm(stageRoot, { recursive: true, force: true }).catch(() => undefined);
    await rm(rollbackRoot, { recursive: true, force: true }).catch(() => undefined);
    return true;
  } catch (error) {
    try {
      if (installedDatabase) await rm(databasePath, { force: true });
      if (movedDatabase) await rename(oldDatabasePath, databasePath);
      if (restoreMedia) await restoreUploadContents(expectedUploads, oldUploadsDir, uploadsPlanPath);
      if (restoreDatabase) {
        await rm(`${databasePath}-wal`, { force: true });
        await rm(`${databasePath}-shm`, { force: true });
      }
      await rm(markerPath, { force: true });
      restoreQueued = false;
      await rm(stageRoot, { recursive: true, force: true }).catch(() => undefined);
      await rm(rollbackRoot, { recursive: true, force: true }).catch(() => undefined);
    } catch (rollbackError) {
      restoreQueued = true;
      throw new Error(`A restauração falhou e o rollback continuará pendente: ${rollbackError instanceof Error ? rollbackError.message : "erro desconhecido"}`);
    }
    throw error;
  }
}

export async function pruneAutomaticBackups(backupRoot: string, retain = MAX_AUTO_BACKUPS) {
  if (!Number.isInteger(retain) || retain < 1 || retain > 365) throw new Error("Retenção automática inválida.");
  const automaticRoot = resolve(backupRoot, "automatic");
  const entries = await readdir(automaticRoot, { withFileTypes: true }).catch(() => []);
  const backups: { path: string; createdAt: string }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue;
    try {
      const value = JSON.parse(await readFile(join(automaticRoot, entry.name, "manifest.json"), "utf8")) as Partial<LocalBackupManifest>;
      if (value.id === entry.name && value.kind === "automatic" && typeof value.createdAt === "string" && Number.isFinite(Date.parse(value.createdAt))) {
        backups.push({ path: join(automaticRoot, entry.name), createdAt: value.createdAt });
      }
    } catch { /* Never delete an entry that cannot be identified as an automatic snapshot. */ }
  }
  backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  await Promise.all(backups.slice(retain).map(backup => rm(backup.path, { recursive: true, force: true })));
  return Math.min(backups.length, retain);
}

export function getLocalBackupRoot() {
  const databasePath = resolve(process.env.AGROHUB_DB_PATH || "./data/agrohub.sqlite");
  const dataRoot = resolve(process.env.AGROHUB_DATA_DIR || (basename(dirname(databasePath)) === "db" ? dirname(dirname(databasePath)) : dirname(databasePath)));
  if (!databasePath.startsWith(`${dataRoot}${sep}`)) throw new Error("Caminho do banco fora do diretório de dados permitido.");
  const backupRoot = resolve(process.env.AGROHUB_BACKUPS_DIR || join(dataRoot, "backups"));
  if (!backupRoot.startsWith(`${dataRoot}${sep}`)) throw new Error("Caminho de backups fora do diretório de dados permitido.");
  const uploadsDir = resolve(process.env.AGROHUB_UPLOADS_DIR || join(dataRoot, "uploads"));
  if (!uploadsDir.startsWith(`${dataRoot}${sep}`)) throw new Error("Caminho de mídia fora do diretório de dados permitido.");
  return {
    databasePath, dataRoot, backupRoot, uploadsDir,
    verifierPath: resolve(process.cwd(), "scripts/verify-sqlite.py"),
  };
}

export function backupDownloadName(filePath: string) {
  return basename(filePath);
}

export async function isInstanceOwner(userId: string) {
  const db = await getDb();
  if (!db) return false;
  const [owner] = await db.select({ userId: agrohubInstallationOwner.ownerUserId }).from(agrohubInstallationOwner)
    .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubInstallationOwner.ownerUserId))
    .where(and(eq(agrohubInstallationOwner.id, "primary"), eq(agrohubInstallationOwner.ownerUserId, userId), eq(agrohubUsers.active, true))).limit(1);
  return Boolean(owner);
}

async function requireInstallationOwner(req: Parameters<typeof getAgroUserForRequest>[0]) {
  const user = await getAgroUserForRequest(req);
  if (!user) throw new BackupAuthorizationError(401);
  if (!(await isAgroWorkspaceScopeValid(user)) || !await isInstanceOwner(user.id)
    || !user.workspaceId || !user.farmId) throw new BackupAuthorizationError(403);
  return user;
}

export async function revalidateLocalBackupOwner(
  req: Parameters<typeof getAgroUserForRequest>[0],
  expectedUserId: string,
): Promise<401 | 403 | null> {
  try {
    const user = await requireInstallationOwner(req);
    return user.id === expectedUserId ? null : 403;
  } catch (error) {
    if (error instanceof BackupAuthorizationError) return error.status;
    throw error;
  }
}

async function recordBackupAudit(userId: string, workspaceId: string | null, farmId: string | null, id: string, action: string, details: Record<string, unknown>) {
  if (!workspaceId || !farmId) throw new Error("Não foi possível registrar a auditoria do backup sem fazenda ativa.");
  const db = await getDb();
  if (!db) throw new Error("Banco indisponível para registrar a auditoria do backup.");
  await db.insert(agrohubAudit).values({
    id: randomUUID(), workspaceId, farmId, userId, entityType: "backup", entityId: id, action, details,
  });
}

export function registerLocalBackupRoutes(app: Express, restartServer: () => void) {
  app.post("/api/local-backups/:id/restore", async (req, res) => {
    try {
      if (req.get("x-agrohub-action") !== "restore" || req.body?.confirmation !== "RESTAURAR") return res.sendStatus(400);
      const rawGroups = req.body?.groups;
      const groups: LocalBackupRestoreGroups = rawGroups === undefined
        ? { database: true, media: true }
        : Array.isArray(rawGroups) && rawGroups.every((item: unknown) => item === "database" || item === "media")
          ? { database: rawGroups.includes("database"), media: rawGroups.includes("media") }
          : { database: false, media: false };
      if (!groups.database && !groups.media) return res.status(400).send("Selecione ao menos um grupo válido para restaurar.");
      const user = await requireInstallationOwner(req);
      const options = { ...getLocalBackupRoot(), kind: "manual" as const, backupId: req.params.id };
      await recordBackupAudit(user.id, user.workspaceId, user.farmId, req.params.id, "restore_requested", { confirmation: "typed", groups });
      const result = await prepareLocalBackupRestore({ ...options, groups, beforeQueue: async () => {
        const currentUser = await requireInstallationOwner(req);
        if (currentUser.id !== user.id) throw new BackupAuthorizationError(403);
      } });
      res.status(202).json({ status: "restarting", preRestoreBackupId: result.preRestoreBackupId });
      setTimeout(restartServer, 750);
    } catch (error) {
      if (error instanceof BackupAuthorizationError) return res.sendStatus(error.status);
      if (error instanceof Error && (error.message.includes("Backup inválido") || error.message.includes("inexistente"))) return res.sendStatus(404);
      if (error instanceof Error && (error.message.includes("integridade") || error.message.includes("hash") || error.message.includes("inválido"))) return res.status(409).send(error.message);
      if (error instanceof Error && error.message.includes("restauração aguardando")) return res.status(409).send(error.message);
      console.error("Falha ao preparar restauração local:", error instanceof Error ? error.message : "erro desconhecido");
      return res.status(500).send("Não foi possível preparar a restauração. O banco atual não foi substituído.");
    }
  });

  app.get("/api/local-backups/:id/:artifact", async (req, res) => {
    try {
      if (req.params.artifact !== "database" && req.params.artifact !== "media") return res.sendStatus(404);
      const user = await requireInstallationOwner(req);
      const { backupRoot } = getLocalBackupRoot();
      const { file, filePath, size } = await openLocalBackupArtifact(backupRoot, req.params.id, req.params.artifact as "database" | "media");
      try {
        await recordBackupAudit(user.id, user.workspaceId, user.farmId, req.params.id, "downloaded", { artifact: req.params.artifact });
        const currentUser = await requireInstallationOwner(req);
        if (currentUser.id !== user.id) throw new BackupAuthorizationError(403);
      } catch (error) {
        await file.close();
        throw error;
      }
      const stream = file.createReadStream({ autoClose: true, start: 0 });
      stream.on("error", error => {
        if (!res.headersSent) res.sendStatus("code" in error && error.code === "ENOENT" ? 404 : 500);
        else res.destroy(error);
      });
      res.attachment(backupDownloadName(filePath));
      res.set({
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Length": String(size),
      });
      return stream.pipe(res);
    } catch (error) {
      if (error instanceof BackupAuthorizationError) return res.sendStatus(error.status);
      if (error instanceof Error && error.message.includes("integridade")) return res.status(409).send(error.message);
      if (error instanceof Error && (error.message.includes("Backup inválido") || error.message.includes("inexistente"))) return res.sendStatus(404);
      console.error("Falha ao disponibilizar backup local:", error instanceof Error ? error.message : "erro desconhecido");
      if (!res.headersSent) return res.sendStatus(500);
    }
  });
}

export async function createDailyLocalBackupIfDue() {
  if (automaticBackupRunning) return null;
  automaticBackupRunning = true;
  try {
    const { databasePath, backupRoot, uploadsDir, verifierPath } = getLocalBackupRoot();
    const today = new Date().toISOString().slice(0, 10);
    const existing = (await listLocalBackups(backupRoot)).find(item => item.kind === "automatic" && item.createdAt.slice(0, 10) === today);
    if (existing) return existing;
    const db = await getDb();
    const [owner] = db ? await db.select({ id: agrohubUsers.id, workspaceId: agrohubUsers.workspaceId, farmId: agrohubUsers.farmId })
      .from(agrohubInstallationOwner).innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubInstallationOwner.ownerUserId))
      .where(and(eq(agrohubInstallationOwner.id, "primary"), eq(agrohubUsers.active, true), isNotNull(agrohubUsers.workspaceId), isNotNull(agrohubUsers.farmId))).limit(1) : [];
    if (!owner) return null;
    const backup = await createLocalBackup({ databasePath, uploadsDir, backupRoot, verifierPath, kind: "automatic" });
    await recordBackupAudit(owner.id, owner.workspaceId, owner.farmId, backup.id, "created_automatic", { kind: backup.kind });
    return backup;
  } finally { automaticBackupRunning = false; }
}
