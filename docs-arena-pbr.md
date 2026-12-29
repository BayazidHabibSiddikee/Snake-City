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

### Follow-up: combat pacing and mobile HUD

- Offline combat uses fixed 40 ms simulation steps independent of render skipping, matching the server's 25 Hz simulation interval. A stall may catch up at most 240 ms rather than running a huge batch of simulation steps. Practice shows a Preparing arena state and starts its monotonic countdown after the first draw; software GL drains its initial draw before the countdown and holds that static scene until combat; first graphics setup itself can still be slow.
- Online input packets share a 100 ms minimum interval, even for cast/guard clicks, leaving headroom below the server's 180-messages-per-10s cap. The server expires input after 600 ms, coasts to a stop using existing physics, and resets movement at rematch. This is not server prediction or a guarantee of 100 ms real-world latency.
- Touch movement uses a dedicated pointer-captured pad, releases on pointer cancellation/lost capture, and clears keyboard/touch state on blur or visibility changes. The mobile HUD leaves the middle clear with separate movement and skill controls; desktop radar and keyboard controls remain.
- Regression: fixed-step tests cover 60/30/20 Hz and capped catch-up; input pacing covers 60/120/240 Hz with continuous action requests. The server WebSocket test verifies that stale input decays to rest. The browser verification script uses an actual local production server plus two Chromium clients, simulated landscape dimensions and CDP touch, then holds an active online match while repeatedly casting. Software WebGL is significantly slower than a physical GPU; no device FPS or physical touch claim.

### Follow-up: camera clearance and graphics profiles

- The per-player camera snaps to an unobstructed initial viewpoint. It checks the line from the fighter's torso to the candidate camera against conservative obstacle cylinders (including terrain elevation, decorative caps and bases). If a pillar blocks the view, it chooses a closer, higher camera; smooth return is allowed only if the interpolated view is clear. The camera's horizontal viewing direction stays fixed, preserving keyboard and touch movement orientation. This is an approximate static-map clearance check, not a guarantee against every animated effect or other fighter.
- The lobby's **Customize fighter & arena → Graphics quality** stores one device-local choice: Auto, Smooth or Cinematic. Auto chooses Smooth for software rendering or coarse touch pointers. Smooth caps raster area at 800,000 pixels, uses 56 terrain segments per axis (vs. 112), 40% of decorative map particles, and disables image-based environment lighting and shadows. Cinematic restores full terrain/particles/environment and hardware shadows, with a 2.5-million-pixel raster cap; software shadows remain disabled. Both use the baked PBR texture sets and identical gameplay geometry/rules.
- Changes apply when entering battle; no WebGL context is created just to view the lobby. PBR textures are requested before the offline practice warm-up draw instead of first entering an untextured shader pass. Camera clearance and graphics budget tests cover all 32 spawn points and simulated high-density displays. Use `node scripts/verify-arena-graphics.mjs` with the local Chromium CDP and production server to compare real raster and triangle workloads and check saved preferences. Software browser startup and throughput are not physical device measurements.
- Map-switch screenshots also exposed a retained spell-burst pool from prior fights. Round transitions now clear projectiles, impact meshes, spawn-ID sets and active GPU burst slots while retaining reusable allocations. Particle pixel-ratio uniforms honor fractional render resolutions instead of enlarging effects when Smooth is selected.
