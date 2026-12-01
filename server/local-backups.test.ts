import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { applyPendingLocalBackupRestore, copyVerifiedLocalBackupArtifact, createLocalBackup, getLocalBackupArtifact, listLocalBackups, openLocalBackupArtifact, prepareLocalBackupRestore, pruneAutomaticBackups } from "./local-backups";

describe("local backups", () => {
  const dir = mkdtempSync(join(tmpdir(), "agrohub-local-backups-"));
  const dbPath = join(dir, "db", "agrohub.sqlite");
  const uploadsDir = join(dir, "uploads");
  const backupRoot = join(dir, "backups");
  const verifierPath = resolve(process.cwd(), "scripts/verify-sqlite.py");

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  mkdirSync(join(dir, "db"), { recursive: true });
  mkdirSync(join(uploadsDir, "occurrences", "fixture"), { recursive: true });
  execFileSync("sqlite3", [dbPath, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('before');"]);
  writeFileSync(join(uploadsDir, "occurrences", "fixture", "image.txt"), "synthetic media");

  it("creates a verified database and media snapshot with a hash manifest", async () => {
    const backup = await createLocalBackup({ databasePath: dbPath, uploadsDir, backupRoot, verifierPath, kind: "manual" });
    expect(backup.kind).toBe("manual");
    expect(backup.databaseBytes).toBeGreaterThan(0);
    expect(backup.mediaBytes).toBeGreaterThan(0);
    expect(backup.databaseSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(backup.mediaSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await listLocalBackups(backupRoot)).toEqual([backup]);
    expect(await getLocalBackupArtifact(backupRoot, backup.id, "database")).toBe(join(backupRoot, "manual", backup.id, "database.sqlite"));
    expect(await getLocalBackupArtifact(backupRoot, backup.id, "media")).toBe(join(backupRoot, "manual", backup.id, "media.tar.gz"));
    const storedContent = execFileSync("sqlite3", [await getLocalBackupArtifact(backupRoot, backup.id, "database"), "SELECT value FROM fixture;"]).toString().trim();
    expect(storedContent).toBe("before");
  });

  it("does not accept a backup artifact symlinked outside the backup root", async () => {
    const backup = await createLocalBackup({ databasePath: dbPath, uploadsDir, backupRoot, verifierPath, kind: "manual" });
    const backupDirectory = join(backupRoot, "manual", backup.id);
    const outsideArtifact = join(dir, "outside-backup-artifact.tar.gz");
    const artifactPath = join(backupDirectory, "media.tar.gz");
    const outsideBytes = Buffer.from("synthetic outside backup secret");
    const manifestPath = join(backupDirectory, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as typeof backup;
    writeFileSync(outsideArtifact, outsideBytes);
    manifest.mediaBytes = outsideBytes.length;
    manifest.mediaSha256 = createHash("sha256").update(outsideBytes).digest("hex");
    writeFileSync(manifestPath, JSON.stringify(manifest));
    rmSync(artifactPath);
    symlinkSync(outsideArtifact, artifactPath);

    await expect(getLocalBackupArtifact(backupRoot, backup.id, "media"))
      .rejects.toThrow("Falha de integridade do backup.");
  });

  it("keeps streaming the verified inode if the artifact path changes afterward", async () => {
    const backup = await createLocalBackup({ databasePath: dbPath, uploadsDir, backupRoot, verifierPath, kind: "manual" });
    const artifactPath = join(backupRoot, "manual", backup.id, "database.sqlite");
    const originalBytes = readFileSync(artifactPath);
    const verified = await openLocalBackupArtifact(backupRoot, backup.id, "database");
    const movedPath = `${artifactPath}.verified`;
    const stagedPath = join(dir, `${backup.id}-staged.sqlite`);
    renameSync(artifactPath, movedPath);
    writeFileSync(artifactPath, "synthetic replacement after validation");

    try {
      await copyVerifiedLocalBackupArtifact(verified, stagedPath);
      expect(readFileSync(stagedPath)).toEqual(originalBytes);
    } finally {
      await verified.file.close();
    }
  });

  it("rejects and removes a staged artifact if bytes change on the opened inode", async () => {
    const backup = await createLocalBackup({ databasePath: dbPath, uploadsDir, backupRoot, verifierPath, kind: "manual" });
    const artifactPath = join(backupRoot, "manual", backup.id, "database.sqlite");
    const stagedPath = join(dir, `${backup.id}-tampered.sqlite`);
    const verified = await openLocalBackupArtifact(backupRoot, backup.id, "database");
    writeFileSync(artifactPath, "synthetic in-place tampering after validation");

    try {
      await expect(copyVerifiedLocalBackupArtifact(verified, stagedPath)).rejects.toThrow("Falha de integridade do backup.");
      expect(() => readFileSync(stagedPath)).toThrow();
    } finally {
      await verified.file.close();
    }
  });

  it("does not create a backup through a symlinked kind directory", async () => {
    const symlinkedBackupRoot = join(dir, "symlinked-backup-root");
    const outsideBackupDirectory = join(dir, "outside-backup-directory");
    mkdirSync(symlinkedBackupRoot);
    mkdirSync(outsideBackupDirectory);
    symlinkSync(outsideBackupDirectory, join(symlinkedBackupRoot, "manual"), "dir");

    await expect(createLocalBackup({
      databasePath: dbPath,
      uploadsDir,
      backupRoot: symlinkedBackupRoot,
      verifierPath,
      kind: "manual",
    })).rejects.toThrow("Diretório de backup fora do caminho permitido.");
    expect(readdirSync(outsideBackupDirectory)).toEqual([]);
  });

  it("does not publish a snapshot when the final authorization check is denied", async () => {
    const before = await listLocalBackups(backupRoot);
    await expect(createLocalBackup({
      databasePath: dbPath,
      uploadsDir,
      backupRoot,
      verifierPath,
      kind: "manual",
      beforePublish: async () => { throw new Error("synthetic authorization revoked"); },
    })).rejects.toThrow("synthetic authorization revoked");

    expect(await listLocalBackups(backupRoot)).toEqual(before);
    expect(readdirSync(join(backupRoot, "manual"), { withFileTypes: true }).some(entry => entry.name.endsWith(".tmp"))).toBe(false);
  });

  it("lists and downloads preserved flat legacy snapshots without moving them", async () => {
    const source = await createLocalBackup({ databasePath: dbPath, uploadsDir, backupRoot, verifierPath, kind: "manual" });
    const timestamp = source.createdAt.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const legacyRoot = join(dir, "legacy");
    mkdirSync(legacyRoot, { recursive: true });
    copyFileSync(join(backupRoot, "manual", source.id, "database.sqlite"), join(legacyRoot, `agrohub-${timestamp}.sqlite`));
    copyFileSync(join(backupRoot, "manual", source.id, "media.tar.gz"), join(legacyRoot, `agrohub-${timestamp}-media.tar.gz`));
    const [legacy] = await listLocalBackups(legacyRoot);
    expect(legacy).toMatchObject({ id: `legacy-${timestamp}`, kind: "manual", legacy: true });
    expect(await getLocalBackupArtifact(legacyRoot, legacy.id, "database")).toBe(join(legacyRoot, `agrohub-${timestamp}.sqlite`));
    expect(await getLocalBackupArtifact(legacyRoot, legacy.id, "media")).toBe(join(legacyRoot, `agrohub-${timestamp}-media.tar.gz`));
    expect(readFileSync(join(legacyRoot, `agrohub-${timestamp}.sqlite`)).length).toBe(legacy.databaseBytes);
  });

  it("rejects path traversal and detects modified snapshot artifacts", async () => {
    await expect(getLocalBackupArtifact(backupRoot, "../outside", "database")).rejects.toThrow("Backup inválido");
    const [backup] = await listLocalBackups(backupRoot);
    if (!backup) throw new Error("Fixture ausente");
    const artifact = await getLocalBackupArtifact(backupRoot, backup.id, "database");
    writeFileSync(artifact, "tampered");
    await expect(getLocalBackupArtifact(backupRoot, backup.id, "database")).rejects.toThrow("integridade");
  });

  it("prunes only old automatic snapshots and preserves manual backups", async () => {
    const retentionRoot = join(dir, "retention-fixture");
    const automaticRoot = join(retentionRoot, "automatic");
    const manualRoot = join(retentionRoot, "manual");
    mkdirSync(automaticRoot, { recursive: true });
    mkdirSync(manualRoot, { recursive: true });
    writeFileSync(join(manualRoot, "keep-manual"), "preserve");
    const now = Date.now();
    for (let index = 0; index < 9; index += 1) {
      const id = `${new Date(now - index * 1000).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "").replace("Z", "Z")}-${index.toString().padStart(8, "0")}`;
      const folder = join(automaticRoot, id);
      mkdirSync(folder);
      writeFileSync(join(folder, "manifest.json"), JSON.stringify({
        id, kind: "automatic", createdAt: new Date(now - index * 1000).toISOString(),
        databaseBytes: 100, databaseSha256: "a".repeat(64), mediaBytes: 100, mediaSha256: "b".repeat(64),
      }));
    }
    await pruneAutomaticBackups(retentionRoot, 7);
    const remaining = await listLocalBackups(retentionRoot);
    expect(remaining.filter(item => item.kind === "automatic")).toHaveLength(7);
    expect(readFileSync(join(manualRoot, "keep-manual"), "utf8")).toBe("preserve");
  });

  it("rejects database and media restore files whose hashes no longer match the manifest", async () => {
    const [backup] = await listLocalBackups(backupRoot);
    if (!backup) throw new Error("Fixture ausente");
    const media = await getLocalBackupArtifact(backupRoot, backup.id, "media");
    writeFileSync(media, "tampered media");
    await expect(getLocalBackupArtifact(backupRoot, backup.id, "media")).rejects.toThrow("integridade");
  });

  it("removes only the new pre-restore snapshot when the final authorization check refuses", async () => {
    const restoreData = join(dir, "restore-authorization-refusal-fixture");
    const restoreDb = join(restoreData, "db", "agrohub.sqlite");
    const restoreUploads = join(restoreData, "uploads");
    const restoreBackups = join(restoreData, "backups");
    mkdirSync(join(restoreData, "db"), { recursive: true });
    mkdirSync(restoreUploads, { recursive: true });
    execFileSync("sqlite3", [restoreDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('current');"]);
    const selected = await createLocalBackup({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual" });
    const oldEnv = {
      db: process.env.AGROHUB_DB_PATH, uploads: process.env.AGROHUB_UPLOADS_DIR,
      backups: process.env.AGROHUB_BACKUPS_DIR, data: process.env.AGROHUB_DATA_DIR,
    };
    process.env.AGROHUB_DB_PATH = restoreDb;
    process.env.AGROHUB_UPLOADS_DIR = restoreUploads;
    process.env.AGROHUB_BACKUPS_DIR = restoreBackups;
    process.env.AGROHUB_DATA_DIR = restoreData;
    try {
      await expect(prepareLocalBackupRestore({
        databasePath: restoreDb,
        uploadsDir: restoreUploads,
        backupRoot: restoreBackups,
        verifierPath,
        kind: "manual",
        backupId: selected.id,
        beforeQueue: async () => { throw new Error("A autorização do backup não está mais ativa."); },
      })).rejects.toThrow("autorização do backup não está mais ativa");

      expect((await listLocalBackups(restoreBackups)).map(backup => backup.id)).toEqual([selected.id]);
      expect(readdirSync(join(restoreBackups, "restore-stage"))).toEqual([]);
      expect(readdirSync(restoreBackups).filter(name => name.startsWith("restore-pending.json"))).toEqual([]);
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current");
    } finally {
      for (const [key, value] of Object.entries({ AGROHUB_DB_PATH: oldEnv.db, AGROHUB_UPLOADS_DIR: oldEnv.uploads, AGROHUB_BACKUPS_DIR: oldEnv.backups, AGROHUB_DATA_DIR: oldEnv.data })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it("stages a full restore, preserves a pre-restore snapshot, then installs only verified data", async () => {
    const restoreData = join(dir, "restore-fixture");
    const restoreDb = join(restoreData, "db", "agrohub.sqlite");
    const restoreUploads = join(restoreData, "uploads");
    const restoreBackups = join(restoreData, "backups");
    mkdirSync(join(restoreData, "db"), { recursive: true });
    mkdirSync(join(restoreUploads, "fields"), { recursive: true });
    execFileSync("sqlite3", [restoreDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('snapshot');"]);
    writeFileSync(join(restoreUploads, "fields", "snapshot.jpg"), "snapshot media");
    const selected = await createLocalBackup({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual" });
    const selectedDirectory = join(restoreBackups, "manual", selected.id);
    const mediaArtifact = join(selectedDirectory, "media.tar.gz");
    execFileSync("tar", ["-czf", mediaArtifact, "-C", restoreData, "uploads"]);
    const manifestPath = join(selectedDirectory, "manifest.json");
    const selectedManifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    const mediaBytes = statSync(mediaArtifact).size;
    selectedManifest.mediaBytes = mediaBytes;
    selectedManifest.mediaSha256 = createHash("sha256").update(readFileSync(mediaArtifact)).digest("hex");
    writeFileSync(manifestPath, JSON.stringify(selectedManifest, null, 2));
    execFileSync("sqlite3", [restoreDb, "UPDATE fixture SET value='current';"]);
    writeFileSync(join(restoreUploads, "fields", "current.jpg"), "current media");
    const oldEnv = {
      db: process.env.AGROHUB_DB_PATH, uploads: process.env.AGROHUB_UPLOADS_DIR,
      backups: process.env.AGROHUB_BACKUPS_DIR, data: process.env.AGROHUB_DATA_DIR,
    };
    process.env.AGROHUB_DB_PATH = restoreDb;
    process.env.AGROHUB_UPLOADS_DIR = restoreUploads;
    process.env.AGROHUB_BACKUPS_DIR = restoreBackups;
    process.env.AGROHUB_DATA_DIR = restoreData;
    try {
      const prepared = await prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: selected.id });
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current");
      expect(readFileSync(join(restoreUploads, "fields", "current.jpg"), "utf8")).toBe("current media");
      expect(await applyPendingLocalBackupRestore()).toBe(true);
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("snapshot");
      expect(readFileSync(join(restoreUploads, "fields", "snapshot.jpg"), "utf8")).toBe("snapshot media");
      expect(await listLocalBackups(restoreBackups)).toHaveLength(2);
      expect(prepared.preRestoreBackupId).not.toBe(selected.id);
      execFileSync("sqlite3", [restoreDb, "UPDATE fixture SET value='current-after-restore';"]);
      writeFileSync(join(restoreUploads, "fields", "current-after-restore.jpg"), "current media after restore");
      const cancelled = await prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: selected.id });
      writeFileSync(join(restoreBackups, "restore-stage", cancelled.id, "database.sqlite"), "corrupt stage");
      expect(await applyPendingLocalBackupRestore()).toBe(false);
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current-after-restore");
      expect(readFileSync(join(restoreUploads, "fields", "current-after-restore.jpg"), "utf8")).toBe("current media after restore");
      expect(await listLocalBackups(restoreBackups)).toHaveLength(3);
      const interrupted = await prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: selected.id });
      const rollbackRoot = join(restoreBackups, "restore-stage", `${interrupted.id}-rollback`);
      mkdirSync(rollbackRoot, { recursive: true });
      renameSync(restoreDb, join(rollbackRoot, "database.sqlite"));
      const oldUploadsDir = join(rollbackRoot, "uploads");
      mkdirSync(oldUploadsDir);
      const originalNames = readdirSync(restoreUploads);
      writeFileSync(join(rollbackRoot, "uploads-plan.json"), JSON.stringify(originalNames));
      for (const name of originalNames) renameSync(join(restoreUploads, name), join(oldUploadsDir, name));
      expect(await applyPendingLocalBackupRestore()).toBe(false);
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current-after-restore");
      expect(readFileSync(join(restoreUploads, "fields", "current-after-restore.jpg"), "utf8")).toBe("current media after restore");
      expect(await listLocalBackups(restoreBackups)).toHaveLength(4);
    } finally {
      for (const [key, value] of Object.entries({ AGROHUB_DB_PATH: oldEnv.db, AGROHUB_UPLOADS_DIR: oldEnv.uploads, AGROHUB_BACKUPS_DIR: oldEnv.backups, AGROHUB_DATA_DIR: oldEnv.data })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it("rejects a media archive containing symbolic links before queuing restore", async () => {
    const unsafeData = join(dir, "unsafe-restore-fixture");
    const unsafeDb = join(unsafeData, "db", "agrohub.sqlite");
    const unsafeUploads = join(unsafeData, "uploads");
    const unsafeBackups = join(unsafeData, "backups");
    mkdirSync(join(unsafeData, "db"), { recursive: true });
    mkdirSync(unsafeUploads, { recursive: true });
    execFileSync("sqlite3", [unsafeDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('current');"]);
    writeFileSync(join(unsafeData, "outside.txt"), "synthetic outside data");
    symlinkSync(join(unsafeData, "outside.txt"), join(unsafeUploads, "outside-link"));
    const unsafeBackup = await createLocalBackup({ databasePath: unsafeDb, uploadsDir: unsafeUploads, backupRoot: unsafeBackups, verifierPath, kind: "manual" });
    const oldEnv = {
      db: process.env.AGROHUB_DB_PATH, uploads: process.env.AGROHUB_UPLOADS_DIR,
      backups: process.env.AGROHUB_BACKUPS_DIR, data: process.env.AGROHUB_DATA_DIR,
    };
    process.env.AGROHUB_DB_PATH = unsafeDb;
    process.env.AGROHUB_UPLOADS_DIR = unsafeUploads;
    process.env.AGROHUB_BACKUPS_DIR = unsafeBackups;
    process.env.AGROHUB_DATA_DIR = unsafeData;
    try {
      await expect(prepareLocalBackupRestore({ databasePath: unsafeDb, uploadsDir: unsafeUploads, backupRoot: unsafeBackups, verifierPath, kind: "manual", backupId: unsafeBackup.id })).rejects.toThrow("tipos de entrada não permitidos");
      expect(execFileSync("sqlite3", [unsafeDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current");
      expect(readFileSync(join(unsafeData, "outside.txt"), "utf8")).toBe("synthetic outside data");
      expect(() => readFileSync(join(unsafeBackups, "restore-pending.json"))).toThrow();
    } finally {
      for (const [key, value] of Object.entries({ AGROHUB_DB_PATH: oldEnv.db, AGROHUB_UPLOADS_DIR: oldEnv.uploads, AGROHUB_BACKUPS_DIR: oldEnv.backups, AGROHUB_DATA_DIR: oldEnv.data })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it("does not install a staged database symlink outside the restore stage", async () => {
    const restoreData = join(dir, "symlink-stage-fixture");
    const restoreDb = join(restoreData, "db", "agrohub.sqlite");
    const externalDb = join(restoreData, "external.sqlite");
    const restoreUploads = join(restoreData, "uploads");
    const restoreBackups = join(restoreData, "backups");
    mkdirSync(join(restoreData, "db"), { recursive: true });
    mkdirSync(restoreUploads, { recursive: true });
    execFileSync("sqlite3", [restoreDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('current');"]);
    execFileSync("sqlite3", [externalDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('external');"]);
    const backup = await createLocalBackup({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual" });
    const oldEnv = {
      db: process.env.AGROHUB_DB_PATH, uploads: process.env.AGROHUB_UPLOADS_DIR,
      backups: process.env.AGROHUB_BACKUPS_DIR, data: process.env.AGROHUB_DATA_DIR,
    };
    process.env.AGROHUB_DB_PATH = restoreDb;
    process.env.AGROHUB_UPLOADS_DIR = restoreUploads;
    process.env.AGROHUB_BACKUPS_DIR = restoreBackups;
    process.env.AGROHUB_DATA_DIR = restoreData;
    try {
      const prepared = await prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: backup.id });
      const stagedDb = join(restoreBackups, "restore-stage", prepared.id, "database.sqlite");
      rmSync(stagedDb);
      symlinkSync(externalDb, stagedDb);

      await expect(applyPendingLocalBackupRestore()).resolves.toBe(false);
      expect(lstatSync(restoreDb).isFile()).toBe(true);
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current");
      expect(execFileSync("sqlite3", [externalDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("external");
    } finally {
      for (const [key, value] of Object.entries({ AGROHUB_DB_PATH: oldEnv.db, AGROHUB_UPLOADS_DIR: oldEnv.uploads, AGROHUB_BACKUPS_DIR: oldEnv.backups, AGROHUB_DATA_DIR: oldEnv.data })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it("does not move files out of a staged uploads symlink", async () => {
    const restoreData = join(dir, "symlink-uploads-stage-fixture");
    const restoreDb = join(restoreData, "db", "agrohub.sqlite");
    const externalUploads = join(restoreData, "external-uploads");
    const restoreUploads = join(restoreData, "uploads");
    const restoreBackups = join(restoreData, "backups");
    mkdirSync(join(restoreData, "db"), { recursive: true });
    mkdirSync(restoreUploads, { recursive: true });
    mkdirSync(externalUploads, { recursive: true });
    writeFileSync(join(externalUploads, "preserve.txt"), "synthetic external upload");
    execFileSync("sqlite3", [restoreDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('current');"]);
    const backup = await createLocalBackup({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual" });
    const oldEnv = {
      db: process.env.AGROHUB_DB_PATH, uploads: process.env.AGROHUB_UPLOADS_DIR,
      backups: process.env.AGROHUB_BACKUPS_DIR, data: process.env.AGROHUB_DATA_DIR,
    };
    process.env.AGROHUB_DB_PATH = restoreDb;
    process.env.AGROHUB_UPLOADS_DIR = restoreUploads;
    process.env.AGROHUB_BACKUPS_DIR = restoreBackups;
    process.env.AGROHUB_DATA_DIR = restoreData;
    try {
      const prepared = await prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: backup.id });
      const stagedUploads = join(restoreBackups, "restore-stage", prepared.id, "uploads");
      rmSync(stagedUploads, { recursive: true, force: true });
      symlinkSync(externalUploads, stagedUploads, "dir");

      await expect(applyPendingLocalBackupRestore()).resolves.toBe(false);
      expect(readFileSync(join(externalUploads, "preserve.txt"), "utf8")).toBe("synthetic external upload");
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current");
      expect(readdirSync(restoreUploads)).toEqual([]);
    } finally {
      for (const [key, value] of Object.entries({ AGROHUB_DB_PATH: oldEnv.db, AGROHUB_UPLOADS_DIR: oldEnv.uploads, AGROHUB_BACKUPS_DIR: oldEnv.backups, AGROHUB_DATA_DIR: oldEnv.data })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it("does not delete an external stage directory through a symlinked restore-stage parent", async () => {
    const restoreData = join(dir, "symlink-stage-parent-fixture");
    const restoreDb = join(restoreData, "db", "agrohub.sqlite");
    const restoreUploads = join(restoreData, "uploads");
    const restoreBackups = join(restoreData, "backups");
    const restoreStage = join(restoreBackups, "restore-stage");
    const externalStage = join(restoreData, "external-stage");
    mkdirSync(join(restoreData, "db"), { recursive: true });
    mkdirSync(restoreUploads, { recursive: true });
    execFileSync("sqlite3", [restoreDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('current');"]);
    const backup = await createLocalBackup({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual" });
    const oldEnv = {
      db: process.env.AGROHUB_DB_PATH, uploads: process.env.AGROHUB_UPLOADS_DIR,
      backups: process.env.AGROHUB_BACKUPS_DIR, data: process.env.AGROHUB_DATA_DIR,
    };
    process.env.AGROHUB_DB_PATH = restoreDb;
    process.env.AGROHUB_UPLOADS_DIR = restoreUploads;
    process.env.AGROHUB_BACKUPS_DIR = restoreBackups;
    process.env.AGROHUB_DATA_DIR = restoreData;
    try {
      const prepared = await prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: backup.id });
      const preservedDirectory = join(externalStage, prepared.id);
      mkdirSync(preservedDirectory, { recursive: true });
      writeFileSync(join(preservedDirectory, "preserve.txt"), "synthetic external stage data");
      renameSync(restoreStage, `${restoreStage}.safe`);
      symlinkSync(externalStage, restoreStage, "dir");

      await expect(applyPendingLocalBackupRestore()).resolves.toBe(false);
      expect(readFileSync(join(preservedDirectory, "preserve.txt"), "utf8")).toBe("synthetic external stage data");
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current");
    } finally {
      for (const [key, value] of Object.entries({ AGROHUB_DB_PATH: oldEnv.db, AGROHUB_UPLOADS_DIR: oldEnv.uploads, AGROHUB_BACKUPS_DIR: oldEnv.backups, AGROHUB_DATA_DIR: oldEnv.data })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it("rejects a symlinked uploads directory in an interrupted rollback", async () => {
    const restoreData = join(dir, "symlink-rollback-uploads-fixture");
    const restoreDb = join(restoreData, "db", "agrohub.sqlite");
    const restoreUploads = join(restoreData, "uploads");
    const restoreBackups = join(restoreData, "backups");
    const externalUploads = join(restoreData, "external-rollback-uploads");
    mkdirSync(join(restoreData, "db"), { recursive: true });
    mkdirSync(restoreUploads, { recursive: true });
    mkdirSync(externalUploads, { recursive: true });
    writeFileSync(join(externalUploads, "preserve.txt"), "synthetic rollback sentinel");
    execFileSync("sqlite3", [restoreDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('current');"]);
    const oldEnv = {
      db: process.env.AGROHUB_DB_PATH, uploads: process.env.AGROHUB_UPLOADS_DIR,
      backups: process.env.AGROHUB_BACKUPS_DIR, data: process.env.AGROHUB_DATA_DIR,
    };
    process.env.AGROHUB_DB_PATH = restoreDb;
    process.env.AGROHUB_UPLOADS_DIR = restoreUploads;
    process.env.AGROHUB_BACKUPS_DIR = restoreBackups;
    process.env.AGROHUB_DATA_DIR = restoreData;
    try {
      const id = `20261113T224200Z-${randomUUID()}`;
      const restoreStage = join(restoreBackups, "restore-stage");
      const rollbackRoot = join(restoreStage, `${id}-rollback`);
      mkdirSync(restoreStage, { recursive: true });
      mkdirSync(rollbackRoot);
      symlinkSync(externalUploads, join(rollbackRoot, "uploads"), "dir");
      writeFileSync(join(rollbackRoot, "uploads-plan.json"), JSON.stringify(["preserve.txt"]));
      writeFileSync(join(restoreBackups, "restore-pending.json"), JSON.stringify({
        id,
        databasePath: resolve(restoreDb),
        uploadsDir: resolve(restoreUploads),
        stagedDatabasePath: join(restoreStage, id, "database.sqlite"),
        stagedUploadsDir: join(restoreStage, id, "uploads"),
        restoreDatabase: false,
        restoreMedia: true,
      }));

      await expect(applyPendingLocalBackupRestore()).rejects.toThrow("mídia de rollback");
      expect(readFileSync(join(externalUploads, "preserve.txt"), "utf8")).toBe("synthetic rollback sentinel");
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current");
      expect(readdirSync(restoreUploads)).toEqual([]);
    } finally {
      for (const [key, value] of Object.entries({ AGROHUB_DB_PATH: oldEnv.db, AGROHUB_UPLOADS_DIR: oldEnv.uploads, AGROHUB_BACKUPS_DIR: oldEnv.backups, AGROHUB_DATA_DIR: oldEnv.data })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it("recovers interrupted restores before moving data, during media moves, and after installing SQLite", async () => {
    const restoreData = join(dir, "interrupted-restore-checkpoints-fixture");
    const restoreDb = join(restoreData, "db", "agrohub.sqlite");
    const restoreUploads = join(restoreData, "uploads");
    const restoreBackups = join(restoreData, "backups");
    mkdirSync(join(restoreData, "db"), { recursive: true });
    mkdirSync(restoreUploads, { recursive: true });
    execFileSync("sqlite3", [restoreDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('snapshot');"]);
    writeFileSync(join(restoreUploads, "snapshot.txt"), "snapshot media");
    const backup = await createLocalBackup({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual" });
    execFileSync("sqlite3", [restoreDb, "UPDATE fixture SET value='current';"]);
    rmSync(join(restoreUploads, "snapshot.txt"));
    writeFileSync(join(restoreUploads, "current-a.txt"), "current media a");
    writeFileSync(join(restoreUploads, "current-b.txt"), "current media b");
    const oldEnv = {
      db: process.env.AGROHUB_DB_PATH, uploads: process.env.AGROHUB_UPLOADS_DIR,
      backups: process.env.AGROHUB_BACKUPS_DIR, data: process.env.AGROHUB_DATA_DIR,
    };
    process.env.AGROHUB_DB_PATH = restoreDb;
    process.env.AGROHUB_UPLOADS_DIR = restoreUploads;
    process.env.AGROHUB_BACKUPS_DIR = restoreBackups;
    process.env.AGROHUB_DATA_DIR = restoreData;
    const prepare = () => prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: backup.id });
    const currentSnapshot = () => ({
      database: execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim(),
      uploads: readdirSync(restoreUploads).sort(),
    });
    try {
      const beforeMoves = await prepare();
      mkdirSync(join(restoreBackups, "restore-stage", `${beforeMoves.id}-rollback`));
      await expect(applyPendingLocalBackupRestore()).resolves.toBe(false);
      expect(currentSnapshot()).toEqual({ database: "current", uploads: ["current-a.txt", "current-b.txt"] });

      const duringMediaMoves = await prepare();
      const mediaRollbackRoot = join(restoreBackups, "restore-stage", `${duringMediaMoves.id}-rollback`);
      const mediaStageRoot = join(restoreBackups, "restore-stage", duringMediaMoves.id);
      mkdirSync(mediaRollbackRoot);
      renameSync(restoreDb, join(mediaRollbackRoot, "database.sqlite"));
      const oldUploads = join(mediaRollbackRoot, "uploads");
      mkdirSync(oldUploads);
      const originalNames = readdirSync(restoreUploads).sort();
      writeFileSync(join(mediaRollbackRoot, "uploads-plan.json"), JSON.stringify(originalNames));
      renameSync(join(restoreUploads, originalNames[0]!), join(oldUploads, originalNames[0]!));
      const stagedName = readdirSync(join(mediaStageRoot, "uploads"))[0]!;
      renameSync(join(mediaStageRoot, "uploads", stagedName), join(restoreUploads, stagedName));
      await expect(applyPendingLocalBackupRestore()).resolves.toBe(false);
      expect(currentSnapshot()).toEqual({ database: "current", uploads: ["current-a.txt", "current-b.txt"] });
      expect(readFileSync(join(restoreUploads, "current-a.txt"), "utf8")).toBe("current media a");
      expect(readFileSync(join(restoreUploads, "current-b.txt"), "utf8")).toBe("current media b");

      const afterDatabaseInstall = await prepare();
      const installedRollbackRoot = join(restoreBackups, "restore-stage", `${afterDatabaseInstall.id}-rollback`);
      const installedStageRoot = join(restoreBackups, "restore-stage", afterDatabaseInstall.id);
      mkdirSync(installedRollbackRoot);
      renameSync(restoreDb, join(installedRollbackRoot, "database.sqlite"));
      renameSync(join(installedStageRoot, "database.sqlite"), restoreDb);
      await expect(applyPendingLocalBackupRestore()).resolves.toBe(false);
      expect(currentSnapshot()).toEqual({ database: "current", uploads: ["current-a.txt", "current-b.txt"] });
    } finally {
      for (const [key, value] of Object.entries({ AGROHUB_DB_PATH: oldEnv.db, AGROHUB_UPLOADS_DIR: oldEnv.uploads, AGROHUB_BACKUPS_DIR: oldEnv.backups, AGROHUB_DATA_DIR: oldEnv.data })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it("restores only the selected database or media group and preserves the unselected group", async () => {
    const restoreData = join(dir, "selective-restore-fixture");
    const restoreDb = join(restoreData, "db", "agrohub.sqlite");
    const restoreUploads = join(restoreData, "uploads");
    const restoreBackups = join(restoreData, "backups");
    mkdirSync(join(restoreData, "db"), { recursive: true });
    mkdirSync(restoreUploads, { recursive: true });
    execFileSync("sqlite3", [restoreDb, "CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('snapshot');"]);
    writeFileSync(join(restoreUploads, "snapshot.jpg"), "snapshot media");
    const selected = await createLocalBackup({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual" });
    const mediaArtifact = join(restoreBackups, "manual", selected.id, "media.tar.gz");
    execFileSync("tar", ["-czf", mediaArtifact, "-C", restoreData, "uploads"]);
    const manifestPath = join(restoreBackups, "manual", selected.id, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    const mediaBytes = statSync(mediaArtifact).size;
    manifest.mediaBytes = mediaBytes;
    manifest.mediaSha256 = createHash("sha256").update(readFileSync(mediaArtifact)).digest("hex");
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    rmSync(join(restoreUploads, "snapshot.jpg"), { force: true });
    execFileSync("sqlite3", [restoreDb, "UPDATE fixture SET value='current';"]);
    writeFileSync(join(restoreUploads, "current.jpg"), "current media");
    const oldEnv = {
      db: process.env.AGROHUB_DB_PATH, uploads: process.env.AGROHUB_UPLOADS_DIR,
      backups: process.env.AGROHUB_BACKUPS_DIR, data: process.env.AGROHUB_DATA_DIR,
    };
    process.env.AGROHUB_DB_PATH = restoreDb;
    process.env.AGROHUB_UPLOADS_DIR = restoreUploads;
    process.env.AGROHUB_BACKUPS_DIR = restoreBackups;
    process.env.AGROHUB_DATA_DIR = restoreData;
    try {
      await prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: selected.id, groups: { database: true, media: false } });
      expect(await applyPendingLocalBackupRestore()).toBe(true);
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("snapshot");
      expect(readFileSync(join(restoreUploads, "current.jpg"), "utf8")).toBe("current media");
      expect(() => readFileSync(join(restoreUploads, "snapshot.jpg"))).toThrow();

      execFileSync("sqlite3", [restoreDb, "UPDATE fixture SET value='current before media restore';"]);
      writeFileSync(join(restoreUploads, "current-2.jpg"), "current media 2");
      await prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: selected.id, groups: { database: false, media: true } });
      expect(await applyPendingLocalBackupRestore()).toBe(true);
      expect(execFileSync("sqlite3", [restoreDb, "SELECT value FROM fixture;"]).toString().trim()).toBe("current before media restore");
      expect(readFileSync(join(restoreUploads, "snapshot.jpg"), "utf8")).toBe("snapshot media");
      expect(() => readFileSync(join(restoreUploads, "current.jpg"))).toThrow();
      expect(() => readFileSync(join(restoreUploads, "current-2.jpg"))).toThrow();
      await expect(prepareLocalBackupRestore({ databasePath: restoreDb, uploadsDir: restoreUploads, backupRoot: restoreBackups, verifierPath, kind: "manual", backupId: selected.id, groups: { database: false, media: false } })).rejects.toThrow("Selecione ao menos um grupo");
      expect(execFileSync("sqlite3", [restoreDb, "PRAGMA integrity_check;"]).toString().trim()).toBe("ok");
    } finally {
      for (const [key, value] of Object.entries({ AGROHUB_DB_PATH: oldEnv.db, AGROHUB_UPLOADS_DIR: oldEnv.uploads, AGROHUB_BACKUPS_DIR: oldEnv.backups, AGROHUB_DATA_DIR: oldEnv.data })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });
});
