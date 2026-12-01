#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
PUBLIC=(-f docker-compose.yml -f docker-compose.public.yml)
HTTPS=(-f docker-compose.yml -f docker-compose.public.yml -f docker-compose.https.yml)

docker compose "${PUBLIC[@]}" up -d app nginx duckdns
docker compose "${PUBLIC[@]}" --profile tls run --rm certbot
docker compose "${HTTPS[@]}" up -d nginx
printf '%s\n' 'Certificado emitido; Nginx foi iniciado com TLS. Configure a renovação periódica com scripts/renew-certificate.sh.'
