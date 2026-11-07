# DUSKFALL — Brief

Open-world action RPG, PS2 / GTA-III-era textured low-poly. Reference:
`~/workspace/user/files/6561_2_s350.png` (dusk docks, Tri-State Shipping warehouse,
skyline across water, cop car, wanted stars, HUD: clock / cash / weapon+ammo /
health / minimap / mission text "Take out the gang members at the docks").

Local-only repo. NEVER push anywhere — no remote, ever.

## Art bible (TEXTURED low-poly realism — NOT voxel)

- Palette: dusk sky (deep indigo zenith → burnt orange horizon), low warm sun,
  dark blue water with orange specular streak, gray asphalt, red-brown brick,
  rust-red/orange/green containers, gray chain-link, amber sodium streetlights,
  downtown skyline = dark silhouettes with emissive lit windows.
- All textures procedural canvas-generated (brick, asphalt, concrete,
  corrugated metal, painted signage). Zero external assets. 128–256px canvases,
  `SRGBColorSpace`, anisotropy 4. Fictional signage only:
  "TRI-STATE SHIPPING CO.", "PIER 9", "NO TRESPASSING", "DUSKFALL DOCKS", etc.
- Characters: low-poly humanoids (~800–1500 tris), GTA-III-style blocky limbs,
  simple painted clothing textures, walk-cycle limb swing. NOT voxel.
- Lighting: hemisphere (dusk purple) + one warm directional (low sun).
  Fog: `FogExp2`, dusky purple-orange. Emissive windows on skyline.
  Muzzle flash: one pooled PointLight, never more than 2 dynamic lights.
- Mobile tier: no shadows, no antialias, pixelRatio ≤ 1.5, ≤150 draw calls.
  Desktop tier: shadows on, antialias, pixelRatio ≤ 2, richer props.

## V1 scope (playable slice, ON FOOT — drivable cars explicitly OUT)

- World: one docks district (~300×300 m): warehouses w/ signage, container
  stacks (instanced), 2 cranes, chain-link fences, barrels/tires/street props
  (instanced), parked low-poly cars (props only), streetlights, pier along
  water, downtown skyline silhouette across the water, specular water plane,
  gradient dusk skybox + sun disc, fog.
- Player: third-person, WASD + mouse look (pointer lock), sprint, jump.
- NPCs: ambient pedestrians; quest-giver w/ dialogue; gang enemies (approach /
  strafe / shoot or melee, die and fall); cops + wanted stars (crimes raise
  heat, cops chase/attack, heat decays out of sight).
- Combat: melee swing + pistol/SMG hitscan, muzzle flash, tracers, health
  pickups, cash drops.
- RPG: dialogue UI, 3+ mission quest chain (Q1 mirrors the reference mission),
  cash rewards, XP/levels w/ stat bumps, localStorage save (`duskfall-save-v1`).
- HUD echoing the reference: mission text top-left; clock / weapon+ammo /
  health bar / cash / wanted stars top-right; circular minimap bottom-left.
- Touch: basic virtual stick + look-drag + fire/interact buttons (in input.ts).

## Module contracts (each workstream owns its dir, implements exactly this)

`src/core/*` is written by the coordinator — read it, do not rewrite it:
- `config.ts`: `TierName`, `TierConfig`, `TIERS`, `detectTier()`, `SAVE_KEY`
- `rng.ts`: `mulberry32(seed)`, `RNG` helpers — use ONLY salted streams,
  never `Math.random()` in worldgen
- `types.ts`: `AABB {min,max}`, `Updateable {update(dt)}`, `EventBus`
- `input.ts`: `Input` — `axes {x,z}`, `consumeLook(): {dx,dy}`,
  `isDown(action)`, `justPressed(action)`; actions:
  `forward,back,left,right,sprint,jump,fire,reload,interact`

