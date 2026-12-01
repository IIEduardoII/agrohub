#!/usr/bin/env python3
"""Verifica uma cópia SQLite sem modificar o arquivo recebido."""
import sqlite3
import sys
from pathlib import Path

if len(sys.argv) != 2:
    raise SystemExit("Uso: python3 scripts/verify-sqlite.py <arquivo.sqlite>")
path = Path(sys.argv[1]).expanduser().resolve()
if not path.is_file() or path.stat().st_size == 0:
    raise SystemExit(f"Arquivo ausente ou vazio: {path}")
uri = path.as_uri() + "?mode=ro"
with sqlite3.connect(uri, uri=True) as connection:
    integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
    foreign_key_errors = connection.execute("PRAGMA foreign_key_check").fetchall()
    table_count = connection.execute(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    ).fetchone()[0]
if integrity != "ok":
    raise SystemExit(f"Falha no integrity_check: {integrity}")
if foreign_key_errors:
    raise SystemExit(f"Falha em foreign_key_check: {foreign_key_errors[:5]}")
if table_count < 10:
    raise SystemExit(f"Schema incompleto: somente {table_count} tabelas")
print(f"OK: {path} — integridade e relações válidas; {table_count} tabelas.")
