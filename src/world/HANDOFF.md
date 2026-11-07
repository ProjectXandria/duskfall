# WORLD/CITY workstream — HANDOFF

## Files
- `src/world/index.ts` — `buildWorld(scene, tier, rng): WorldAPI` + `WorldAPI` interface
- `src/world/textures.ts` — procedural canvas texture generators (brick, asphalt,
  concrete, corrugated, chain-link, windows, water streak, signage, sky, sun, wood)
- `src/world/HANDOFF.md` — this file

## Exact exports
`buildWorld(scene: THREE.Scene, tier: TierConfig, rng: RNG): WorldAPI` and
`interface WorldAPI extends Updateable` with `group`, `colliders: AABB[]`,
`groundHeight(x,z)`, `bounds {minX:-160,maxX:160,minZ:-160,maxZ:60}`,
`playerSpawn (0,0,20)`, `questGiverSpawn (-38,0,-18)`,
`gangCampSpawns` (5), `crateYardSpawns` (3), `waterLevel = 0`.

## Draw calls: 22 on both tiers (target ≤60)
| # | Object | Calls |
|---|--------|-------|
| 1 | Sky dome (inverted sphere, gradient canvas) | 1 |
| 2 | Sun disc sprite | 1 |
| 3 | Ground plane | 1 |
| 4 | Water plane (specular + animated streak) | 1 |
| 5 | Concrete bucket (pier + aprons + sidewalks, merged) | 1 |
| 6 | Roads (merged asphalt strips) | 1 |
| 7 | Warehouses (merged brick) | 1 |
| 8–10 | Painted signage planes (TRI-STATE / PIER 9 / DUSKFALL DOCKS) | 3 |
| 11 | Warehouse lit-window strips (merged) | 1 |
| 12 | Containers (InstancedMesh, per-instance color) | 1 |
| 13 | Steel bucket (2 cranes, lamp poles, doors, roof caps, fence posts, merged) | 1 |
| 14 | Chain-link fences (merged, alphaTest cutout) | 1 |
| 15 | Barrels (instanced) | 1 |
| 16 | Tires (instanced) | 1 |
| 17 | Crates (instanced) | 1 |
| 18 | Lamp bulbs (instanced, amber) | 1 |
| 19 | Car bodies (merged, vertex colors) | 1 |
| 20 | Car wheels (merged) | 1 |
| 21 | NO TRESPASSING boards (merged) | 1 |
| 22 | Skyline (merged, emissive windows) | 1 |

Scatter counts scale with `tier.propDensity` (barrels/tires/crates only);
containers, lamps, cars, fences are fixed. `update()` only advances
`waterTex.offset.x` — no per-frame allocation (module-scope temps reused).

## Verification
- `tsc --noEmit` clean.
- Headless smoke (node, stubbed canvas): both tiers build, 22 calls, 53 colliders,
  `update()` runs 60 frames, rebuild-with-same-seed is deterministic, all 10 spawn
  points are clear of colliders, `groundHeight` returns 0 land / -2 water+OOB.

## Deviations from BRIEF.md
1. **Merge helper**: BRIEF said "avoid the addons import, write a tiny merge helper";
   the task message explicitly allowed `mergeGeometries` from
   `three/addons/utils/BufferGeometryUtils.js` — used the addons import.
2. **`groundHeight`**: BRIEF's interface comment said "-0.5 pier edge safe"; the task
   specified `-2` in the water region (z>60) so NPCs never path there — used -2.
3. **Signage**: walls merged into 1 call + 3 separate sign quads (4 calls total)
   instead of sign-on-wall texture, so roofs don't show mirrored text.
4. **Container grid** starts at x=8 so `playerSpawn (0,0,20)` is guaranteed clear.
5. Skyline/sky/sun materials have `fog:false` (FogExp2 0.0038 would wash them out
   at 300–400m); water and all ground geometry keep fog.

## Notes for main
- Sky dome radius is 700; set camera `far >= 1500`.
- `castShadow`/`receiveShadow` flags are set on meshes; `tier.shadows` gates the
  directional light's shadow map (2048). Renderer config is yours.
- Colliders: warehouses, container stacks, crane bases, 6 cars, fence runs.
  Tiny props (barrels/tires/crates/signs) intentionally skipped.
