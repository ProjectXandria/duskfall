import * as THREE from 'three';
import type { AABB, Updateable } from '../core/types';
import type { TierConfig } from '../core/config';
import type { Input } from '../core/input';
import type { CombatAPI } from '../combat/index';
import {
  applyPose, createHumanoid, type Humanoid, type HumanoidSpec,
} from '../characters/rig';

/** The player's look: worn brown leather jacket, denim, dark cap hair. */
const PLAYER_SPEC: HumanoidSpec = {
  skin: '#d9a077', hair: '#1c1410', hairStyle: 'cap',
  top: 'jacket', topColor: '#524233', sleeves: 'long',
  pants: '#303a4e', shoes: '#1c1a18', stubble: true, seed: 0xacce77,
};

// ---------------------------------------------------------------------------
// PlayerAPI copied verbatim from BRIEF.md, plus one documented addition:
//   onDamaged — HUD red-flash hook (no EventBus in player deps).
// ---------------------------------------------------------------------------

export interface PlayerAPI extends Updateable {
  group: THREE.Object3D;
  position: THREE.Vector3;   // live reference to group.position
  yaw: number;               // facing, set by camera
  health: number; maxHealth: number;
  takeDamage(n: number): void;
  heal(n: number): void;
  isDead(): boolean;
  setMoveEnabled(b: boolean): void;  // disabled during dialogue
  onDamaged: ((n: number) => void) | null; // ADDITION (see HANDOFF.md)
}

/** Structural subset of WorldAPI consumed by the player controller.
 *  main.ts passes the full WorldAPI — it satisfies this structurally. */
export interface WorldLike {
  colliders: AABB[];
  groundHeight(x: number, z: number): number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  playerSpawn: THREE.Vector3;
}

export interface PlayerDeps {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  input: Input;
  world: WorldLike;
  tier: TierConfig;
  combat?: CombatAPI; // ADDITION: bound so player.update can drive fire/melee/reload
}

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

const WALK_SPEED = 6;
const SPRINT_SPEED = 9.5;
const JUMP_V = 7.5;
const GRAVITY = 22;
const COYOTE_T = 0.12;
const JUMP_BUF_T = 0.12;
const BODY_R = 0.35;
const BODY_H = 1.7;
const BOOM_DIST = 4.8;
const BOOM_H = 2.35;
const SHOULDER = 0.55;
const LOOK_SENS = 0.0026;
const PITCH_MIN = -1.2;
const PITCH_MAX = 0.5;
const MELEE_DMG = 35;
const WATER_Z = 58; // z > 58 is water: block entry, slide along

// ---------------------------------------------------------------------------
// Module temps — zero per-frame allocation in hot paths.
// ---------------------------------------------------------------------------

const _wish = new THREE.Vector3();
const _view = new THREE.Vector3();
const _right = new THREE.Vector3();
const _head = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _lookAt = new THREE.Vector3();
const _origin = new THREE.Vector3();
const _shotDir = new THREE.Vector3();
const _meleeDir = new THREE.Vector3();

// ---------------------------------------------------------------------------
// Player implementation
// ---------------------------------------------------------------------------

class PlayerImpl implements PlayerAPI {
  group = new THREE.Group();
  position: THREE.Vector3 = this.group.position;
  health = 100;
  maxHealth = 100;
  onDamaged: ((n: number) => void) | null = null;

  private _yaw = 0;
  private pitch = 0;
  private vy = 0;
  private grounded = true;
  private coyoteT = 0;
  private jumpBufT = 0;
  private moveEnabled = true;
  private walkPhase = 0;
  private time = 0;
  private aimBlend = 0;
  private firing = false;
  private meleeAnimT = 0;
  private deadT = 0;

  private hum: Humanoid;
  private recoil = 0;
  private camera: THREE.PerspectiveCamera;
  private input: Input;
  private world: WorldLike;
  private combat: CombatAPI | null;

  constructor(deps: PlayerDeps) {
    this.camera = deps.camera;
    this.input = deps.input;
    this.world = deps.world;
    this.combat = deps.combat ?? null;

    // Wave 5: articulated skinned humanoid (shared rig with the NPCs)
    this.hum = createHumanoid(deps.tier, PLAYER_SPEC);
    this.group.add(this.hum.group);

    // mount the gun in the right hand (combat owns the mesh); the gun's
    // barrel runs along the bone's -Y, so it hangs down at rest and points
    // forward when the arm raises into the aim pose.
    if (this.combat) this.combat.attachToHand(this.hum.bones.handR, new THREE.Vector3(0, -0.1, 0.02));

    this.position.copy(deps.world.playerSpawn);
    this.position.y = deps.world.groundHeight(this.position.x, this.position.z);
    deps.scene.add(this.group);
  }

