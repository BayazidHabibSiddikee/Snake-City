#!/usr/bin/env bash
set -euo pipefail

image="${SNAKECITY_DOCKER_IMAGE:-snakecity:ci}"
container="snakecity-smoke-${RANDOM}-${RANDOM}"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
}
trap cleanup EXIT

timeout "${SNAKECITY_DOCKER_BUILD_TIMEOUT:-300}" docker build --tag "$image" .
docker run --detach --name "$container" --publish 3011:3000 "$image" >/dev/null

for attempt in $(seq 1 30); do
  if curl --fail --silent --show-error http://127.0.0.1:3011/api/healthz > /tmp/snakecity-healthz.json; then
    break
  fi
  if [ "$attempt" = 30 ]; then
    docker logs "$container"
    exit 1
  fi
  sleep 1
done

grep -q '"status":"ok"' /tmp/snakecity-healthz.json
curl --fail --silent --show-error http://127.0.0.1:3011/ >/dev/null
printf 'Docker smoke passed: %s\n' "$image"
