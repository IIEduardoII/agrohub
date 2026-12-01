import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const NativeDatabase = (() => {
  try {
    const Database = require("better-sqlite3") as new (path: string) => { close(): void; exec(sql: string): void; prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown }; pragma(value: string): unknown };
    new Database(":memory:").close();
    return Database;
  }
  catch { return null; }
})();

(NativeDatabase ? describe : describe.skip)("workspace migration", () => {
  it("adds and rolls back farm geometry without deleting existing farms", () => {
    const db = new NativeDatabase!(":memory:");
    const migration = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");
    try {
      db.exec("CREATE TABLE agrohub_farms (id TEXT PRIMARY KEY, name TEXT NOT NULL, region TEXT, created_by TEXT NOT NULL, workspace_id TEXT, archived_at INTEGER, created_at INTEGER)");
      db.prepare("INSERT INTO agrohub_farms (id, name, created_by) VALUES (?, ?, ?)").run("farm-legacy", "Fazenda antiga", "owner");
      db.exec(migration("0015_farm_boundaries.sql"));
      expect(db.prepare("SELECT id, coordinates FROM agrohub_farms WHERE id = ?").get("farm-legacy")).toEqual({ id: "farm-legacy", coordinates: null });
      const ring = JSON.stringify([[-20, -50], [-20, -49.99], [-19.99, -49.99]]);
      db.prepare("UPDATE agrohub_farms SET coordinates = ? WHERE id = ?").run(ring, "farm-legacy");
      expect(db.prepare("SELECT coordinates FROM agrohub_farms WHERE id = ?").get("farm-legacy")).toEqual({ coordinates: ring });
      db.exec(migration("0015_farm_boundaries.down.sql"));
      expect((db.pragma("table_info(agrohub_farms)") as { name: string }[]).some(column => column.name === "coordinates")).toBe(false);
      expect(db.prepare("SELECT id, name FROM agrohub_farms WHERE id = ?").get("farm-legacy")).toEqual({ id: "farm-legacy", name: "Fazenda antiga" });
    } finally { db.close(); }
  });

  it("backfills existing records, scopes new writes, and can roll back without deleting domain data", () => {
    const db = new NativeDatabase!(":memory:");
    db.pragma("foreign_keys = ON");
    const migration = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");
    const runSql = (sql: string) => { for (const statement of sql.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean)) db.exec(statement); };
    try {
      for (const file of ["0000_volatile_lockjaw.sql", "0001_regular_raza.sql", "0002_reflective_network.sql", "0003_swift_tenebrous.sql", "0004_ancient_apocalypse.sql"]) runSql(migration(file));

      const owner = "owner-test"; const worker = "worker-test"; const farm = "farm-test"; const field = "field-test"; const now = Date.now();
      const addUser = db.prepare("INSERT INTO agrohub_users (id, name, email, password_hash, role, farm_id, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)");
      addUser.run(owner, "Test owner", "owner@workspace.test", "not-a-real-password", "owner", farm, now);
      addUser.run(worker, "Test worker", "worker@workspace.test", "not-a-real-password", "user", farm, now);
      db.prepare("INSERT INTO agrohub_farms (id, name, region, created_by, created_at) VALUES (?, ?, NULL, ?, ?)").run(farm, "Synthetic farm", owner, now);
      db.prepare("INSERT INTO agrohub_fields (id, farm_id, name, area_hectares, crop, coordinates, status, created_at) VALUES (?, ?, ?, 4, 'Soja', '[]', 'unvisited', ?)").run(field, farm, "Field 1", now);
      db.prepare("INSERT INTO agrohub_assignments (id, user_id, field_id, assigned_by, created_at) VALUES ('assignment-test', ?, ?, ?, ?)").run(worker, field, owner, now);
      db.prepare("INSERT INTO agrohub_user_permissions (id, farm_id, user_id, capability, allowed, changed_by, updated_at) VALUES ('permission-test', ?, ?, 'finance.read', 1, ?, ?)").run(farm, worker, owner, now);

      runSql(migration("0005_great_bastion.sql"));
      db.prepare("INSERT INTO agrohub_sessions (token_hash, user_id, expires_at, created_at) VALUES ('synthetic-session', ?, ?, ?)").run(owner, now + 60000, now);
      expect(db.prepare("SELECT id FROM agrohub_workspaces").get()).toEqual({ id: farm });
      expect(db.prepare("SELECT workspace_id FROM agrohub_farms WHERE id = ?").get(farm)).toEqual({ workspace_id: farm });
      expect(db.prepare("SELECT workspace_id FROM agrohub_users WHERE id = ?").get(owner)).toEqual({ workspace_id: farm });
      expect(db.prepare("SELECT workspace_id FROM agrohub_users WHERE id = ?").get(worker)).toEqual({ workspace_id: farm });
      expect(db.prepare("SELECT workspace_id FROM agrohub_fields WHERE id = ?").get(field)).toEqual({ workspace_id: farm });
      expect(db.prepare("SELECT workspace_id FROM agrohub_assignments WHERE id = 'assignment-test'").get()).toEqual({ workspace_id: farm });
      expect(db.prepare("SELECT workspace_id FROM agrohub_user_permissions WHERE id = 'permission-test'").get()).toEqual({ workspace_id: farm });

      db.prepare("INSERT INTO agrohub_fields (id, farm_id, name, area_hectares, crop, coordinates, status, created_at) VALUES ('field-trigger-test', ?, 'Field 2', 2, 'Milho', '[]', 'unvisited', ?)").run(farm, now);
      expect(db.prepare("SELECT workspace_id FROM agrohub_fields WHERE id = 'field-trigger-test'").get()).toEqual({ workspace_id: farm });
      runSql(migration("0006_next_ultimatum.sql"));
      expect(db.prepare("SELECT role, default_farm_id FROM agrohub_memberships WHERE user_id = ? AND workspace_id = ?").get(owner, farm)).toEqual({ role: "owner", default_farm_id: farm });
      expect(db.prepare("SELECT role, default_farm_id FROM agrohub_memberships WHERE user_id = ? AND workspace_id = ?").get(worker, farm)).toEqual({ role: "user", default_farm_id: farm });
      expect(db.prepare("SELECT workspace_id, farm_id FROM agrohub_sessions WHERE token_hash = 'synthetic-session'").get()).toEqual({ workspace_id: farm, farm_id: farm });
      db.prepare("INSERT INTO agrohub_workspaces (id, name, created_by, created_at) VALUES ('workspace-second', 'Second', ?, ?)").run(owner, now);
      db.prepare("INSERT INTO agrohub_farms (id, name, region, created_by, workspace_id, created_at) VALUES ('farm-second', 'Second farm', NULL, ?, 'workspace-second', ?)").run(owner, now);
      db.prepare("INSERT INTO agrohub_memberships (user_id, workspace_id, role, default_farm_id, joined_by, created_at) VALUES (?, 'workspace-second', 'admin', 'farm-second', ?, ?)").run(worker, owner, now);
      db.prepare("INSERT INTO agrohub_memberships (user_id, workspace_id, role, default_farm_id, joined_by, created_at) VALUES (?, 'workspace-second', 'owner', 'farm-second', ?, ?)").run(owner, owner, now);
      expect(db.prepare("SELECT count(*) AS count FROM agrohub_memberships WHERE user_id = ?").get(worker)).toEqual({ count: 2 });
      db.prepare("INSERT INTO agrohub_users (id, name, email, password_hash, role, farm_id, workspace_id, active, created_at) VALUES ('new-member', 'New', 'new@workspace.test', 'synthetic', 'user', 'farm-second', 'workspace-second', 1, ?)").run(now);
      expect(db.prepare("SELECT role, default_farm_id FROM agrohub_memberships WHERE user_id = 'new-member' AND workspace_id = 'workspace-second'").get()).toEqual({ role: "user", default_farm_id: "farm-second" });
      runSql(migration("0007_broken_purifiers.sql"));
      expect(db.prepare("SELECT email_verified_at FROM agrohub_users WHERE id = ?").get(owner)).toEqual({ email_verified_at: now });
      db.prepare("INSERT INTO agrohub_users (id, name, email, password_hash, role, active, pending_farm_name, created_at) VALUES ('pending-owner', 'Pending', 'pending@workspace.test', 'synthetic', 'owner', 0, 'Pending farm', ?)").run(now);
      expect(() => db.prepare("INSERT INTO agrohub_users (id, name, email, password_hash, role, active, pending_farm_name, created_at) VALUES ('pending-owner-2', 'Pending 2', 'pending2@workspace.test', 'synthetic', 'owner', 0, 'Pending farm 2', ?)").run(now)).toThrow();
      expect(db.pragma("foreign_key_check")).toEqual([]);

      runSql(migration("0008_chilly_the_captain.sql"));
      db.prepare("UPDATE agrohub_farms SET archived_at = ? WHERE id = ?").run(now, farm);
      expect(db.prepare("SELECT archived_at FROM agrohub_farms WHERE id = ?").get(farm)).toEqual({ archived_at: now });
      expect(db.prepare("SELECT id FROM agrohub_fields WHERE id = ?").get(field)).toEqual({ id: field });
      runSql(migration("0008_chilly_the_captain.down.sql"));

      db.prepare("INSERT INTO agrohub_seasons (id, farm_id, field_id, created_by, crop, name, started_at, created_at) VALUES ('legacy-season', ?, ?, ?, 'Soja', 'Safra antiga', ?, ?)").run(farm, field, owner, now, now);
      db.prepare("INSERT INTO agrohub_harvests (id, farm_id, field_id, season_id, created_by, quantity_kg, harvested_at, created_at) VALUES ('legacy-harvest', ?, ?, 'legacy-season', ?, 100, ?, ?)").run(farm, field, owner, now, now);
      db.prepare("INSERT INTO agrohub_finance_entries (id, farm_id, field_id, created_by, kind, category, description, amount_cents, occurred_at, created_at) VALUES ('legacy-finance', ?, ?, ?, 'expense', 'Insumos', 'Registro sintético', 1000, ?, ?)").run(farm, field, owner, now, now);
      runSql(migration("0009_high_silverclaw.sql"));
      expect(db.prepare("SELECT updated_at FROM agrohub_seasons WHERE id = 'legacy-season'").get()).toEqual({ updated_at: now });
      expect(db.prepare("SELECT updated_at FROM agrohub_harvests WHERE id = 'legacy-harvest'").get()).toEqual({ updated_at: now });
      runSql(migration("0009_high_silverclaw.down.sql"));

      runSql(migration("0010_nervous_agent_zero.sql"));
      expect(db.prepare("SELECT updated_at, season_id, voided_at, void_reason FROM agrohub_finance_entries WHERE id = 'legacy-finance'").get()).toEqual({ updated_at: now, season_id: null, voided_at: null, void_reason: null });
      db.prepare("UPDATE agrohub_finance_entries SET season_id = 'legacy-season' WHERE id = 'legacy-finance'").run();
      runSql(migration("0011_talented_shaman.sql"));
      db.prepare("INSERT INTO agrohub_invitations (id, workspace_id, farm_id, email, role, token_hash, expires_at, created_by, created_at, last_sent_at) VALUES ('invite-test', ?, ?, 'invite@workspace.test', 'user', 'hashed-token', ?, ?, ?, ?)").run(farm, farm, now + 604800000, owner, now, now);
      expect(db.prepare("SELECT email, role FROM agrohub_invitations WHERE id = 'invite-test'").get()).toEqual({ email: "invite@workspace.test", role: "user" });
      runSql(migration("0012_flawless_zombie.sql"));
      runSql(migration("0013_spotty_skaar.sql"));
      runSql(migration("0014_outstanding_spectrum.sql"));
      runSql(migration("0016_workspace_ownership.sql"));
      expect(db.prepare("SELECT workspace_id, primary_owner_id FROM agrohub_workspace_ownership WHERE workspace_id = ?").get(farm)).toEqual({ workspace_id: farm, primary_owner_id: owner });
      expect(db.prepare("SELECT workspace_id, primary_owner_id FROM agrohub_workspace_ownership WHERE workspace_id = 'workspace-second'").get()).toEqual({ workspace_id: "workspace-second", primary_owner_id: owner });
      runSql(migration("0016_workspace_ownership.down.sql"));
      expect(db.prepare("SELECT id, name FROM agrohub_workspaces WHERE id = ?").get(farm)).toEqual({ id: farm, name: "Synthetic farm" });
      db.prepare("INSERT INTO agrohub_tasks (id, workspace_id, farm_id, field_id, created_by, title, status, created_at, updated_at, repeat_group_id, repeat_rule, repeat_start_at, repeat_index, repeat_count) VALUES ('task-recurrence-test', ?, ?, ?, ?, 'Synthetic recurring task', 'open', ?, ?, 'series-test', 'weekly', ?, 1, 2)").run(farm, farm, field, owner, now, now, now);
      db.prepare("UPDATE agrohub_tasks SET deleted_at = ? WHERE id = 'task-recurrence-test'").run(now);
      expect(db.prepare("SELECT deleted_at FROM agrohub_tasks WHERE id = 'task-recurrence-test'").get()).toEqual({ deleted_at: now });
      runSql(migration("0014_outstanding_spectrum.down.sql"));
      expect(db.prepare("SELECT repeat_rule, repeat_index, repeat_count FROM agrohub_tasks WHERE id = 'task-recurrence-test'").get()).toEqual({ repeat_rule: "weekly", repeat_index: 1, repeat_count: 2 });
      runSql(migration("0013_spotty_skaar.down.sql"));
      runSql(migration("0012_flawless_zombie.down.sql"));
      expect(db.prepare("SELECT id, title FROM agrohub_tasks WHERE id = 'task-recurrence-test'").get()).toEqual({ id: "task-recurrence-test", title: "Synthetic recurring task" });
      runSql(migration("0011_talented_shaman.down.sql"));
      expect(db.prepare("SELECT id, amount_cents FROM agrohub_finance_entries WHERE id = 'legacy-finance'").get()).toEqual({ id: "legacy-finance", amount_cents: 1000 });
      runSql(migration("0010_nervous_agent_zero.down.sql"));
      expect(db.prepare("SELECT id, amount_cents FROM agrohub_finance_entries WHERE id = 'legacy-finance'").get()).toEqual({ id: "legacy-finance", amount_cents: 1000 });

      runSql(migration("0007_broken_purifiers.down.sql"));
      expect(db.prepare("SELECT id FROM agrohub_users WHERE id = 'pending-owner'").get()).toEqual({ id: "pending-owner" });
      runSql(migration("0006_next_ultimatum.down.sql"));
      expect(db.prepare("SELECT id FROM agrohub_farms WHERE id = 'farm-second'").get()).toEqual({ id: "farm-second" });
      runSql(migration("0005_great_bastion.down.sql"));
      expect(db.prepare("SELECT id FROM agrohub_fields WHERE id = ?").get(field)).toEqual({ id: field });
      expect(db.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
    } finally {
      db.close();
    }
  });
});
