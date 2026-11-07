# WS-A (world) — Graphics Wave 4 Handoff

Scope: `src/world/textures.ts` + `src/world/index.ts` only. No exported
signatures changed (`buildWorld`, `WorldAPI` incl. `lampPositions`,
`colliders`, spawns all untouched). No gameplay, collider, or prop-placement
changes; prop rng streams (`propRng` and all `SALTS.props + n` sub-streams)
are consumed in exactly the same order as Wave 3, so the world layout is
bit-identical. Texture rng (`texRng`) draw *counts* per painter are preserved
where feasible; speckle density at the new 512px sizes consumes more draws,
so downstream texture *appearances* shift slightly (cosmetic only).

`npx tsc --noEmit`: **clean** (exit 0, whole project, run after all edits).

## Task 1 — Procedural normal + roughness maps (`textures.ts`)

New exports (all additive; every Wave 3 export still exists and is unchanged):

- `interface SurfaceMaps { map; normalMap; roughnessMap }`
- `heightToNormalMap(h, S, strength)` — wrapped Sobel over a Float32Array
  heightfield → tangent-space normal map. Same green-channel convention as
  the existing `makeWaterNormalTexture`. Wrapped sampling, so maps tile.
- `heightToRoughnessMap(h, S, atZero, atOne)` — linear height→roughness.
- `makeBrickMaps(rng, sign)`, `makeAsphaltMaps(rng)`, `makeConcreteMaps(rng)`,
  `makeCorrugatedMaps(rng)` — each paints diffuse + heightfield in the same
  loops (grime value drawn for the diffuse overlay also dents brick height;
  asphalt blotches/cracks/tire-bands write height; concrete joints are a low
  ring at the tile edge; corrugated height is the deterministic rib profile,
  rust streaks are pitted). Corrugated roughness is painted on a second
  canvas in the same loop (0.5 base, 0.85 on rust) since it doesn't follow
  height. Derived maps are linear (NoColorSpace) via a new `toDataTexture`.

## Task 2 — Material migration to MeshStandardMaterial (`index.ts`)

New helpers: `stdMaps(maps, color, metalness)` (roughness baked into the
roughnessMap, material.roughness = 1) and `setMapsRepeat`.

| Surface | Material | Roughness | Metalness | Notes |
|---|---|---|---|---|
| Ground asphalt | Standard + maps | ~0.88–1.0 (map) | 0 | color 0x8f8a80 kept |
| Roads | Standard + maps | ~0.88–1.0 (map) | 0 | color 0x9a9a9e kept |
| Warehouse brick | Standard + maps | faces ~0.79–0.83, mortar ~0.94 (map) | 0 | |
| Concrete (pier/sidewalk/curbs) | Standard + maps | face ~0.90, joints ~0.95 (map) | 0 | |
| Containers (instanced) | Standard + corrugated maps | 0.5, rust 0.85 (map) | 0.35 | instanceColor tinting unchanged |
| Steel bucket (cranes, poles, doors, roofs, water tower) | Standard flat | 0.58 | 0.62 | color 0x3a3f46 kept |
| Chain-link fence | Standard, alphaTest 0.4, DoubleSide | 0.45 | 0.7 | |
| Parked car bodies | Standard, vertexColors | 0.42 | 0.3 | |
| Car wheels | Standard flat | 0.92 | 0 | |
| Barrels (instanced) | Standard + barrel tex | 0.5 | 0.45 | instanceColor unchanged |
| Tires (instanced) | Standard flat | 0.95 | 0 | |
| Crates / pallets (instanced) | Standard + wood tex | 0.9 | 0 | |
| Ropes | Standard flat | 1.0 | 0 | |
| Door trim | Standard flat | 0.92 | 0 | |
| Signs (3 warehouse + trespass) | Standard + sign tex | 0.85 | 0 | |
| Puddles | Standard (was Phong) | 0.08 | 0 | transparent 0.9 kept; glint is now GGX from the sun light |
| Water | Standard (was Phong) | 0.15 | 0 | see Task 6 |
| Weeds | Standard (was Lambert), alphaTest 0.45 | 1.0 | 0 | migrated — my call per brief |

NOT migrated (per brief): sky ShaderMaterial; skyline MeshBasicMaterial;
lamp bulbs MeshBasicMaterial; ground decals + wet band stay MeshBasicMaterial
(unlit dark overlays — lighting them would be wrong); gulls stay
MeshBasicMaterial (tiny distant birds, unchanged).

Bloom pushes (MeshBasicMaterial color > 1, map-multiplied):
- Skyline windows material: `color.setScalar(1.8)` — lit panes (already
  near 1.0 in the texture) go HDR; the dark facade texels (~0.05) stay ~0.09.
