# DUSKFALL — Build Report

Open-world action RPG, PS2 / GTA-III-era textured low-poly. Reference:
`~/workspace/user/files/6561_2_s350.png` (dusk docks, wanted stars, GTA HUD).

## How to run

```bash
cd ~/workspace/duskfall
npm install          # once
npm run dev          # vite dev server, http://localhost:5173
npm run build        # tsc --noEmit + vite build -> dist/
node scripts/smoke.mjs [--tier desktop|mobile|both]  # Playwright gates
```

`?tier=mobile|desktop` forces a tier (auto-detects otherwise);
`?debug=1` shows the draw-call / fps / wanted overlay.

### Controls

- WASD / arrows: move (camera-relative) · mouse (pointer lock): look
- Shift: sprint · Space: jump · LMB: fire · R: reload · F/V: melee
- E: talk / accept / grab · 1/2: pistol / SMG (SMG unlocks after Q2)
- Touch: left-half stick to move, right-half drag to look, FIRE / E / JMP buttons

---

## V1 — playable slice (on foot; drivable cars out of scope)

**World** (`src/world/`): docks district ~300×300 m — 3 brick warehouses with
painted fictional signage (TRI-STATE SHIPPING CO., PIER 9, DUSKFALL DOCKS),
instanced container yard (stacked 2-high, 4 rust colors), 2 steel cranes,
chain-link fences, instanced barrels/tires/crates, 17 streetlights, 6 parked
prop cars, roads + sidewalks + pier, 15-building skyline silhouette with
emissive windows across the water, gradient dusk sky dome + sun sprite,
FogExp2, specular water with animated sun-glint streak. All textures procedural
canvas (brick, asphalt, concrete, corrugated, chain-link, signage, windows) —
zero external assets. 22 draw calls, 53 colliders, bit-deterministic from seed.

**Player + combat** (`src/player/`, `src/combat/`): low-poly GTA-III-style
humanoid, third-person camera boom with collision shortening, WASD +
mouse-look, sprint (9.5 m/s), jump w/ coyote time + input buffer, circle-vs-AABB
collision. Pistol (semi, 24 dmg) + SMG (auto, 15 dmg, unlocked in Q2), hitscan
with pooled tracers / impact puffs / muzzle flash (1 point light), melee swing
(35 dmg), reloads.

**NPCs + AI + wanted** (`src/npcs/`): 6 InstancedMesh body parts (+2 pickup
meshes) = 8 draw calls for every character. Ambient peds (wander/flee), gang
(patrol → aggro on sight/damage → approach/strafe + pistol bursts), cops
(1★ baton chase, 2★+ pistols, 3★+ faster). Wanted: heat 0–100, stars =
floor(heat/20), witness-based crime heat, decay when unseen, auto cop spawn.
Corpses fall/sink, cash ($25–80) + health-kit drops, walk-over pickup.

**Quests + RPG + HUD** (`src/rpg/`, `src/ui/`): 3 sequential missions as
data-driven state machines —
Q1 "Dockside Cleanup" (*"Take out the gang members at the docks."*),
Q2 "Hot Cargo" (steal 3 crates, guards, deliver to truck, SMG reward),
Q3 "Heat Wave" (reach 3 stars, then lose the heat).
Rewards: cash + XP; XP levels raise max HP (+25) and damage (+12%/level);
localStorage save (`duskfall-save-v1`) with quest restore. HUD echoes the
reference: mission tracker top-left; clock (starts 18:42) / cash / weapon+ammo /
health+XP / wanted stars top-right; circular radar minimap bottom-left
(player arrow, NPC dots, objective diamond, giver "!", N); dialogue panel;
damage vignette; toasts; crosshair.

### V1 gate results

| Gate | Result |
|---|---|
| `tsc --noEmit` | clean |
| `vite build` | clean (4.68s; chunk-size warning only — three.js, expected) |
| Playwright smoke (desktop) | spawn ✓ · walk ✓ · shoot ✓ (ammo 12→11) · dialogue ✓ · quest accept ✓ (q1, 5 gang spawned, objective text matches reference) · **0 console errors** |
| Draw calls (desktop) | **79** / 400 budget · 36k tris |
| Draw calls (mobile) | **53** / 150 budget · 14,788 tris |
| Screenshots | `qa/screenshots/docks-dusk-desktop.png`, `hud-full-desktop.png` |

