#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
vite_bin="$script_dir/../node_modules/.bin/vite"
demo_port=${AGROHUB_DEMO_PORT:-4173}

if [ ! -x "$vite_bin" ]; then
  printf '%s\n' 'Vite não está disponível em node_modules/.bin. Use a instalação local já preparada ou Docker Compose.' >&2
  exit 1
fi

case "$demo_port" in
  ''|*[!0-9]*)
    printf '%s\n' 'AGROHUB_DEMO_PORT deve ser uma porta numérica.' >&2
    exit 2
    ;;
esac

exec "$vite_bin" --host 127.0.0.1 --port "$demo_port" --strictPort
