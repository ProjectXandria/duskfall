import * as THREE from 'three';
import type { Updateable } from '../core/types';
import type { TierConfig } from '../core/config';

// ---------------------------------------------------------------------------
// Interfaces copied verbatim from BRIEF.md (plus documented additions below).
// ---------------------------------------------------------------------------

export interface WeaponDef {
  name: string; damage: number; rpm: number; magSize: number;
  startReserve: number; spread: number; auto: boolean; range: number; tracerColor: number;
}

export interface HitRequest {
  origin: THREE.Vector3; dir: THREE.Vector3; range: number;
  damage: number; fromPlayer: boolean;
}

export interface HitResult {
  point: THREE.Vector3; distance: number; target: unknown;
}

export interface CombatAPI extends Updateable {
  weapons: WeaponDef[];
  currentIndex: number;
  ammoInMag: number;
  reserveAmmo: number;
  // resolver injected by main: world+NPCs answer hitscan
  setResolver(fn: (r: HitRequest) => HitResult | null): void;
  // called by player controller each frame when fire held (handles rpm/reload)
  triggerHeld(origin: THREE.Vector3, dir: THREE.Vector3, fromPlayer: boolean): void;
  melee(origin: THREE.Vector3, dir: THREE.Vector3, damage: number): HitResult | null;
  spawnTracer(from: THREE.Vector3, to: THREE.Vector3, color?: number): void;
  muzzleWorld(out: THREE.Vector3): void;
  onFired: ((fromPlayer: boolean, loud: boolean) => void) | null; // for wanted heat
  onImpact: ((point: THREE.Vector3) => void) | null; // for spark particles
  // --- additions beyond the brief (see HANDOFF.md) ---
  unlockWeapon(i: number): void;
  reload(): void;
  releaseTrigger(): void; // lets semi-auto re-arm; call when fire released
  attachToHand(parent: THREE.Object3D, offset: THREE.Vector3): void; // mounts the gun mesh
  isReloading(): boolean;
}

// ---------------------------------------------------------------------------
// Weapon defs
// ---------------------------------------------------------------------------

const PISTOL: WeaponDef = {
  name: 'Pistol', damage: 24, rpm: 330, magSize: 12, startReserve: 48,
  spread: 0.012, auto: false, range: 60, tracerColor: 0xffe08a,
};

const SMG: WeaponDef = {
  name: 'SMG', damage: 15, rpm: 800, magSize: 32, startReserve: 96,
  spread: 0.03, auto: true, range: 50, tracerColor: 0xffc266,
};

// ---------------------------------------------------------------------------
// Module temps — zero per-frame allocation in hot paths.
// ---------------------------------------------------------------------------

const _dir = new THREE.Vector3();
const _org = new THREE.Vector3();
const _end = new THREE.Vector3();
const _muz = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _seg = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _col = new THREE.Color();
const _mdir = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

const TRACER_MAX = 48;
const TRACER_LIFE = 0.06;
const PUFF_MAX = 16;
const PUFF_LIFE = 0.16;
const SWOOSH_MAX = 2;
const SWOOSH_LIFE = 0.12;
const RELOAD_TIME = 1.3;
const MELEE_COOLDOWN = 0.45;
const FLASH_LIFE = 0.04;

