// Pooled particle system: impact sparks, death dust, debris.
// Two InstancedMesh pools (additive sparks, alpha dust) = 2 draw calls.
// Zero per-frame allocation; billboarded quads.

import * as THREE from 'three';

export type ParticleKind = 'spark' | 'dust' | 'debris';

interface P {
  alive: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  size: number;
  kind: ParticleKind;
}

const MAX = 160;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
const _c = new THREE.Color();

export interface ParticleSystem {
  burst(pos: THREE.Vector3, kind: ParticleKind, count: number): void;
  update(dt: number, camera: THREE.Camera): void;
}

export function createParticles(scene: THREE.Scene): ParticleSystem {
  const geo = new THREE.PlaneGeometry(1, 1);

  const sparkMat = new THREE.MeshBasicMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const dustMat = new THREE.MeshBasicMaterial({
    transparent: true, depthWrite: false, opacity: 0.75,
  });
  // per-instance color tints the white base
  sparkMat.color.set(0xffffff);
  dustMat.color.set(0xffffff);

  const sparks = new THREE.InstancedMesh(geo, sparkMat, MAX);
  const dust = new THREE.InstancedMesh(geo, dustMat, MAX);
  for (const m of [sparks, dust]) {
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    m.renderOrder = 5;
    _e.set(0, 0, 0); _q.setFromEuler(_e); _p.set(0, -100, 0); _s.set(0, 0, 0);
    _m.compose(_p, _q, _s);
    for (let i = 0; i < MAX; i++) {
      m.setMatrixAt(i, _m);
      m.setColorAt(i, _c.set(0xffffff));
    }
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    scene.add(m);
  }

  const pool: P[] = [];
  for (let i = 0; i < MAX * 2; i++) {
    pool.push({
      alive: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(),
      life: 0, maxLife: 1, size: 0.1, kind: 'spark',
    });
  }
  let cursor = 0;

  function spawn(kind: ParticleKind, x: number, y: number, z: number): void {
    const p = pool[cursor];
    cursor = (cursor + 1) % pool.length;
    p.alive = true;
    p.kind = kind;
    p.pos.set(x, y, z);
    if (kind === 'spark') {
      p.vel.set((Math.random() - 0.5) * 9, Math.random() * 6, (Math.random() - 0.5) * 9);
      p.maxLife = 0.25 + Math.random() * 0.25;
      p.size = 0.05 + Math.random() * 0.07;
    } else if (kind === 'debris') {
      p.vel.set((Math.random() - 0.5) * 7, 2 + Math.random() * 5, (Math.random() - 0.5) * 7);
      p.maxLife = 0.5 + Math.random() * 0.5;
      p.size = 0.08 + Math.random() * 0.1;
    } else {
      p.vel.set((Math.random() - 0.5) * 2.4, 0.6 + Math.random() * 1.4, (Math.random() - 0.5) * 2.4);
      p.maxLife = 0.5 + Math.random() * 0.5;
      p.size = 0.25 + Math.random() * 0.3;
    }
    p.life = p.maxLife;
  }

  // deterministic-ish spawn jitter is fine for particles (visual only)
  return {
    burst(pos: THREE.Vector3, kind: ParticleKind, count: number): void {
      for (let i = 0; i < count; i++) spawn(kind, pos.x, pos.y, pos.z);
    },
    update(dt: number, camera: THREE.Camera): void {
      camera.getWorldQuaternion(_q);
      let si = 0;
      let di = 0;
      for (const p of pool) {
        if (!p.alive) continue;
        p.life -= dt;
        if (p.life <= 0) {
          p.alive = false;
          continue;
        }
        const grav = p.kind === 'dust' ? 1.2 : 12;
        p.vel.y -= grav * dt;
        if (p.kind === 'dust') p.vel.multiplyScalar(1 - 1.6 * dt);
        p.pos.addScaledVector(p.vel, dt);
        if (p.pos.y < 0.02) { p.pos.y = 0.02; p.vel.y *= -0.3; p.vel.x *= 0.7; p.vel.z *= 0.7; }
        const k = p.life / p.maxLife;
        const size = p.size * (p.kind === 'dust' ? (1.6 - k * 0.6) : k);
        _p.copy(p.pos);
        _s.set(size, size, size);
        _m.compose(_p, _q, _s);
        if (p.kind === 'dust') {
          dust.setMatrixAt(di, _m);
          _c.setHex(0x6b5a4a).multiplyScalar(0.5 + k * 0.5);
          dust.setColorAt(di, _c);
          di++;
        } else {
          sparks.setMatrixAt(si, _m);
          if (p.kind === 'spark') _c.setHex(0xffc25e).multiplyScalar(k * 1.6);
          else _c.setHex(0x3a3a40).multiplyScalar(0.4 + k * 0.6);
          sparks.setColorAt(si, _c);
          si++;
        }
      }
      // park the rest
      _p.set(0, -100, 0); _s.set(0, 0, 0);
      _m.compose(_p, _q, _s);
      for (let i = si; i < MAX; i++) sparks.setMatrixAt(i, _m);
      for (let i = di; i < MAX; i++) dust.setMatrixAt(i, _m);
      sparks.instanceMatrix.needsUpdate = true;
      dust.instanceMatrix.needsUpdate = true;
      if (sparks.instanceColor) sparks.instanceColor.needsUpdate = true;
      if (dust.instanceColor) dust.instanceColor.needsUpdate = true;
    },
  };
}
