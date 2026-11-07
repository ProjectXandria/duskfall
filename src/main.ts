import * as THREE from 'three';
import './ui/hud.css';
import { TIERS, detectTier, WORLD_SEED, type TierConfig } from './core/config';
import { saltStream, SALTS } from './core/rng';
import { EventBus, TMP, type AABB } from './core/types';
import { Input } from './core/input';
import { buildWorld, type WorldAPI } from './world/index';
import { createPlayer, type PlayerAPI } from './player/index';
import { createCombat, type CombatAPI, type HitRequest, type HitResult } from './combat/index';
import { createNPCSystem, type NPCSystemAPI } from './npcs/index';
import { createRPG, GameClock, type RPGAPI } from './rpg/rpg';
import { createQuestSystem, type QuestAPI } from './rpg/quests';
import { wireEconomy } from './rpg/wiring';
import { createDialogue, type DialogueAPI } from './ui/dialogue';
import { createHUD, type HUDApi } from './ui/hud';
import { createParticles } from './fx/particles';
import {
  applyPose, createHumanoid, type Humanoid, type HumanoidSpec,
} from './characters/rig';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

const tierName = detectTier();
const tier: TierConfig = TIERS[tierName];
const debug = new URLSearchParams(location.search).has('debug');

const app = document.getElementById('app')!;
const renderer = new THREE.WebGLRenderer({ antialias: tier.antialias, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, tier.pixelRatioCap));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.42; // warm readable dusk (Wave 3)
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 1500);

const events = new EventBus();
const input = new Input(renderer.domElement);
const world: WorldAPI = buildWorld(scene, tier, saltStream(WORLD_SEED, SALTS.world));

// Shadow config: world flags meshes; the tier gates the light.
// Lights with userData.noShadow (the counter-fill) never cast.
// (Object holder: a bare `let` assigned only inside the traverse callback
// narrows to `null` in TS control-flow analysis.)
const sunRig: { light: THREE.DirectionalLight | null } = { light: null };
scene.traverse((o) => {
  if ((o as THREE.DirectionalLight).isDirectionalLight) {
    const dl = o as THREE.DirectionalLight;
    if (dl.userData.noShadow) return;
    sunRig.light = dl;
    dl.castShadow = tier.shadows;
    if (tier.shadows) {
      dl.shadow.mapSize.set(2048, 2048);
      // Wave 4: tighter frustum (was ±80) — the camera follows the player
      // (see frame loop), so ±48 around the player is crisper per texel.
      dl.shadow.camera.left = -48;
      dl.shadow.camera.right = 48;
      dl.shadow.camera.top = 48;
      dl.shadow.camera.bottom = -48;
      dl.shadow.camera.far = 520;
      dl.shadow.bias = -0.0005;
      dl.shadow.normalBias = 0.03; // standard-material acne guard
    }
  }
});
renderer.shadowMap.enabled = tier.shadows;
// Three r186 removed PCFSoftShadowMap (it silently falls back to this);
// name PCFShadowMap directly so the console stays warning-free.
renderer.shadowMap.type = THREE.PCFShadowMap;

// ---------------------------------------------------------------------------
// Wave 4: post chain (EffectComposer) + camera-follow fill light
// ---------------------------------------------------------------------------
// RenderPass renders linear HDR into the composer target (no tonemap baked);
// OutputPass applies the renderer's ACES transform + sRGB at the end.
// FXAA runs last, on the graded image (the composer bypasses context MSAA;
// the desktop target also carries 4x MSAA samples).
renderer.info.autoReset = false; // draws() = whole frame incl. passes/reflection
const composerTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
  type: THREE.HalfFloatType,
  samples: tier.rtSamples,
});
const composer = new EffectComposer(renderer, composerTarget);
composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, tier.pixelRatioCap));
composer.addPass(new RenderPass(scene, camera));
if (tier.bloom) {
  // Strength/threshold retuned against the first Wave 4 captures: 0.55/0.82
  // blew the sun out into a frame-filling blob; 0.35/0.90 (the settings the
  // desktop smoke gate ran with) still halated the whole sun quadrant, so
  // the shipped tuning is 0.28/1.0 — lamps, windows and tracers still pass
  // the threshold, the sky's sun halo mostly does not.
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth / 2, window.innerHeight / 2),
    0.28, // strength
    0.55, // radius
    1.0, // threshold: sun disc, lamps, emissive windows, muzzle/tracers
  );
  composer.addPass(bloom);
}
composer.addPass(new OutputPass());
if (tier.postAA) {
  composer.addPass(new FXAAPass());
}

