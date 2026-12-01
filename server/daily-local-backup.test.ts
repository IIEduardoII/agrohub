import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import { createDailyLocalBackupIfDue, listLocalBackups } from "./local-backups";

const environmentKeys = ["AGROHUB_DB_PATH", "AGROHUB_DATA_DIR", "AGROHUB_UPLOADS_DIR", "AGROHUB_BACKUPS_DIR"] as const;
const previousEnvironment = new Map<string, string | undefined>();
let dataRoot: string;

function createDatabase(dbPath: string) {
  mkdirSync(join(dataRoot, "db"), { recursive: true });
  const database = new Database(dbPath);
  database.exec("CREATE TABLE sample (value TEXT NOT NULL); INSERT INTO sample VALUES ('synthetic');");
  database.close();
}

function createDbDouble(owner: { id: string; workspaceId: string; farmId: string } | null, audits: unknown[]) {
  const query = {
    from: vi.fn(() => query),
    innerJoin: vi.fn(() => query),
    where: vi.fn(() => query),
    limit: vi.fn(async () => owner ? [owner] : []),
  };
  return {
    select: vi.fn(() => query),
    insert: vi.fn(() => ({ values: vi.fn(async (value: unknown) => { audits.push(value); }) })),
  };
}

describe("daily local backup startup check", () => {
  beforeEach(() => {
    previousEnvironment.clear();
    for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
    dataRoot = mkdtempSync(join(tmpdir(), "agrohub-daily-backup-"));
    const dbPath = join(dataRoot, "db", "agrohub.sqlite");
    createDatabase(dbPath);
    mkdirSync(join(dataRoot, "uploads"), { recursive: true });
    writeFileSync(join(dataRoot, "uploads", "synthetic.txt"), "synthetic fixture");
    process.env.AGROHUB_DB_PATH = dbPath;
    process.env.AGROHUB_DATA_DIR = dataRoot;
    process.env.AGROHUB_UPLOADS_DIR = join(dataRoot, "uploads");
    process.env.AGROHUB_BACKUPS_DIR = join(dataRoot, "backups");
  });

  afterEach(() => {
    for (const key of environmentKeys) {
      const value = previousEnvironment.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dataRoot, { recursive: true, force: true });
    getDbMock.mockReset();
  });

  it("creates, audits, and reuses one valid automatic backup per day", async () => {
    const audits: unknown[] = [];
    getDbMock.mockResolvedValue(createDbDouble({ id: "owner-synthetic", workspaceId: "workspace-synthetic", farmId: "farm-synthetic" }, audits));

    const first = await createDailyLocalBackupIfDue();
    const second = await createDailyLocalBackupIfDue();
    const backups = await listLocalBackups(join(dataRoot, "backups"));

    expect(first).toMatchObject({ kind: "automatic", databaseBytes: expect.any(Number), mediaBytes: expect.any(Number) });
    if (!first) throw new Error("O backup diário sintético não foi criado.");
    expect(second?.id).toBe(first?.id);
    expect(backups.filter(backup => backup.kind === "automatic")).toHaveLength(1);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ userId: "owner-synthetic", entityType: "backup", action: "created_automatic" });

    const automaticDirectory = join(dataRoot, "backups", "automatic", first.id);
    const databaseCopy = new Database(join(automaticDirectory, "database.sqlite"), { readonly: true, fileMustExist: true });
    try {
      expect(databaseCopy.prepare("SELECT value FROM sample").get()).toEqual({ value: "synthetic" });
    } finally { databaseCopy.close(); }
    const archivedFiles = execFileSync("tar", ["-tzf", join(automaticDirectory, "media.tar.gz")], { encoding: "utf8" });
    expect(archivedFiles.split("\n")).toContain("./synthetic.txt");
  });

  it("does not create a backup before an installation owner exists", async () => {
    const audits: unknown[] = [];
    getDbMock.mockResolvedValue(createDbDouble(null, audits));

    expect(await createDailyLocalBackupIfDue()).toBeNull();
    expect(await listLocalBackups(join(dataRoot, "backups"))).toEqual([]);
    expect(audits).toEqual([]);
  });
});