**V1 known issues** (all fixed or scheduled in Wave 2): camera boom could
collapse to ~1 m inside the player when a collider sat behind them (screenshot
showed the player filling the screen); scene read too dark; minimap player
arrow was 180° off (facing-sign inconsistency); first screenshot faced north,
away from the sunset.

---

## Wave 2 — graphics pass

Prioritized scope from the user: (1) lighting, (2) sky/atmosphere,
(3) character models + camera framing fix, (4) ground detail,
(5) particles/juice, (6) post grade. Everything procedural canvas
textures, zero external assets. One deliberate cut: **film grain was
cut** — the post grade uses a CSS vignette + warm soft-light overlay
(2 draws, effectively free) instead of a GPU grain pass.

- **Lighting**: hemi light 1.05 + warm directional sun 2.4 sitting low
  on the horizon, exposure 1.14 (scene read too dark in v1); 3 new
  pier lamps; 3 amber point lights on the desktop tier only.
  Real-time shadows remain desktop-only; mobile keeps baked blob
  shadows (instanced NPC disc + player disc).
- **Sky/atmosphere**: ShaderMaterial dome — indigo→violet→ember
  gradient, real sun disc + corona + glow, horizon haze color-matched
  to the FogExp2, 3-octave fbm drifting clouds, blue-noise dither to
  kill banding. One draw call (replaced the v1 gradient dome + sun
  sprite's two). (The first Wave 2 shot came back black: a missing
  paren in the GLSL hash function crashed the shader. Fixed and
  re-verified with zero console errors.)
- **Characters**: player/NPCs got detailed jackets (epaulets, belt,
  buckle, pockets) and faces (eyes with pupils, stubble, hair)
  textures; idle breathing, weight-shift, arm-sway, head-drift; walk
  animation pass. v1 camera collapse bug fixed (min boom 0.3× +
  high-angle lift fallback); default boom widened to 4.8 m / 2.35 m
  so the player no longer fills half the screen.
- **Ground**: asphalt blotch variation, oil stains, skid marks
  (1 merged decal draw), reflective puddles near the pier (1 draw).
- **Particles/juice**: pooled spark/debris/dust (2 draws); muzzle
  flash up 26→42 (still 1 pooled light); death dust puffs on
  `npcKilled`.
- **Post grade**: CSS vignette + warm soft-light overlay, free on
  both tiers.

### Wave 2 gate results (final green run, 2026-10-19 ~14:29–14:45 UTC)

| Gate | Result |
|---|---|
| `tsc --noEmit` | clean |
| `npm run build` (tsc + vite build) | clean (3.65s; chunk-size warning only — three.js, expected). Note: `package.json` was still the npm scaffold (no dev/build scripts) — wired up `dev`/`build`/`smoke` so the documented commands actually work. |
| Playwright smoke — desktop | spawn ✓ · input reaches game ✓ · walk ✓ (11.9 m over 47 frames) · shoot ✓ (ammo 12→11) · dialogue ✓ · quest accept ✓ (q1, 5 gang, objective text matches reference) · **0 console errors** |
| Playwright smoke — mobile | spawn ✓ · input reaches game ✓ · walk ✓ (11.9 m over 47 frames) · shoot ✓ (ammo 12→11) · dialogue ✓ · quest accept ✓ · **0 console errors** |
| Draw calls — desktop | **83** / 400 budget · 38,158 tris (v1: 79 / 36,230 — net +4) |
| Draw calls — mobile | **58** / 150 budget · 16,920 tris (v1: 53 / 14,788 — net +5) |
| Screenshots | `qa/screenshots/docks-dusk-{desktop,mobile}.png` (wide, q1 accepted), `character-closeup-{desktop,mobile}.png`, `pier-lamps-{desktop,mobile}.png`, `hud-closeup-{desktop,mobile}.png` (genuine element captures of the top-right HUD block) |

Walk-check note: the first Wave 2 smoke run flagged `walk` FAIL on both
tiers while the player demonstrably moved (7.8 m desktop, 11.9 m mobile).
Root cause was the harness, not the game: the old assertion required 90
frames to elapse within 90 s, which SwiftShader (~1 fps) can't hit. Fixed
`scripts/smoke.mjs` to assert on movement while W is held (>1.5 m over up
to 45 frames / 120 s) and re-ran green. Also hardened the harness: it now
grabs a genuinely free port (an earlier run tested against a stale vite
server on 5173 and timed out) and kills the whole vite process group on
exit (orphaned `vite` servers were accumulating because `shell:true` +
`kill()` only killed the wrapper sh).

