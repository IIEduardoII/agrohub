#!/usr/bin/env bash
set -Eeuo pipefail
if ! command -v tailscale >/dev/null 2>&1; then
  echo 'Tailscale não está instalado neste host. Consulte README.md; este script não instala nem autentica a máquina.' >&2
  exit 1
fi
if ! tailscale status >/dev/null 2>&1; then
  echo 'Autentique este host na sua tailnet primeiro com: sudo tailscale up' >&2
  exit 1
fi
# Nginx do Compose base escuta em 127.0.0.1:8080; Serve publica HTTPS só na tailnet.
sudo tailscale serve --bg http://127.0.0.1:8080
tailscale serve status