### WS-world → `src/world/index.ts`
```ts
export function buildWorld(scene: THREE.Scene, tier: TierConfig, rng: RNG): WorldAPI
export interface WorldAPI extends Updateable {
  group: THREE.Group;
  colliders: AABB[];                 // static world collision
  groundHeight(x: number, z: number): number;  // 0 on land, -0.5 pier edge safe
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  playerSpawn: THREE.Vector3;
  questGiverSpawn: THREE.Vector3;
  gangCampSpawns: THREE.Vector3[];   // Q1 targets area
  crateYardSpawns: THREE.Vector3[];   // Q2 area
  waterLevel: number;
}
```
Rules: merge static geometry aggressively (BufferGeometryUtils or manual
merge — avoid the addons import, write a tiny merge helper); instanced meshes
for containers/barrels/tires/lamps/windows; ONE draw call per material bucket
where possible; skyline = 1–2 meshes; water = 1 plane.

### WS-player → `src/player/index.ts`, `src/combat/index.ts`
```ts
export function createPlayer(deps: { scene: THREE.Scene; camera: THREE.PerspectiveCamera;
  input: Input; world: WorldAPI; tier: TierConfig }): PlayerAPI
export interface PlayerAPI extends Updateable {
  group: THREE.Object3D;
  position: THREE.Vector3;   // live reference to group.position
  yaw: number;               // facing, set by camera
  health: number; maxHealth: number;
  takeDamage(n: number): void;
  heal(n: number): void;
  isDead(): boolean;
  setMoveEnabled(b: boolean): void;  // disabled during dialogue
}
export function createCombat(deps: { scene: THREE.Scene; tier: TierConfig }): CombatAPI
export interface WeaponDef { name: string; damage: number; rpm: number; magSize: number;
  startReserve: number; spread: number; auto: boolean; range: number; tracerColor: number }
export interface HitRequest { origin: THREE.Vector3; dir: THREE.Vector3; range: number;
  damage: number; fromPlayer: boolean }
export interface HitResult { point: THREE.Vector3; distance: number; target: unknown }
export interface CombatAPI extends Updateable {
  weapons: WeaponDef[]; currentIndex: number;
  ammoInMag: number; reserveAmmo: number;
  // resolver injected by main: world+NPCs answer hitscan
  setResolver(fn: (r: HitRequest) => HitResult | null): void;
  // called by player controller each frame when fire held (handles rpm/reload)
  triggerHeld(origin: THREE.Vector3, dir: THREE.Vector3, fromPlayer: boolean): void;
  melee(origin: THREE.Vector3, dir: THREE.Vector3, damage: number): HitResult | null;
  spawnTracer(from: THREE.Vector3, to: THREE.Vector3, color?: number): void;
  muzzleWorld(out: THREE.Vector3): void;
  onFired: ((fromPlayer: boolean, loud: boolean) => void) | null; // for wanted heat
}
```
Melee: short-range arc in front of player, key F or auto when unarmed? Bind:
LMB fires gun; key V or F = melee swing. Keep both.

### WS-npcs → `src/npcs/index.ts`
```ts
export function createNPCSystem(deps: { scene: THREE.Scene; world: WorldAPI; rng: RNG;
  tier: TierConfig; player: PlayerAPI; combat: CombatAPI; events: EventBus }): NPCSystemAPI
export interface NPCSystemAPI extends Updateable {
  // hitscan support for combat resolver
  raycastCharacters(origin: THREE.Vector3, dir: THREE.Vector3, range: number,
    include: ('ped'|'gang'|'cop')[]): HitResult | null;
  spawnGangSquad(positions: THREE.Vector3[], opts?: { aggro: boolean }): void;
  spawnCops(n: number, near: THREE.Vector3): void;
  setWanted(n: number): void; getWanted(): number;
  addHeat(n: number, pos?: THREE.Vector3): void;
  clearAllHostiles(): void;
  counts(): { peds: number; gang: number; cops: number };
}
```
Behaviors: peds wander waypoints, flee when shots fired nearby; gang idle →
aggro on sight/damage → approach/strafe + shoot (tracers via combat.spawnTracer,
damage via player.takeDamage); cops spawn at edge, chase, shoot at 2+ stars,
melee at 1 star, lose player when unseen 8s → wanted decays. Crimes: killing a
ped/gang in cop sightline or firing loudly near cops → addHeat. Corpses fall
(rotate to ground) and fade after 20s. Cash drops + health pickups spawn on
gang death (simple spinning bill/box meshes, walk-over collect).
Collision matrix: NPCs collide with world AABBs + player; player bullets never
hit peds (per skill: projectiles never hit ambient NPCs — gang/cops only;
melee can hit anyone hostile).

