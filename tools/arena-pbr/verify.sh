#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
bash "$root/tools/arena-pbr/generate.sh" "$scratch/generated"
diff -qr "$root/public/assets/arena-pbr" "$scratch/generated"
printf '[application]\nconfig/name="Snake City PBR"\n[rendering]\nrenderer/rendering_method="gl_compatibility"\n' >"$scratch/project.godot"
mkdir -p "$scratch/cache" "$scratch/config" "$scratch/data"
XDG_CACHE_HOME="$scratch/cache" XDG_CONFIG_HOME="$scratch/config" XDG_DATA_HOME="$scratch/data" godot --headless --path "$scratch" --script "$root/tools/arena-pbr/validate.gd" -- "$root/public/assets/arena-pbr"
