#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
COMPOSE=(-f docker-compose.yml -f docker-compose.public.yml -f docker-compose.https.yml)
docker compose "${COMPOSE[@]}" --profile tls run --rm certbot renew --quiet
docker compose "${COMPOSE[@]}" exec -T nginx nginx -s reload