// Backlit fix: a soft cool fill that rides the camera and aims at the player,
// so the player reads against the bright sky instead of going silhouette.
// Low intensity on purpose — it must not wash out the dusk mood.
const fillLight = new THREE.DirectionalLight(0xbfd0e8, 0.38);
fillLight.userData.noShadow = true;
scene.add(fillLight);
scene.add(fillLight.target);

// Sun offset (light pos relative to its target) captured once: the frame
// loop re-anchors the sun on the player so the tight ±48 shadow frustum
// follows the action while the shadow direction never changes.
const sunOffset = new THREE.Vector3(-140, 45, 270);
if (sunRig.light) sunOffset.copy(sunRig.light.position).sub(sunRig.light.target.position);

const combat: CombatAPI = createCombat({ scene, tier });
const player: PlayerAPI = createPlayer({ scene, camera, input, world, tier, combat });
const npcs: NPCSystemAPI = createNPCSystem({
  scene,
  world,
  rng: saltStream(WORLD_SEED, SALTS.props),
  tier,
  player,
  combat,
  events,
});

const rpg: RPGAPI = createRPG({ events });
const clock = new GameClock();
const dialogue: DialogueAPI = createDialogue({ input, player });
let quests: QuestAPI | null = null;
const hud: HUDApi = createHUD({
  player, combat, rpg, npcs,
  questsProvider: () => quests,
  clock, input, events,
});
quests = createQuestSystem({ world, player, npcs, combat, rpg, events, dialogue, hud, input });
wireEconomy({ player, rpg, events });

// Heal to full on level-up; RPG owns the numbers.
events.on('levelUp', () => {
  player.maxHealth = rpg.statMaxHealth();
  player.heal(player.maxHealth);
});

// ---------------------------------------------------------------------------
// Hitscan resolver: NPCs first (gang/cops only), then world geometry
// ---------------------------------------------------------------------------

function rayVsAABB(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  box: AABB,
): number | null {
  let tmin = 0;
  let tmax = Infinity;
  const o = [ox, oy, oz];
  const d = [dx, dy, dz];
  const mn = [box.min.x, box.min.y, box.min.z];
  const mx = [box.max.x, box.max.y, box.max.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (o[i] < mn[i] || o[i] > mx[i]) return null;
    } else {
      let t1 = (mn[i] - o[i]) / d[i];
      let t2 = (mx[i] - o[i]) / d[i];
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
  }
  return tmin;
}

combat.setResolver((r: HitRequest): HitResult | null => {
  const dmgMul = rpg.statDamageMul();
  const charHit = npcs.raycastCharacters(r.origin, r.dir, r.range, ['gang', 'cop']);
  let bestT = charHit ? charHit.distance : r.range;
  let bestChar: typeof charHit = charHit;
  // World geometry
  const cols = world.colliders;
  let worldT = Infinity;
  for (let i = 0; i < cols.length; i++) {
    const t = rayVsAABB(
      r.origin.x, r.origin.y, r.origin.z,
      r.dir.x, r.dir.y, r.dir.z,
      cols[i],
    );
    if (t !== null && t < worldT) worldT = t;
  }
  if (bestChar && bestT <= worldT) {
    const target = bestChar.target as unknown as { applyDamage(n: number): void } | null;
    if (target && typeof target.applyDamage === 'function') {
      target.applyDamage(r.damage * dmgMul);
    }
    return { point: bestChar.point, distance: bestChar.distance, target: bestChar.target };
  }
  if (worldT < r.range) {
    TMP.v1.copy(r.dir).multiplyScalar(worldT).add(r.origin);
    return { point: TMP.v1.clone(), distance: worldT, target: null };
  }
  return null;
});

// Gunfire -> NPC reactions + witness heat (handled inside the NPC system)
const _muzzle = new THREE.Vector3();
combat.onFired = (_fromPlayer: boolean, loud: boolean) => {
  combat.muzzleWorld(_muzzle);
  npcs.notifyGunshot(_muzzle, loud);
};