function radialTex(size: number, stops: [number, string][]): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [t, col] of stops) grad.addColorStop(t, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function swooshTex(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 64;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 128, 64);
  for (let i = 0; i < 3; i++) {
    g.strokeStyle = `rgba(255,240,200,${0.9 - i * 0.3})`;
    g.lineWidth = 10 - i * 3;
    g.beginPath();
    g.arc(64, 110, 70 - i * 12, -1.9, -1.2);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface Puff { sprite: THREE.Sprite; life: number; }
interface Swoosh { mesh: THREE.Mesh; life: number; }

class CombatImpl implements CombatAPI {
  weapons: WeaponDef[] = [PISTOL, SMG];
  currentIndex = 0;
  onFired: ((fromPlayer: boolean, loud: boolean) => void) | null = null;
  onImpact: ((point: THREE.Vector3) => void) | null = null;

  private unlocked = [true, false];
  private mags = [PISTOL.magSize, 0];
  private reserves = [PISTOL.startReserve, SMG.startReserve];
  private resolver: ((r: HitRequest) => HitResult | null) | null = null;

  private time = 0;
  private nextShotT = 0;
  private semiArmed = true;
  private reloading = false;
  private reloadT = 0;
  private lastMeleeT = -10;

  // gun rig (built here, mounted into the player's hand by attachToHand)
  private gunGroup = new THREE.Group();
  private muzzle = new THREE.Object3D();
  private gunAttached = false;
  private lastMuzzle = new THREE.Vector3(0, 1.5, 0);

  // muzzle flash: ONE pooled PointLight + one additive sprite (player only)
  private flashLight: THREE.PointLight;
  private flashSprite: THREE.Sprite;
  private flashT = 0;

  // tracer pool: single InstancedMesh
  private tracerMesh: THREE.InstancedMesh;
  private trFrom: THREE.Vector3[] = [];
  private trTo: THREE.Vector3[] = [];
  private trCol: THREE.Color[] = [];
  private trLife = new Float32Array(TRACER_MAX);
  private trCount = 0;

  // impact puffs
  private puffs: Puff[] = [];
  // melee swoosh quads
  private swooshes: Swoosh[] = [];

  // reused hitscan request (documented: resolver must not retain it)
  private req: HitRequest = {
    origin: new THREE.Vector3(), dir: new THREE.Vector3(),
    range: 0, damage: 0, fromPlayer: false,
  };

  constructor(private scene: THREE.Scene) {
    // gun model: barrel runs along local -Y (down the arm when hanging,
    // forward when the arm is raised to aim)
    const gunMat = new THREE.MeshStandardMaterial({ color: 0x2b2b30, roughness: 0.42, metalness: 0.72 });
    const gripMat = new THREE.MeshStandardMaterial({ color: 0x4a3220, roughness: 0.85, metalness: 0.0 });
    const slide = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.26, 0.085), gunMat);
    slide.position.set(0, -0.1, 0);
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.14, 0.07), gripMat);
    grip.position.set(0, 0.02, -0.045);
    grip.rotation.x = 0.35;
    this.muzzle.position.set(0, -0.25, 0.005);
    this.gunGroup.add(slide, grip, this.muzzle);

    // pooled muzzle flash light + sprite
    this.flashLight = new THREE.PointLight(0xffb347, 0, 9, 2);
    this.flashSprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: radialTex(64, [[0, 'rgba(255,255,240,1)'], [0.35, 'rgba(255,190,90,0.9)'], [1, 'rgba(255,140,40,0)']]),
      blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
    }));
    this.flashSprite.scale.set(0.7, 0.7, 1);
    this.flashSprite.visible = false;
    scene.add(this.flashLight, this.flashSprite);

    // tracer pool
    const tGeo = new THREE.BoxGeometry(0.035, 0.035, 1);
    const tMat = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.tracerMesh = new THREE.InstancedMesh(tGeo, tMat, TRACER_MAX);
    this.tracerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tracerMesh.frustumCulled = false;
    for (let i = 0; i < TRACER_MAX; i++) {
      this.trFrom.push(new THREE.Vector3());
      this.trTo.push(new THREE.Vector3());
      this.trCol.push(new THREE.Color(0xffe08a));
      this.tracerMesh.setColorAt(i, this.trCol[i]);
      _m4.makeScale(0, 0, 0);
      _m4.setPosition(0, -100, 0);
      this.tracerMesh.setMatrixAt(i, _m4);
    }
    this.tracerMesh.instanceMatrix.needsUpdate = true;
    if (this.tracerMesh.instanceColor) this.tracerMesh.instanceColor.needsUpdate = true;
    scene.add(this.tracerMesh);

    // impact puff pool
    const puffTex = radialTex(64, [[0, 'rgba(255,230,180,0.95)'], [0.5, 'rgba(200,160,120,0.5)'], [1, 'rgba(120,100,90,0)']]);
    for (let i = 0; i < PUFF_MAX; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: puffTex, transparent: true, depthWrite: false, opacity: 0,
      }));
      s.visible = false;
      this.puffs.push({ sprite: s, life: 0 });
      scene.add(s);
    }

    // melee swoosh pool
    const swTex = swooshTex();
    for (let i = 0; i < SWOOSH_MAX; i++) {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(1.3, 0.65),
        new THREE.MeshBasicMaterial({
          map: swTex, transparent: true, opacity: 0,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        }),
      );
      m.visible = false;
      this.swooshes.push({ mesh: m, life: 0 });
      scene.add(m);
    }

    // weapon switching: Digit1 / Digit2 (own key listener, per brief)
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Digit1') this.setWeapon(0);
      else if (e.code === 'Digit2') this.setWeapon(1);
    });
  }

  get ammoInMag(): number { return this.mags[this.currentIndex]; }
  get reserveAmmo(): number { return this.reserves[this.currentIndex]; }

  setResolver(fn: (r: HitRequest) => HitResult | null): void {
    this.resolver = fn;
  }

  unlockWeapon(i: number): void {
    if (i < 0 || i >= this.weapons.length) return;
    this.unlocked[i] = true;
  }

  isReloading(): boolean { return this.reloading; }

  attachToHand(parent: THREE.Object3D, offset: THREE.Vector3): void {
    if (this.gunAttached) return;
    this.gunGroup.position.copy(offset);
    parent.add(this.gunGroup);
    this.gunAttached = true;
  }

  releaseTrigger(): void {
    this.semiArmed = true;
  }

  reload(): void {
    const i = this.currentIndex;
    if (this.reloading) return;
    if (this.mags[i] >= this.weapons[i].magSize) return;
    if (this.reserves[i] <= 0) return;
    this.reloading = true;
    this.reloadT = RELOAD_TIME;
  }

  private setWeapon(i: number): void {
    if (i === this.currentIndex) return;
    if (i < 0 || i >= this.weapons.length || !this.unlocked[i]) return;
    this.currentIndex = i;
    this.reloading = false; // switching cancels reload
    this.semiArmed = true;
    this.nextShotT = this.time;
  }

  muzzleWorld(out: THREE.Vector3): void {
    if (this.gunAttached) this.muzzle.getWorldPosition(out);
    else out.copy(this.lastMuzzle);
  }

  triggerHeld(origin: THREE.Vector3, dir: THREE.Vector3, fromPlayer: boolean): void {
    const w = this.weapons[this.currentIndex];
    if (this.reloading || !this.unlocked[this.currentIndex]) return;
    if (!w.auto && !this.semiArmed) return; // semi-auto: one shot per press
    if (this.time < this.nextShotT) return;
    if (this.mags[this.currentIndex] <= 0) { this.reload(); return; } // auto-reload on empty

    this.mags[this.currentIndex]--;
    this.nextShotT = this.time + 60 / w.rpm;
    if (!w.auto) this.semiArmed = false;

    // spread (runtime jitter; Math.random is fine here — not worldgen)
    _dir.copy(dir);
    _dir.x += (Math.random() * 2 - 1) * w.spread;
    _dir.y += (Math.random() * 2 - 1) * w.spread;
    _dir.z += (Math.random() * 2 - 1) * w.spread;
    _dir.normalize();

    this.muzzleWorld(_muz);
    this.lastMuzzle.copy(_muz);

    const res = this.resolve(_org.copy(origin), _dir, w.range, w.damage, fromPlayer);
    if (res) _end.copy(res.point);
    else _end.copy(origin).addScaledVector(_dir, w.range);

    this.spawnTracer(_muz, _end, w.tracerColor);
    if (res) this.spawnPuff(_end);
    if (fromPlayer) this.fireFlash(_muz);
    if (this.onFired) this.onFired(fromPlayer, true);
  }

  melee(origin: THREE.Vector3, dir: THREE.Vector3, damage: number): HitResult | null {
    if (this.time - this.lastMeleeT < MELEE_COOLDOWN) return null;
    this.lastMeleeT = this.time;

    // arc approximated as a 3-ray fan through the hitscan resolver
    let best: HitResult | null = null;
    for (let k = -1; k <= 1; k++) {
      _mdir.copy(dir);
      const a = k * 0.28;
      const c = Math.cos(a), s = Math.sin(a);
      const x = _mdir.x, z = _mdir.z;
      _mdir.x = x * c - z * s;
      _mdir.z = x * s + z * c;
      const r = this.resolve(_org.copy(origin), _mdir, 2.4, damage, true);
      if (r && (!best || r.distance < best.distance)) best = r;
    }
    this.spawnSwoosh(origin, dir);
    if (this.onFired) this.onFired(true, false);
    return best;
  }

  spawnTracer(from: THREE.Vector3, to: THREE.Vector3, color = 0xffe08a): void {
    if (this.trCount >= TRACER_MAX) return;
    const i = this.trCount++;
    this.trFrom[i].copy(from);
    this.trTo[i].copy(to);
    this.trCol[i].set(color);
    this.trLife[i] = TRACER_LIFE;
    this.tracerMesh.setColorAt(i, this.trCol[i]);
    if (this.tracerMesh.instanceColor) this.tracerMesh.instanceColor.needsUpdate = true;
  }

  update(dt: number): void {
    this.time += dt;

    // reload progress
    if (this.reloading) {
      this.reloadT -= dt;
      if (this.reloadT <= 0) {
        const i = this.currentIndex;
        const need = Math.min(this.weapons[i].magSize - this.mags[i], this.reserves[i]);
        this.mags[i] += need;
        this.reserves[i] -= need;
        this.reloading = false;
      }
    }

    // muzzle flash decay (40 ms)
    if (this.flashT > 0) {
      this.flashT -= dt;
      const t = Math.max(0, this.flashT / FLASH_LIFE);
      this.flashLight.intensity = 42 * t;
      this.flashSprite.material.opacity = t;
      if (this.flashT <= 0) {
        this.flashLight.intensity = 0;
        this.flashSprite.visible = false;
      }
    }

    // tracers
    for (let i = 0; i < this.trCount; i++) {
      this.trLife[i] -= dt;
      if (this.trLife[i] <= 0) {
        // swap-remove with last
        const last = --this.trCount;
        if (i !== last) {
          this.trFrom[i].copy(this.trFrom[last]);
          this.trTo[i].copy(this.trTo[last]);
          this.trCol[i].copy(this.trCol[last]);
          this.trLife[i] = this.trLife[last];
          this.tracerMesh.setColorAt(i, this.trCol[i]);
        }
        _m4.makeScale(0, 0, 0);
        _m4.setPosition(0, -100, 0);
        this.tracerMesh.setMatrixAt(last, _m4);
        i--; // reprocess the swapped-in entry
        continue;
      }
      _seg.subVectors(this.trTo[i], this.trFrom[i]);
      const len = Math.max(0.001, _seg.length());
      _mid.addVectors(this.trFrom[i], this.trTo[i]).multiplyScalar(0.5);
      _m4.lookAt(this.trTo[i], this.trFrom[i], UP); // +Z from->to
      _m4.setPosition(_mid);
      // Wave 4: taper the tracer's thickness over its life so a tracer caught
      // in a still frame reads as a fading streak, not a solid bar.
      const tw = 0.25 + 0.75 * Math.max(0, this.trLife[i] / TRACER_LIFE);
      _m4.scale(_scl.set(tw, tw, len));
      this.tracerMesh.setMatrixAt(i, _m4);
    }
    this.tracerMesh.count = this.trCount;
    this.tracerMesh.instanceMatrix.needsUpdate = true;

    // impact puffs
    for (const p of this.puffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.sprite.visible = false; continue; }
      const t = 1 - p.life / PUFF_LIFE;
      const s = 0.25 + t * 0.75;
      p.sprite.scale.set(s, s, 1);
      p.sprite.material.opacity = 0.9 * (p.life / PUFF_LIFE);
    }

    // melee swooshes
    for (const sw of this.swooshes) {
      if (sw.life <= 0) continue;
      sw.life -= dt;
      if (sw.life <= 0) { sw.mesh.visible = false; continue; }
      const t = 1 - sw.life / SWOOSH_LIFE;
      const s = 0.8 + t * 0.5;
      sw.mesh.scale.set(s, s, 1);
      (sw.mesh.material as THREE.MeshBasicMaterial).opacity = 0.95 * (sw.life / SWOOSH_LIFE);
    }
  }

  private resolve(origin: THREE.Vector3, dir: THREE.Vector3, range: number,
      damage: number, fromPlayer: boolean): HitResult | null {
    if (!this.resolver) return null; // resolver injected later by main; tracers still fire
    this.req.origin.copy(origin);
    this.req.dir.copy(dir);
    this.req.range = range;
    this.req.damage = damage;
    this.req.fromPlayer = fromPlayer;
    return this.resolver(this.req);
  }

  private fireFlash(m: THREE.Vector3): void {
    this.flashLight.position.copy(m);
    this.flashSprite.position.copy(m);
    this.flashT = FLASH_LIFE;
    this.flashLight.intensity = 42;
    this.flashSprite.visible = true;
    this.flashSprite.material.opacity = 1;
    this.flashSprite.material.rotation = Math.random() * Math.PI;
  }

  private spawnPuff(p: THREE.Vector3): void {
    if (this.onImpact) this.onImpact(p);
    for (const pu of this.puffs) {
      if (pu.life > 0) continue;
      pu.life = PUFF_LIFE;
      pu.sprite.position.copy(p);
      pu.sprite.visible = true;
      pu.sprite.material.opacity = 0.9;
      pu.sprite.scale.set(0.25, 0.25, 1);
      return;
    }
  }

  private spawnSwoosh(origin: THREE.Vector3, dir: THREE.Vector3): void {
    for (const sw of this.swooshes) {
      if (sw.life > 0) continue;
      sw.life = SWOOSH_LIFE;
      sw.mesh.position.copy(origin).addScaledVector(dir, 1.25);
      sw.mesh.position.y += 0.15;
      _v1.copy(origin).addScaledVector(dir, 2);
      sw.mesh.lookAt(_v1);
      sw.mesh.visible = true;
      sw.mesh.scale.set(0.8, 0.8, 1);
      (sw.mesh.material as THREE.MeshBasicMaterial).opacity = 0.95;
      return;
    }
  }
}

export function createCombat(deps: { scene: THREE.Scene; tier: TierConfig }): CombatAPI {
  void deps.tier; // same code paths both tiers; kept for signature parity
  return new CombatImpl(deps.scene);
}
