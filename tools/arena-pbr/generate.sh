#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
dest="${1:-$root/public/assets/arena-pbr}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$dest"
g++ -std=c++20 -O3 -Wall -Wextra "$root/tools/arena-pbr/generate.cpp" -o "$work/generate"
"$work/generate" "$work"
for input in "$work"/*.ppm; do
  magick "$input" -strip -define png:color-type=2 -define png:exclude-chunks=date,time -depth 8 "$dest/$(basename "$input" .ppm).png"
done