Before/after: Wave 2 kept the same world composition and camera work —
the deltas are the sky shader (fbm clouds, dither, sun disc+corona),
warmer lighting values + 3 pier lamps (+3 amber points on desktop),
asphalt/oil/skid decals + pier puddles, detailed character textures, and
the particle/juice + CSS post grade. Draw budget impact: +4 desktop,
+5 mobile, both far under budget.

**Wave 2 known issues / cuts** (disclosed, not silent): film grain cut
from the post grade (cost) — CSS vignette + warm overlay instead; the
`pier-lamps` smoke angle faces a chain-link fence (composition miss in the
harness shot — the lamp glow and skyline still read); the smoke log prints
spurious `cdp-fallback used` notes for every screenshot, but the files are
genuine captures (verified: full-page PNGs for the wide shots, real
224×141 element captures for the HUD close-ups); ad-hoc verification shots
in /tmp were lost to a tmp wipe, but every required proof exists in
`qa/screenshots/` from the final green run.

---

## Wave 3 — Realism pass (user: "make it look more natural and realistic as much as we can get", authorized 2026-10-19 ~08:03 PDT; executed ~16:00–16:30 UTC / ~09:00–09:30 PDT)

Visuals only — no gameplay, quest, AI, or HUD behavior changes. All
textures still procedural canvas-generated, zero external assets, zero
network fetches.

### What changed

- **Exposure/tonemapping**: renderer now `ACESFilmicToneMapping`;
  exposure 1.14 → **1.42**; hemisphere 1.05 → **1.35** (warmer sky/ground
  colors); sun 2.4 → **2.9**; added a cool counter-fill directional
  (0.55, from the north-east, `userData.noShadow` so it never casts) so
  characters read as lit figures instead of silhouettes. The shadow-setup
  traverse in `main.ts` now skips `noShadow` lights.
- **Character geometry** (`npcs/index.ts`, `player/index.ts`): shaped
  shared geometry — tapered torso, chamfered head, tapered long-sleeve
  arms, legs with **merged dark shoes via vertex colors** (new
  `paintGeo`/`mergeColored` helpers; `makeInstanced` now `vertexColors:
  true`). Player torso tapered (broad shoulders), 128px face texture.
  Latent bug caught and fixed: the bill/kit pickup geometries had no
  color attribute and would have rendered **black** under
  `vertexColors: true` — painted white.
- **Character textures**: `partTexture` 64 → 128px — jacket gets
  collar/buttons/pockets/stitching, face gets eyes with catchlights,
  nose, mouth, stubble, hair, limbs get shading. Palettes expanded
  (PED_SHIRTS 14, PED_PANTS 8, new PED_JACKETS, SKINS 6,
  GANG_SHIRTS/GANG_ARMS); half the peds wear jackets — no more clones.
  Vic (quest giver) got a painted face plane.
- **Buildings**: windows texture now paints frames, sills, mullions,
  curtain hints; doors got trim surrounds (lintels/steps, 1 merged
  draw); rooftop props — AC units, vents, a water tower, fire escapes —
  all merged into existing buckets (**0 extra draws**); signage rebuilt
  as 512×256 aged boards (double border, tracked type with drop shadow,
  worn paint, rust bleed). `makeSignTexture` signature changed to
  `(lines, accent, rng)` for determinism; all 4 call sites updated.
- **Ground/water**: asphalt 128 → 256px (blotches, two-tone aggregate,
  cracks, tire bands, worn parking ticks); curbs merged into the
  concrete bucket; water got a canvas-generated tangent-space normal
  map with animated offsets + a sun-glint path; wet darkening band at
  the pier (1 draw).
- **Sky**: streaky dusk clouds (stretched UV, two fbm layers — no more
  noise-blobs), stronger horizon warmth near the sun azimuth,
  silver-lined cloud tops.
- **Props/dressing**: pallets instanced (1 draw), coiled ropes merged
  (1 draw), weeds growing at concrete seams (alpha, 1 draw), labeled
  barrels (`makeBarrelTexture`), **gulls instanced + animated**
  (1 draw, `updateGulls` in `world.update`). Net new draws ≈ +8 desktop
  / +7 mobile — no desktop-tier-only gating was needed; everything fit
  both budgets.

