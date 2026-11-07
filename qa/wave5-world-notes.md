# DUSKFALL Wave 5 — WORLD-side notes (src/world/ only)

Scope honored: only `src/world/index.ts` + `src/world/textures.ts` touched.
No changes to main.ts, npcs/, player/, core/config.ts, scripts/, REPORT.md.
WorldAPI shape unchanged (group / colliders / groundHeight / bounds /
playerSpawn / questGiverSpawn / gangCampSpawns / crateYardSpawns /
waterLevel / lampPositions / update). No commit, no push.

## 1. Proper low-poly cars (replaces merged-box parked cars)

Reusable builder `buildCarLocal(paintHex, {charred, police})` in local space
(front = +X, 4.3 × 1.85 m), parts bucketed by material; `placeCar()` bakes
rotation/translation into world-space buckets; `carCollider()` computes the
true rotated AABB footprint (replaces the old sin-swap approximation — the
6 original cars keep effectively identical colliders, heights still 1.9).

Parts per car: dark lower band (wheel-arch shadow line) + bumpers, main body,
narrower hood/trunk deck in a 0.72× darker paint tint (taper suggestion),
glass window band (Standard, roughness 0.15, metalness 0.55, dark blue-grey
0x1a2636), painted roof, 4 wheels (cylinders, axle along Z — the Wave 4 code
had them rotated to the wrong axis) with lighter hubcap discs, headlight
pair (pale 0xfff0c0) + taillight pair (red 0xd81f10) in a Basic light bucket
whose material color is scaled 1.5× so lamps push into desktop bloom.

Buckets (all static cars incl. police + wreck merged together):
paint (Standard vertexColors, rough 0.42 / metal 0.3) · glass (Standard
vertexColors, rough 0.15 / metal 0.55) · dark (Standard vertexColors, rough
0.92 — tires, hubcaps, bumpers, bands) · light (Basic vertexColors).
**Draw cost: 4 (was 2 for body+wheels) → net +2.**

Police variant at (-44, -16), ry 0.6, with collider: black body 0x14161a,
white door panels (0xe8e8ea) proud of both sides in the paint bucket, roof
light bar — red box + blue box on a dark base — in the light bucket. No text
(per brief, optional/skipped). Mobile also gets AO discs under police + wreck.

## 2. Ambient traffic (far shore)

New far-shore road strip at z 238 (merged into the existing road bucket, 0
extra draws) on a new far-shore concrete slab z[206,260] (merged into the
existing concrete bucket, 0 draws). 4 cars reuse the car builder:
2 eastbound on lane z 235 (15.5 / 17.5 m/s), 2 westbound on z 241
(14.5 / 16.5 m/s), x wraps at ±275. Per car: 1 merged Standard mesh
(paint+glass+dark fused, vertex-tinted — glass loses its low roughness in
the fused material, acceptable at 220 m) + 1 additive Basic mesh holding
the lamp boxes plus a subdivided glow quad at the nose whose vertex-color
radial falloff acts as alpha under additive blending. No real lights, no
colliders, `frustumCulled` off, animated in `world.update` via
`updateTraffic(dt)`. **Draw cost: 8 (spec ceiling ~10).**

## 3. Fire + smoke at the docks

Choice made: burned wreck (car builder, charred tint, collapsed dark cabin
frame, NO glass, no lamps) at (24, 52), ry 0.7, with collider; flames burn
at its nose (26.6, 0.8, 50.2). Pooled point systems implemented inside the
world module with one small ShaderMaterial (per-particle size/alpha/color
attributes, procedural soft-disc fragment — no texture dependency):

- Flame: THREE.Points, additive, orange (1.0, 0.55, 0.16) → red, rising
  1.3–2.4 m/s + sway, shrinking 1.05 → 0.18, life 0.5–0.95 s.
  40 particles desktop / 22 mobile.
- Smoke: THREE.Points, normal blending, grey 0.30 → 0.17, rising ~0.9 m/s
  with +x harbor-breeze drift, growing 1.1 → 3.7, alpha in/out, life
  2.6–4.2 s. 24 desktop / 14 mobile.
  (Counts gated on `tier.shadows`, the desktop-grade flag.)
- Flickering PointLight 0xff7733 DESKTOP ONLY (`tier.shadows`): base ~23,
  two sine terms + Math.random jitter, clamped 18–30, distance 16, decay 2.
  Mobile gets particles + the emissive light bucket only.
- Charred ground scorch: radial AO-disc texture on a 3.6 m circle under
  wreck/fire, 1 draw, both tiers.

Math.random is used ONLY for runtime particle jitter/respawn, never for
worldgen placement (all placement still salted streams). **Draw cost: +3**
(2 point pools + scorch disc; the light is not a draw).

## 4. Lamp light pools + lit signage

- One merged additive geometry (glow radial texture, vertex-tinted,
  toneMapped false): a warm pool (r 3.6, tint 0xb35c14) under EVERY lamp
  bulb position (roads A/B + pier, both tiers), neon halos (see below),
  and — desktop only, gated on `tier.waterReflection` — elongated wet
  streak decals (1.5 × 6.5) running from each pier lamp toward −z.
  **1 draw total for pools + streaks + halos.**
