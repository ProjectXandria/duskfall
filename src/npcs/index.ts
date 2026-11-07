// DUSKFALL — NPCS + AI + WANTED workstream.
// Wave 5: NPCs are articulated skinned humanoids (src/characters/rig.ts) —
// one SkinnedMesh per NPC (1 draw each) with jointed elbows/knees/neck/
// spine, a per-character 512px texture atlas (face + outfit), hair
// geometry and a cop uniform + cap. Pickups stay 2 InstancedMesh.
// No per-frame allocation in hot loops: module-level temps only.

import * as THREE from 'three';
import { WORLD_SEED, type TierConfig } from '../core/config';
import { SALTS, mulberry32, range, rangeInt, saltStream, type RNG } from '../core/rng';
import { type AABB, type EventBus, type Updateable } from '../core/types';
import {
  applyPose, createHumanoid, type Humanoid, type HumanoidSpec,
} from '../characters/rig';

// ---------------------------------------------------------------------------
// Dependency shapes (structural). The real WorldAPI / PlayerAPI / CombatAPI
// built by the parallel workstreams are supersets of these, so the
// coordinator can pass them straight in.
// ---------------------------------------------------------------------------

export interface NPCWorldAPI {
  colliders: AABB[];
  groundHeight(x: number, z: number): number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export interface NPCPlayerAPI {
  position: THREE.Vector3; // live reference
  takeDamage(n: number): void;
  isDead(): boolean;
}

export interface NPCCombatAPI {
  spawnTracer(from: THREE.Vector3, to: THREE.Vector3, color?: number): void;
}

export interface NPCSystemDeps {
  scene: THREE.Scene;
  world: NPCWorldAPI;
  rng: RNG;
  tier: TierConfig;
  player: NPCPlayerAPI;
  combat: NPCCombatAPI;
  events: EventBus;
}

export type NPCKind = 'ped' | 'gang' | 'cop';

/** What raycastCharacters puts in HitResult.target. Cast at the call site. */
export interface NPCHitTarget {
  kind: NPCKind;
  applyDamage(n: number): void;
}

export interface CharacterHitResult {
  point: THREE.Vector3;
  distance: number;
  target: unknown; // NPCHitTarget
}

export interface NPCSystemAPI extends Updateable {
  raycastCharacters(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    range: number,
    include: NPCKind[],
  ): CharacterHitResult | null;
  spawnGangSquad(positions: THREE.Vector3[], opts?: { aggro: boolean }): void;
  spawnCops(n: number, near: THREE.Vector3): void;
  setWanted(n: number): void;
  getWanted(): number;
  addHeat(n: number, pos?: THREE.Vector3): void;
  clearAllHostiles(): void;
  counts(): { peds: number; gang: number; cops: number };
  /** Main wires: combat.onFired = (fromPlayer, loud) => npcs.notifyGunshot(muzzlePos, loud) */
  notifyGunshot(pos: THREE.Vector3, loud?: boolean): void;
  /** Live positions for the HUD radar. Allocates a small array — call at low Hz. */
  radarBlips(): { x: number; z: number; kind: NPCKind }[];
}

// ---------------------------------------------------------------------------
// Module temps (no per-frame allocation)
// ---------------------------------------------------------------------------

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _locM = new THREE.Matrix4();
const _s1 = new THREE.Vector3(1, 1, 1);
const _s0 = new THREE.Vector3(0, 0, 0);
const _mv = new THREE.Vector3();
const _muzzle = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _w0 = new THREE.Vector3();
const _hitP = new THREE.Vector3();

const NPC_RADIUS = 0.35;

type NPCState = 'idle' | 'wander' | 'flee' | 'patrol' | 'chase' | 'combat' | 'dead';

interface NPC {
  active: boolean;
  slot: number;
  kind: NPCKind;
  state: NPCState;
  hp: number;
  pos: THREE.Vector3;
  yaw: number;
  targetYaw: number;
  speed: number;
  walkPhase: number;
  moving: boolean;
  target: THREE.Vector3;
  anchor: THREE.Vector3;
  idleT: number;
  fleeT: number;
  fleeFrom: THREE.Vector3;
  aggro: boolean;
  fireT: number;
  burstLeft: number;
  burstT: number;
  strafeDir: number;
  strafeT: number;
  losOk: boolean;
  losT: number;
  unseenT: number;
  calmT: number;
  deadT: number;
  fallPitch: number;
  meleeT: number;
  hit: NPCHitTarget;
  /** Wave 5 rig: lazily created skinned humanoid + pose state. */
  hum: Humanoid | null;
  idleVariant: number;
  aimBlend: number;
  recoilT: number;
}

interface Pickup {
  active: boolean;
  type: 'cash' | 'health';
  amount: number;
  pos: THREE.Vector3;
  spin: number;
  life: number;
}

interface NPCSystemState {
  deps: NPCSystemDeps;
  pool: NPC[];
  capacity: number;
  anchors: THREE.Vector3[];
  pickups: Pickup[];
  heat: number;
  stars: number;
  meshBill: THREE.InstancedMesh;
  meshKit: THREE.InstancedMesh;
  /** Baked blob shadows (mobile tier only — desktop uses the shadow map). */
  meshBlob: THREE.InstancedMesh | null;
  time: number;
  pedRespawnT: number;
  blobDirty: boolean;
}


function pickupTexture(kind: 'bill' | 'kit'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d')!;
  if (kind === 'bill') {
    g.fillStyle = '#2a7a3a';
    g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#1d5a2a';
    g.fillRect(4, 4, 56, 56);
    g.fillStyle = '#3f9e52';
    g.fillRect(10, 10, 44, 44);
    g.fillStyle = '#d8f0dc';
    g.font = 'bold 30px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('$', 32, 34);
  } else {
    g.fillStyle = '#e8e8e8';
    g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#c22';
    g.fillRect(26, 12, 12, 40);
    g.fillRect(12, 26, 40, 12);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const _vc = new THREE.Color();

/** Fill a `color` attribute so merged parts can carry per-part tint
 *  (e.g. dark shoes under pants-colored legs). Multiplies with
 *  instanceColor and map, exactly like the old tintGeo approach. */
function paintGeo(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  _vc.setHex(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = _vc.r;
    arr[i * 3 + 1] = _vc.g;
    arr[i * 3 + 2] = _vc.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function makeInstanced(
  geo: THREE.BufferGeometry,
  tex: THREE.Texture,
  capacity: number,
  shadows: boolean,
  roughness = 0.9,
): THREE.InstancedMesh {
  // Wave 4: MeshStandardMaterial — cloth 0.9 / skin 0.62 / pickups lower.
  // vertexColors + InstancedMesh.setColorAt still multiply map x geo-color
  // x instance-color exactly as under Lambert.
  const mat = new THREE.MeshStandardMaterial({ map: tex, vertexColors: true, roughness, metalness: 0 });
  const m = new THREE.InstancedMesh(geo, mat, capacity);
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.frustumCulled = false;
  m.castShadow = shadows;
  // park every instance far underground until used
  _e.set(0, 0, 0);
  _q.setFromEuler(_e);
  _p.set(0, -100, 0);
  _locM.compose(_p, _q, _s0);
  for (let i = 0; i < capacity; i++) m.setMatrixAt(i, _locM);
  m.instanceMatrix.needsUpdate = true;
  return m;
}

// ---------------------------------------------------------------------------
// Palettes
// ---------------------------------------------------------------------------

const PED_SHIRTS = [
  '#b8452e', '#3e6bb0', '#4a9e5c', '#c9a13b', '#7a4a9e', '#9a9aa0',
  '#2e8a8a', '#c96a3b', '#8a2f4a', '#3f7a52', '#5c6e9e', '#a8763e',
  '#6e4a7a', '#476b5d',
];
const PED_PANTS = [
  '#2b2f36', '#4a3f30', '#1e3a5c', '#5c5c5c',
  '#3a2e28', '#24303e', '#4e4a3a', '#33302e',
];
const PED_JACKETS = ['#5c3a26', '#2e4a68', '#4a4a52', '#6e2f22', '#3a5c48'];
const SKINS = ['#e8b88a', '#c98e5f', '#8a5a3a', '#5c3a24', '#f0c8a0', '#a06a42'];
const GANG_SHIRTS = ['#333338', '#402a2a', '#2a2a30', '#4a2a1e', '#23232a'];


// ---------------------------------------------------------------------------
// Segment vs AABB (slab test), 3D — LOS blocker test
// ---------------------------------------------------------------------------

function segHitsAABB(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  box: AABB,
): boolean {
  // ignore low ground-like slabs — they are not sight blockers
  if (box.max.y < 1.0) return false;
  let tmin = 0;
  let tmax = 1;
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  // X
  if (Math.abs(dx) < 1e-9) {
    if (ax < box.min.x || ax > box.max.x) return false;
  } else {
    let t1 = (box.min.x - ax) / dx;
    let t2 = (box.max.x - ax) / dx;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  // Y
  if (Math.abs(dy) < 1e-9) {
    if (ay < box.min.y || ay > box.max.y) return false;
  } else {
    let t1 = (box.min.y - ay) / dy;
    let t2 = (box.max.y - ay) / dy;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  // Z
  if (Math.abs(dz) < 1e-9) {
    if (az < box.min.z || az > box.max.z) return false;
  } else {
    let t1 = (box.min.z - az) / dz;
    let t2 = (box.max.z - az) / dz;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  return true;
}

function losClear(s: NPCSystemState, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const cols = s.deps.world.colliders;
  for (let i = 0; i < cols.length; i++) {
    if (segHitsAABB(ax, ay, az, bx, by, bz, cols[i])) return false;
  }
  return true;
}

function losNPCtoPlayer(s: NPCSystemState, n: NPC): boolean {
  const pp = s.deps.player.position;
  return losClear(s, n.pos.x, n.pos.y + 1.5, n.pos.z, pp.x, pp.y + 1.4, pp.z);
}

// ---------------------------------------------------------------------------
// Movement + collision
// ---------------------------------------------------------------------------

function collideWorld(s: NPCSystemState, p: THREE.Vector3, r: number): void {
  const cols = s.deps.world.colliders;
  for (let i = 0; i < cols.length; i++) {
    const b = cols[i];
    if (b.max.y < 0.3 || b.min.y > 1.6) continue; // not body-height
    const cx = Math.max(b.min.x, Math.min(p.x, b.max.x));
    const cz = Math.max(b.min.z, Math.min(p.z, b.max.z));
    const dx = p.x - cx, dz = p.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 < r * r) {
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        p.x = cx + (dx / d) * r;
        p.z = cz + (dz / d) * r;
      } else {
        // inside the box: push out along smallest penetration axis
        const pl = p.x - b.min.x, pr = b.max.x - p.x;
        const pn = p.z - b.min.z, pf = b.max.z - p.z;
        const m = Math.min(pl, pr, pn, pf);
        if (m === pl) p.x = b.min.x - r;
        else if (m === pr) p.x = b.max.x + r;
        else if (m === pn) p.z = b.min.z - r;
        else p.z = b.max.z + r;
      }
    }
  }
  const bd = s.deps.world.bounds;
  if (p.x < bd.minX + 1) p.x = bd.minX + 1;
  else if (p.x > bd.maxX - 1) p.x = bd.maxX - 1;
  if (p.z < bd.minZ + 1) p.z = bd.minZ + 1;
  else if (p.z > bd.maxZ - 1) p.z = bd.maxZ - 1;
}

function faceMove(n: NPC, dx: number, dz: number): void {
  n.targetYaw = Math.atan2(dx, dz);
}

function stepToward(s: NPCSystemState, n: NPC, tx: number, tz: number, speed: number, dt: number): boolean {
  const dx = tx - n.pos.x, dz = tz - n.pos.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.05) { n.moving = false; return true; }
  const step = Math.min(d, speed * dt);
  n.pos.x += (dx / d) * step;
  n.pos.z += (dz / d) * step;
  faceMove(n, dx, dz);
  n.walkPhase += dt * speed * 3.4;
  n.moving = true;
  collideWorld(s, n.pos, NPC_RADIUS);
  n.pos.y = s.deps.world.groundHeight(n.pos.x, n.pos.z);
  return d - step < 0.6;
}

function yawLerp(n: NPC, dt: number): void {
  let d = n.targetYaw - n.yaw;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  n.yaw += d * Math.min(1, dt * 10);
}

// ---------------------------------------------------------------------------
// NPC lifecycle
// ---------------------------------------------------------------------------

function allocNPC(s: NPCSystemState): NPC | null {
  for (let i = 0; i < s.pool.length; i++) {
    const n = s.pool[i];
    if (!n.active) {
      n.active = true;
      return n;
    }
  }
  return null;
}

function zeroSlot(s: NPCSystemState, slot: number): void {
  if (s.meshBlob) {
    _e.set(0, 0, 0);
    _q.setFromEuler(_e);
    _p.set(0, -100, 0);
    _locM.compose(_p, _q, _s0);
    s.meshBlob.setMatrixAt(slot, _locM);
    s.blobDirty = true;
  }
}

/** Lazily build the NPC's skinned humanoid (first spawn) and show it. */
function ensureHum(s: NPCSystemState, n: NPC, spec: HumanoidSpec): void {
  if (!n.hum) {
    n.hum = createHumanoid(s.deps.tier, spec);
    n.hum.group.rotation.order = 'YXZ';
    s.deps.scene.add(n.hum.group);
  } else {
    n.hum.setSpec(spec);
  }
  n.hum.group.visible = true;
}

function freeNPC(s: NPCSystemState, n: NPC): void {
  n.active = false;
  n.state = 'idle';
  if (n.hum) n.hum.group.visible = false;
  zeroSlot(s, n.slot);
}

const HAIRS = ['#1c1410', '#2a1c12', '#4a3220', '#6e5136', '#9a8a76', '#c8c8c8', '#101010'];
const SHOE_COLORS = ['#1c1a18', '#2e2a26', '#20242c', '#4a3a2c', '#5c2020'];

function pickStr(rng: RNG, arr: string[]): string {
  return arr[Math.floor(rng() * arr.length) % arr.length];
}

/** Build the per-character atlas spec for a spawn. Draws from the gameplay
 *  rng in the same functions that used to draw palette colors, so spawn
 *  ordering/determinism is unchanged in shape. */
function buildSpec(s: NPCSystemState, n: NPC): HumanoidSpec {
  const rng = s.deps.rng;
  const skin = pickStr(rng, SKINS);
  const hair = pickStr(rng, HAIRS);
  const seed = Math.floor(rng() * 1e9) + n.slot * 131;
  const stubble = rng() < 0.4;
  if (n.kind === 'cop') {
    return {
      skin, hair, hairStyle: 'policeCap', top: 'uniform', topColor: '#232f5e',
      sleeves: 'long', pants: '#16224a', shoes: '#14100c', stubble: false, seed,
    };
  }
  if (n.kind === 'gang') {
    const jacket = rng() < 0.55;
    return {
      skin, hair,
      hairStyle: rng() < 0.45 ? 'cap' : rng() < 0.6 ? 'short' : 'bald',
      top: jacket ? 'jacket' : 'tee',
      topColor: pickStr(rng, GANG_SHIRTS),
      sleeves: jacket ? 'long' : 'short',
      pants: pickStr(rng, PED_PANTS),
      shoes: pickStr(rng, SHOE_COLORS),
      stubble: rng() < 0.6, seed,
    };
  }
  const jacketed = rng() < 0.5;
  const shirt = pickStr(rng, PED_SHIRTS);
  return {
    skin, hair,
    hairStyle: rng() < 0.4 ? 'cap' : rng() < 0.75 ? 'short' : 'bald',
    top: jacketed ? 'jacket' : rng() < 0.5 ? 'shirt' : 'tee',
    topColor: jacketed ? pickStr(rng, PED_JACKETS) : shirt,
    sleeves: jacketed || rng() < 0.5 ? 'long' : 'short',
    pants: pickStr(rng, PED_PANTS),
    shoes: pickStr(rng, SHOE_COLORS),
    stubble, seed,
  };
}

function spawnPed(s: NPCSystemState, x: number, z: number, anchor: THREE.Vector3): void {
  const n = allocNPC(s);
  if (!n) return;
  const rng = s.deps.rng;
  n.kind = 'ped';
  n.hit.kind = 'ped';
  n.state = 'wander';
  n.hp = 30;
  n.pos.set(x, s.deps.world.groundHeight(x, z), z);
  n.yaw = rng() * Math.PI * 2;
  n.targetYaw = n.yaw;
  n.speed = range(rng, 1.5, 2.5);
  n.walkPhase = rng() * 6;
  n.moving = false;
  n.target.copy(anchor);
  n.anchor.copy(anchor);
  n.idleT = 0; n.fleeT = 0; n.fleeFrom.set(0, 0, 0);
  n.aggro = false; n.fireT = 0; n.burstLeft = 0; n.burstT = 0;
  n.strafeDir = 1; n.strafeT = 0; n.losOk = false; n.losT = rng() * 0.4;
  n.unseenT = 0; n.calmT = 0; n.deadT = 0; n.fallPitch = 0; n.meleeT = 0;
  n.aimBlend = 0; n.recoilT = 0;
  n.idleVariant = Math.floor(rng() * 3) % 3;
  ensureHum(s, n, buildSpec(s, n));
}

function spawnGang(s: NPCSystemState, x: number, z: number, aggro: boolean): void {
  const n = allocNPC(s);
  if (!n) return;
  const rng = s.deps.rng;
  n.kind = 'gang';
  n.hit.kind = 'gang';
  n.state = 'patrol';
  n.hp = 60;
  n.pos.set(x, s.deps.world.groundHeight(x, z), z);
  n.anchor.set(x, n.pos.y, z);
  n.target.set(x, n.pos.y, z);
  n.yaw = rng() * Math.PI * 2;
  n.targetYaw = n.yaw;
  n.speed = 4.2;
  n.walkPhase = rng() * 6;
  n.moving = false;
  n.idleT = range(rng, 0.5, 2);
  n.fleeT = 0;
  n.aggro = aggro;
  if (aggro) n.state = 'combat';
  n.fireT = range(rng, 0.5, 1.2);
  n.burstLeft = 0; n.burstT = 0;
  n.strafeDir = rng() < 0.5 ? -1 : 1;
  n.strafeT = range(rng, 1, 3);
  n.losOk = false; n.losT = 0;
  n.unseenT = 0; n.calmT = 0; n.deadT = 0; n.fallPitch = 0; n.meleeT = 0;
  n.aimBlend = 0; n.recoilT = 0;
  n.idleVariant = Math.floor(rng() * 2) % 2;
  ensureHum(s, n, buildSpec(s, n));
}

function spawnCop(s: NPCSystemState, x: number, z: number): void {
  const n = allocNPC(s);
  if (!n) return;
  const rng = s.deps.rng;
  n.kind = 'cop';
  n.hit.kind = 'cop';
  n.state = 'chase';
  n.hp = 80;
  n.pos.set(x, s.deps.world.groundHeight(x, z), z);
  n.anchor.set(x, n.pos.y, z);
  n.target.set(x, n.pos.y, z);
  n.yaw = rng() * Math.PI * 2;
  n.targetYaw = n.yaw;
  n.speed = 5.5;
  n.walkPhase = rng() * 6;
  n.moving = false;
  n.idleT = 0; n.fleeT = 0;
  n.aggro = true;
  n.fireT = range(rng, 0.6, 1.2);
  n.burstLeft = 0; n.burstT = 0;
  n.strafeDir = 1; n.strafeT = 0;
  n.losOk = false; n.losT = 0;
  n.unseenT = 0; n.calmT = 0; n.deadT = 0; n.fallPitch = 0; n.meleeT = 0;
  n.aimBlend = 0; n.recoilT = 0;
  n.idleVariant = 0;
  ensureHum(s, n, buildSpec(s, n));
}

// ---------------------------------------------------------------------------
// Damage / death / drops
// ---------------------------------------------------------------------------

function dropPickup(s: NPCSystemState, x: number, y: number, z: number, type: 'cash' | 'health', amount: number): void {
  for (let i = 0; i < s.pickups.length; i++) {
    const pk = s.pickups[i];
    if (!pk.active) {
      pk.active = true;
      pk.type = type;
      pk.amount = amount;
      pk.pos.set(x, y + 0.35, z);
      pk.spin = 0;
      pk.life = 45;
      return;
    }
  }
}

function damageNPC(s: NPCSystemState, n: NPC, dmg: number): void {
  if (!n.active || n.state === 'dead') return;
  n.hp -= dmg;
  if (n.hp <= 0) {
    killNPC(s, n);
    return;
  }
  // aggro / panic reactions
  if (n.kind === 'gang' || n.kind === 'cop') {
    n.aggro = true;
    n.unseenT = 0;
    if (n.kind === 'gang') n.state = 'combat';
    else n.state = 'chase';
  } else {
    // ped panics away from the player
    n.state = 'flee';
    n.fleeT = 6;
    n.fleeFrom.copy(s.deps.player.position);
  }
}

function killNPC(s: NPCSystemState, n: NPC): void {
  const rng = s.deps.rng;
  n.state = 'dead';
  n.hp = 0;
  n.deadT = 0;
  n.fallPitch = (rng() < 0.5 ? -1 : 1) * Math.PI * 0.5;
  n.moving = false;
  s.deps.events.emit('npcKilled', { kind: n.kind, pos: n.pos.clone() });

  // gang aggro when a nearby ally dies
  if (n.kind === 'gang') {
    for (let i = 0; i < s.pool.length; i++) {
      const o = s.pool[i];
      if (o.active && o.state !== 'dead' && o.kind === 'gang' && o !== n) {
        const d = Math.hypot(o.pos.x - n.pos.x, o.pos.z - n.pos.z);
        if (d < 25) { o.aggro = true; o.state = 'combat'; }
      }
    }
    if (rng() < 0.7) dropPickup(s, n.pos.x, n.pos.y, n.pos.z, 'cash', rangeInt(rng, 25, 80));
    if (rng() < 0.3) dropPickup(s, n.pos.x + 0.8, n.pos.y, n.pos.z, 'health', 25);
  } else if (n.kind === 'cop') {
    if (rng() < 0.5) dropPickup(s, n.pos.x, n.pos.y, n.pos.z, 'cash', rangeInt(rng, 10, 40));
  }

  // witness heat: a cop who can see the kill reports it
  if (n.kind === 'ped' || n.kind === 'gang') {
    for (let i = 0; i < s.pool.length; i++) {
      const c = s.pool[i];
      if (c.active && c.state !== 'dead' && c.kind === 'cop') {
        const d = Math.hypot(c.pos.x - n.pos.x, c.pos.z - n.pos.z);
        if (d < 40 && losClear(s, c.pos.x, c.pos.y + 1.5, c.pos.z, n.pos.x, n.pos.y + 1.2, n.pos.z)) {
          s.heat = Math.min(100, s.heat + (n.kind === 'ped' ? 34 : 10));
          checkStars(s);
          break;
        }
      }
    }
  }
  // nearby peds panic at a killing
  notifyGunshotLocal(s, n.pos, false);
}

// ---------------------------------------------------------------------------
// Wanted
// ---------------------------------------------------------------------------

function checkStars(s: NPCSystemState): void {
  const prev = s.stars;
  s.stars = Math.min(5, Math.floor(s.heat / 20));
  if (s.stars !== prev) {
    s.deps.events.emit('wantedChanged', { stars: s.stars });
    if (s.stars > prev) {
      // fresh heat draws cops: top up to min(stars, cap)
      const living = countKind(s, 'cop');
      const need = Math.min(s.stars, s.deps.tier.copCap) - living;
      if (need > 0) spawnCopsInternal(s, need, s.deps.player.position);
    }
  }
}

function countKind(s: NPCSystemState, kind: NPCKind): number {
  let c = 0;
  for (let i = 0; i < s.pool.length; i++) {
    const n = s.pool[i];
    if (n.active && n.state !== 'dead' && n.kind === kind) c++;
  }
  return c;
}

// ---------------------------------------------------------------------------
// AI behaviors
// ---------------------------------------------------------------------------

function pickWanderTarget(s: NPCSystemState, n: NPC, radius: number): void {
  const rng = s.deps.rng;
  const a = s.anchors[Math.floor(rng() * s.anchors.length) % s.anchors.length];
  const ang = rng() * Math.PI * 2;
  const r = rng() * radius;
  n.target.set(a.x + Math.cos(ang) * r, 0, a.z + Math.sin(ang) * r);
  const bd = s.deps.world.bounds;
  n.target.x = Math.max(bd.minX + 2, Math.min(bd.maxX - 2, n.target.x));
  n.target.z = Math.max(bd.minZ + 2, Math.min(bd.maxZ - 2, n.target.z));
  n.target.y = s.deps.world.groundHeight(n.target.x, n.target.z);
}

function updatePed(s: NPCSystemState, n: NPC, dt: number): void {
  if (n.state === 'flee') {
    n.fleeT -= dt;
    _mv.set(n.pos.x - n.fleeFrom.x, 0, n.pos.z - n.fleeFrom.z);
    const d = _mv.length();
    if (d > 0.01) {
      _mv.multiplyScalar(1 / d);
      faceMove(n, _mv.x, _mv.z);
      n.pos.x += _mv.x * 5 * dt;
      n.pos.z += _mv.z * 5 * dt;
      n.walkPhase += dt * 5 * 3.4;
      n.moving = true;
      collideWorld(s, n.pos, NPC_RADIUS);
      n.pos.y = s.deps.world.groundHeight(n.pos.x, n.pos.z);
    }
    if (n.fleeT <= 0) {
      n.state = 'wander';
      pickWanderTarget(s, n, 12);
    }
    return;
  }
  n.idleT -= dt;
  if (n.state === 'idle') {
    n.moving = false;
    if (n.idleT <= 0) {
      n.state = 'wander';
      pickWanderTarget(s, n, 25);
    }
    return;
  }
  if (stepToward(s, n, n.target.x, n.target.z, n.speed, dt)) {
    n.state = 'idle';
    n.idleT = range(s.deps.rng, 1, 3);
  }
}

function npcShoot(s: NPCSystemState, n: NPC, dmgMin: number, dmgMax: number): void {
  const rng = s.deps.rng;
  const pp = s.deps.player.position;
  if (pp == null || s.deps.player.isDead()) return;
  // muzzle approx: chest height, slightly forward
  _muzzle.set(
    n.pos.x + Math.sin(n.yaw) * 0.4,
    n.pos.y + 1.42,
    n.pos.z + Math.cos(n.yaw) * 0.4,
  );
  const dist = Math.hypot(pp.x - n.pos.x, pp.z - n.pos.z);
  const spread = dist * 0.07;
  _aim.set(
    pp.x + (rng() * 2 - 1) * spread,
    pp.y + 1.1 + (rng() * 2 - 1) * spread * 0.5,
    pp.z + (rng() * 2 - 1) * spread,
  );
  n.recoilT = 1; // Wave 5: visible recoil kick on the new rig
  s.deps.combat.spawnTracer(_muzzle, _aim, 0xffb14e);
  const hitChance = Math.max(0.15, Math.min(0.62, 0.62 - dist * 0.014));
  if (rng() < hitChance) {
    s.deps.player.takeDamage(rangeInt(rng, dmgMin, dmgMax));
  }
}

function updateGang(s: NPCSystemState, n: NPC, dt: number): void {
  const pp = s.deps.player.position;
  const dx = pp.x - n.pos.x, dz = pp.z - n.pos.z;
  const dist = Math.hypot(dx, dz);

  if (!n.aggro) {
    // idle patrol around anchor
    n.idleT -= dt;
    if (stepToward(s, n, n.target.x, n.target.z, 1.6, dt)) {
      n.moving = false;
      if (n.idleT <= 0) {
        n.idleT = range(s.deps.rng, 2, 5);
        pickWanderTarget(s, n, 6);
        n.target.x = n.anchor.x + (n.target.x - n.anchor.x) * 0.25;
        n.target.z = n.anchor.z + (n.target.z - n.anchor.z) * 0.25;
      }
    }
    n.losT -= dt;
    if (n.losT <= 0) {
      n.losT = 0.4;
      if (dist < 28 && losNPCtoPlayer(s, n) && !s.deps.player.isDead()) {
        n.aggro = true;
        n.state = 'combat';
      }
    }
    return;
  }

  n.state = 'combat';
  faceMove(n, dx, dz);
  n.losT -= dt;
  if (n.losT <= 0) {
    n.losT = 0.5;
    n.losOk = losNPCtoPlayer(s, n);
  }
  if (dist > 18) {
    stepToward(s, n, pp.x, pp.z, 4.2, dt);
  } else if (dist < 11) {
    _mv.set(-dx / (dist || 1), 0, -dz / (dist || 1));
    faceMove(n, dx, dz);
    n.pos.x += _mv.x * 2.5 * dt;
    n.pos.z += _mv.z * 2.5 * dt;
    n.walkPhase += dt * 2.5 * 3.4;
    n.moving = true;
    collideWorld(s, n.pos, NPC_RADIUS);
    n.pos.y = s.deps.world.groundHeight(n.pos.x, n.pos.z);
  } else {
    // strafe sideways, switching direction every 1-3s
    n.strafeT -= dt;
    if (n.strafeT <= 0) {
      n.strafeT = range(s.deps.rng, 1, 3);
      n.strafeDir = s.deps.rng() < 0.5 ? -1 : 1;
    }
    const px = (-dz / (dist || 1)) * n.strafeDir;
    const pz = (dx / (dist || 1)) * n.strafeDir;
    faceMove(n, dx, dz);
    n.pos.x += px * 2.6 * dt;
    n.pos.z += pz * 2.6 * dt;
    n.walkPhase += dt * 2.6 * 3.4;
    n.moving = true;
    collideWorld(s, n.pos, NPC_RADIUS);
    n.pos.y = s.deps.world.groundHeight(n.pos.x, n.pos.z);
  }
  // pistol bursts
  if (n.burstLeft > 0) {
    n.burstT -= dt;
    if (n.burstT <= 0) {
      n.burstT = 0.13;
      n.burstLeft--;
      if (n.losOk && dist < 30) npcShoot(s, n, 8, 14);
    }
  } else {
    n.fireT -= dt;
    if (n.fireT <= 0) {
      n.fireT = range(s.deps.rng, 0.8, 1.5);
      if (n.losOk && dist < 30 && !s.deps.player.isDead()) {
        n.burstLeft = 3;
        n.burstT = 0;
      }
    }
  }
}

function updateCop(s: NPCSystemState, n: NPC, dt: number): void {
  const stars = s.stars;
  const pp = s.deps.player.position;
  const dx = pp.x - n.pos.x, dz = pp.z - n.pos.z;
  const dist = Math.hypot(dx, dz);

  if (stars === 0 || !n.aggro) {
    // stood down: drift near anchor, despawn after a while when heat is gone
    n.aggro = stars > 0;
    n.state = stars > 0 ? 'chase' : 'idle';
    n.idleT -= dt;
    if (stepToward(s, n, n.target.x, n.target.z, 1.8, dt)) {
      n.moving = false;
      if (n.idleT <= 0) {
        n.idleT = range(s.deps.rng, 3, 6);
        pickWanderTarget(s, n, 10);
      }
    }
    if (stars === 0) {
      n.calmT += dt;
      if (n.calmT > 25) freeNPC(s, n);
    } else {
      n.calmT = 0;
    }
    return;
  }

  n.calmT = 0;
  n.state = 'chase';
  faceMove(n, dx, dz);
  n.losT -= dt;
  if (n.losT <= 0) {
    n.losT = 0.5;
    n.losOk = losNPCtoPlayer(s, n);
  }
  const seen = n.losOk && dist < 60;
  n.unseenT = seen ? 0 : n.unseenT + dt;
  if (n.unseenT > 10) {
    n.aggro = false; // lost the player -> wanted decays via main loop
    return;
  }

  const spd = stars >= 3 ? 6.0 : 5.5;
  if (stars === 1) {
    // baton melee
    if (dist > 1.4) {
      stepToward(s, n, pp.x, pp.z, spd, dt);
    } else {
      n.moving = false;
      n.meleeT -= dt;
      if (n.meleeT <= 0) {
        n.meleeT = 1.0;
        if (!s.deps.player.isDead()) s.deps.player.takeDamage(10);
      }
    }
  } else {
    // pistol cops
    if (dist > 16) stepToward(s, n, pp.x, pp.z, spd, dt);
    else if (dist < 9) {
      _mv.set(-dx / (dist || 1), 0, -dz / (dist || 1));
      n.pos.x += _mv.x * 2.5 * dt;
      n.pos.z += _mv.z * 2.5 * dt;
      n.walkPhase += dt * 2.5 * 3.4;
      n.moving = true;
      collideWorld(s, n.pos, NPC_RADIUS);
      n.pos.y = s.deps.world.groundHeight(n.pos.x, n.pos.z);
    } else {
      n.moving = false;
    }
    n.fireT -= dt;
    if (n.fireT <= 0) {
      n.fireT = range(s.deps.rng, 0.9, 1.6);
      if (n.losOk && dist < 32 && !s.deps.player.isDead()) {
        npcShoot(s, n, stars >= 3 ? 10 : 8, stars >= 3 ? 14 : 12);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Gunshot notification (main wires combat.onFired -> this)
// ---------------------------------------------------------------------------

function notifyGunshotLocal(s: NPCSystemState, pos: THREE.Vector3, loud: boolean): void {
  let copNear = false;
  for (let i = 0; i < s.pool.length; i++) {
    const n = s.pool[i];
    if (!n.active || n.state === 'dead') continue;
    const d = Math.hypot(n.pos.x - pos.x, n.pos.z - pos.z);
    if (n.kind === 'ped') {
      if (d < 25) {
        n.state = 'flee';
        n.fleeT = 6;
        n.fleeFrom.set(pos.x, 0, pos.z);
        n.moving = false;
      }
    } else if (n.kind === 'gang') {
      if (d < 30 && !n.aggro) {
        n.aggro = true;
        n.state = 'combat';
      }
    } else if (n.kind === 'cop') {
      if (d < 40) copNear = true;
    }
  }
  if (loud && copNear) {
    s.heat = Math.min(100, s.heat + 8);
    checkStars(s);
  }
}

// ---------------------------------------------------------------------------
// raycastCharacters — hitscan support for the combat resolver.
// Ray vs vertical body segment (feet -> head), radius 0.45.
// ---------------------------------------------------------------------------

function rayVsBody(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  range: number,
  px: number, py: number, pz: number,
): number | null {
  // segment A(py) -> B(py+1.7)
  const vx = 0, vy = 1.7, vz = 0;
  _w0.set(ox - px, oy - py, oz - pz);
  const b = dx * vx + dy * vy + dz * vz; // u.v (u unit)
  const c = vx * vx + vy * vy + vz * vz;
  const d = dx * _w0.x + dy * _w0.y + dz * _w0.z;
  const e = vx * _w0.x + vy * _w0.y + vz * _w0.z;
  const den = c - b * b;
  let t: number, sc: number;
  if (Math.abs(den) < 1e-9) {
    sc = 0;
    t = -d;
  } else {
    sc = (e - b * d) / den;
    if (sc < 0) sc = 0; else if (sc > 1) sc = 1;
    t = b * sc - d;
  }
  if (t < 0 || t > range) return null;
  const qx = px + vx * sc - (ox + dx * t);
  const qy = py + vy * sc - (oy + dy * t);
  const qz = pz + vz * sc - (oz + dz * t);
  const dist2 = qx * qx + qy * qy + qz * qz;
  return dist2 < 0.45 * 0.45 ? t : null;
}

// ---------------------------------------------------------------------------
// Spawning helpers
// ---------------------------------------------------------------------------

function spawnCopsInternal(s: NPCSystemState, n: number, near: THREE.Vector3): void {
  const rng = s.deps.rng;
  const bd = s.deps.world.bounds;
  for (let k = 0; k < n; k++) {
    if (countKind(s, 'cop') >= s.deps.tier.copCap) break;
    const ang = rng() * Math.PI * 2;
    const r = range(rng, 22, 34);
    const x = Math.max(bd.minX + 3, Math.min(bd.maxX - 3, near.x + Math.cos(ang) * r));
    const z = Math.max(bd.minZ + 3, Math.min(bd.maxZ - 3, near.z + Math.sin(ang) * r));
    spawnCop(s, x, z);
  }
}

// ---------------------------------------------------------------------------
// Wave 5 pose compose: position the humanoid group (death fall + sink live
// here, as they did on the old rig) and pose the skeleton — walk cycle with
// knee/elbow bend, idle variants, two-hand aim with recoil, death splay.
// ---------------------------------------------------------------------------

function composeNPC(s: NPCSystemState, n: NPC, dt: number): void {
  if (!n.hum) return;
  const gy = s.deps.world.groundHeight(n.pos.x, n.pos.z);
  let y = gy;
  let pitch = 0;
  let deathP = 0;
  if (n.state === 'dead') {
    const k = Math.min(1, n.deadT / 0.4);
    deathP = k * k * (3 - 2 * k); // smoothstepped fall, as before
    pitch = n.fallPitch * deathP;
    if (n.deadT > 20) {
      const sk = Math.min(1, (n.deadT - 20) / 2);
      y -= sk * 1.5;
    }
  }
  const grp = n.hum.group;
  grp.position.set(n.pos.x, y, n.pos.z);
  grp.rotation.set(pitch, n.yaw, 0);

  // aim state: hostiles with line of sight raise the gun; recoil decays
  const pp = s.deps.player.position;
  const dx = pp.x - n.pos.x, dz = pp.z - n.pos.z;
  const dist = Math.hypot(dx, dz);
  let aimWant = 0;
  if (n.state !== 'dead' && n.losOk && !s.deps.player.isDead()) {
    if (n.kind === 'gang' && n.state === 'combat' && dist < 32) aimWant = 1;
    else if (n.kind === 'cop' && s.stars >= 2 && dist < 34) aimWant = 1;
    else if (n.kind === 'cop' && s.stars === 1 && dist < 3.2) aimWant = 0.35; // baton raised
  }
  n.aimBlend += (aimWant - n.aimBlend) * Math.min(1, dt * 7);
  n.recoilT = Math.max(0, n.recoilT - dt * 7);
  const aimPitch = Math.atan2((pp.y + 1.1) - (n.pos.y + 1.42), Math.max(1, dist));

  const moving = n.moving && n.state !== 'dead';
  applyPose(n.hum, {
    walkPhase: n.walkPhase,
    walkAmp: moving ? Math.min(1, 0.35 + n.speed / 6) : 0,
    aimBlend: n.aimBlend,
    aimPitch,
    recoil: n.recoilT * n.recoilT,
    idleT: s.time + n.slot * 1.7,
    idleVariant: n.idleVariant,
    deathSplay: deathP,
  });

  // baked blob shadow follows the feet on the mobile tier
  if (s.meshBlob) {
    _e.set(0, 0, 0);
    _q.setFromEuler(_e);
    _p.set(n.pos.x, gy + 0.04, n.pos.z);
    _locM.compose(_p, _q, _s1);
    s.meshBlob.setMatrixAt(n.slot, _locM);
    s.blobDirty = true;
  }
}

function composePickup(
  mesh: THREE.InstancedMesh,
  slot: number,
  pk: Pickup,
): void {
  _e.set(0, pk.spin, 0);
  _q.setFromEuler(_e);
  const bob = Math.sin(pk.spin * 1.7) * 0.08;
  _p.set(pk.pos.x, pk.pos.y + bob, pk.pos.z);
  _locM.compose(_p, _q, _s1);
  mesh.setMatrixAt(slot, _locM);
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createNPCSystem(deps: NPCSystemDeps): NPCSystemAPI {
  const capacity = deps.tier.pedCount + deps.tier.gangCap + deps.tier.copCap + 8;
  const shadows = deps.tier.shadows;

  const s: NPCSystemState = {
    deps,
    pool: [],
    capacity,
    anchors: [],
    pickups: [],
    heat: 0,
    stars: 0,
    meshBill: makeInstanced(paintGeo(new THREE.PlaneGeometry(0.55, 0.3), 0xffffff), pickupTexture('bill'), 14, false, 0.85),
    meshKit: makeInstanced(paintGeo(new THREE.BoxGeometry(0.45, 0.28, 0.45), 0xffffff), pickupTexture('kit'), 14, false, 0.55),
    meshBlob: null,
    time: 0,
    pedRespawnT: 0,
    blobDirty: false,
  };
  (s.meshBill.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;

  deps.scene.add(s.meshBill, s.meshKit);

  // Baked blob shadows for the mobile tier (desktop gets real shadow maps).
  if (!shadows) {
    const blobGeo = new THREE.CircleGeometry(0.55, 12);
    blobGeo.rotateX(-Math.PI / 2);
    const blob = new THREE.InstancedMesh(blobGeo,
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.38, depthWrite: false }),
      capacity);
    blob.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    blob.frustumCulled = false;
    blob.renderOrder = 2;
    _e.set(0, 0, 0);
    _q.setFromEuler(_e);
    _p.set(0, -100, 0);
    _locM.compose(_p, _q, _s0);
    for (let i = 0; i < capacity; i++) blob.setMatrixAt(i, _locM);
    blob.instanceMatrix.needsUpdate = true;
    deps.scene.add(blob);
    s.meshBlob = blob;
  }

  // pool
  for (let i = 0; i < capacity; i++) {
    const slot = i;
    const npc: NPC = {
      active: false, slot, kind: 'ped', state: 'idle',
      hp: 30, pos: new THREE.Vector3(), yaw: 0, targetYaw: 0,
      speed: 2, walkPhase: 0, moving: false,
      target: new THREE.Vector3(), anchor: new THREE.Vector3(),
      idleT: 0, fleeT: 0, fleeFrom: new THREE.Vector3(),
      aggro: false, fireT: 0, burstLeft: 0, burstT: 0,
      strafeDir: 1, strafeT: 0, losOk: false, losT: 0,
      unseenT: 0, calmT: 0, deadT: 0, fallPitch: 0, meleeT: 0,
      hit: { kind: 'ped', applyDamage: (dmg: number) => damageNPC(s, npc, dmg) },
      hum: null, idleVariant: 0, aimBlend: 0, recoilT: 0,
    };
    s.pool.push(npc);
  }

  // pickups
  for (let i = 0; i < 14; i++) {
    s.pickups.push({ active: false, type: 'cash', amount: 0, pos: new THREE.Vector3(), spin: 0, life: 0 });
  }
  // park pickup instances
  _e.set(0, 0, 0); _q.setFromEuler(_e); _p.set(0, -100, 0);
  _locM.compose(_p, _q, _s0);
  for (let i = 0; i < 14; i++) {
    s.meshBill.setMatrixAt(i, _locM);
    s.meshKit.setMatrixAt(i, _locM);
  }
  s.meshBill.instanceMatrix.needsUpdate = true;
  s.meshKit.instanceMatrix.needsUpdate = true;

  // seeded ped waypoint anchors
  {
    const arng = saltStream(WORLD_SEED, SALTS.peds);
    const bd = deps.world.bounds;
    const n = Math.max(8, deps.tier.pedCount);
    for (let i = 0; i < n; i++) {
      const x = bd.minX + 10 + arng() * (bd.maxX - bd.minX - 20);
      const z = bd.minZ + 10 + arng() * (bd.maxZ - bd.minZ - 20);
      const y = deps.world.groundHeight(x, z);
      s.anchors.push(new THREE.Vector3(x, y, z));
    }
  }

  // initial ped population at anchors (seeded roster)
  {
    const srng = saltStream(WORLD_SEED, SALTS.peds);
    for (let i = 0; i < deps.tier.pedCount && i < s.anchors.length; i++) {
      const a = s.anchors[Math.floor(srng() * s.anchors.length) % s.anchors.length];
      spawnPed(s, a.x + (srng() * 2 - 1) * 4, a.z + (srng() * 2 - 1) * 4, a);
    }
  }

  const api: NPCSystemAPI = {
    update(dt: number): void {
      if (dt > 0.05) dt = 0.05;
      if (dt <= 0) return;
      s.time += dt;
      const pp = deps.player.position;

      // ---- wanted decay: 7/s when no cop currently sees the player
      let copSees = false;
      for (let i = 0; i < s.pool.length; i++) {
        const n = s.pool[i];
        if (n.active && n.state !== 'dead' && n.kind === 'cop' && n.aggro && n.losOk) {
          const d = Math.hypot(n.pos.x - pp.x, n.pos.z - pp.z);
          if (d < 60) { copSees = true; break; }
        }
      }
      if (!copSees && s.heat > 0) {
        s.heat = Math.max(0, s.heat - 7 * dt);
        checkStars(s);
      }

      // ---- NPCs
      let pickupMeshDirty = false;
      for (let i = 0; i < s.pool.length; i++) {
        const n = s.pool[i];
        if (!n.active) continue;

        if (n.state === 'dead') {
          n.deadT += dt;
          if (n.deadT > 22.5) { freeNPC(s, n); continue; }
          composeNPC(s, n, dt); // fall + sink animation
          continue;
        }

        // LOD: full AI within 60m, quarter-rate wander beyond
        const pdx = n.pos.x - pp.x, pdz = n.pos.z - pp.z;
        const pdist = Math.hypot(pdx, pdz);
        const near = pdist < 60;

        if (n.kind === 'ped') updatePed(s, n, dt);
        else if (n.kind === 'gang') {
          if (near) updateGang(s, n, dt);
          else { // cheap: drift patrol near camp only, no LOS checks
            n.idleT -= dt;
            if (stepToward(s, n, n.target.x, n.target.z, 1.6, dt)) {
              n.moving = false;
              if (n.idleT <= 0) {
                n.idleT = 4;
                const r = s.deps.rng;
                n.target.set(n.anchor.x + (r() * 2 - 1) * 6, 0, n.anchor.z + (r() * 2 - 1) * 6);
                const bd = s.deps.world.bounds;
                n.target.x = Math.max(bd.minX + 2, Math.min(bd.maxX - 2, n.target.x));
                n.target.z = Math.max(bd.minZ + 2, Math.min(bd.maxZ - 2, n.target.z));
              }
            }
          }
        } else {
          updateCop(s, n, dt);
        }

        if (!n.active) continue; // behavior may have freed this NPC (cop despawn)
        yawLerp(n, dt);

        if (near || n.moving || n.kind !== 'ped') composeNPC(s, n, dt);
      }

      // ---- pairwise separation (cheap, n <= ~40) + player push-out
      for (let i = 0; i < s.pool.length; i++) {
        const a = s.pool[i];
        if (!a.active || a.state === 'dead') continue;
        for (let j = i + 1; j < s.pool.length; j++) {
          const b = s.pool[j];
          if (!b.active || b.state === 'dead') continue;
          const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
          const d2 = dx * dx + dz * dz;
          const min = NPC_RADIUS * 2;
          if (d2 < min * min && d2 > 1e-6) {
            const d = Math.sqrt(d2);
            const push = (min - d) * 0.5;
            const nx = dx / d, nz = dz / d;
            a.pos.x -= nx * push; a.pos.z -= nz * push;
            b.pos.x += nx * push; b.pos.z += nz * push;
          }
        }
        // player push-out
        const px = a.pos.x - pp.x, pz = a.pos.z - pp.z;
        const pd2 = px * px + pz * pz;
        if (pd2 < 0.55 * 0.55 && pd2 > 1e-6) {
          const pd = Math.sqrt(pd2);
          a.pos.x = pp.x + (px / pd) * 0.55;
          a.pos.z = pp.z + (pz / pd) * 0.55;
        }
      }

      // ---- ped population top-up
      if (countKind(s, 'ped') < deps.tier.pedCount) {
        s.pedRespawnT += dt;
        if (s.pedRespawnT > 20) {
          s.pedRespawnT = 0;
          // spawn at the anchor farthest from the player
          let best: THREE.Vector3 | null = null;
          let bestD = -1;
          for (const a of s.anchors) {
            const d = Math.hypot(a.x - pp.x, a.z - pp.z);
            if (d > bestD) { bestD = d; best = a; }
          }
          if (best) spawnPed(s, best.x, best.z, best);
        }
      }

      // ---- pickups: spin, bob, expire, collect
      for (let i = 0; i < s.pickups.length; i++) {
        const pk = s.pickups[i];
        if (!pk.active) continue;
        pk.spin += dt * 3;
        pk.life -= dt;
        if (pk.life <= 0) {
          pk.active = false;
          _e.set(0, 0, 0); _q.setFromEuler(_e); _p.set(0, -100, 0);
          _locM.compose(_p, _q, _s0);
          (pk.type === 'cash' ? s.meshBill : s.meshKit).setMatrixAt(i, _locM);
          pickupMeshDirty = true;
          continue;
        }
        const dx = pk.pos.x - pp.x, dz = pk.pos.z - pp.z;
        if (dx * dx + dz * dz < 1.4 * 1.4) {
          pk.active = false;
          deps.events.emit('pickup', { type: pk.type, amount: pk.amount });
          _e.set(0, 0, 0); _q.setFromEuler(_e); _p.set(0, -100, 0);
          _locM.compose(_p, _q, _s0);
          (pk.type === 'cash' ? s.meshBill : s.meshKit).setMatrixAt(i, _locM);
          pickupMeshDirty = true;
          continue;
        }
        composePickup(pk.type === 'cash' ? s.meshBill : s.meshKit, i, pk);
        pickupMeshDirty = true;
      }

      if (s.blobDirty && s.meshBlob) {
        s.meshBlob.instanceMatrix.needsUpdate = true;
        s.blobDirty = false;
      }
      if (pickupMeshDirty) {
        s.meshBill.instanceMatrix.needsUpdate = true;
        s.meshKit.instanceMatrix.needsUpdate = true;
      }
    },

    raycastCharacters(origin, dir, range, include): CharacterHitResult | null {
      let bestT = range;
      let best: NPC | null = null;
      for (let i = 0; i < s.pool.length; i++) {
        const n = s.pool[i];
        if (!n.active || n.state === 'dead') continue;
        let ok = false;
        for (let k = 0; k < include.length; k++) {
          if (include[k] === n.kind) { ok = true; break; }
        }
        if (!ok) continue;
        const t = rayVsBody(
          origin.x, origin.y, origin.z,
          dir.x, dir.y, dir.z,
          bestT,
          n.pos.x, n.pos.y, n.pos.z,
        );
        if (t !== null && t < bestT) {
          bestT = t;
          best = n;
        }
      }
      if (!best) return null;
      _hitP.set(
        origin.x + dir.x * bestT,
        origin.y + dir.y * bestT,
        origin.z + dir.z * bestT,
      );
      return { point: _hitP.clone(), distance: bestT, target: best.hit };
    },

    spawnGangSquad(positions, opts): void {
      const aggro = opts?.aggro ?? false;
      for (const p of positions) {
        if (countKind(s, 'gang') >= deps.tier.gangCap) break;
        spawnGang(s, p.x, p.z, aggro);
      }
    },

    spawnCops(n, near): void {
      spawnCopsInternal(s, n, near);
    },

    setWanted(n: number): void {
      const c = Math.max(0, Math.min(5, Math.round(n)));
      s.heat = c * 20;
      checkStars(s);
    },

    getWanted(): number {
      return s.stars;
    },

    addHeat(n: number): void {
      s.heat = Math.max(0, Math.min(100, s.heat + n));
      checkStars(s);
    },

    clearAllHostiles(): void {
      for (let i = 0; i < s.pool.length; i++) {
        const n = s.pool[i];
        if (n.active && (n.kind === 'gang' || n.kind === 'cop')) freeNPC(s, n);
      }
      s.heat = 0;
      checkStars(s);
    },

    counts(): { peds: number; gang: number; cops: number } {
      return {
        peds: countKind(s, 'ped'),
        gang: countKind(s, 'gang'),
        cops: countKind(s, 'cop'),
      };
    },

    notifyGunshot(pos, loud = true): void {
      notifyGunshotLocal(s, pos, loud);
    },

    radarBlips(): { x: number; z: number; kind: NPCKind }[] {
      const out: { x: number; z: number; kind: NPCKind }[] = [];
      for (let i = 0; i < s.pool.length; i++) {
        const n = s.pool[i];
        if (n.active && n.state !== 'dead') out.push({ x: n.pos.x, z: n.pos.z, kind: n.kind });
      }
      return out;
    },
  };

  return api;
}
