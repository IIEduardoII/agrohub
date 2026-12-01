#!/usr/bin/env bash
set -euo pipefail

lan_ip="${1:?Uso: scripts/generate-lan-certificate.sh <IPv4-da-LAN>}"
python3 - "$lan_ip" <<'PY'
import ipaddress
import sys

try:
    ipaddress.IPv4Address(sys.argv[1])
except ipaddress.AddressValueError:
    raise SystemExit("Informe um endereço IPv4 válido.")
PY

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cert_dir="$repo_dir/certs"
mkdir -p "$cert_dir"
chmod 700 "$cert_dir"

ca_key="$cert_dir/agrohub-lan-ca.key"
ca_cert="$cert_dir/agrohub-lan-ca.crt"
server_key="$cert_dir/agrohub-lan.key"
server_cert="$cert_dir/agrohub-lan.crt"

if [[ -e "$ca_key" || -e "$ca_cert" ]]; then
  if [[ ! -f "$ca_key" || ! -f "$ca_cert" ]]; then
    echo "A CA local está incompleta; restaure ou remova o par CA antes de continuar." >&2
    exit 1
  fi
else
  openssl req -x509 -newkey rsa:4096 -nodes -sha256 -days 3650 \
    -keyout "$ca_key" -out "$ca_cert" \
    -subj "/CN=AgroHub LAN Local CA" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign"
fi

tmp_dir="$(mktemp -d "$cert_dir/.lan-cert.XXXXXX")"
trap 'rm -rf "$tmp_dir"' EXIT
openssl req -new -newkey rsa:2048 -nodes -sha256 \
  -keyout "$tmp_dir/server.key" -out "$tmp_dir/server.csr" \
  -subj "/CN=$lan_ip"
cat > "$tmp_dir/server.ext" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:$lan_ip
EOF
openssl x509 -req -sha256 -days 825 \
  -in "$tmp_dir/server.csr" \
  -CA "$ca_cert" -CAkey "$ca_key" -CAcreateserial \
  -out "$tmp_dir/server.crt" -extfile "$tmp_dir/server.ext"

install -m 600 "$tmp_dir/server.key" "$server_key"
install -m 644 "$tmp_dir/server.crt" "$server_cert"
chmod 600 "$ca_key"
chmod 644 "$ca_cert"
printf 'Certificado TLS gerado para %s. CA para instalar nos dispositivos: %s\n' "$lan_ip" "$ca_cert"
