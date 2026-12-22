#!/usr/bin/env bash
set -euo pipefail

# Generate LAN HTTPS certificates into an absolute host directory for FAMS.
# Usage:
#   ./scripts/generate-certs.sh /opt/fams/certs 192.168.1.50 fams.local
#
# Prefers mkcert (for trusted certs on Linux, iPhone, and Android).
# Falls back to OpenSSL self-signed certificate if mkcert is not installed.

CERTS_DIR="${1:-/opt/fams/certs}"
SERVER_IP="${2:-}"
HOSTNAME_ALT="${3:-fams.local}"

if [[ "$CERTS_DIR" != /* ]]; then
  echo "Error: CERTS_DIR must be an absolute host path (example: /opt/fams/certs)." >&2
  exit 1
fi

if [[ -z "$SERVER_IP" ]]; then
  SERVER_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
fi

if [[ -z "$SERVER_IP" ]]; then
  echo "Error: Could not detect LAN IP. Pass it as the second argument." >&2
  echo "Usage: $0 /opt/fams/certs <LAN_IP> [hostname]" >&2
  exit 1
fi

mkdir -p "$CERTS_DIR"

CERT_FILE="$CERTS_DIR/cert.pem"
KEY_FILE="$CERTS_DIR/key.pem"

if command -v mkcert >/dev/null 2>&1; then
  echo "Generating trusted LAN certificate with mkcert..."
  mkcert -install
  mkcert -cert-file "$CERT_FILE" -key-file "$KEY_FILE" \
    "$SERVER_IP" "$HOSTNAME_ALT" localhost 127.0.0.1 ::1
  echo ""
  echo "Root CA location (install this on iPhone/Android to trust HTTPS):"
  echo "  $(mkcert -CAROOT)/rootCA.pem"
else
  echo "mkcert not found; generating OpenSSL self-signed certificate..."
  echo "Tip: For seamless iPhone/Android PWA install, install mkcert instead."
  openssl req -x509 -nodes -newkey rsa:2048 \
    -days 825 \
    -keyout "$KEY_FILE" \
    -out "$CERT_FILE" \
    -subj "/CN=${HOSTNAME_ALT}" \
    -addext "subjectAltName=IP:${SERVER_IP},DNS:${HOSTNAME_ALT},DNS:localhost,IP:127.0.0.1"
fi

# Ensure container UID 1000 (node) can read the mounted cert and key read-only
chmod 644 "$CERT_FILE"
chmod 644 "$KEY_FILE"

echo ""
echo "Created:"
echo "  $CERT_FILE"
echo "  $KEY_FILE"
echo "Set CERTS_DIR=$CERTS_DIR in your .env or Portainer stack environment variables."
