# DUSKFALL — Graphics Wave 4 · WS-B (characters) handoff

Scope owned & edited: `src/player/index.ts`, `src/npcs/index.ts` only.
Nothing else touched. Exported signatures, AI/behavior, animation timing,
and palette rng draw order are all unchanged — visuals only.

## 1. Materials: Lambert → MeshStandardMaterial

NPCs (`npcs/index.ts`, `makeInstanced`):
- Single change point: the instanced material is now
  `MeshStandardMaterial({ map, vertexColors: true, roughness, metalness: 0 })`.
- Roughness per part bucket: torso 0.92 (cloth), head 0.62 (skin),
  arms 0.90 (cloth), legs 0.92 (cloth), cash bill pickup 0.85,
  health kit pickup 0.55 (plastic sheen).
- `vertexColors: true` and `setColorAt` instance-color behaviour preserved
  exactly (map × geometry color × instance color, same as Lambert).
  The `meshBill` DoubleSide cast was updated Lambert→Standard.

Player (`player/index.ts`, `buildCharacter`):
- jacket 0.88, denim 0.92, skin 0.60, cap 0.70 (hair category),
  face plate 0.60, shoes 0.45 (slight sheen). Metalness 0 everywhere.
- No emissive anywhere (per brief — no fake lift), no envMapIntensity games.

Invariant kept: every geometry fed to a `vertexColors` material carries a
`color` attribute — torso/head/arms via `paintGeo`, legs via
`paintGeo` + `mergeColored` (shoe still painted `0x1a1a1c`), pickups still
painted white (the Wave 3 black-pickup bug stays fixed).

## 2. Geometry swaps (pivots & spans preserved everywhere)

NPCs (shared instanced geometries, same buckets):
- Torso: tapered box → `RoundedBoxGeometry(0.46, 0.62, 0.28, segments 1,
  radius 0.05)` with the same shoulder/waist taper factors applied to the
  positions. Rounded normals are kept (no `computeVertexNormals` — the
  taper is ±14%, recomputing would flatten the corners).
- Head: chamfered box → `RoundedBoxGeometry(0.3, 0.34, 0.32, 1, 0.055)`.
- Arms: tapered box → `CylinderGeometry(0.088 top, 0.064 bottom, 0.62,
  7 radial)`, z-scaled 1.08 (elliptical), same `translate(0,-0.31,0)`
  top-pivot offset.
- Legs: tapered box → `CylinderGeometry(0.10 top, 0.072 bottom, 0.8,
  8 radial)`, z-scaled 1.06, same hip-pivot translate; shoe box merged
  exactly as before (same size/offset, dark vertex color).

Player (non-instanced rig, same groups/pivots):
- Torso: box → `RoundedBoxGeometry(0.56, 0.62, 0.34, 2, 0.055)` +
  existing `taperY` (normals now left as authored — see code comment).
- Head skull: box → `RoundedBoxGeometry(0.3, 0.32, 0.3, 2, 0.05)`;
  cap + brim stay crisp boxes in the same material group.
- Arms: box sleeve → tapered cylinder (0.09→0.068, h 0.5, 7 radial) via
  new `limbCyl` helper; the existing skin hand block is kept merged.
- Legs: box → tapered cylinder (0.105→0.078, h 0.9, 8 radial); shoe box
  merged as before.
- `mergeParts` now skips `toNonIndexed()` for already-non-indexed parts
  (RoundedBox) — otherwise three logs a console warning per part. Worth
  knowing if the coordinator sees that warning elsewhere: it's benign
  but would pollute the smoke gate's console log.
- Instancing note: RoundedBox is safe here — NPC parts are still one
  shared geometry per bucket, per-part matrices/pivots untouched, so the
  walk/idle compose code (`setPart`) works unchanged.

Tri delta (measured with three r186, not estimated):
- NPC: 212 → 360 tris/character (+148). Breakdown: torso 28→108,
  head 48→108, arm 28→28 (cylinder = old box count), leg 40→44.
  Multiplies by pool capacity in `renderer.info` (zero-scaled parked
  instances included): desktop cap 40 → +5,920 tris; mobile cap 26 →
  +3,848 tris.