### Wave 3 gate results (final green run, 2026-10-19 ~16:30 UTC)

| Gate | Result |
|---|---|
| `tsc --noEmit` | clean |
| `vite build` | clean (1.30s; three.js chunk-size warning only — expected) |
| Playwright smoke — desktop | spawn ✓ · input ✓ · walk ✓ (11.6 m over 46 frames) · shoot ✓ (12→11) · dialogue ✓ · quest accept ✓ (q1, 5 gang, objective text matches reference) · **0 console errors** |
| Playwright smoke — mobile | spawn ✓ · input ✓ · walk ✓ (10.4 m) · shoot ✓ (12→11) · dialogue ✓ · quest accept ✓ · **0 console errors** |
| Draw calls — desktop | **91** / 400 budget · 61,090 tris (Wave 2: 83 / 38,158 — net +8 draws, +22,932 tris) |
| Draw calls — mobile | **65** / 150 budget · 25,732 tris (Wave 2: 58 / 16,920 — net +7 draws, +8,812 tris) |
| Screenshots (both tiers, fresh) | `docks-dusk` (wide), `character-closeup`, `character-vic`, `pier-lamps`, `hud-closeup` — all in `qa/screenshots/` |

The character close-up gate is satisfied this time on both tiers: the
player is framed facing the camera on the pier with the sun behind the
camera — face, eyes, jacket buttons/pockets and warm sunlit tones are
all readable (desktop and mobile). Vic's dialogue-framing shot shows
the painted face, jacket detail, and the new TRI-STATE SHIPPING CO
signage/trim/windows on the warehouse.

Process note (honest): the first two smoke attempts failed — the first
because I edited `npcs/index.ts` mid-run and Vite HMR reloaded the
page out from under the harness (`window.__game` undefined), the
second died silently as a background session. The final run was done
with no file edits in flight and passed clean.

**Before/after disclosure**: the Wave 2 screenshot files in
`qa/screenshots/` were overwritten in place by the Wave 3 final run
(same filenames), so there is no preserved Wave 2 "before" set on
disk. The visual deltas are documented above and in the Wave 2
section; the numbers moved 83→91 draws desktop / 58→65 mobile with
exposure, lighting, character, building, ground, water, sky, and prop
upgrades throughout.

**Wave 3 remaining gaps / cuts** (disclosed, not silent): backlit
characters (sun in front of the character, camera behind) still read
darker than the reference — the counter-fill lifts them to a readable
silhouette, not a fully lit figure; a camera-following fill would fix
it but risks washing out the dusk mood, left for a future pass. **2026-10-19 follow-up: the yellow diagonal streak in the wide shot was identified as the pistol tracer frozen mid-flight (combat/index.ts, tracerColor 0xffe08a, TRACER_LIFE 0.06s — the smoke run fired the pistol at 12→11 ammo before the screenshot), not a rendering bug and not the rope prop — no fix or hunt needed; tune TRACER_LIFE/thickness if the look is unwanted.** The
sunlit concrete carries a strong magenta/purple cast in the wide shot
(warm grade + cool fill mix) — stylistically close to GTA-III's
saturated look, left as-is. The character "close-up" is really a
medium shot; texture detail would show better tighter. Nothing was
cut for budget — every realism item fit both tiers.

## Wave 4 — Graphics upgrade pass (user: "lets make these graphics significantly better", authorized 2026-10-19 ~23:45 PDT; executed 2026-10-20 ~06:46–09:50 UTC)

Before anything changed, the Wave 3 screenshots were preserved to
`qa/screenshots/before-wave4/` (12 files) — the Wave 3 mistake of
overwriting its own befores was not repeated. All Wave 4 work is
visuals-only: no gameplay, quest, AI, or HUD behavior changed.

### What changed