- Lit warehouse signage, MeshBasicMaterial (reads lit, 1.25× color) with
  the existing `makeSignTexture` painter: "DUSKFALL FREIGHT" on warehouse
  2's south face (z −55.08), "PIER 9" on warehouse 1's west face
  (x −80.08). **2 draws.**
- Neon: one merged draw — white-lettering neon texture (new
  `makeNeonSignTexture` in textures.ts, "DOCK BAR") tinted per sign:
  cyan 0x2fd8ee at (−30, 7) and magenta 0xff3fae at (70, 6) on the
  far-shore warehouse faces (z 243.8), 1.6× color for bloom, with the
  tinted glow halos riding the pool geometry above. **1 draw.**
- textures.ts additions: `makeGlowTexture()` (radial falloff),
  `makeNeonSignTexture(lines)` (white tracked lettering on transparency,
  tinted by vertex color).

Signage subtotal: **+4 draws.**

## 5. Mid-ground density (far shore z ≈ 215–255) — +0 draws

Everything merged into pre-existing buckets:
- 8 lower warehouse blocks (34–46 m wide, 10–16 m high) along z 253 merged
  into the skyline bucket (window texture); the two neon signs sit on the
  x −30 / x 70 blocks' front faces (z 244).
- 2 rows of shipping containers at z 224 / 230.5 (~30 extra instances with
  the usual 4-color palette, some stacked) added to the existing container
  InstancedMesh. No colliders (unreachable shore).
- Third crane silhouette at (120, 248) merged into the steel bucket
  (collider deliberately skipped — cz ≥ 100 guard).
- Chain-link fence line along the shore road at z 232.5, x −262..262,
  merged into the fence/steel buckets; fenceRun was given a throwaway
  collider array so nothing enters the gameplay collider list.
- Far-shore slab + road (item 2) also live in this band.

**Mid-ground subtotal: +0 draws** (spec allowed ~4).

## Draw-call accounting (world-side estimates)

Wave 4 baseline (whole frame): 95 desktop / 55 mobile.

| Item | Δ draws |
|---|---|
| Car buckets 2 → 4 (glass + light added) | +2 |
| Traffic (4 cars × 2) | +8 |
| Flame + smoke pools + scorch disc | +3 |
| Lamp pools / streaks / neon halos (merged) | +1 |
| Neon faces (merged) | +1 |
| Lit warehouse signs | +2 |
| Mid-ground (all merged into existing buckets) | +0 |
| **World net** | **+17** |

Estimated new totals ≈ 112 desktop / 72 mobile (mobile: same draws —
particle counts shrink, streaks/flicker-light are desktop-only but the
light is not a draw and streaks share the pool draw). Budgets 400 / 150
hold with wide margin.

## Cuts / choices

- Traffic fused glass into the paint material (keeps 2 draws/car); noted
  in item 2. Cutting traffic was not needed.
- Neon signs share one texture/wordmark ("DOCK BAR") tinted cyan/magenta —
  one draw instead of two; variety traded for the draw budget.
- Barrel fire not built — the wreck variant was chosen (brief allowed
  either); flames read as the wreck burning.
- "PD"/shield text on the police car skipped per brief (optional).

## Verification

- `npx tsc --noEmit`: **0 errors in src/world/** (both files). All current
  errors are confined to `src/npcs/index.ts` (characters agent mid-flight —
  error count grew 2 → ~60 between two runs minutes apart: RoundedBoxGeometry,
  NPCSystemState fields, etc.). Their file, not touched here.
- `npx vite build`: clean (699.5 kB / 184.6 kB gzip; chunk-size warning
  only, same as Wave 4).
- Merge-compatibility spot check (headless node + three): box+cylinder+
  vertex-color, circle+plane+vertex-color merges all return valid
  geometries — the new buckets cannot null out `mergeGeometries`.
- Runtime smoke / screenshots intentionally NOT run — gates belong to the
  coordinator's final-tree pass (characters agent still editing).

## RE-IMPLEMENTATION (2026-10-20)

Status: the Wave 5 world implementation is present in the LIVE tree
(`src/world/index.ts` + `src/world/textures.ts`) and was audited line by
line against the design notes above — all five items (car builder + police
+ wreck, far-shore traffic, wreck fire/smoke, lamp pools + lit/neon
signage, far-shore mid-ground) match the spec: positions, bucket structure,
speeds, counts, tier gates, and the unchanged WorldAPI shape.

Three small corrections were made during the audit pass:

1. Flame particle size now lerps exactly 1.05 → 0.18 over life
   (was `1.05 * (1 - t) + 0.18`, which starts at 1.23).
2. Lit "DUSKFALL FREIGHT" sign on warehouse 2's south face (z −55.08) now
   uses ry 0 so the plane faces +z (outward, readable from the pier side);
   ry π faced it into the wall, where it would be backface-culled.
3. Far-shore container rows tuned (outer skip 0.22 → 0.30, row skip
   0.30 → 0.50, stack chance 0.35 → 0.30) so the deterministic salted
   stream yields exactly 30 instances, matching the "~30" in the notes
   (the previous constants produced 50).

Verification on the final tree:
- `npx tsc --noEmit`: **clean, full tree, 0 errors** (the characters work
  has landed since the original notes were written, so the earlier
  src/npcs errors are gone).
- `npm run build`: **clean** (705.7 kB / 187.1 kB gzip; chunk-size warning
  only, same class as Wave 4).

Nothing else differs from the notes. No commit, no push.
