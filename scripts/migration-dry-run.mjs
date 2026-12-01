#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");
const args = process.argv.slice(2);
const value = name => {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
};

if (!args.includes("--dry-run") || args.includes("--execute")) {
  console.error("Este utilitário é somente leitura. Use --dry-run; execução remota ainda não está habilitada.");
  process.exit(2);
}

const databasePath = value("--database");
if (!databasePath || !existsSync(databasePath)) {
  console.error("Informe um backup SQLite existente com --database <arquivo>.");
  process.exit(2);
}
const mediaRoot = value("--uploads-root");
const mediaTar = value("--media-tar");
if (mediaRoot && mediaTar) {
  console.error("Escolha somente uma fonte de mídia: --uploads-root ou --media-tar.");
  process.exit(2);
}

const database = new Database(resolve(databasePath), { readonly: true, fileMustExist: true });
const knownTables = [
  "agrohub_users", "agrohub_farms", "agrohub_fields", "agrohub_assignments",
  "agrohub_occurrences", "agrohub_photos", "agrohub_references",
  "agrohub_treatments", "agrohub_audit", "agrohub_sessions", "users",
];
const available = new Set(database.prepare("select name from sqlite_master where type = 'table'").all().map(row => row.name));
const counts = Object.fromEntries(knownTables.filter(table => available.has(table)).map(table => [
  table,
  database.prepare(`select count(*) as count from "${table}"`).get().count,
]));
const integrity = database.pragma("integrity_check", { simple: true });
const foreignKeyViolations = database.pragma("foreign_key_check");
const dbSha256 = createHash("sha256").update(readFileSync(resolve(databasePath))).digest("hex");

let photos = { referenced: 0, verified: null, missing: null, hashMismatches: null, bytes: null };
if (available.has("agrohub_photos")) {
  const rows = database.prepare("select object_key, sha256 from agrohub_photos").all();
  photos = { referenced: rows.length, verified: 0, missing: 0, hashMismatches: 0, bytes: 0 };
  if (mediaRoot || mediaTar) {
    const root = mediaRoot ? resolve(mediaRoot) : null;
    for (const row of rows) {
      const key = String(row.object_key);
      if (!key.startsWith("occurrences/") || key.split("/").some(part => !part || part === "." || part === "..")) {
        photos.missing++;
        continue;
      }
      let bytes;
      try {
        if (root) {
          const path = resolve(root, key);
          if (!path.startsWith(`${root}${sep}`) || !existsSync(path) || !statSync(path).isFile()) throw new Error("missing");
          bytes = readFileSync(path);
        } else {
          bytes = execFileSync("tar", ["-xOzf", resolve(mediaTar), "--", `uploads/${key}`], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 3 * 1024 * 1024 });
        }
      } catch {
        photos.missing++;
        continue;
      }
      photos.bytes += bytes.length;
      if (createHash("sha256").update(bytes).digest("hex") !== row.sha256) photos.hashMismatches++;
      else photos.verified++;
    }
  }
}

const report = {
  mode: "dry-run",
  sourceModified: false,
  remoteModified: false,
  database: { bytes: statSync(databasePath).size, sha256: dbSha256, integrity, foreignKeyViolations: foreignKeyViolations.length },
  rowsByTable: counts,
  media: photos,
  notes: [
    "Passwords and SQLite sessions are excluded from data import; account migration needs a separately validated Supabase Auth flow.",
    "The report contains counts and hashes only; it does not emit names, emails, notes, GPS, object keys, or image content.",
    "This command performs no network access and does not implement remote import.",
  ],
};
database.close();
console.log(JSON.stringify(report, null, 2));

if (integrity !== "ok" || foreignKeyViolations.length > 0 || photos.missing > 0 || photos.hashMismatches > 0) process.exitCode = 1;