// ---- Wave 2: particles, lamp lights (desktop), player blob (mobile) -------
const particles = createParticles(scene);
combat.onImpact = (point: THREE.Vector3) => {
  particles.burst(point, 'spark', 7);
  particles.burst(point, 'debris', 3);
};
events.on('npcKilled', (d) => {
  const pos = (d as { pos?: THREE.Vector3 } | undefined)?.pos;
  if (pos) {
    TMP.v4.set(pos.x, Math.max(0.3, pos.y + 0.6), pos.z);
    particles.burst(TMP.v4, 'dust', 12);
  }
});

if (tier.shadows) {
  // a few real lamp point lights on the desktop tier (pier lamps)
  const pierLamps = world.lampPositions.filter((p) => p.z > 48).slice(0, 3);
  for (const p of pierLamps) {
    const pl = new THREE.PointLight(0xffa63d, 55, 30, 2);
    pl.position.set(p.x, p.y - 0.4, p.z);
    scene.add(pl);
  }
}

let playerBlob: THREE.Mesh | null = null;
if (!tier.shadows) {
  // baked blob shadow under the player on the mobile tier
  const bg = new THREE.CircleGeometry(0.55, 12);
  bg.rotateX(-Math.PI / 2);
  playerBlob = new THREE.Mesh(bg,
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.38, depthWrite: false }));
  playerBlob.renderOrder = 2;
  scene.add(playerBlob);
}

// ---------------------------------------------------------------------------
// Vic — the quest giver, a pinned character at the warehouse
// ---------------------------------------------------------------------------

/** Vic's look: amber-brown jacket (matches his marker), flat-cap hair. */
const VIC_SPEC: HumanoidSpec = {
  skin: '#c8916d', hair: '#241a12', hairStyle: 'cap',
  top: 'jacket', topColor: '#9a6a1e', sleeves: 'long',
  pants: '#2b2e36', shoes: '#14100c', stubble: true, seed: 0x71c001,
};

const vic: Humanoid = createHumanoid(tier, VIC_SPEC);
{
  const spawn = world.questGiverSpawn;
  vic.group.position.copy(spawn);
  // Face the pier / player approach (same facing as the old box build)
  vic.group.lookAt(spawn.x + 40, spawn.y, spawn.z + 40);
  scene.add(vic.group);
}
let vicT = 0;

// ---------------------------------------------------------------------------
// Restore save (after every system exists — quest restore may spawn NPCs)
// ---------------------------------------------------------------------------

rpg.load();

// ---------------------------------------------------------------------------
// Debug overlay (?debug=1): draw calls, fps, tier
// ---------------------------------------------------------------------------

let dbgDiv: HTMLDivElement | null = null;
if (debug) {
  dbgDiv = document.createElement('div');
  dbgDiv.style.cssText =
    'position:fixed;right:8px;bottom:8px;z-index:99;background:rgba(0,0,0,0.65);color:#0f0;' +
    'font:12px monospace;padding:6px 8px;border-radius:4px;pointer-events:none;white-space:pre;';
  document.body.appendChild(dbgDiv);
}

// ---------------------------------------------------------------------------
// Death / respawn
// ---------------------------------------------------------------------------

