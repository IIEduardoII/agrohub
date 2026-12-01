import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const NativeDatabase = (() => {
  try {
    const Database = require("better-sqlite3") as new (path: string) => {
      close(): void;
      exec(sql: string): void;
      prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown };
      pragma(value: string): unknown;
    };
    new Database(":memory:").close();
    return Database;
  } catch {
    return null;
  }
})();

(NativeDatabase ? describe : describe.skip)("recent SQLite migrations", () => {
  const migration = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");
  const runSql = (db: InstanceType<NonNullable<typeof NativeDatabase>>, sql: string) => {
    for (const statement of sql.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean)) db.exec(statement);
  };

  it("adds and rolls back document trash metadata while preserving document and parent data", () => {
    const db = new NativeDatabase!(":memory:");
    db.pragma("foreign_keys = ON");
    try {
      db.exec("CREATE TABLE agrohub_workspaces (id TEXT PRIMARY KEY)");
      db.exec("CREATE TABLE agrohub_occurrences (id TEXT PRIMARY KEY)");
      db.prepare("INSERT INTO agrohub_workspaces (id) VALUES (?)").run("workspace-synthetic");
      db.prepare("INSERT INTO agrohub_occurrences (id) VALUES (?)").run("occurrence-synthetic");

      runSql(db, migration("0020_occurrence_documents.sql"));
      db.prepare(`INSERT INTO agro_occurrence_documents
        (id, workspace_id, occurrence_id, object_key, display_name, size_bytes, sha256, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run("document-synthetic", "workspace-synthetic", "occurrence-synthetic", "synthetic/document.pdf", "documento.pdf", 12, "a".repeat(64), 100);
      runSql(db, migration("0021_occurrence_document_trash.sql"));
      db.prepare("UPDATE agro_occurrence_documents SET deleted_at = ? WHERE id = ?").run(200, "document-synthetic");

      runSql(db, migration("0021_occurrence_document_trash.down.sql"));
      const columnsAfterTrashRollback = (db.pragma("table_info(agro_occurrence_documents)") as { name: string }[]).map(column => column.name);
      expect(columnsAfterTrashRollback).not.toContain("deleted_at");
      expect(db.prepare("SELECT id, workspace_id, occurrence_id, object_key, display_name, size_bytes, sha256, created_at FROM agro_occurrence_documents WHERE id = ?").get("document-synthetic"))
        .toEqual({ id: "document-synthetic", workspace_id: "workspace-synthetic", occurrence_id: "occurrence-synthetic", object_key: "synthetic/document.pdf", display_name: "documento.pdf", size_bytes: 12, sha256: "a".repeat(64), created_at: 100 });

      runSql(db, migration("0020_occurrence_documents.down.sql"));
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agro_occurrence_documents'").get()).toBeUndefined();
      expect(db.prepare("SELECT id FROM agrohub_workspaces WHERE id = ?").get("workspace-synthetic")).toEqual({ id: "workspace-synthetic" });
      expect(db.prepare("SELECT id FROM agrohub_occurrences WHERE id = ?").get("occurrence-synthetic")).toEqual({ id: "occurrence-synthetic" });
      expect(db.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("adds and rolls back membership sector without deleting the membership", () => {
    const db = new NativeDatabase!(":memory:");
    try {
      db.exec("CREATE TABLE agrohub_memberships (user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (user_id, workspace_id))");
      db.prepare("INSERT INTO agrohub_memberships (user_id, workspace_id, role) VALUES (?, ?, ?)").run("user-synthetic", "workspace-synthetic", "user");
      runSql(db, migration("0022_membership_sector.sql"));
      db.prepare("UPDATE agrohub_memberships SET sector = ? WHERE user_id = ? AND workspace_id = ?").run("campo", "user-synthetic", "workspace-synthetic");
      expect(db.prepare("SELECT sector FROM agrohub_memberships WHERE user_id = ? AND workspace_id = ?").get("user-synthetic", "workspace-synthetic")).toEqual({ sector: "campo" });

      runSql(db, migration("0022_membership_sector.down.sql"));
      const columns = (db.pragma("table_info(agrohub_memberships)") as { name: string }[]).map(column => column.name);
      expect(columns).not.toContain("sector");
      expect(db.prepare("SELECT user_id, workspace_id, role FROM agrohub_memberships WHERE user_id = ? AND workspace_id = ?").get("user-synthetic", "workspace-synthetic"))
        .toEqual({ user_id: "user-synthetic", workspace_id: "workspace-synthetic", role: "user" });
      expect(db.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  });
});