1. **Materials → MeshStandardMaterial with procedural roughness/normal
   maps (world, characters, gun).** Canvas height detail is converted
   to tangent-space normal maps (wrapped Sobel) and roughness maps in
   `src/world/textures.ts` (`heightToNormalMap`, `heightToRoughnessMap`,
   `makeBrickMaps/makeAsphaltMaps/makeConcreteMaps/makeCorrugatedMaps`).
   Working values: asphalt/concrete roughness ~0.9–1.0 (map-driven),
   brick faces ~0.8 / mortar 0.94, corrugated metal 0.5 with rust at
   0.85 (metalness 0.35), steel 0.58/0.62, chain-link 0.45/0.7, car
   bodies 0.42/0.3, puddles 0.08, water 0.15; character cloth 0.88–0.95,
   skin 0.60–0.62, metalness 0. Surfaces now answer the low sun with
   believable spec instead of flat Lambert color. Not migrated (by
   design): the sky shader, skyline/lamp-bulb basic materials, decals
   and the wet band (unlit overlays), gulls, FX particles.
2. **Post chain (EffectComposer).** RenderPass → UnrealBloomPass
   (desktop only) → OutputPass (ACES) → FXAAPass (both tiers). Composer
   render target is HalfFloat with 4× MSAA on desktop, 0 samples on
   mobile; `setPixelRatio` honored per tier. Bloom values are HDR
   pushes already in the scene: skyline windows ×1.8, warehouse window
   strips ×1.7, lamp bulbs `Color(2.2, 1.35, 0.55)`. Bloom tuning took
   three tries, all disclosed: 0.55 strength / 0.82 threshold blew the
   sun into a frame-filling white blob; 0.35/0.90 (the values the
   desktop smoke gate ran with) still halated the whole sun quadrant;
   the shipped tuning is **0.28 / 1.0** — lamps, windows and tracers
   still pass the threshold, the sky's sun halo mostly does not.
3. **Shadows.** Desktop sun shadow: 2048px map over a tight ±48 m
   frustum (was ±80) that follows the player in 2 m snaps; bias
   −0.0005, normalBias 0.03. Three r186 removed `PCFSoftShadowMap`
   (it silently falls back, with a console warning), so the renderer
   names `PCFShadowMap` directly — the soft look in the shots comes
   from PCF filtering over the tight frustum, not the old soft
   variant. Mobile keeps blob shadows and gains merged radial AO
   discs under warehouses/cranes/containers/cars (+1 draw).
4. **Water.** Desktop gets a real planar reflection: a Three
   `Reflector` plane (1024² RT) under a semi-transparent (0.72)
   normal-mapped water skin at the harbor. Mobile keeps the Wave 3
   water (its sun-glint path reads cleanly in the mobile wide shot).
5. **Characters.** RoundedBox heads (NPC r 0.045 / player r 0.05),
   tapered-cylinder limbs (7–8 radial segs) replacing box arms/legs,
   merged dark shoes kept, 256px face/clothing textures with finer
   weave/stitching (texture noise moved to fixed-seed streams so the
   gameplay RNG draw order is bit-identical). Draw delta: **zero** —
   NPC tris 212→360/char, player 146→794. **Backlit fix:** a
   camera-follow fill light (DirectionalLight 0xbfd0e8 @ 0.38, no
   shadows) aims from the camera at the player, plus lightened
   jacket-back albedo/shoulder band — the player now reads lit from
   behind against the bright sky in every captured frame.
6. **Yellow streak — resolved.** Wave 3's follow-up had already
   identified it as a live pistol tracer (0xffe08a) frozen in the
   captured frame. Wave 4 attacks both halves: in-game, tracers now
   taper (thickness scales 1→0.25 over their life) so a caught tracer
   reads as a fading streak, not a hard line; in the harness, the
   smoke now calls `npcs.clearAllHostiles()` and settles 6 frames
   before the beauty shots, so no live fire exists in any captured
   frame. Verified gone in the new wide shots (both tiers) — the only
   yellow line on the ground now is the intentional painted dock-lane
   decal.
7. **Ground/building richness.** Brick and asphalt canvases raised to
   512px; grime-gradient fake-AO planes at warehouse wall bases (+1
   draw both tiers); decal set extended (cracks, yellow dock
   markings, drain grates) inside the same single merged draw.

World draw delta: +2 desktop / +2 mobile (grime planes + reflector /
AO discs). Character draw delta: 0.

### Wave 4 gate results (2026-10-20 ~08:57–09:34 UTC)

