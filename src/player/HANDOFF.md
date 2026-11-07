# WS-player — Handoff

Owner: player + combat workstream. Files: `src/player/index.ts`, `src/combat/index.ts`.

## Exports

`src/player/index.ts`
- `createPlayer(deps: PlayerDeps): PlayerAPI` — `PlayerAPI` is the brief's interface
  verbatim, plus `onDamaged` (see deviations).
- `PlayerDeps` = `{ scene, camera, input, world, tier, combat? }`.
- `WorldLike` — structural subset of `WorldAPI` the controller consumes
  (`colliders`, `groundHeight`, `bounds`, `playerSpawn`). `main.ts` passes the full
  `WorldAPI`; it satisfies this structurally. (WorldAPI isn't importable yet —
  parallel workstream.)

`src/combat/index.ts`
- `createCombat(deps: { scene, tier }): CombatAPI` — `CombatAPI` is the brief's
  interface verbatim, plus `unlockWeapon` (task-required) and small additions
  (see deviations).
- `WeaponDef`, `HitRequest`, `HitResult` copied verbatim from the brief.

## Controls

- WASD / arrows: camera-relative move. Shift: sprint (9.5 m/s vs 6 walk).
- Mouse (pointer lock): yaw + pitch, pitch clamped [-1.2, 0.5].
- Space: jump (v=7.5, g=22, coyote 0.12 s, buffer 0.12 s).
- LMB (held): fire current weapon (semi-auto pistol fires once per press).
- F / V: melee swing (35 dmg, 2.4 m 3-ray fan, 0.45 s cooldown).
- R: reload (1.3 s, auto-reload on empty mag). Digit1 / Digit2: pistol / SMG.

## Wiring (for main.ts)

```ts
const combat = createCombat({ scene, tier });
const player = createPlayer({ scene, camera, input, world, tier, combat });
combat.setResolver((req) => npcs.raycastCharacters(/* ... */) ?? worldHit);
combat.onFired = (fromPlayer, loud) => { if (fromPlayer && loud) npcs.addHeat(...); };
player.onDamaged = (n) => hud.damageFlash(n); // red vignette
// per frame: player.update(dt); combat.update(dt); input.endFrame();
```

- `player.update` drives `combat.triggerHeld(cameraPos, cameraDir, true)` while fire
  is held, `combat.releaseTrigger()` when not, `combat.melee(...)` on F/V,
  `combat.reload()` on R. NPCs use `combat.spawnTracer(from, to, color)` directly.
- `createPlayer` mounts combat's gun mesh into the right hand via
  `combat.attachToHand(...)`.

## Deviations from BRIEF.md (all deliberate)

1. `PlayerAPI.onDamaged: ((n:number)=>void)|null` — added per subagent task; HUD
   red-flash hook (no EventBus in player deps).
2. `PlayerDeps.combat?: CombatAPI` (optional) — added per subagent task so
   `player.update` can bind fire/melee/reload and mount the gun.
3. `CombatAPI` additions: `unlockWeapon(i)` (task-required), `reload()`,
   `releaseTrigger()` (semi-auto re-arm), `attachToHand(parent, offset)`,
   `isReloading()` (HUD "RELOADING" indicator).
4. `WorldLike` local interface instead of importing `WorldAPI` (parallel build).
5. Tri count: the rig is ~13 boxes ≈ 160 tris, below the 800–1500 guidance.
   Kept blocky on purpose — reads correctly at GTA-III camera distance; bumping
   box segments would add tris without visual gain.
6. Melee damage = 35 (brief doesn't specify a number).
7. Muzzle flash = exactly 1 pooled `PointLight` + 1 sprite, player shots only,
   on both tiers.

## Notes for other workstreams

- Melee resolves via a 3-ray fan through the injected resolver (range 2.4).
  The resolver is told `fromPlayer: true`; NPC-side decides the peds/gang/cops
  collision matrix.
- `HitRequest` object is reused internally — the resolver must not retain it.
- `triggerHeld` handles a null resolver gracefully (tracers fire to range end).
- Pistol starts unlocked; SMG starts locked — unlock via `combat.unlockWeapon(1)`
  (quest rewards hook here).
- Camera: boom dist 4.2, height 2.0, right-shoulder offset 0.55, with cheap
  boom shortening against `world.colliders`. Water blocked at z > 58 (slides).
- Draw calls: player ≈ 13 (limb parts with 1–2 material groups each, face plate,
  gun 2). Combat pools: tracers 1 instanced draw, puffs/swooshes only when active.
- Hot paths allocate nothing per frame (module temps; `input.consumeLook()` is
  input's own small object).