- Warehouse window strips: `color.setScalar(1.7)`, same texture family.
- Lamp bulbs: `new THREE.Color(2.2, 1.35, 0.55)` (was 0xffb347).

Water glint note: Phong's orange `specular` tint is gone; the glint now
comes from the warm directional sun (0xff9a45) through GGX at roughness
0.15 with the same animated canvas normal map (offsets still animated in
`update()`). It reads as a sun streak; if it proves too tight/white in the
screenshot pass, the lever is roughness 0.15 → 0.22 (broader, dimmer) —
Standard has no clearcoat/specular-color, so the exact orange Phong tint
can't be reproduced 1:1.

## Task 3 — 512px textures

- Brick: `makeBrickMaps` at 512px, course size doubled (32×84) so
  world-space brick size is unchanged.
- Asphalt: `makeAsphaltMaps` at 512px (ground + roads), speckle/stone
  counts ×4 for the same density.
- Concrete (128) and corrugated (128) unchanged in size.

## Task 4 — Fake AO

- (a) Wall-base grime: new `makeGrimeGradientTexture()` (black, alpha 0.62
  at the base → 0 at 1.7 m). One merged mesh of 12 planes (4 faces × 3
  warehouses), 0.03 m off the walls, MeshBasicMaterial transparent,
  depthWrite false. **+1 draw, both tiers.**
- (b) Mobile only (`!tier.shadows`): new `makeAODiscTexture()` radial
  gradient; one merged mesh of ellipse discs under all 3 warehouses, both
  cranes (y 0.085 — they stand on the pier deck, top y≈0.05), every
  container-stack AABB, and all 6 parked cars (axis-swapped by car ry).
  Discs at y 0.045 (above roads 0.02, below decals 0.07). **+1 draw, mobile
  only.**

## Task 5 — Decal variety (still ONE merged draw, +0)

The decal bucket now uses `vertexColors: true` (material color is white;
each geo is tinted with the existing `tintGeo` helper — stains/skids keep
their exact 0x0b0a09 look). New items appended *after* the existing
stain/skid loops in the same `dRng` stream, so all Wave 3 decal positions
are unchanged:

- 5 crack clusters (4–6 thin dark strips each).
- Painted dock markings (worn yellow 0xc9a227): two pier lane lines, a
  loading line in front of WH1's door, the container-yard gate lane + stop
  bar.
- 3 drain grates (0x232527 plate + 5 slot strips each).

## Task 6 — Desktop water reflection (`tier.waterReflection`)

- `Reflector` from `three/addons/objects/Reflector.js`, 840×565 plane at
  y = −0.45 (5 cm under the water skin at −0.4), same footprint/center as
  the water mesh. `clipBias 0.003`, RT 1024×1024, `color 0x506070`.
- Desktop water material becomes `transparent, opacity 0.72` so the
  reflection blends under the animated normal/glint surface. Mobile:
  no reflector, water opaque, exactly as Wave 3.
- Self-reflection: the Reflector hides itself during its own pass
  (built-in), and the water skin is FrontSide-only so it is culled from
  the mirrored camera — neither appears in the reflection texture.
- **+1 draw, desktop only** (plus the Reflector's internal scene
  re-render, which is the coordinator's counting concern).

## Task 7 — Shadows

Untouched: all `meshOf` cast/receive flags and the light setup in
`buildWorld` are exactly as Wave 3. New meshes (grime, AO discs, reflector)
have cast/receive = false.

## Draw-call delta (world module)

| | Desktop | Mobile |
|---|---|---|
| Grime planes | +1 | +1 |
| AO discs | — | +1 |
| Reflector | +1 | — |
| Decals / materials / maps | +0 | +0 |
| **Net** | **+2** | **+2** |

Within the ≤ +6 / ≤ +3 allowance. (Game-wide Wave 3 baseline: 91 desktop /
65 mobile → expect ~93 / ~67 from world changes alone.)

## Coordinator must know

- The Reflector re-renders the whole scene once per frame from the
  mirrored camera, including during the composer's pass — its cost is
  outside the draw-call budget line above. It renders the sky shader,
  skyline, and gulls correctly; fog is not applied inside the reflection
  texture (Reflector's shader has no fog), slightly mitigated by the
  0.72-opacity water skin + dark 0x506070 tint on top.
- No material in the world needs special post-chain handling beyond what
  was asked: HDR sources for bloom are the skyline windows (×1.8),
  warehouse window strips (×1.7), and lamp bulbs (2.2, 1.35, 0.55).
- `MeshStandardMaterial` with no env map: surfaces rely on hemi + sun +
  fill only. If the world reads dark in the Wave 4 screenshots, prefer
  raising hemi/exposure in main.ts over touching these values — the
  roughness/metalness values above are the art-directed ones from the brief.
- Cut: nothing. All 7 tasks landed.
