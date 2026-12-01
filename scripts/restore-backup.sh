#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
if [[ $# -ne 2 ]]; then
  echo "Uso: scripts/restore-backup.sh <backup.sqlite> <backup-media.tar.gz>" >&2
  exit 2
fi
DB_BACKUP="$(realpath "$1")"
MEDIA_BACKUP="$(realpath "$2")"
python3 "$ROOT/scripts/verify-sqlite.py" "$DB_BACKUP"
python3 - "$MEDIA_BACKUP" <<'PY'
import sys
import tarfile
from pathlib import PurePosixPath
archive = sys.argv[1]
with tarfile.open(archive, "r:gz") as bundle:
    members = bundle.getmembers()
    if not members:
        raise SystemExit("Arquivo de mídia vazio.")
    for member in members:
        path = PurePosixPath(member.name)
        if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != "uploads":
            raise SystemExit(f"Caminho de mídia inseguro: {member.name}")
        if not (member.isfile() or member.isdir()):
            raise SystemExit(f"Tipo de entrada de mídia não permitido: {member.name}")
PY
printf '%s\n' 'ATENÇÃO: o banco e a pasta de fotos atuais serão substituídos. O estado atual será preservado como pré-restauração dentro do volume Docker.'
read -r -p 'Digite RESTAURAR para continuar: ' CONFIRM
[[ "$CONFIRM" == "RESTAURAR" ]] || { echo 'Restauração cancelada.'; exit 1; }
restart_app() {
  docker compose up -d app >/dev/null 2>&1 || true
}
docker compose stop app || true
trap restart_app EXIT
docker compose run --rm --no-deps --user 0:0 \
  -v "${DB_BACKUP}:/restore.sqlite:ro" \
  -v "${MEDIA_BACKUP}:/restore-media.tar.gz:ro" \
  --entrypoint sh app -ec '
set -eu
STAMP="$(date -u +%Y%m%dT%H%M%SZ)-$$"
DB_PATH="${AGROHUB_DB_PATH:-/app/data/db/agrohub.sqlite}"
case "$DB_PATH" in /app/data/*) ;; *) echo "Caminho de banco fora do volume AgroHub: $DB_PATH" >&2; exit 1 ;; esac
STAGE_DIR="/app/data/restore-stage/${STAMP}"
mkdir -p "$(dirname "$DB_PATH")" /app/data/backups "$STAGE_DIR"
python3 /app/scripts/verify-sqlite.py /restore.sqlite
if [ -f "$DB_PATH" ]; then
  sqlite3 "$DB_PATH" ".timeout 5000" ".backup /app/data/backups/pre-restore-${STAMP}.sqlite"
fi
if [ -d /app/data/uploads ]; then
  tar -C /app/data -czf "/app/data/backups/pre-restore-${STAMP}-media.tar.gz" uploads
fi
tar -xzf /restore-media.tar.gz -C "$STAGE_DIR"
test -d "$STAGE_DIR/uploads"
cp /restore.sqlite "$STAGE_DIR/agrohub.sqlite"
python3 /app/scripts/verify-sqlite.py "$STAGE_DIR/agrohub.sqlite"
if [ -d /app/data/uploads ]; then mv /app/data/uploads "/app/data/uploads.pre-restore-${STAMP}"; fi
mv "$STAGE_DIR/uploads" /app/data/uploads
rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"
mv "$STAGE_DIR/agrohub.sqlite" "$DB_PATH"
chown -R node:node /app/data
python3 /app/scripts/verify-sqlite.py "$DB_PATH"
'
docker compose up -d app
trap - EXIT
printf 'Restauração concluída. Cópias pré-restauração foram preservadas dentro do volume Docker.\n'
