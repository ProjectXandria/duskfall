# WS-combat — Handoff

See `src/player/HANDOFF.md` for the combined handoff (wiring, controls,
deviations). This file covers combat internals.

## Weapons

| # | Name   | dmg | rpm | mag | reserve | spread | auto  | range | tracer   | unlocked |
|---|--------|-----|-----|-----|---------|--------|-------|-------|----------|----------|
| 0 | Pistol | 24  | 330 | 12  | 48      | 0.012  | no    | 60    | warm white | yes    |
| 1 | SMG    | 15  | 800 | 32  | 96      | 0.03   | yes   | 50    | amber    | no       |

- RPM gating via internal clock; semi-auto re-arms on `releaseTrigger()`.
- Reload: 1.3 s, transfers `min(magSize - mag, reserve)`; switching weapons
  cancels reload; auto-reload triggers on empty trigger pull.
- `unlockWeapon(i)` flips the locked flag (quest reward hook). Digit2 on a locked
  weapon is ignored.

## Hitscan pipeline (`triggerHeld`)

1. RPM / mag / reload / unlock gates.
2. Spread jitter applied to a module-temp dir (runtime `Math.random`, not worldgen).
3. `muzzleWorld()` → muzzle tip (gun is mounted in the player's right hand).
4. `resolve()` → injected resolver, else null (tracers still fire to range end).
5. `spawnTracer(muzzle → hitPoint, tracerColor)`; impact puff on hit.
6. Player shots: pooled flash (1 PointLight, 40 ms) + `onFired(fromPlayer, true)`.

## Pools (all preallocated, zero per-frame allocation)

- **Tracers**: 1 `InstancedMesh` (thin box, 48), per-instance color, 60 ms life,
  swap-remove. Shared by player + NPCs via `spawnTracer`.
- **Impact puffs**: 16 sprites, 160 ms life, scale-up + fade.
- **Melee swooshes**: 2 additive arc quads, 120 ms life.
- **Muzzle flash**: 1 `PointLight` (intensity 26, distance 9, decay 2) + 1 additive
  radial sprite — player only, never more than 1 dynamic light from combat.

## Melee

`melee(origin, dir, damage)`: 0.45 s cooldown, 2.4 m range, approximated as a
3-ray fan (±0.28 rad) through the hitscan resolver, nearest hit wins. Swoosh
visual always plays; `onFired(true, false)` (quiet — no wanted heat by itself).

## API notes

- `muzzleWorld(out)` fills the gun's muzzle tip world position (falls back to
  last known if the gun was never attached).
- `ammoInMag` / `reserveAmmo` are getters for the current weapon (HUD reads these).
- `weapons` / `currentIndex` exposed for HUD weapon name display.
- The internal `HitRequest` is reused across calls — resolver must not retain it.
