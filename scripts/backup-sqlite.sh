#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DB_NAME="agrohub-${STAMP}.sqlite"
MEDIA_NAME="agrohub-${STAMP}-media.tar.gz"
DB_CONTAINER_PATH="/app/data/backups/${DB_NAME}"
MEDIA_CONTAINER_PATH="/app/data/backups/${MEDIA_NAME}"
mkdir -p "$ROOT/backups"
docker compose exec -T app sh -ec 'mkdir -p /app/data/backups /app/data/uploads'
docker compose exec -T app sh -ec "sqlite3 \"\${AGROHUB_DB_PATH:-/app/data/db/agrohub.sqlite}\" '.timeout 5000' '.backup ${DB_CONTAINER_PATH}'"
docker compose exec -T app tar -C /app/data -czf "$MEDIA_CONTAINER_PATH" uploads
docker compose cp "app:${DB_CONTAINER_PATH}" "$ROOT/backups/${DB_NAME}"
docker compose cp "app:${MEDIA_CONTAINER_PATH}" "$ROOT/backups/${MEDIA_NAME}"
python3 "$ROOT/scripts/verify-sqlite.py" "$ROOT/backups/${DB_NAME}"
tar -tzf "$ROOT/backups/${MEDIA_NAME}" >/dev/null
printf 'Backup SQLite salvo em %s\nMídia salva em %s\n' "$ROOT/backups/${DB_NAME}" "$ROOT/backups/${MEDIA_NAME}"