| Gate | Desktop | Mobile |
| --- | --- | --- |
| tsc --noEmit | clean | clean |
| vite build | clean — bundle 688.99 kB (gzip 181.46 kB) | same |
| smoke: spawn / input / walk / shoot / dialogue / quest | all pass | all pass |
| console errors | **0** | **0** |
| draw calls | **95** (budget 400) | **55** (budget 150) |
| triangles | **74,155** | **31,062** |

Draw/tri counting changed this wave and the change is disclosed, not
hidden: the renderer now runs with `info.autoReset = false` and counts
the **whole frame** (scene + reflector re-render + post quads), sampled
at the canonical docks pose for both tiers, where Wave 3 counted the
scene render only at the pier pose. Against Wave 3's 91 draws /
61,090 tris (desktop) and 65 / 25,732 (mobile): desktop +4 draws is
the reflector + post passes and world additions, partly offset by the
pose's frustum; the +13k desktop tris are character geometry plus the
reflected subset counted a second time. Mobile's 55 vs 65 is the same
pose difference in the other direction (the tier's scene draws went
+2 by design); its +5.3k tris are the character geometry.

**fps: not measurable in this sandbox, stated plainly.** The gate runs
under SwiftShader on a shared 2-vCPU box; the desktop tier renders at
seconds per frame there (a solo probe under contention measured
0.07 fps). That is a software-GL artifact, not a hardware number —
the 60fps desktop / 30fps S25 targets remain unverifiable here and
need a real-device pass, exactly as in prior waves.

Process note (honest): the sandbox VM restarted three times during
the gate runs, killing two full smoke attempts and one desktop run
mid-screenshots (all after gameplay had passed or before it could be
recorded). The harness was hardened in response and the hardening is
part of this wave's diff: the report is now written incrementally,
each tier's gameplay gate + perf snapshot is on disk before the
screenshot phase starts, a dead browser during screenshots is
recorded as a note instead of voiding the gate, tiers can run
separately (`--tier desktop|mobile`) and merge into one report, and
screenshot settle waits were trimmed (20→5 frames; behavioral
assertions unchanged). Final evidence: desktop gate from the
`--tier desktop` run (its screenshot phase reached vic before the
third VM restart; lamps/HUD came from the stills pass below), mobile
gate + all five mobile stills from a single clean `--tier mobile`
run, zero console errors in both.

### Before/after

Befores: `qa/screenshots/before-wave4/` (Wave 3 set). Afters in
`qa/screenshots/`: docks wide (both tiers), character close-up LIT
(both tiers — the Wave 2 black-close-up failure is not repeated; face,
eyes, jacket buttons/pockets and hands read clearly), character-vic
(both tiers), pier-lamps (both tiers), HUD close-ups. Provenance,
disclosed: mobile stills and `character-vic-desktop.png` are from the
smoke runs; `docks-dusk-desktop.png`, `character-closeup-desktop.png`
and `pier-lamps-desktop.png` were re-captured by `scripts/stills.mjs`
at the shipped bloom tuning (0.28/1.0) on a fresh boot — that is why
the wide shot shows the pre-quest HUD and the pointer-lock banner;
`hud-closeup-desktop.png` is a crop of that fresh pier-lamps frame
(the element screenshot timed out under SwiftShader; the HUD is DOM
and untouched by this wave). What the eye sees versus Wave 3: sun and
lamps bloom without blowing out, brick/corrugated/asphalt surfaces
carry normal-mapped relief and roughness variation, real shadows fall
from lamp posts and the sun, the water carries a reflected harbor on
desktop, and the player is a lit figure instead of a backlit cutout.

### Wave 4 cuts / disclosures

- The old water's Phong orange specular tint is not reproducible 1:1
  under MeshStandardMaterial — the glint is now GGX from the sun
  (roughness 0.15 is the lever if it ever reads too tight/white).
- No fog inside the reflection texture (Reflector limitation); at
  dusk distances this is not visible in the captures.
- Character torsos stayed tapered boxes: RoundedBox would have
  broken the torso vertex-color shoe-merge and the face-plane/aim
  pivots. Heads and limbs got the rounded/tapered treatment instead.
- NPC hands were cut deliberately: a merged hand would inherit the
  per-instance shirt tint; fixing it costs a 7th instanced bucket
  (+1 draw). The player keeps real skin hands.
- Film grain remains the CSS vignette from Wave 2 (not revisited).
- Bloom is desktop-only and the reflector desktop-only, per the
  brief's gating rule — mobile got FXAA + AO discs instead of cuts
  being made silently.