  get yaw(): number { return this._yaw; }
  set yaw(v: number) { this._yaw = v; }

  takeDamage(n: number): void {
    if (this.isDead() || n <= 0) return;
    this.health = Math.max(0, this.health - n);
    if (this.onDamaged) this.onDamaged(n);
  }

  heal(n: number): void {
    if (this.isDead() || n <= 0) return;
    this.health = Math.min(this.maxHealth, this.health + n);
  }

  isDead(): boolean { return this.health <= 0; }

  setMoveEnabled(b: boolean): void {
    this.moveEnabled = b;
    if (!b && this.combat) this.combat.releaseTrigger();
  }

  update(dt: number): void {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    const dead = this.isDead();

    // --- mouse look (always live so the camera feels responsive) ---
    const look = this.input.consumeLook();
    this._yaw -= look.dx * LOOK_SENS;
    this.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, this.pitch + look.dy * LOOK_SENS));

    _view.set(Math.sin(this._yaw), 0, Math.cos(this._yaw)); // camera/player forward
    _right.set(-Math.cos(this._yaw), 0, Math.sin(this._yaw)); // screen right

    const canAct = this.moveEnabled && !dead;

    // --- locomotion ---
    let speedNow = 0;
    if (canAct) {
      _wish.set(0, 0, 0)
        .addScaledVector(_view, this.input.axes.z)
        .addScaledVector(_right, this.input.axes.x);
      if (_wish.lengthSq() > 1) _wish.normalize();
      const sprint = this.input.isDown('sprint');
      const speed = sprint ? SPRINT_SPEED : WALK_SPEED;
      speedNow = _wish.length() * speed;

      this.position.x += _wish.x * speed * dt;
      this.position.z += _wish.z * speed * dt;

      // jump: buffer + coyote
      if (this.input.justPressed('jump')) this.jumpBufT = JUMP_BUF_T;
      else this.jumpBufT = Math.max(0, this.jumpBufT - dt);
      if (this.grounded) this.coyoteT = COYOTE_T;
      else this.coyoteT = Math.max(0, this.coyoteT - dt);
      if (this.jumpBufT > 0 && this.coyoteT > 0) {
        this.vy = JUMP_V;
        this.grounded = false;
        this.jumpBufT = 0;
        this.coyoteT = 0;
      }
    } else {
      this.jumpBufT = 0;
    }

    // gravity + ground
    this.vy -= GRAVITY * dt;
    this.position.y += this.vy * dt;
    const ground = this.world.groundHeight(this.position.x, this.position.z);
    if (this.position.y <= ground) {
      this.position.y = ground;
      this.vy = 0;
      this.grounded = true;
    } else if (this.position.y > ground + 0.02) {
      this.grounded = false;
    }

    // --- kinematic collision: circle vs AABB in XZ ---
    this.resolveCollisions();

    // water region: block entry at z=58, slide along
    if (this.position.z > WATER_Z) this.position.z = WATER_Z;
    const b = this.world.bounds;
    this.position.x = Math.max(b.minX + 0.5, Math.min(b.maxX - 0.5, this.position.x));
    this.position.z = Math.max(b.minZ + 0.5, Math.min(b.maxZ - 0.5, this.position.z));

    // --- facing + camera boom ---
    this.group.rotation.y = this._yaw;
    this.updateCamera();

    // --- combat bindings ---
    this.firing = false;
    if (this.combat && canAct) {
      this.camera.getWorldDirection(_shotDir);
      if (this.input.isDown('fire')) {
        _origin.copy(this.camera.position);
        this.combat.triggerHeld(_origin, _shotDir, true);
        this.firing = true;
      } else {
        this.combat.releaseTrigger();
      }
      if (this.input.justPressed('melee')) {
        _origin.copy(this.position); _origin.y += 1.2;
        _meleeDir.copy(_view);
        this.combat.melee(_origin, _meleeDir, MELEE_DMG);
        this.meleeAnimT = 0.28;
      }
      if (this.input.justPressed('reload')) this.combat.reload();
    }

    // --- animation ---
    this.animate(dt, speedNow, canAct);

    // --- death fall ---
    if (dead) {
      this.deadT += dt;
      this.group.rotation.x = -Math.min(Math.PI / 2, this.deadT * 2.5);
    }
  }

  private resolveCollisions(): void {
    const px = this.position.x;
    const pz = this.position.z;
    const py = this.position.y;
    for (const c of this.world.colliders) {
      if (py + BODY_H < c.min.y || py > c.max.y) continue;
      const cx = Math.max(c.min.x, Math.min(px, c.max.x));
      const cz = Math.max(c.min.z, Math.min(pz, c.max.z));
      let dx = px - cx;
      let dz = pz - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= BODY_R * BODY_R) continue;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        const push = (BODY_R - d) / d;
        this.position.x += dx * push;
        this.position.z += dz * push;
      } else {
        // center inside the box: push along the smallest-penetration axis
        const plx = px - c.min.x, prx = c.max.x - px;
        const plz = pz - c.min.z, prz = c.max.z - pz;
        const m = Math.min(plx, prx, plz, prz);
        if (m === plx) this.position.x = c.min.x - BODY_R;
        else if (m === prx) this.position.x = c.max.x + BODY_R;
        else if (m === plz) this.position.z = c.min.z - BODY_R;
        else this.position.z = c.max.z + BODY_R;
      }
    }
  }

  private updateCamera(): void {
    _head.copy(this.position);
    _head.y += 1.55;
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);

    _desired.copy(_head)
      .addScaledVector(_view, -BOOM_DIST * cp)
      .addScaledVector(_right, SHOULDER);
    _desired.y = this.position.y + BOOM_H + BOOM_DIST * sp;
    if (_desired.y < 0.5) _desired.y = 0.5;

    // cheap boom collision: shorten until the segment head->desired is clear.
    // Never collapse into the player: keep a minimum distance, and when space
    // is tight go HIGH for a top-down-ish view instead of into their head.
    let t = 1;
    const steps = [1, 0.8, 0.6, 0.45, 0.3];
    for (const s of steps) {
      _camPos.lerpVectors(_head, _desired, s);
      if (!this.pointInCollider(_camPos)) { t = s; break; }
      t = s;
    }
    t = Math.max(t, 0.3);
    _camPos.lerpVectors(_head, _desired, t);
    if (t < 0.55) _camPos.y += (0.55 - t) * 7.0;
    this.camera.position.copy(_camPos);

    _lookAt.copy(_head).addScaledVector(_view, 1.6);
    _lookAt.y += 0.1;
    this.camera.lookAt(_lookAt);
  }

  private pointInCollider(p: THREE.Vector3): boolean {
    for (const c of this.world.colliders) {
      if (p.x > c.min.x - 0.25 && p.x < c.max.x + 0.25 &&
          p.z > c.min.z - 0.25 && p.z < c.max.z + 0.25 &&
          p.y > c.min.y && p.y < c.max.y + 0.3) return true;
    }
    return false;
  }

  private animate(dt: number, speed: number, canAct: boolean): void {
    const moving = speed > 0.5 && this.grounded && canAct;
    const speedFrac = Math.min(1.2, speed / WALK_SPEED);
    if (moving) this.walkPhase += dt * (3 + speed * 1.5);

    // aim blend + recoil: firing raises both arms to the gun on the shared
    // rig; recoil kicks while the trigger is held and springs back after.
    const wantAim = this.firing ? 1 : 0;
    this.aimBlend += (wantAim - this.aimBlend) * Math.min(1, dt * 12);
    if (this.firing) this.recoil = Math.min(1, this.recoil + dt * 20);
    else this.recoil = Math.max(0, this.recoil - dt * 9);

    const b = this.hum.bones;
    if (this.meleeAnimT > 0) {
      this.meleeAnimT -= dt;
      applyPose(this.hum, {
        walkPhase: this.walkPhase, walkAmp: moving ? speedFrac : 0,
        idleT: this.time, idleVariant: 0,
      });
      const t = 1 - Math.max(0, this.meleeAnimT) / 0.28; // 0..1
      b.uArmR.rotation.x = -2.1 + t * 1.4;   // overhead chop down
      b.fArmR.rotation.x = -0.35 + t * 0.3;
      this.aimBlend = 0;
      return;
    }

    applyPose(this.hum, {
      walkPhase: this.walkPhase,
      walkAmp: moving ? speedFrac : 0,
      aimBlend: this.aimBlend,
      aimPitch: -this.pitch,
      recoil: this.recoil * this.recoil,
      idleT: this.time,
      idleVariant: 1,
      spinePitch: this.pitch * 0.3,
    });

    if (!this.grounded && canAct) {
      // airborne tuck (overrides the grounded leg pose)
      b.thighL.rotation.x = 0.5;
      b.shinL.rotation.x = 0.7;
      b.thighR.rotation.x = -0.3;
      b.shinR.rotation.x = 0.35;
    }
  }
}

export function createPlayer(deps: PlayerDeps): PlayerAPI {
  return new PlayerImpl(deps);
}
