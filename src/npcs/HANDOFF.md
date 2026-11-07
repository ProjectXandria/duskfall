# NPCS + AI + WANTED — handoff

Owner file: `src/npcs/index.ts`. Exports `createNPCSystem(deps): NPCSystemAPI`
plus the dependency-shape interfaces (`NPCWorldAPI`, `NPCPlayerAPI`,
`NPCCombatAPI`, `NPCSystemDeps`), `NPCKind`, `NPCHitTarget`,
`CharacterHitResult`. Imports only `three` + `../core/*`. `tsc --noEmit` clean
for this workstream; headless smoke test (spawn / aggro / hitscan / kills /
wanted / decay / pickups / corpse lifecycle / NaN scan) passes.

## Rendering

- 6 `InstancedMesh` (torso, head, armL, armR, legL, legR) shared across ALL
  NPCs, per-instance color for palettes → **6 draw calls for every character**.
- 2 more `InstancedMesh` for pickups (spinning bill quads, health-kit boxes)
  → 8 draw calls total for this system.
- Capacity = `tier.pedCount + tier.gangCap + tier.copCap + 8`
  (mobile 26, desktop 40). Slots are pool indices; freed slots are zero-scaled.
- One shared low-poly humanoid rig: box torso/head, joint-pivoted box arms/legs,
  walk-cycle limb swing composed per-frame on CPU. GTA-III blocky style.
  Clothing via 64px procedural canvas textures (collar/buttons, face hint,
  limb shading) tinted by instance color. `MeshLambertMaterial`.
- Corpses: fall to ground over 0.4s (eased), lie 20s, sink over 2s, slot freed.

## Behavior tables

| Kind | HP | Speed | Damage | Notes |
|---|---|---|---|---|
| ped | 30 | 1.5–2.5 walk, 5.0 flee | — | wanders seeded anchors, idles 1–3s, flees 6s from gunshots <25m or when hurt |
| gang | 60 | 4.2 approach, 2.6 strafe | pistol bursts of 3, 8–14/hit | idle patrol 6m → aggro on sight (<28m + LOS), damage, loud noise <30m, or ally killed <25m; approaches to 11–18m band, strafes (switch 1–3s), backs off <11m; hit chance 0.62→0.15 by distance |
| cop 1★ | 80 | 5.5 chase | baton 10 @ <1.4m, 1.0s cd | |
| cop 2★ | 80 | 5.5 chase | pistol 8–12, shot every 0.9–1.6s | |
| cop 3★+ | 80 | 6.0 chase | pistol 10–14 | |

- Cops lose the player after 10s unseen (dist > 45m LOS-checked, or no LOS);
  then stand down. Stood-down cops with 0 stars despawn after 25s calm.
- LOD: full AI within 60m of player; beyond that, gang run cheap patrol only
  (peds/cops unchanged — peds are cheap already).
- LOS: segment-vs-AABB slab test vs `world.colliders` at eye height
  (1.5m → 1.4m); AABBs with `max.y < 1.0` are ignored as sight blockers.
  Throttled per NPC (0.4–0.5s).

## Wanted

- `heat` 0–100; `stars = min(5, floor(heat / 20))`.
- Decay 7/s whenever **no aggro'd cop currently sees the player** (LOS + <60m).
- `setWanted(n)` sets `heat = n*20` (quest use). `addHeat(n)` adds/clamps.
- Emits `wantedChanged { stars }` on star transitions.
- **Auto-spawn:** when stars *increase*, cops are topped up to
  `min(stars, tier.copCap)` near the player. So `addHeat`/`setWanted` alone
  produces the chase — main does not need to call `spawnCops` manually
  (but still can).
- Crimes handled *inside* this system (main only calls `addHeat` for
  quest/scripted crimes):
  - ped killed while a cop within 40m **and** with LOS to the body: +34 heat
  - gang killed witnessed the same way: +10 heat
  - loud gunshot (`notifyGunshot(pos, loud=true)`) with any cop within 40m: +8
- Emits `npcKilled { kind: 'ped'|'gang'|'cop', pos }` (quests listen for this).