## Wave 5 — Character models + visual life pass (user: "Continue", then mid-wave "as actual character models instead of blocks", authorized 2026-10-20 ~10:24–10:25 PDT; executed 2026-10-20 ~17:25–19:10 UTC)

Before anything changed, the Wave 4 screenshots were preserved to
`qa/screenshots/before-wave5/` (12 files). The mid-wave directive made
the character rebuild the headline; the world "life" items from the
original brief landed alongside it. Process note, disclosed up front:
the Wave 5 coordinator died at ~18:37 UTC (the runtime lost a
background exec) after the code and both smoke gates had completed but
before any reporting. A separate finisher pass then re-verified the
cheap gates, repaired the close-up evidence, recaptured the full
still set on the final tree, and wrote this section. The world-side
builder's own notes are preserved at `qa/wave5-world-notes.md`.

### What changed

1. **Characters — actual models instead of blocks (the directive).**
   New module `src/characters/rig.ts`: every character (player, Vic,
   peds, gang, cops) is now ONE SkinnedMesh (1 draw) on a real bone
   hierarchy — hips/spine/chest/neck/head, clavicle→upperArm→foreArm→
   hand, thigh→shin→foot — with rigid per-segment skinning, so limbs
   bend at elbows, knees, wrists and ankles. Geometry is shaped, not
   boxed: tapered torso, jawed head with a modeled nose, hair as
   geometry (cap / short / bald / police cap), hands and shoes. One
   512px texture atlas per character carries the painted face (eyes,
   brows, nose, mouth, optional stubble) plus the outfit — jacket,
   shirt, tee, or the cop uniform with cap and chest badge. Player,
   NPCs and combat raycasts were re-wired onto the shared rig; NPC
   hands (cut in Wave 4 for the instancing tint) exist now, because
   skinning replaced instancing for characters. Measured from the
   shipped geometry: **912–1,056 tris per character desktop LOD,
   624–720 mobile LOD** (police cap is the heaviest), inside the
   directed bands (~1–2k / ~600–800). Draw delta: player 1, each NPC
   1 — the character draw count did not grow.
2. **Animation polish on the new rig** (`applyPose` in rig.ts, driven
   by player + npcs): walk cycle with real knee bend and foot
   compensation; two-handed aim pose with pitch tracking (right arm
   to the target, left supporting); recoil as an arm kick plus
   spine/chest counter-lean; death as limb splay + head droop on top
   of the caller's body-fall rotation; three NPC idle variants —
   weight shift, look-around, arms crossed. The Wave 4 camera-follow
   fill light is unchanged and keeps the new models lit from the
   camera side.
3. **Proper cars + police variant** (world; details in
   `qa/wave5-world-notes.md`). The merged-box parked cars are gone:
   a shared low-poly car builder (body with hood/trunk deck, glass
   band, roof, wheels with hubcaps on the correct axis, lit head/
   taillight bucket) places the six parked cars, a burned wreck, and
   a police car — black body, white door panels, roof light bar with
   red/blue segments — at (-44, -16). Static cars merged into 4
   material buckets: **+2 draws** net.
4. **Ambient traffic.** Far-shore road across the water with 4 cars
   driving both directions, headlight glow quads, no colliders —
   backdrop only (**+8 draws**).
5. **Fire + smoke at the docks.** The burned wreck on the pier burns:
   pooled flame and smoke point systems (one shader, procedural soft
   discs), a flickering point light (desktop only), and a scorched
   ground disc (**+3 draws**).