### WS-quests → `src/rpg/quests.ts`, `src/rpg/rpg.ts`, `src/ui/hud.ts`, `src/ui/dialogue.ts`
```ts
export function createRPG(deps: { events: EventBus }): RPGAPI
export interface RPGAPI {
  cash: number; xp: number; level: number;
  addCash(n: number): void; addXP(n: number): void;
  save(slot?: string): void; load(slot?: string): boolean; reset(): void;
  statDamageMul(): number; statMaxHealth(): number;
}
export function createQuestSystem(deps: { world: WorldAPI; player: PlayerAPI;
  npcs: NPCSystemAPI; combat: CombatAPI; rpg: RPGAPI; events: EventBus;
  dialogue: DialogueAPI; hud: HUDApi }): QuestAPI
export interface QuestAPI extends Updateable {
  quests: QuestDef[];           // data
  activeId: string | null;
  acceptQuest(id: string): void;
  objectiveText(): string;      // for HUD tracker
  update(dt: number): void;
}
export function createDialogue(deps: {...}): DialogueAPI  // modal panel, E to advance
export function createHUD(deps: { player: PlayerAPI; combat: CombatAPI; rpg: RPGAPI;
  npcs: NPCSystemAPI; quests: QuestAPI; clock: GameClock }): HUDApi
```
Quests (state machines, data not dialogue): Q1 "Dockside Cleanup" — talk to Vic,
kill 5 gang at the docks, return. Q2 "Hot Cargo" — steal 3 crates from guarded
yard, deliver to truck. Q3 "Heat Wave" — reach 3 stars then lose the heat.
Rewards: cash + XP. Quest giver pinned at questGiverSpawn (never wanders off).
HUD: DOM overlay — mission text top-left; clock/cash/weapon+ammo/health/wanted
top-right; circular canvas minimap bottom-left (player arrow, peds/gang/cops/
quest marker dots, N indicator); dialogue modal center-bottom; damage vignette;
center dot crosshair; pickup toast.

`GameClock`: day time in hours, 18.0 start (dusk), advances slowly; HUD shows HH:MM.

## Perf rules (all workstreams)
- No per-frame allocation in hot loops; reuse temp vectors.
- InstancedMesh per (geometry, material) bucket; merged static geometry.
- `renderer.info.render.calls` readback in debug overlay (`?debug=1`).
- Tier density knobs scale counts only — same code paths both tiers.

## Gates (coordinator runs on final tree)
`tsc --noEmit` clean · `vite build` clean · headless Playwright smoke
(spawn/walk/shoot/accept quest/dialogue, zero console errors) · screenshots:
(1) docks at dusk wide, (2) HUD close-up · draw calls per tier reported.

## Out of v1
Drivable cars, interiors, boats, day/night cycle beyond slow dusk drift,
multiplayer, real audio (WebAudio bleeps OK if cheap — optional).

## Wave 2 — graphics pass (2026-10-19, authorized post-v1-gates)

Priority order: (1) lighting — warm low directional sun + cool hemi fill,
emissive skyline windows, lamp point lights, desktop-only real-time shadows
(mobile keeps baked blob shadows); (2) sky/atmosphere — gradient shader dome
with sun disc + corona + glow, drifting fbm clouds, horizon haze matched to
fog; (3) characters — better proportions, walk/idle animation, detailed
jacket/face textures, plus the v1 camera-framing fix (min boom 0.3x +
high-angle fallback, wider default boom); (4) ground — asphalt variation,
oil/skid decals, reflective puddles near water; (5) particles/juice — pooled
sparks/debris/dust, bigger muzzle flash that lights the scene; (6) post —
vignette + warm grade + subtle grain, cheap on both tiers.

Constraints (unchanged): mobile ≤150 draws / 30fps target (S25 is the
operating device, not second-class); desktop 60fps; all textures procedural,
zero external assets. Grain was cut (cost) — CSS vignette + warm overlay.
