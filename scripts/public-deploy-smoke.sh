#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
compose_file="$repo_root/deploy/docker-compose.public.yml"
caddyfile="$repo_root/deploy/Caddyfile"

echo "Checking public Compose interpolation..."
PUBLIC_DOMAIN=play.example.com \
TLS_CONTACT_EMAIL=ops@example.com \
ARENA_ALLOWED_ORIGINS=https://play.example.com \
docker compose --project-directory "$repo_root" -f "$compose_file" config >/dev/null

echo "Checking Caddy configuration..."
docker run --rm \
  -e PUBLIC_DOMAIN=play.example.com \
  -e TLS_CONTACT_EMAIL=ops@example.com \
  -v "$caddyfile:/etc/caddy/Caddyfile:ro" \
  caddy:2.10-alpine \
  caddy validate --config /etc/caddy/Caddyfile >/dev/null

echo "Public deployment configuration is valid."
