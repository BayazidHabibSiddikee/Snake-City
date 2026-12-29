# Arena PBR / native offline asset pipeline

## Design
All four arenas now use physically based albedo, OpenGL tangent normals, and
packed ambient occlusion / roughness / metalness (RGB). Weathered stone
provides shared detail on obstacles; ice uses the ice material. The terrain
retains its original vertex-color palette and authoritative heightfield.
The flat, runtime-painted 512px canvas was removed from the map-building path.
PBR assets are 256px tiles to avoid large mobile textures. Only the current
arena loads its two texture sets (each three maps). The entire 15-image
source asset collection is under 1 MiB; texture sampling and decoded GPU
allocation differ from compressed download size. Maps retain a color-only
fallback when texture loading fails.

`tools/arena-pbr/generate.cpp` uses periodic noise, periodic Voronoi cracks,
ice strata and worn paving relief. C++20 performs the work offline; `generate.sh`
compiles it and converts PPM into stripped PNG with ImageMagick. There is no
runtime C++ binary, no paid compute, no imported third-party material asset.
`verify.sh` regenerates and byte-compares the textures, then loads them in
Godot 4.8 using genuine StandardMaterial3D channel assignments and mipmaps.
The optional Godot inspection scene from `validate.gd` is local, not shipped.

Static arena cover meshes are transformed into root-local buffers and merged
by shared material. Terrain, instanced skeletons, particles and animated
brazier flames remain separate. Bounds and source collision definitions are
unchanged. An incompatible geometry falls back to individual meshes.

## Verified results
| Map | Static obstacle meshes before | After | Sampled total render calls |
|---|---:|---:|---:|
| Crimson Buried Graveyard | 78 | 5 | 67 |
| Nether Soul Foundry | 28 | 3 | 61 |
| Glacial Bone Ridge | 20 | 2 | 61 |
| Bloodstone Pagoda Gorge | 38 | 3 | 62 |

All four maps were rendered by actual Chromium software WebGL with the
PBR textures loaded and reviewed. Static mesh count reduction (164 to 13,
92.1%) is the structural batching result; the total render calls are samples
from complete post-change scenes, not a before/after FPS comparison.

- `bash tools/arena-pbr/verify.sh`: deterministic C++ regeneration and
  Godot compatibility validation; normal vector error < 0.006, each map
  has nonconstant roughness.
- `npm run lint`, `npm test` (311 passed), `npm run build`,
  `node scripts/verify-browser-relay.mjs`: passed.
- `node scripts/verify-arena-pbr.mjs`: actual localhost WebGL workflow using
  Chromium SwiftShader, 960×640, map switching and PBR loading, screenshots.
- Release preflight now checks exact origins, bounded resource configuration
  and no public relay. See RELEASE.md for physical device, signing, hosting
  and legal/operator checks still required. Source-only; no deployment.