let respawnT = -1;
function handleDeath(dt: number): void {
  if (!player.isDead()) return;
  if (respawnT < 0) {
    respawnT = 2.5;
    hud.toast('WASTED');
  }
  respawnT -= dt;
  if (respawnT <= 0) {
    respawnT = -1;
    player.position.copy(world.playerSpawn);
    player.position.y = 0;
    player.maxHealth = rpg.statMaxHealth();
    player.heal(player.maxHealth);
    npcs.setWanted(0);
    hud.toast('Back on your feet. Vic is waiting.');
  }
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

const fixedClock = new THREE.Clock();
let frameCount = 0;
/** QA stills only: when set, the player model holds this facing. */
let shotYaw: number | null = null;
/** QA stills only: free-camera override for true close-ups (the follow
 *  boom cannot get closer than ~5 m). Null in gameplay. */
let camOverride: { pos: [number, number, number]; look: [number, number, number] } | null = null;
let fpsAcc = 0;
let fpsN = 0;
let fpsShown = 0;
let dbgAcc = 0;

function frame(): void {
  requestAnimationFrame(frame);
  frameCount++;
  renderer.info.reset(); // autoReset off (Wave 4): count the whole frame
  const dt = Math.min(fixedClock.getDelta(), 0.05);

  clock.update(dt);
  world.update(dt);
  player.update(dt);
  // QA stills hook: hold the player model at a fixed facing (front
  // three-quarter close-ups) regardless of camera yaw. Null in gameplay.
  if (shotYaw !== null) player.group.rotation.y = shotYaw;
  // QA stills only: pin the camera after the follow-cam update so close-up
  // captures hold their framing; the fill light below then rides this
  // camera, keeping the shot side lit (the Wave 4 backlit rule).
  if (camOverride !== null) {
    camera.position.set(camOverride.pos[0], camOverride.pos[1], camOverride.pos[2]);
    camera.lookAt(camOverride.look[0], camOverride.look[1], camOverride.look[2]);
  }
  vicT += dt;
  applyPose(vic, { idleT: vicT, idleVariant: 1 });
  combat.update(dt);
  npcs.update(dt);
  if (quests) quests.update(dt);
  dialogue.update(dt);
  hud.update(dt);
  handleDeath(dt);
  particles.update(dt, camera);
  if (playerBlob) {
    playerBlob.position.set(player.position.x, 0.045, player.position.z);
    playerBlob.visible = !player.isDead();
  }
  input.endFrame();

  // Wave 4: shadow frustum + fill light follow the player.
  if (sunRig.light && tier.shadows) {
    const sun = sunRig.light;
    const px = Math.round(player.position.x / 2) * 2; // 2 m snap: less shimmer
    const pz = Math.round(player.position.z / 2) * 2;
    sun.position.set(px + sunOffset.x, sunOffset.y, pz + sunOffset.z);
    sun.target.position.set(px, 0, pz);
    sun.target.updateMatrixWorld();
  }
  fillLight.position.copy(camera.position);
  fillLight.target.position.copy(player.position);
  fillLight.target.updateMatrixWorld();

  composer.render();

  if (debug && dbgDiv) {
    fpsAcc += dt;
    fpsN++;
    dbgAcc += dt;
    if (dbgAcc >= 0.5) {
      fpsShown = Math.round(fpsN / fpsAcc);
      fpsAcc = 0; fpsN = 0; dbgAcc = 0;
      const info = renderer.info.render;
      dbgDiv.textContent =
        `tier: ${tier.name}  fps: ${fpsShown}\n` +
        `draws: ${info.calls} / ${tier.maxDrawCalls}  tris: ${(info.triangles / 1000).toFixed(0)}k\n` +
        `wanted: ${npcs.getWanted()}  cash: $${rpg.cash}`;
    }
  }
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
});

// ---------------------------------------------------------------------------
// Autotest / smoke hooks (window.__game)
// ---------------------------------------------------------------------------

(window as unknown as { __game: unknown }).__game = {
  tier: tierName,
  player, npcs, quests: () => quests, rpg, combat, world, input, clock, dialogue, hud,
  warp(x: number, z: number): void {
    player.position.set(x, 0, z);
  },
  /** Fire one shot along the player's facing (smoke-test helper). */
  debugFire(): void {
    const yaw = player.yaw;
    // NOTE: model forward is local +z -> world (sin yaw, 0, cos yaw)
    TMP.v2.set(Math.sin(yaw), -0.03, Math.cos(yaw)).normalize();
    TMP.v3.copy(player.position);
    TMP.v3.y += 1.55;
    combat.triggerHeld(TMP.v3, TMP.v2, true);
  },
  frames(): number {
    return frameCount;
  },
  /** QA stills only: hold the player model's facing (front close-ups). */
  setShotYaw(v: number | null): void {
    shotYaw = v;
  },
  /** QA stills only: pin the camera at an absolute pose (true close-ups). */
  setCamOverride(v: { pos: [number, number, number]; look: [number, number, number] } | null): void {
    camOverride = v;
  },
  draws(): number {
    return renderer.info.render.calls;
  },
  tris(): number {
    return renderer.info.render.triangles;
  },
  state(): Record<string, unknown> {
    const q = quests;
    return {
      hp: player.health,
      maxHp: player.maxHealth,
      dead: player.isDead(),
      wanted: npcs.getWanted(),
      cash: rpg.cash,
      xp: rpg.xp,
      level: rpg.level,
      activeQuest: q ? q.activeId : null,
      objective: q ? q.objectiveText() : null,
      pos: [Math.round(player.position.x * 10) / 10, Math.round(player.position.z * 10) / 10],
      counts: npcs.counts(),
      ammo: combat.ammoInMag,
    };
  },
};

frame();