- Player: 146 → 794 tris (+648, one character; lands inside the BRIEF's
  800–1500 tri character target, just under). Torso 12→300 and skull
  12→300 are the whole story (segments 2 for the hero character);
  limbs/shoes/cap are within a few tris of before.

## 3. Textures: 128px → 256px

- NPC `partTexture` (torso/head/limb): same signature/structure/palette
  flow, canvas 128→256, all paint coordinates scaled ×2. Finer detail:
  2,600-speck weave + faint cross-hatch threads, double-stitched placket,
  finer pocket stitching dashes, a horizontal back seam on the torso,
  cuff ribbing on limbs + a dashed lengthwise seam, head gets softer
  radial cheek shading, finer stubble (420 × 2px dots), lower-lid lines.
- Player jacket/denim/face: 128→256, same layout. Jacket gains the weave,
  flap stitching, and a horizontal back seam; face gains softer blotches
  (more, smaller, lower alpha) + radial cheek shading; denim gains a
  double-stitch echo + weave.
- Determinism: texture noise previously used `Math.random()` in both
  files (BRIEF says never). It now uses fixed-seed `mulberry32` streams
  local to each texture — deliberately NOT the gameplay/deps rng, so
  spawn palette draw order and roster determinism are bit-identical.

## 4. Backlit readability (material/geometry half)

- Player jacket base albedo lifted `#4a3b2c` → `#524233`, shoulder band
  lightened (extra `rgba(255,225,180,0.10)` panel over the top 64px +
  stronger warm highlight gradient 0.10→0.18 alpha over 90px), denim
  lifted `#2b3242` → `#303a4e`. The torso texture wraps every face, so
  the back — what the camera actually sees — gets the lighter shoulders
  plus the new horizontal back seam as mid-tone detail.
- NPC torso texture gets the same treatment in miniature (yoke highlight
  + back seam) so silhouettes keep a mid-tone break; NPC face texture
  gets radial cheek shading so heads don't go flat black.
- No emissive lift used (would look fake, per brief). The remaining half
  is the coordinator's camera-follow fill light in `main.ts`.

## 5. Draw delta: ZERO

- NPCs: same 6 character InstancedMesh + 2 pickup InstancedMesh = 8
  draws (+ mobile blob shadows unchanged). No new meshes, no new buckets.
- Player: identical mesh/group structure — legs ×2 groups, arms ×2,
  torso 1, head 2 groups, face 1 = 12 draws, unchanged (≤ +2 allowed,
  used 0).

## 6. Cuts / notes for the coordinator

- NPC hand blocks: CUT, deliberately. A merged hand would be multiplied
  by the per-instance ARM color (shirt/jacket palette), so every NPC
  would get shirt-colored hands. Fixing that needs a 7th instanced
  bucket (+1 draw) or a second color channel — not free. NPCs keep long
  sleeves; the player (own materials) keeps real skin hand blocks.
- Vic is built in `main.ts` — not touched, per assignment. There is no
  separate quest-giver build inside `npcs/index.ts`; the pinned giver is
  not part of the NPC pool. If Vic should get the Standard/RoundedBox
  treatment, it's a small follow-up in `main.ts` (his face plane +
  Lambert mats are still Wave 3 spec).
- Cylinder limb UVs wrap the texture around the circumference (box UVs
  were per-face). The limb texture is a vertical gradient + cuff band,
  so this reads fine; the torso/head RoundedBox UVs approximate the old
  box mapping closely enough that the painted features land where they
  did in Wave 3 (verified by structure, worth an eyeball on the
  character-closeup screenshot).
- `RoundedBoxGeometry` import path `three/addons/geometries/
  RoundedBoxGeometry.js` resolves under the existing three 0.186
  install + `@types/three` (tsc clean). First addons import in the
  codebase — Vite handles it via three's package exports.

## Verification

- `npx tsc --noEmit` in `~/workspace/duskfall`: **clean** (whole tree,
  including files owned by parallel workstreams, at time of run).
- Tri counts above were measured by constructing the actual geometries
  in node against three r186.
- Not run: vite build / Playwright smoke — coordinator's final-tree
  gates; nothing in these two files changes a code path they exercise
  beyond materials/geometry/textures.