6. **Lamp pools + lit signage.** One merged additive draw lays a warm
   light pool under every lamp (plus desktop-only wet streak decals
   on the pier); warehouse signage is now lit (MeshBasic, "DUSKFALL
   FREIGHT", "PIER 9"), and two neon "DOCK BAR" signs (cyan/magenta)
   hang on the far shore (**+4 draws** total).
7. **Mid-ground density.** The empty band between the docks and the
   skyline is filled: 8 far-shore warehouse blocks, ~30 extra
   containers, a third crane silhouette, a shore fence line — all
   merged into pre-existing buckets (**+0 draws**).

World draw accounting (builder's estimates): Wave 4 baseline 95/55 →
+17 world-side, plus the character system re-wire; the smoke gate's
measured whole-frame totals below are the authoritative numbers.

### Wave 5 gate results

| Gate | Desktop | Mobile |
| --- | --- | --- |
| tsc --noEmit | clean | clean |
| vite build | clean — bundle 705.80 kB (gzip 187.16 kB) | same |
| smoke: spawn / input / walk / shoot / dialogue / quest | all pass | all pass |
| console errors | **0** | **0** |
| draw calls | **108** (budget 400) | **60** (budget 150) |
| triangles | **88,029** | **34,088** |

Provenance, stated plainly: the smoke rows are from
`qa/smoke-report.json` written 2026-10-20 18:33 UTC by the
coordinator's run on the final gameplay tree — the finisher did not
re-run the full smoke. The finisher DID re-run tsc and build on the
final tree (clean; bundle 705.80 kB / 187.16 kB gzip including the
QA camera hook below, +0.14 kB over the coordinator's 705.66 kB) and
recaptured every still. Draw deltas vs Wave 4: desktop 95→108 (+13
measured of the +17 estimated; the pose's frustum accounts for the
rest), mobile 55→60. Tri growth is the new character geometry plus
cars, counted whole-frame as in Wave 4.

**fps: still not measurable in this sandbox, stated plainly** — same
SwiftShader caveat as Waves 3–4. The 60fps desktop / 30fps S25
targets remain unverifiable here and need the real-device pass.

### Before/after

Befores: `qa/screenshots/before-wave5/` (Wave 4 set). Afters — the
complete set was recaptured by the finisher on the final tree (the
coordinator's mobile stills for pier-lamps / vic / hud were still
Wave 4 files; they are Wave 5 now): docks wide (both tiers),
character close-up lit back (both tiers), Vic dialogue framing (both
tiers — the police car with lit light bar and headlights sits in the
desktop frame), **character-front (both tiers)** and
**character-cop (both tiers)** — new this wave — pier lamps, the
burning wreck (life-fire), the police car (life-police), HUD
close-ups.

The front/cop close-ups are true close-ups, and the first attempt's
failure is disclosed: the coordinator's versions used the follow
camera, which cannot get closer than its ~5 m boom, so the "front"
shot showed a small figure between containers and the "cop" was a
figure ~12 m away. The finisher added a QA-only camera override to
the harness path (`__game.setCamOverride`, null in gameplay,
mirroring the existing `setShotYaw` stills hook) and pinned the
camera ~2.3–2.6 m in front of the subject, front three-quarter, sun
on the face. What the eye sees in them: a shaped head with hair and
a readable painted face (eyes, brows, nose, stubble), tapered
jacket with zipper and pockets, arms ending in hands, separate
tapered legs — and for the cop, the cap, the dark uniform and the
gold chest badge. The two cop close-ups are different officers
(different atlas variants), one mid-stride with knees bent.

### Wave 5 cuts / disclosures

- **The fire reads small in the wide shots.** In life-fire (both
  tiers) the wreck's flame is a modest plume at the car's nose with
  a visible smoke puff and ground glow — physically there and
  animated, but at the canonical pose's distance it does not
  dominate the frame. No closer fire close-up was staged; the item
  is marked shipped-with-that-caveat, not oversold.
- **Traffic is a backdrop, as briefed:** fused materials, glow-quad
  headlights, no colliders, far shore only. In the docks wide shots
  the traffic band is present across the water but individual cars
  do not draw the eye at dusk distances.
- The police light bar reads clearly in the Vic framing (blue
  segment lit, headlights on); in life-police it is mostly a roof
  silhouette at that angle. "PD" door text was skipped per the
  world builder's brief (optional).
- The click-to-lock banner crosses several wide stills (the stills
  harness never pointer-locks; same artifact disclosed in Wave 4).
  The finisher's re-shot mobile front close-up dismisses it first;
  the banner does not obscure any headline subject.
- QA-only additions by the finisher (no gameplay effect):
  `__game.setCamOverride` in `src/main.ts`, and `scripts/stills.mjs`
  gained per-tier runs, `--only` shot filters, the free-camera
  close-ups, and a CDP-clip HUD capture (Playwright's locator
  screenshot times out under SwiftShader).
- Nothing deferred to Wave 6 from this brief: characters, cars,
  traffic, fire, lamps/signage, mid-ground and animation polish all
  landed. The standing unmeasured item remains fps on real
  hardware.