## notifyGunshot wiring (required)

`combat.onFired` signature is `(fromPlayer, loud) => void`. Main must wire:

```ts
combat.onFired = (fromPlayer: boolean, loud: boolean) => {
  const muzzle = new THREE.Vector3();
  combat.muzzleWorld(muzzle);           // CombatAPI has muzzleWorld
  npcs.notifyGunshot(muzzle, loud);
};
```

`notifyGunshot(pos, loud=true)` makes peds within 25m flee 6s, aggros gang
within 30m, and adds +8 heat if loud and a cop is within 40m.

## Hitscan contract

`raycastCharacters(origin, dir, range, include)` tests a ray against each
active non-corpse NPC's vertical body segment (feet→head+1.7m, radius 0.45),
nearest first, filtered by `include`. **Player bullets must pass
`['gang','cop']`** — peds are never hit by player hitscan (per collision
matrix). Melee resolvers should use the same include list (hostiles only).

`HitResult.target` is an `NPCHitTarget`: `{ kind, applyDamage(n) }`.
Main's resolver wiring should be:

```ts
combat.setResolver((r: HitRequest) => {
  if (!r.fromPlayer) return null;                    // enemy bullets never hit NPCs
  const hit = npcs.raycastCharacters(r.origin, r.dir, r.range, ['gang', 'cop']);
  if (hit) (hit.target as NPCHitTarget).applyDamage(r.damage);
  return hit;
});
```

NPC-fired shots never go through the resolver — gang/cops call
`player.takeDamage` directly with their own hit-chance roll.

## Pickups

- Gang death: 70% cash $25–80, 30% health kit (independent rolls, so sometimes both).
- Cop death: 50% cash $10–40. Peds drop nothing.
- Walk-over collect radius 1.4m → emits `pickup { type: 'cash'|'health', amount }`.
  **This system owns no cash/XP state** — the RPG workstream listens to
  `pickup` and applies cash (health kit `amount: 25` → `player.heal(25)`).
- Cap 14 live pickups; 45s expiry.

## Collision matrix (implemented)

- NPCs: circle push-out vs `world.colliders` (body-height AABBs only) + world
  bounds clamp; pairwise separation (r=0.35 each); push-out vs player (0.55m).
- Player bullets: gang/cops only (resolver include list). Enemy bullets: player
  only (direct `takeDamage`, never raycast NPCs). Melee: hostiles only.

## Events emitted

- `wantedChanged { stars: number }`
- `npcKilled { kind: 'ped'|'gang'|'cop', pos: THREE.Vector3 }`
- `pickup { type: 'cash'|'health', amount: number }`

## Determinism

- Ped anchors + initial roster: `saltStream(WORLD_SEED, SALTS.peds)`.
- All runtime rolls use the injected `deps.rng`. No `Math.random()` anywhere.

## Deviations / notes for the coordinator

1. `notifyGunshot(pos, loud?)` is an **extra method** beyond BRIEF's
   `NPCSystemAPI` — the task spec required it for the `combat.onFired` wiring.
2. `HitResult.target` is typed `unknown`; it always carries `NPCHitTarget`
   — cast at the call site (see snippet above).
3. `counts()` counts **living** NPCs (corpses excluded) — quest kill tracking
   should use the `npcKilled` event, not poll counts.
4. `clearAllHostiles()` also zeroes heat (quest cleanup semantics).
5. Quest-giver pinning: not exposed — this API spawns only ambient peds
   (wandering), gang squads, and cops. If quests need a visible pinned NPC
   for Vic, either add a `spawnPinnedPed(pos)` method or let the quests
   workstream place its own static mesh at `world.questGiverSpawn`.
6. Dependency interfaces are declared locally (`NPCWorldAPI` etc.) because
   WS-world/WS-player/WS-combat build in parallel; their real APIs are
   structural supersets, so pass them straight in.
7. `src/world/index.ts` currently has its own tsc errors (unrelated —
   WS-world's problem, e.g. `WORLD_SEED` import); `src/npcs` is clean.
