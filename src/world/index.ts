// DUSKFALL world/city workstream: docks district (~300x300m), dusk.
// buildWorld(scene, tier, rng) -> WorldAPI. All placement from salted rng
// streams; never Math.random(). Static geometry merged per material bucket;
// InstancedMesh per (geometry, material) bucket for scatter.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { aabb, type AABB, type Updateable } from '../core/types.js';
import { SALTS, saltStream, range, rangeInt, pick, type RNG } from '../core/rng.js';
import { WORLD_SEED, type TierConfig } from '../core/config.js';
import * as TX from './textures.js';

export interface WorldAPI extends Updateable {
  group: THREE.Group;
  colliders: AABB[];
  groundHeight(x: number, z: number): number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  playerSpawn: THREE.Vector3;
  questGiverSpawn: THREE.Vector3;
  gangCampSpawns: THREE.Vector3[];
  crateYardSpawns: THREE.Vector3[];
  waterLevel: number;
  /** Amber bulb world positions (y ~ 6.8) — main adds point lights on desktop. */
  lampPositions: THREE.Vector3[];
}

// ---- module-scope temps (no per-frame allocation) ----
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

// ---- geometry helpers ----
function pushBox(geos: THREE.BufferGeometry[], w: number, h: number, d: number,
  x: number, y: number, z: number, ry = 0): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  geos.push(g);
}

function pushPlane(geos: THREE.BufferGeometry[], w: number, h: number,
  x: number, y: number, z: number, ry = 0): void {
  const g = new THREE.PlaneGeometry(w, h);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  geos.push(g);
}

function scaleUV(geo: THREE.BufferGeometry, sx: number, sy: number): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * sx, uv.getY(i) * sy);
}

function tintGeo(geo: THREE.BufferGeometry, hex: number): void {
  _c.setHex(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = _c.r;
    arr[i * 3 + 1] = _c.g;
    arr[i * 3 + 2] = _c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

function mergeAll(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(geos, false);
  if (!g) throw new Error('world: mergeGeometries failed');
  for (const x of geos) x.dispose();
  return g;
}

function meshOf(geo: THREE.BufferGeometry, mat: THREE.Material,
  cast: boolean, receive: boolean): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

// Wave 4: PBR material from a SurfaceMaps set. Roughness variation is baked
// into the roughnessMap, so material.roughness stays 1 (pure multiplier).
function stdMaps(m: TX.SurfaceMaps, color: number, metalness = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map: m.map, normalMap: m.normalMap, roughnessMap: m.roughnessMap,
    color, roughness: 1, metalness,
  });
}

function setMapsRepeat(m: TX.SurfaceMaps, x: number, y: number): void {
  m.map.repeat.set(x, y);
  m.normalMap.repeat.set(x, y);
  m.roughnessMap.repeat.set(x, y);
}

function setInstance(im: THREE.InstancedMesh, i: number,
  x: number, y: number, z: number, ry: number, hex?: number): void {
  _e.set(0, ry, 0);
  _q.setFromEuler(_e);
  _p.set(x, y, z);
  _s.set(1, 1, 1);
  _m.compose(_p, _q, _s);
  im.setMatrixAt(i, _m);
  if (hex !== undefined) {
    _c.setHex(hex);
    im.setColorAt(i, _c);
  }
}

// Chain-link fence run; returns its collider. Fence planes merge into
// fenceGeos, posts into steelGeos.
function fenceRun(fenceGeos: THREE.BufferGeometry[], steelGeos: THREE.BufferGeometry[],
  colliders: AABB[], x1: number, z1: number, x2: number, z2: number, h: number): void {
  const dx = x2 - x1, dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  const ang = Math.atan2(dx, dz); // plane faces +z rotated to run direction
  const g = new THREE.PlaneGeometry(len, h);
  scaleUV(g, len / 2.5, h / 2.5);
  g.rotateY(ang);
  g.translate((x1 + x2) / 2, h / 2, (z1 + z2) / 2);
  fenceGeos.push(g);
  const nPosts = Math.max(2, Math.round(len / 4) + 1);
  for (let i = 0; i < nPosts; i++) {
    const t = i / (nPosts - 1);
    pushBox(steelGeos, 0.14, h + 0.25, 0.14, x1 + dx * t, (h + 0.25) / 2, z1 + dz * t);
  }
  colliders.push(aabb(
    Math.min(x1, x2) - 0.2, 0, Math.min(z1, z2) - 0.2,
    Math.max(x1, x2) + 0.2, h, Math.max(z1, z2) + 0.2));
}

export function buildWorld(scene: THREE.Scene, tier: TierConfig, rng: RNG): WorldAPI {
  void rng; // placement uses salted sub-streams derived from WORLD_SEED
  const texRng = saltStream(WORLD_SEED, SALTS.world);
  const propRng = saltStream(WORLD_SEED, SALTS.props);
  const group = new THREE.Group();
  const colliders: AABB[] = [];
  const density = tier.propDensity;

  // ================= sky: gradient + sun + drifting clouds (1 draw call) ==
  scene.fog = new THREE.FogExp2(0x4a3040, 0.0038);

  const skyUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(-140, 45, 270).normalize() },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform float uTime;
      uniform vec3 uSunDir;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vnoise(vec2 p){
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
      }
      float fbm(vec2 p){
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 3; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; }
        return v;
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 zen = vec3(0.055, 0.05, 0.16);
        vec3 mid = vec3(0.30, 0.14, 0.32);
        vec3 hor = vec3(1.00, 0.42, 0.16);
        vec3 col = mix(hor, mid, smoothstep(0.0, 0.28, h));
        col = mix(col, zen, smoothstep(0.22, 0.75, h));
        col = mix(vec3(0.10, 0.07, 0.12), col, smoothstep(-0.25, 0.005, h));
        float sd = max(dot(d, uSunDir), 0.0);
        float disc = smoothstep(0.99955, 0.99985, sd);
        float corona = pow(sd, 900.0) * 0.9;
        float glow = pow(sd, 10.0) * 0.55 + pow(sd, 3.0) * 0.22;
        col += vec3(1.0, 0.62, 0.28) * (disc * 1.6 + corona);
        col += vec3(1.0, 0.45, 0.18) * glow;
        // horizon haze band, color-matched to the fog
        float haze = 1.0 - smoothstep(0.0, 0.16, abs(h));
        col = mix(col, vec3(0.29, 0.19, 0.25), haze * 0.45);
        // drifting clouds, lit near the sun — stretched into streaky dusk bands
        if (h > 0.02) {
          vec2 cuv = vec2(d.x / (d.y + 0.18) * 0.55, d.z / (d.y + 0.18) * 1.7);
          float cl = fbm(cuv * 1.1 + vec2(uTime * 0.010, uTime * 0.0022));
          float cl2 = fbm(cuv * 2.6 + vec2(-uTime * 0.006, 0.03));
          float cmask = smoothstep(0.56, 0.82, cl * 0.72 + cl2 * 0.28) * smoothstep(0.02, 0.22, h);
          float lit = pow(sd, 2.0);
          vec3 cloudCol = mix(vec3(0.13, 0.085, 0.20), vec3(1.0, 0.52, 0.26), lit);
          // silver-lined tops near the sun
          cloudCol += vec3(1.0, 0.75, 0.45) * pow(sd, 24.0) * cmask;
          col = mix(col, cloudCol, cmask * 0.9);
        }
        // extra warmth hugging the horizon near the sun's azimuth
        vec2 dxz = normalize(d.xz + vec2(1e-5));
        vec2 sxz = normalize(uSunDir.xz);
        float sunAz = pow(max(dot(dxz, sxz), 0.0), 3.0);
        float horBand = 1.0 - smoothstep(0.0, 0.30, abs(h));
        col += vec3(0.55, 0.20, 0.05) * sunAz * horBand * 0.55;
        col += (hash(d.xy * 913.7 + d.zx * 371.3) - 0.5) * 0.012; // dither
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(700, 32, 20), skyMat);
  sky.frustumCulled = false;
  group.add(sky);

  // Wave 3: brighter, more readable dusk. Key = warm low sun, cool sky fill,
  // plus a soft counter-fill so characters never go full silhouette.
  const hemi = new THREE.HemisphereLight(0x9a7fc8, 0x33222e, 1.35);
  scene.add(hemi);
  const sunLight = new THREE.DirectionalLight(0xff9a45, 2.9);
  sunLight.position.set(-140, 45, 230);
  sunLight.target.position.set(0, 0, -40);
  scene.add(sunLight);
  scene.add(sunLight.target);
  const fill = new THREE.DirectionalLight(0x8a90d8, 0.55);
  fill.position.set(140, 90, -140); // cool counter-fill from the north-east
  fill.userData.noShadow = true;    // main.ts enables shadows per-tier; skip this one
  scene.add(fill);
  if (tier.shadows) {
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(2048, 2048);
    const sc = sunLight.shadow.camera;
    sc.left = -170; sc.right = 170; sc.top = 170; sc.bottom = -170;
    sc.near = 10; sc.far = 700;
  }

  // ================= ground / water / concrete / roads =================
  const groundMaps = TX.makeAsphaltMaps(texRng);
  setMapsRepeat(groundMaps, 12, 7);
  const groundGeo = new THREE.PlaneGeometry(340, 200);
  groundGeo.rotateX(-Math.PI / 2);
  groundGeo.translate(0, 0, -60); // x[-170,170], z[-160,40]
  const ground = meshOf(groundGeo, stdMaps(groundMaps, 0x8f8a80), false, true);
  group.add(ground);

  const waterTex = TX.makeWaterStreakTexture(texRng);
  waterTex.repeat.set(3, 2);
  const waterNormTex = TX.makeWaterNormalTexture(texRng);
  waterNormTex.repeat.set(6, 4);
  const waterGeo = new THREE.PlaneGeometry(840, 565);
  waterGeo.rotateX(-Math.PI / 2);
  waterGeo.translate(0, -0.4, 337.5); // z[55,620]
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x10233f, map: waterTex,
    normalMap: waterNormTex, normalScale: new THREE.Vector2(0.55, 0.55),
    roughness: 0.15, metalness: 0, envMapIntensity: 1,
  });
  if (tier.waterReflection) {
    // Desktop: translucent PBR skin over a planar Reflector just below, so
    // the mirrored skyline/sunset blends with the animated normal glint.
    waterMat.transparent = true;
    waterMat.opacity = 0.72;
  }
  const water = meshOf(waterGeo, waterMat, false, false);
  group.add(water);
  if (tier.waterReflection) {
    const reflGeo = new THREE.PlaneGeometry(840, 565);
    reflGeo.rotateX(-Math.PI / 2);
    const reflector = new Reflector(reflGeo, {
      clipBias: 0.003, textureWidth: 1024, textureHeight: 1024, color: 0x506070,
    });
    reflector.position.set(0, -0.45, 337.5); // 5cm under the water skin; hides itself in its own pass
    group.add(reflector);
  }

  // Concrete bucket: pier + side aprons + sidewalks (merged, 1 call)
  const concGeos: THREE.BufferGeometry[] = [];
  const concMaps = TX.makeConcreteMaps(texRng);
  {
    const pier = new THREE.BoxGeometry(240, 0.5, 20);
    scaleUV(pier, 40, 3); pier.translate(0, -0.2, 50); concGeos.push(pier);
    for (const sx of [-145, 145]) {
      const apron = new THREE.BoxGeometry(50, 0.5, 20);
      scaleUV(apron, 8, 3); apron.translate(sx, -0.2, 50); concGeos.push(apron);
    }
    // sidewalk borders along road A (z=-90) and road B (x=-100)
    const sw: Array<[number, number, number, number]> = [
      [280, 1.5, 0, -96.75], [280, 1.5, 0, -83.25],
    ];
    for (const [w, d, x, z] of sw) {
      const g = new THREE.BoxGeometry(w, 0.12, d);
      scaleUV(g, w / 6, 1); g.translate(x, 0.06, z); concGeos.push(g);
    }
    for (const x of [-105.75, -94.25]) {
      const g = new THREE.BoxGeometry(1.5, 0.12, 220);
      scaleUV(g, 1, 36); g.translate(x, 0.06, -50); concGeos.push(g);
    }
    // curbs: low concrete lips along both roads (visual, no colliders)
    for (const z of [-96.2, -83.8]) {
      const g = new THREE.BoxGeometry(280, 0.22, 0.35);
      scaleUV(g, 46, 1); g.translate(0, 0.11, z); concGeos.push(g);
    }
    for (const x of [-105.2, -94.8]) {
      const g = new THREE.BoxGeometry(0.35, 0.22, 220);
      scaleUV(g, 1, 36); g.translate(x, 0.11, -50); concGeos.push(g);
    }
    // pier edge lip
    {
      const g = new THREE.BoxGeometry(240, 0.24, 0.4);
      scaleUV(g, 40, 1); g.translate(0, 0.12, 59.6); concGeos.push(g);
    }
    // Wave 5: far-shore slab (z[206,260]) — land the skyline/traffic sit on,
    // top just above the water skin so the band reads as the opposite bank.
    {
      const g = new THREE.BoxGeometry(640, 0.5, 54);
      scaleUV(g, 100, 8); g.translate(0, -0.3, 233); concGeos.push(g);
    }
  }
  group.add(meshOf(mergeAll(concGeos), stdMaps(concMaps, 0xffffff), false, true));

  // Asphalt road strips (merged, 1 call)
  const roadGeos: THREE.BufferGeometry[] = [];
  {
    const a = new THREE.PlaneGeometry(280, 12);
    scaleUV(a, 35, 1.5); a.rotateX(-Math.PI / 2); a.translate(0, 0.02, -90);
    roadGeos.push(a);
    const b = new THREE.PlaneGeometry(10, 220);
    scaleUV(b, 1.25, 27.5); b.rotateX(-Math.PI / 2); b.translate(-100, 0.02, -50);
    roadGeos.push(b);
    // Wave 5: far-shore traffic road, lanes at z 235 / 241
    const f = new THREE.PlaneGeometry(560, 10);
    scaleUV(f, 70, 1.25); f.rotateX(-Math.PI / 2); f.translate(0, 0.0, 238);
    roadGeos.push(f);
  }
  const roadMaps = TX.makeAsphaltMaps(texRng);
  group.add(meshOf(mergeAll(roadGeos), stdMaps(roadMaps, 0x9a9a9e), false, true));

  // ================= ground decals: oil stains + skid marks (1 call) =====
  {
    const decalGeos: THREE.BufferGeometry[] = [];
    const dRng = saltStream(WORLD_SEED, SALTS.props + 7);
    const stain = (x: number, z: number, r: number) => {
      const g = new THREE.CircleGeometry(r, 10);
      g.rotateX(-Math.PI / 2);
      g.translate(x, 0.07, z);
      tintGeo(g, 0x0b0a09);
      decalGeos.push(g);
    };
    // oil stains under parked cars + a few on the roads
    for (const c of [[-40, -78], [-25, -78], [55, -78], [-90, -30], [100, -6], [-10, 50]]) {
      stain(c[0] + (dRng() - 0.5), c[1] + (dRng() - 0.5), 0.9 + dRng() * 0.9);
    }
    for (let i = 0; i < 8; i++) {
      stain(-130 + dRng() * 260, -94 + dRng() * 8, 0.6 + dRng() * 1.1);
    }
    // skid-mark pairs along road A
    for (let i = 0; i < 6; i++) {
      const x = -120 + dRng() * 240;
      const z = -93 + dRng() * 6;
      for (const off of [-0.8, 0.8]) {
        const g = new THREE.PlaneGeometry(0.32, 5 + dRng() * 4);
        g.rotateX(-Math.PI / 2);
        g.rotateY((dRng() - 0.5) * 0.3);
        g.translate(x + off, 0.07, z);
        tintGeo(g, 0x0b0a09);
        decalGeos.push(g);
      }
    }
    // Wave 4 decal variety (same merged draw; per-geo vertex tint picks the
    // paint: near-black for grime, worn yellow for dock markings).
    // crack clusters: fans of thin dark strips
    for (let i = 0; i < 5; i++) {
      const cx = -120 + dRng() * 240;
      const cz = -70 + dRng() * 105;
      const n = 4 + Math.floor(dRng() * 3);
      for (let k = 0; k < n; k++) {
        const g = new THREE.PlaneGeometry(0.09, 1.2 + dRng() * 1.8);
        g.rotateX(-Math.PI / 2);
        g.rotateY(dRng() * Math.PI);
        g.translate(cx + (dRng() - 0.5) * 1.6, 0.072, cz + (dRng() - 0.5) * 1.6);
        tintGeo(g, 0x0b0a09);
        decalGeos.push(g);
      }
    }
    // painted dock markings: pier lane lines, a loading line at WH1's door,
    // the container-yard gate lane + stop bar
    const markDefs: Array<[number, number, number, number]> = [
      [-40, 44, 70, Math.PI / 2], [35, 44, 44, Math.PI / 2],
      [-60, -23.5, 16, Math.PI / 2], [28, -12, 14, 0], [28, -5.5, 7, Math.PI / 2],
    ];
    for (const [x, z, len, ry] of markDefs) {
      const g = new THREE.PlaneGeometry(0.22, len);
      g.rotateX(-Math.PI / 2);
      if (ry) g.rotateY(ry);
      g.translate(x, 0.072, z);
      tintGeo(g, 0xc9a227);
      decalGeos.push(g);
    }
    // drain grates: dark plate + slot strips
    for (const [x, z] of [[-52, -24.5], [18, 36.5], [95, -30]] as Array<[number, number]>) {
      const base = new THREE.PlaneGeometry(1.3, 1.3);
      base.rotateX(-Math.PI / 2);
      base.translate(x, 0.071, z);
      tintGeo(base, 0x232527);
      decalGeos.push(base);
      for (let s = 0; s < 5; s++) {
        const slot = new THREE.PlaneGeometry(1.05, 0.12);
        slot.rotateX(-Math.PI / 2);
        slot.translate(x, 0.074, z - 0.48 + s * 0.24);
        tintGeo(slot, 0x050505);
        decalGeos.push(slot);
      }
    }
    group.add(meshOf(mergeAll(decalGeos),
      new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.5, depthWrite: false }),
      false, false));
  }

  // ================= reflective puddles near the pier (1 call) ============
  {
    const puddleGeos: THREE.BufferGeometry[] = [];
    const pRng = saltStream(WORLD_SEED, SALTS.props + 13);
    for (let i = 0; i < 9; i++) {
      const x = -110 + pRng() * 220;
      const z = 42 + pRng() * 14;
      const g = new THREE.CircleGeometry(1.0 + pRng() * 1.4, 14);
      g.rotateX(-Math.PI / 2);
      g.scale(1, 1, 0.6 + pRng() * 0.4);
      g.translate(x, 0.065, z);
      puddleGeos.push(g);
    }
    group.add(meshOf(mergeAll(puddleGeos),
      new THREE.MeshStandardMaterial({
        color: 0x232c48, roughness: 0.08, metalness: 0,
        transparent: true, opacity: 0.9,
      }), false, false));
  }

  // ================= wet darkening band along the pier (1 call) ===========
  {
    const g = new THREE.PlaneGeometry(240, 7);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0.055, 55.5);
    group.add(meshOf(g,
      new THREE.MeshBasicMaterial({ color: 0x06070c, transparent: true, opacity: 0.42, depthWrite: false }),
      false, false));
  }

  // ================= warehouses =================
  const whGeos: THREE.BufferGeometry[] = [];
  const steelGeos: THREE.BufferGeometry[] = []; // dark steel bucket: cranes, poles, doors, roofs
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x3a3f46, roughness: 0.58, metalness: 0.62 });
  const warehouses = [
    { x: -60, z: -40, w: 40, h: 12, d: 25 },
    { x: 30, z: -70, w: 50, h: 14, d: 30 },
    { x: 90, z: -20, w: 30, h: 10, d: 20 },
  ];
  const brickMaps = TX.makeBrickMaps(texRng, null);
  const roofRng = saltStream(WORLD_SEED, SALTS.props + 21);
  for (const w of warehouses) {
    const g = new THREE.BoxGeometry(w.w, w.h, w.d);
    scaleUV(g, (w.w + w.d) / 24, w.h / 12);
    g.translate(w.x, w.h / 2, w.z);
    whGeos.push(g);
    // dark roof cap
    pushBox(steelGeos, w.w + 0.8, 0.5, w.d + 0.8, w.x, w.h + 0.1, w.z);
    // rooftop clutter: AC units, vents, pipes (merged into steel bucket)
    for (let k = 0; k < 3; k++) {
      const px = w.x + range(roofRng, -w.w / 2 + 3, w.w / 2 - 3);
      const pz = w.z + range(roofRng, -w.d / 2 + 3, w.d / 2 - 3);
      if (k < 2) {
        pushBox(steelGeos, 1.7, 1.0, 1.3, px, w.h + 0.85, pz);       // AC unit
        pushBox(steelGeos, 1.9, 0.12, 1.5, px, w.h + 1.4, pz);       // AC lid
      } else {
        const vent = new THREE.CylinderGeometry(0.28, 0.34, 1.4, 8);
        vent.translate(px, w.h + 1.0, pz);
        steelGeos.push(vent);                                        // vent stack
        const cap = new THREE.CylinderGeometry(0.44, 0.44, 0.18, 8);
        cap.translate(px, w.h + 1.75, pz);
        steelGeos.push(cap);
      }
    }
    // fire escape on the south face: 2 platforms + railings + stair
    const fz = w.z + w.d / 2 + 0.7;
    for (const fy of [w.h * 0.38, w.h * 0.72]) {
      pushBox(steelGeos, 5.2, 0.14, 1.4, w.x, fy, fz);               // platform
      pushBox(steelGeos, 5.2, 0.9, 0.08, w.x, fy + 0.5, fz + 0.66);  // railing
      pushBox(steelGeos, 0.08, 0.9, 1.4, w.x - 2.56, fy + 0.5, fz);  // side rails
      pushBox(steelGeos, 0.08, 0.9, 1.4, w.x + 2.56, fy + 0.5, fz);
    }
    const stair = new THREE.BoxGeometry(1.1, 0.14, 5.6);
    stair.rotateX(0.62);
    stair.translate(w.x + 1.8, w.h * 0.55, fz);
    steelGeos.push(stair);
    colliders.push(aabb(w.x - w.w / 2, 0, w.z - w.d / 2, w.x + w.w / 2, w.h, w.z + w.d / 2));
  }
  // water tower on the big warehouse (merged into steel bucket)
  {
    const wx = 30, wz = -70, wy = 14;
    for (const [lx, lz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]] as Array<[number, number]>) {
      const leg = new THREE.BoxGeometry(0.3, 5, 0.3);
      leg.translate(wx + lx, wy + 2.5, wz + lz);
      steelGeos.push(leg);
    }
    const tank = new THREE.CylinderGeometry(2.6, 2.6, 3.4, 12);
    tank.translate(wx, wy + 6.4, wz);
    steelGeos.push(tank);
    const roof = new THREE.ConeGeometry(2.9, 1.4, 12);
    roof.translate(wx, wy + 8.8, wz);
    steelGeos.push(roof);
  }
  group.add(meshOf(mergeAll(whGeos), stdMaps(brickMaps, 0xffffff), true, true));

  // Fake AO: grime gradient planes hugging each warehouse wall base,
  // all four faces per warehouse merged into ONE draw.
  {
    const grimeGeos: THREE.BufferGeometry[] = [];
    const gh = 1.7;
    for (const w of warehouses) {
      pushPlane(grimeGeos, w.w, gh, w.x, gh / 2, w.z + w.d / 2 + 0.03, 0);
      pushPlane(grimeGeos, w.w, gh, w.x, gh / 2, w.z - w.d / 2 - 0.03, Math.PI);
      pushPlane(grimeGeos, w.d, gh, w.x + w.w / 2 + 0.03, gh / 2, w.z, Math.PI / 2);
      pushPlane(grimeGeos, w.d, gh, w.x - w.w / 2 - 0.03, gh / 2, w.z, -Math.PI / 2);
    }
    const grimeMat = new THREE.MeshBasicMaterial({
      map: TX.makeGrimeGradientTexture(), transparent: true, depthWrite: false,
    });
    group.add(meshOf(mergeAll(grimeGeos), grimeMat, false, false));
  }

  // Painted signage planes (1 call each, fictional names)
  const signDefs: Array<{ tex: THREE.CanvasTexture; w: number; h: number; x: number; y: number; z: number; ry: number }> = [
    { tex: TX.makeSignTexture(['TRI-STATE', 'SHIPPING CO.'], '#23304a', texRng), w: 10, h: 3, x: -60, y: 9, z: -27.42, ry: 0 },
    { tex: TX.makeSignTexture(['PIER 9'], '#a02323', texRng), w: 9, h: 3.4, x: 30, y: 10.5, z: -85.42, ry: Math.PI },
    { tex: TX.makeSignTexture(['DUSKFALL', 'DOCKS'], '#1e4d33', texRng), w: 9, h: 3, x: 74.92, y: 7, z: -20, ry: -Math.PI / 2 },
  ];
  for (const s of signDefs) {
    const g = new THREE.PlaneGeometry(s.w, s.h);
    g.rotateY(s.ry);
    g.translate(s.x, s.y, s.z);
    group.add(meshOf(g, new THREE.MeshStandardMaterial({ map: s.tex, roughness: 0.85, metalness: 0 }), false, false));
  }

  // Lit window strips on warehouses (merged, 1 call)
  const winGeos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) pushPlane(winGeos, 2.4, 1.6, -76 + i * 6.4, 8.5, -27.45, 0);
  for (let i = 0; i < 6; i++) pushPlane(winGeos, 2.4, 1.6, 8 + i * 8.8, 9.5, -85.45, Math.PI);
  const winTex = TX.makeWindowsTexture(texRng, 4, 2);
  const winMat = new THREE.MeshBasicMaterial({ map: winTex });
  winMat.color.setScalar(1.7); // HDR push: lit panes pass the bloom threshold, dark glass stays dark
  group.add(meshOf(mergeAll(winGeos), winMat, false, false));

  // Warehouse doors (into steel bucket)
  pushBox(steelGeos, 6, 7, 0.3, -60, 3.5, -27.35);
  pushBox(steelGeos, 7, 8, 0.3, 30, 4, -84.85);
  pushBox(steelGeos, 0.3, 6, 5, 74.85, 3, -20);

  // Door surrounds: concrete lintels + step slabs (trim bucket, 1 call)
  {
    const trimGeos: THREE.BufferGeometry[] = [];
    pushBox(trimGeos, 7.4, 0.7, 0.55, -60, 7.35, -27.3);
    pushBox(trimGeos, 7.4, 0.18, 1.8, -60, 0.09, -26.5);
    pushBox(trimGeos, 8.4, 0.7, 0.55, 30, 8.35, -84.8);
    pushBox(trimGeos, 8.4, 0.18, 1.8, 30, 0.09, -85.7);
    pushBox(trimGeos, 0.55, 0.7, 6.4, 74.8, 6.35, -20);
    pushBox(trimGeos, 1.8, 0.18, 6.4, 75.6, 0.09, -20);
    group.add(meshOf(mergeAll(trimGeos),
      new THREE.MeshStandardMaterial({ color: 0x9a958a, roughness: 0.92, metalness: 0 }), false, true));
  }

  // ================= container yard (instanced) =================
  const contColors = [0xa83c1e, 0xc96a1e, 0x2e7d4f, 0x2b5f9e];
  const contGeo = new THREE.BoxGeometry(6.2, 2.6, 2.5);
  scaleUV(contGeo, 2, 1);
  contGeo.translate(0, 1.3, 0);
  const contXs = [8, 15, 22, 29, 36, 43, 50, 57];
  const contZs = [2, 8.5, 15, 21.5, 28];
  const contMats: THREE.Matrix4[] = [];
  const contHex: number[] = [];
  const contAABBs: AABB[] = [];
  for (const cx of contXs) {
    for (const cz of contZs) {
      if (propRng() > 0.82) continue;
      const stacked = propRng() < 0.38;
      const n = stacked ? 2 : 1;
      for (let s = 0; s < n; s++) {
        _e.set(0, 0, 0); _q.setFromEuler(_e); _p.set(cx, s * 2.6, cz); _s.set(1, 1, 1);
        _m.compose(_p, _q, _s);
        contMats.push(_m.clone());
        contHex.push(pick(propRng, contColors));
      }
      const bb = aabb(cx - 3.1, 0, cz - 1.25, cx + 3.1, n * 2.6, cz + 1.25);
      contAABBs.push(bb);
      colliders.push(bb);
    }
  }
  // Wave 5: far-shore container rows (visual only, no colliders — the band
  // sits between the water edge and the traffic road at z 224 / 230).
  {
    const farRng = saltStream(WORLD_SEED, SALTS.props + 51);
    for (let fx = -250; fx <= 250; fx += 14) {
      if (farRng() < 0.3) continue;
      for (const fz of [224, 230.5]) {
        if (farRng() < 0.5) continue;
        const n = farRng() < 0.3 ? 2 : 1;
        for (let s = 0; s < n; s++) {
          _e.set(0, 0, 0); _q.setFromEuler(_e);
          _p.set(fx + range(farRng, -1.5, 1.5), s * 2.6, fz); _s.set(1, 1, 1);
          _m.compose(_p, _q, _s);
          contMats.push(_m.clone());
          contHex.push(pick(farRng, contColors));
        }
      }
    }
  }
  const contMaps = TX.makeCorrugatedMaps(texRng);
  const contIM = new THREE.InstancedMesh(contGeo,
    new THREE.MeshStandardMaterial({
      map: contMaps.map, normalMap: contMaps.normalMap, roughnessMap: contMaps.roughnessMap,
      roughness: 1, metalness: 0.35,
    }), contMats.length);
  for (let i = 0; i < contMats.length; i++) {
    contIM.setMatrixAt(i, contMats[i]);
    _c.setHex(contHex[i]);
    contIM.setColorAt(i, _c);
  }
  contIM.instanceMatrix.needsUpdate = true;
  if (contIM.instanceColor) contIM.instanceColor.needsUpdate = true;
  contIM.castShadow = true;
  contIM.receiveShadow = true;
  contIM.frustumCulled = false;
  group.add(contIM);

  // ================= cranes =================
  for (const [cx, cz] of [[-40, 48], [60, 48], [120, 248]] as Array<[number, number]>) {
    for (const lx of [-2.5, 2.5]) for (const lz of [-2.5, 2.5])
      pushBox(steelGeos, 0.9, 11, 0.9, cx + lx, 5.5, cz + lz);
    pushBox(steelGeos, 5.9, 0.5, 0.5, cx, 5, cz - 2.5);
    pushBox(steelGeos, 5.9, 0.5, 0.5, cx, 5, cz + 2.5);
    pushBox(steelGeos, 0.5, 0.5, 5.9, cx - 2.5, 5, cz);
    pushBox(steelGeos, 0.5, 0.5, 5.9, cx + 2.5, 5, cz);
    pushBox(steelGeos, 6.5, 1.2, 6.5, cx, 11, cz);
    pushBox(steelGeos, 2, 2, 2, cx, 12.5, cz);
    pushBox(steelGeos, 1.2, 1.2, 16, cx, 13, cz + 6);   // jib south
    pushBox(steelGeos, 1.2, 1.2, 6, cx, 13, cz - 4);     // counter-jib
    pushBox(steelGeos, 0.15, 8, 0.15, cx, 8.5, cz + 12); // cable
    pushBox(steelGeos, 0.8, 0.8, 0.8, cx, 4.2, cz + 12); // hook block
    if (cz < 100) colliders.push(aabb(cx - 3.2, 0, cz - 3.2, cx + 3.2, 13.5, cz + 3.2));
  }

  // ================= fences =================
  const fenceGeos: THREE.BufferGeometry[] = [];
  // container yard perimeter, gate gap on north side x[24,32]
  fenceRun(fenceGeos, steelGeos, colliders, -4, -4, 24, -4, 2.6);
  fenceRun(fenceGeos, steelGeos, colliders, 32, -4, 64, -4, 2.6);
  fenceRun(fenceGeos, steelGeos, colliders, 64, -4, 64, 34, 2.6);
  fenceRun(fenceGeos, steelGeos, colliders, 64, 34, -4, 34, 2.6);
  fenceRun(fenceGeos, steelGeos, colliders, -4, 34, -4, -4, 2.6);
  // partial pier edge railing
  fenceRun(fenceGeos, steelGeos, colliders, -120, 58.5, -30, 58.5, 1.4);
  fenceRun(fenceGeos, steelGeos, colliders, 30, 58.5, 120, 58.5, 1.4);
  // Wave 5: fence line along the far-shore road (dummy collider sink — the
  // far shore is unreachable, it must not enter the gameplay collider list)
  {
    const sink: AABB[] = [];
    fenceRun(fenceGeos, steelGeos, sink, -262, 232.5, 262, 232.5, 2.2);
  }
  const chainTex = TX.makeChainlinkTexture();
  const fenceMat = new THREE.MeshStandardMaterial({
    map: chainTex, alphaTest: 0.4, side: THREE.DoubleSide, color: 0xbfc4c9,
    roughness: 0.45, metalness: 0.7,
  });
  group.add(meshOf(mergeAll(fenceGeos), fenceMat, false, false));

  // ================= streetlights =================
  type LampArm = 'px' | 'nz';
  const lampPts: Array<[number, number, LampArm]> = [];
  for (let x = -135; x <= 135; x += 30) lampPts.push([x, -83.25, 'nz']);
  for (let z = -150; z <= 48; z += 33) lampPts.push([-94.25, z, 'px']);
  for (const x of [-60, 0, 60]) lampPts.push([x, 54, 'nz']); // pier lamps
  const bulbMats: THREE.Matrix4[] = [];
  const lampPositions: THREE.Vector3[] = [];
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.13, 7, 8);
  for (const [x, z, arm] of lampPts) {
    const g = poleGeo.clone();
    g.translate(x, 3.5, z);
    steelGeos.push(g);
    // arm toward the road
    _e.set(0, 0, 0); _q.setFromEuler(_e); _s.set(1, 1, 1);
    if (arm === 'px') {
      pushBox(steelGeos, 1.4, 0.12, 0.12, x + 0.7, 6.9, z);
      _p.set(x + 1.3, 6.8, z);
    } else {
      pushBox(steelGeos, 0.12, 0.12, 1.4, x, 6.9, z - 0.7);
      _p.set(x, 6.8, z - 1.3);
    }
    _m.compose(_p, _q, _s);
    bulbMats.push(_m.clone());
    lampPositions.push(new THREE.Vector3(_p.x, _p.y, _p.z));
  }
  poleGeo.dispose();
  group.add(meshOf(mergeAll(steelGeos), steelMat, true, true));

  const bulbGeo = new THREE.SphereGeometry(0.16, 8, 6);
  const bulbIM = new THREE.InstancedMesh(bulbGeo,
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.35, 0.55) }), bulbMats.length);
  for (let i = 0; i < bulbMats.length; i++) bulbIM.setMatrixAt(i, bulbMats[i]);
  bulbIM.instanceMatrix.needsUpdate = true;
  bulbIM.frustumCulled = false;
  group.add(bulbIM);

  // ================= Wave 5: lamp pools + streaks + neon halos (1 draw) ===
  // One additive glow-textured merged geometry: a warm pool under every lamp
  // bulb, desktop-only wet streaks running from the pier lamps toward -z,
  // and halos behind the far-shore neon signs. Tint carries the color.
  {
    const poolGeos: THREE.BufferGeometry[] = [];
    for (const lp of lampPositions) {
      const g = new THREE.CircleGeometry(3.6, 18);
      g.rotateX(-Math.PI / 2);
      g.translate(lp.x, 0.06, lp.z);
      tintGeo(g, 0xb35c14);
      poolGeos.push(g);
    }
    if (tier.waterReflection) {
      for (const lp of lampPositions) {
        if (lp.z < 50) continue; // pier lamps only (bulb z ~52.7)
        const g = new THREE.PlaneGeometry(1.5, 6.5);
        g.rotateX(-Math.PI / 2);
        g.translate(lp.x, 0.065, lp.z - 3.4);
        tintGeo(g, 0x7a3c0c);
        poolGeos.push(g);
      }
    }
    // neon halos on the far-shore warehouse faces (signs themselves below)
    const haloDefs: Array<[number, number, number, number]> = [
      [-30, 7, 243.95, 0x0e5a66], [70, 6, 243.95, 0x66113f],
    ];
    for (const [hx, hy, hz, hex] of haloDefs) {
      const g = new THREE.PlaneGeometry(9, 3);
      g.rotateY(Math.PI);
      g.translate(hx, hy, hz);
      tintGeo(g, hex);
      poolGeos.push(g);
    }
    const poolMat = new THREE.MeshBasicMaterial({
      map: TX.makeGlowTexture(), vertexColors: true, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      opacity: 0.85,
    });
    group.add(meshOf(mergeAll(poolGeos), poolMat, false, false));
  }

  // Neon sign faces (1 merged draw; white lettering tinted per sign)
  {
    const neonGeos: THREE.BufferGeometry[] = [];
    const neonDefs: Array<[number, number, number]> = [[-30, 7, 0x2fd8ee], [70, 6, 0xff3fae]];
    for (const [nx, ny, hex] of neonDefs) {
      const g = new THREE.PlaneGeometry(6.4, 1.6);
      g.rotateY(Math.PI);
      g.translate(nx, ny, 243.8);
      tintGeo(g, hex);
      neonGeos.push(g);
    }
    const neonMat = new THREE.MeshBasicMaterial({
      map: TX.makeNeonSignTexture(['DOCK BAR']), vertexColors: true,
      transparent: true, depthWrite: false, toneMapped: false,
    });
    neonMat.color.setScalar(1.6);
    group.add(meshOf(mergeAll(neonGeos), neonMat, false, false));
  }

  // Emissive-lit warehouse signage (Basic material reads as lit; 2 draws)
  {
    const litSigns: Array<{ lines: string[]; accent: string; w: number; h: number; x: number; y: number; z: number; ry: number }> = [
      { lines: ['DUSKFALL', 'FREIGHT'], accent: '#7a1f1f', w: 12, h: 3.2, x: 30, y: 10.5, z: -55.08, ry: 0 },
      { lines: ['PIER 9'], accent: '#a02323', w: 8, h: 3, x: -80.08, y: 8, z: -40, ry: -Math.PI / 2 },
    ];
    for (const s of litSigns) {
      const g = new THREE.PlaneGeometry(s.w, s.h);
      g.rotateY(s.ry);
      g.translate(s.x, s.y, s.z);
      const m = new THREE.MeshBasicMaterial({ map: TX.makeSignTexture(s.lines, s.accent, texRng) });
      m.color.setScalar(1.25);
      group.add(meshOf(g, m, false, false));
    }
  }

  // ================= cars (Wave 5: proper low-poly builder) =================
  // Local space: front = +X, up = +Y, length 4.3 / width 1.85. Parts are
  // bucketed by material so every static car merges into 4 draws total:
  // paint (vertex-tinted Standard), glass, dark (tires/bumpers/hubcaps,
  // vertex-tinted Standard), light (Basic, vertex-tinted: head/tail lamps,
  // police light bar).
  interface CarBuckets { paint: THREE.BufferGeometry[]; glass: THREE.BufferGeometry[]; dark: THREE.BufferGeometry[]; light: THREE.BufferGeometry[] }
  function newCarBuckets(): CarBuckets { return { paint: [], glass: [], dark: [], light: [] }; }
  function carBox(b: THREE.BufferGeometry[], w: number, h: number, d: number,
    x: number, y: number, z: number, hex: number): void {
    const g = new THREE.BoxGeometry(w, h, d);
    tintGeo(g, hex);
    g.translate(x, y, z);
    b.push(g);
  }
  function buildCarLocal(paintHex: number, opts?: { charred?: boolean; police?: boolean }): CarBuckets {
    const bk = newCarBuckets();
    const charred = !!opts?.charred;
    const paint = charred ? 0x17171a : paintHex;
    _c.setHex(paint);
    const paintDark = charred ? 0x101013 : _c.clone().multiplyScalar(0.72).getHex();
    // dark lower band (wheel-arch shadow line) + bumpers
    carBox(bk.dark, 4.34, 0.24, 1.87, 0, 0.34, 0, 0x0c0c0e);
    carBox(bk.dark, 0.28, 0.3, 1.8, 2.18, 0.52, 0, 0x141416);
    carBox(bk.dark, 0.28, 0.3, 1.8, -2.18, 0.52, 0, 0x141416);
    // main body + slightly narrower hood/trunk deck (taper suggestion)
    carBox(bk.paint, 4.3, 0.52, 1.85, 0, 0.68, 0, paint);
    carBox(bk.paint, 3.9, 0.2, 1.72, 0.05, 0.99, 0, paintDark);
    if (!charred) {
      // glass band + painted roof on top of it
      carBox(bk.glass, 2.05, 0.52, 1.66, -0.28, 1.3, 0, 0x1a2636);
      carBox(bk.paint, 1.85, 0.1, 1.58, -0.28, 1.6, 0, paint);
    } else {
      // burned-out cabin shell: collapsed dark frame, no glass at all
      carBox(bk.dark, 1.9, 0.34, 1.55, -0.28, 1.22, 0, 0x0a0a0c);
    }
    // wheels (axle along Z) + hubcap discs
    for (const wx of [-1.42, 1.42]) for (const wz of [-0.94, 0.94]) {
      const wg = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 10);
      tintGeo(wg, 0x131315);
      wg.rotateX(Math.PI / 2);
      wg.translate(wx, 0.34, wz);
      bk.dark.push(wg);
      const hg = new THREE.CylinderGeometry(0.15, 0.15, 0.28, 8);
      tintGeo(hg, charred ? 0x1c1c1f : 0x8a8f96);
      hg.rotateX(Math.PI / 2);
      hg.translate(wx, 0.34, wz);
      bk.dark.push(hg);
    }
    if (!charred) {
      // headlights (pale) + taillights (red) — emissive read via the Basic bucket
      for (const lz of [-0.58, 0.58]) {
        carBox(bk.light, 0.07, 0.17, 0.36, 2.17, 0.66, lz, 0xfff0c0);
        carBox(bk.light, 0.07, 0.14, 0.36, -2.17, 0.7, lz, 0xd81f10);
      }
    }
    if (opts?.police) {
      // two-tone: white door panels proud of the black body's sides
      for (const dz of [-0.945, 0.945]) carBox(bk.paint, 1.7, 0.48, 0.04, -0.2, 0.7, dz, 0xe8e8ea);
      // roof light bar: red one side, blue the other
      carBox(bk.light, 0.46, 0.15, 0.52, -0.28, 1.74, -0.3, 0xff2214);
      carBox(bk.light, 0.46, 0.15, 0.52, -0.28, 1.74, 0.3, 0x2255ff);
      carBox(bk.dark, 0.5, 0.06, 1.15, -0.28, 1.66, 0, 0x0c0c0e);
    }
    return bk;
  }
  // Append a local-space car's buckets into world-space buckets at (x, z, ry).
  function placeCar(dst: CarBuckets, src: CarBuckets, x: number, z: number, ry: number): void {
    const keys = ['paint', 'glass', 'dark', 'light'] as const;
    for (const k of keys) {
      for (const g of src[k]) {
        const c = g.clone();
        if (ry) c.rotateY(ry);
        c.translate(x, 0, z);
        dst[k].push(c);
        g.dispose();
      }
    }
  }
  function carCollider(x: number, z: number, ry: number): void {
    const hx = (4.3 * Math.abs(Math.cos(ry)) + 1.85 * Math.abs(Math.sin(ry))) / 2;
    const hz = (4.3 * Math.abs(Math.sin(ry)) + 1.85 * Math.abs(Math.cos(ry))) / 2;
    colliders.push(aabb(x - hx, 0, z - hz, x + hx, 1.9, z + hz));
  }

  const carDefs: Array<{ x: number; z: number; ry: number; hex: number }> = [
    { x: -40, z: -78, ry: Math.PI / 2, hex: 0x3a5a7a },
    { x: -25, z: -78, ry: Math.PI / 2, hex: 0x5a5a5e },
    { x: 55, z: -78, ry: -Math.PI / 2, hex: 0x6e2a2a },
    { x: -90, z: -30, ry: 0, hex: 0x8a7a5a },
    { x: 100, z: -6, ry: Math.PI / 2, hex: 0x2f4f3a },
    { x: -10, z: 50, ry: 0, hex: 0x1c1c20 },
  ];
  const parked = newCarBuckets();
  for (const car of carDefs) {
    placeCar(parked, buildCarLocal(car.hex), car.x, car.z, car.ry);
    carCollider(car.x, car.z, car.ry);
  }
  // Police variant near warehouse 1: black body, white doors, roof light bar.
  placeCar(parked, buildCarLocal(0x14161a, { police: true }), -44, -16, 0.6);
  carCollider(-44, -16, 0.6);
  // Burned wreck by the pier — the fire (below) burns at its nose.
  placeCar(parked, buildCarLocal(0x17171a, { charred: true }), 24, 52, 0.7);
  carCollider(24, 52, 0.7);

  const carPaintMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.3 });
  const carGlassMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.15, metalness: 0.55 });
  const carDarkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.05 });
  const carLightMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  carLightMat.color.setScalar(1.5); // HDR push so lamps/bar read + bloom on desktop
  group.add(meshOf(mergeAll(parked.paint), carPaintMat, true, true));
  group.add(meshOf(mergeAll(parked.glass), carGlassMat, true, true));
  group.add(meshOf(mergeAll(parked.dark), carDarkMat, true, true));
  group.add(meshOf(mergeAll(parked.light), carLightMat, false, false));

  // ================= Wave 5: ambient far-shore traffic (8 draws) ==========
  // 4 moving cars on the far-shore road. Each car = 1 merged Standard mesh
  // (paint+glass+dark buckets fused, vertex-tinted) + 1 additive Basic mesh
  // (head/tail lamps + a vertex-falloff glow quad at the nose). No colliders.
  interface TrafficCar { body: THREE.Mesh; lights: THREE.Mesh; x: number; speed: number; dir: number; z: number }
  const trafficCars: TrafficCar[] = [];
  {
    const tPaintMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.3 });
    const tLightMat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, toneMapped: false,
    });
    const tPalette = [0x6a7a8a, 0x7a3a3a, 0x4a5a6a, 0x8a7a4a];
    const tDefs: Array<{ x: number; z: number; dir: number; speed: number }> = [
      { x: -180, z: 235, dir: 1, speed: 15.5 },
      { x: 60, z: 235, dir: 1, speed: 17.5 },
      { x: 140, z: 241, dir: -1, speed: 14.5 },
      { x: -80, z: 241, dir: -1, speed: 16.5 },
    ];
    tDefs.forEach((def, i) => {
      const bk = buildCarLocal(tPalette[i]);
      const solid = mergeAll([...bk.paint, ...bk.glass, ...bk.dark]);
      // glow quad: subdivided plane facing +X, vertex-color radial falloff
      // (additive blending makes black = invisible, so the falloff IS alpha)
      const glow = new THREE.PlaneGeometry(3.0, 1.7, 6, 4);
      glow.rotateY(Math.PI / 2);
      glow.translate(3.2, 0.75, 0);
      {
        const p = glow.attributes.position as THREE.BufferAttribute;
        const carr = new Float32Array(p.count * 3);
        for (let v = 0; v < p.count; v++) {
          const dz = p.getZ(v) / 1.5, dy = (p.getY(v) - 0.75) / 0.85;
          const b = Math.pow(Math.max(0, 1 - (dz * dz + dy * dy)), 2) * 0.85;
          carr[v * 3] = b; carr[v * 3 + 1] = b * 0.72; carr[v * 3 + 2] = b * 0.38;
        }
        glow.setAttribute('color', new THREE.BufferAttribute(carr, 3));
      }
      const lightGeo = mergeAll([...bk.light, glow]);
      const body = new THREE.Mesh(solid, tPaintMat);
      const lights = new THREE.Mesh(lightGeo, tLightMat);
      body.frustumCulled = false;
      lights.frustumCulled = false;
      const ry = def.dir > 0 ? 0 : Math.PI;
      body.rotation.y = ry;
      lights.rotation.y = ry;
      body.position.set(def.x, 0, def.z);
      lights.position.set(def.x, 0, def.z);
      group.add(body);
      group.add(lights);
      trafficCars.push({ body, lights, x: def.x, speed: def.speed, dir: def.dir, z: def.z });
    });
  }
  function updateTraffic(dt: number): void {
    for (const c of trafficCars) {
      c.x += c.dir * c.speed * dt;
      if (c.x > 275) c.x = -275;
      else if (c.x < -275) c.x = 275;
      c.body.position.x = c.x;
      c.lights.position.x = c.x;
    }
  }

  // ================= Wave 5: wreck fire + smoke (2 draws + light) ========
  const FIRE_POS = { x: 26.6, y: 0.8, z: 50.2 };
  {
    // charred ground scorch under the wreck / fire
    const g = new THREE.CircleGeometry(3.6, 20);
    g.rotateX(-Math.PI / 2);
    g.translate(25.4, 0.07, 51.2);
    group.add(meshOf(g,
      new THREE.MeshBasicMaterial({ map: TX.makeAODiscTexture(), transparent: true, depthWrite: false }),
      false, false));
  }
  function makePointPool(n: number, additive: boolean): {
    points: THREE.Points; pos: Float32Array; col: Float32Array;
    size: Float32Array; alpha: Float32Array;
  } {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const alpha = new Float32Array(n);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        varying vec3 vC;
        varying float vA;
        void main() {
          vC = aColor; vA = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * (260.0 / max(1.0, -mv.z));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vC;
        varying float vA;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.06, d) * vA;
          if (a < 0.004) discard;
          gl_FragColor = vec4(vC, a);
        }`,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    return { points, pos, col, size, alpha };
  }
  const flameN = tier.shadows ? 40 : 22;
  const smokeN = tier.shadows ? 24 : 14;
  const flame = makePointPool(flameN, true);
  const smoke = makePointPool(smokeN, false);
  group.add(flame.points);
  group.add(smoke.points);
  const flameAge = new Float32Array(flameN);
  const flameLife = new Float32Array(flameN);
  const flameVel = new Float32Array(flameN * 3);
  const smokeAge = new Float32Array(smokeN);
  const smokeLife = new Float32Array(smokeN);
  const smokeVel = new Float32Array(smokeN * 3);
  function respawnFlame(i: number, randomAge: boolean): void {
    flameLife[i] = 0.5 + Math.random() * 0.45;
    flameAge[i] = randomAge ? Math.random() * flameLife[i] : 0;
    flame.pos[i * 3] = FIRE_POS.x + (Math.random() - 0.5) * 0.5;
    flame.pos[i * 3 + 1] = FIRE_POS.y;
    flame.pos[i * 3 + 2] = FIRE_POS.z + (Math.random() - 0.5) * 0.5;
    flameVel[i * 3] = (Math.random() - 0.5) * 0.3;
    flameVel[i * 3 + 1] = 1.3 + Math.random() * 1.1;
    flameVel[i * 3 + 2] = (Math.random() - 0.5) * 0.3;
  }
  function respawnSmoke(i: number, randomAge: boolean): void {
    smokeLife[i] = 2.6 + Math.random() * 1.6;
    smokeAge[i] = randomAge ? Math.random() * smokeLife[i] : 0;
    smoke.pos[i * 3] = FIRE_POS.x + (Math.random() - 0.5) * 0.6;
    smoke.pos[i * 3 + 1] = FIRE_POS.y + 1.1;
    smoke.pos[i * 3 + 2] = FIRE_POS.z + (Math.random() - 0.5) * 0.6;
    smokeVel[i * 3] = 0.35 + Math.random() * 0.3; // drift with the harbor breeze
    smokeVel[i * 3 + 1] = 0.75 + Math.random() * 0.4;
    smokeVel[i * 3 + 2] = (Math.random() - 0.5) * 0.2;
  }
  for (let i = 0; i < flameN; i++) respawnFlame(i, true);
  for (let i = 0; i < smokeN; i++) respawnSmoke(i, true);
  let fireLight: THREE.PointLight | null = null;
  if (tier.shadows) {
    fireLight = new THREE.PointLight(0xff7733, 22, 16, 2);
    fireLight.position.set(FIRE_POS.x, 1.4, FIRE_POS.z);
    group.add(fireLight);
  }
  let fireT = 0;
  function updateFire(dt: number): void {
    fireT += dt;
    for (let i = 0; i < flameN; i++) {
      flameAge[i] += dt;
      if (flameAge[i] >= flameLife[i]) respawnFlame(i, false);
      const t = flameAge[i] / flameLife[i];
      flame.pos[i * 3] += flameVel[i * 3] * dt + Math.sin(fireT * 9 + i * 1.7) * 0.12 * dt;
      flame.pos[i * 3 + 1] += flameVel[i * 3 + 1] * dt;
      flame.pos[i * 3 + 2] += flameVel[i * 3 + 2] * dt;
      flame.col[i * 3] = 1.0 - t * 0.15;
      flame.col[i * 3 + 1] = 0.55 * (1 - t) + 0.1;
      flame.col[i * 3 + 2] = 0.16 * (1 - t);
      flame.size[i] = 1.05 - t * 0.87;
      flame.alpha[i] = (1 - t) * 0.9;
    }
    for (let i = 0; i < smokeN; i++) {
      smokeAge[i] += dt;
      if (smokeAge[i] >= smokeLife[i]) respawnSmoke(i, false);
      const t = smokeAge[i] / smokeLife[i];
      smoke.pos[i * 3] += smokeVel[i * 3] * dt;
      smoke.pos[i * 3 + 1] += smokeVel[i * 3 + 1] * dt;
      smoke.pos[i * 3 + 2] += smokeVel[i * 3 + 2] * dt;
      const g = 0.3 - t * 0.13;
      smoke.col[i * 3] = g; smoke.col[i * 3 + 1] = g; smoke.col[i * 3 + 2] = g + 0.02;
      smoke.size[i] = 1.1 + t * 2.6;
      smoke.alpha[i] = 0.34 * (t < 0.18 ? t / 0.18 : 1 - (t - 0.18) / 0.82);
    }
    const fp = flame.points.geometry;
    (fp.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (fp.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
    (fp.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (fp.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    const sp = smoke.points.geometry;
    (sp.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (sp.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
    (sp.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (sp.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    if (fireLight) {
      const f = 23 + Math.sin(fireT * 13) * 3.5 + Math.sin(fireT * 29 + 1.7) * 2.5
        + (Math.random() - 0.5) * 3;
      fireLight.intensity = Math.max(18, Math.min(30, f));
    }
  }

  // ================= NO TRESPASSING signs =================
  const trespassGeos: THREE.BufferGeometry[] = [];
  const trespassTex = TX.makeSignTexture(['NO', 'TRESPASSING'], '#b02020', texRng);
  const signPosts: Array<[number, number, number]> = [
    [28, -4.5, Math.PI], [-100, 57, Math.PI], [-30, -83, 0], [74, -8, -Math.PI / 2],
  ];
  for (const [x, z, ry] of signPosts) {
    const g = new THREE.PlaneGeometry(1.4, 0.9);
    g.rotateY(ry);
    g.translate(x, 1.35, z);
    trespassGeos.push(g);
  }
  group.add(meshOf(mergeAll(trespassGeos),
    new THREE.MeshStandardMaterial({ map: trespassTex, side: THREE.DoubleSide, roughness: 0.85, metalness: 0 }), false, false));

  // ================= scatter: barrels / tires / crates (instanced) =================
  function insideAny(x: number, z: number, pad: number): boolean {
    for (const b of contAABBs) {
      if (x > b.min.x - pad && x < b.max.x + pad && z > b.min.z - pad && z < b.max.z + pad) return true;
    }
    return false;
  }

  // barrels
  const barrelClusters: Array<[number, number]> = [
    [-45, -25], [-2, -60], [66, 20], [-70, 45],
  ];
  const barrelBase = 26;
  const barrelPts: Array<[number, number, number]> = [];
  {
    let placed = 0;
    let guard = 0;
    while (placed < barrelBase && guard++ < 400) {
      const cl = pick(propRng, barrelClusters);
      const x = cl[0] + range(propRng, -3, 3);
      const z = cl[1] + range(propRng, -3, 3);
      if (insideAny(x, z, 0.5)) continue;
      barrelPts.push([x, z, range(propRng, 0, Math.PI * 2)]);
      placed++;
    }
  }
  const barrelCount = Math.floor(barrelPts.length * density);
  const barrelGeo = new THREE.CylinderGeometry(0.35, 0.35, 0.9, 10);
  barrelGeo.translate(0, 0.45, 0);
  const barrelTex = TX.makeBarrelTexture(saltStream(WORLD_SEED, SALTS.props + 43));
  const barrelIM = new THREE.InstancedMesh(barrelGeo,
    new THREE.MeshStandardMaterial({ map: barrelTex, roughness: 0.5, metalness: 0.45 }), Math.max(1, barrelCount));
  const barrelHex = [0x7a4a22, 0x5c5c60, 0x4a5d3a, 0x8a2a1a];
  for (let i = 0; i < barrelCount; i++) {
    const b = barrelPts[i];
    setInstance(barrelIM, i, b[0], 0, b[1], b[2], pick(propRng, barrelHex));
  }
  barrelIM.instanceMatrix.needsUpdate = true;
  if (barrelIM.instanceColor) barrelIM.instanceColor.needsUpdate = true;
  barrelIM.castShadow = true;
  barrelIM.frustumCulled = false;
  group.add(barrelIM);

  // tires (stacked 2-3)
  const tireClusters: Array<[number, number]> = [[-72, -22], [62, -60]];
  const tirePts: Array<[number, number, number]> = []; // x, z, stackHeight
  {
    let placed = 0;
    let guard = 0;
    while (placed < 16 && guard++ < 300) {
      const cl = pick(propRng, tireClusters);
      const x = cl[0] + range(propRng, -2.5, 2.5);
      const z = cl[1] + range(propRng, -2.5, 2.5);
      if (insideAny(x, z, 0.5)) continue;
      tirePts.push([x, z, rangeInt(propRng, 2, 3)]);
      placed++;
    }
  }
  const tireStacks = Math.floor(tirePts.length * density);
  let tireTotal = 0;
  for (let i = 0; i < tireStacks; i++) tireTotal += tirePts[i][2];
  const tireGeo = new THREE.TorusGeometry(0.32, 0.14, 8, 14);
  tireGeo.rotateX(-Math.PI / 2);
  const tireIM = new THREE.InstancedMesh(tireGeo,
    new THREE.MeshStandardMaterial({ color: 0x1e1e22, roughness: 0.95, metalness: 0 }), Math.max(1, tireTotal));
  {
    let idx = 0;
    for (let i = 0; i < tireStacks; i++) {
      const t = tirePts[i];
      for (let s = 0; s < t[2]; s++) setInstance(tireIM, idx++, t[0], 0.15 + s * 0.28, t[1], 0);
    }
  }
  tireIM.instanceMatrix.needsUpdate = true;
  tireIM.castShadow = true;
  tireIM.frustumCulled = false;
  group.add(tireIM);

  // crates
  const crateLots: Array<[number, number, number, number]> = [
    [-115, -85, -50, -15], [68, 105, -6, 2], [-110, -60, 42, 56],
  ];
  const cratePts: Array<[number, number, number]> = [];
  {
    let placed = 0;
    let guard = 0;
    while (placed < 22 && guard++ < 500) {
      const lot = pick(propRng, crateLots);
      const x = range(propRng, lot[0], lot[1]);
      const z = range(propRng, lot[2], lot[3]);
      if (insideAny(x, z, 0.7)) continue;
      let ok = true;
      for (const c of cratePts) {
        if (Math.hypot(c[0] - x, c[1] - z) < 1.5) { ok = false; break; }
      }
      if (!ok) continue;
      cratePts.push([x, z, range(propRng, 0, Math.PI)]);
      placed++;
    }
  }
  const crateCount = Math.floor(cratePts.length * density);
  const crateGeo = new THREE.BoxGeometry(1, 1, 1);
  crateGeo.translate(0, 0.5, 0);
  const woodTex = TX.makeWoodTexture(texRng);
  const crateIM = new THREE.InstancedMesh(crateGeo,
    new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.9, metalness: 0 }), Math.max(1, crateCount));
  for (let i = 0; i < crateCount; i++) {
    const c = cratePts[i];
    setInstance(crateIM, i, c[0], 0, c[1], c[2]);
  }
  crateIM.instanceMatrix.needsUpdate = true;
  crateIM.castShadow = true;
  crateIM.frustumCulled = false;
  group.add(crateIM);

  // ================= pallets (instanced, 1 call) =================
  {
    const slatGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) pushBox(slatGeos, 1.2, 0.035, 0.15, 0, 0.16, -0.5 + i * 0.25);
    for (const sx of [-0.5, 0, 0.5]) pushBox(slatGeos, 0.15, 0.12, 1.15, sx, 0.08, 0);
    const palletGeo = mergeAll(slatGeos);
    const palRng = saltStream(WORLD_SEED, SALTS.props + 29);
    const spots: Array<[number, number, number]> = [];
    let guard = 0;
    while (spots.length < 18 && guard++ < 300) {
      const x = range(palRng, -120, 120), z = range(palRng, -60, 55);
      if (insideAny(x, z, 1)) continue;
      spots.push([x, z, range(palRng, 0, Math.PI)]);
    }
    const n = Math.max(1, Math.floor(spots.length * density));
    const im = new THREE.InstancedMesh(palletGeo,
      new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.9, metalness: 0 }), n);
    for (let i = 0; i < n; i++) setInstance(im, i, spots[i][0], 0, spots[i][1], spots[i][2]);
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = true;
    im.frustumCulled = false;
    group.add(im);
  }

  // ================= coiled ropes on the pier (merged, 1 call) =================
  {
    const ropeGeos: THREE.BufferGeometry[] = [];
    const ropeRng = saltStream(WORLD_SEED, SALTS.props + 31);
    for (let k = 0; k < 5; k++) {
      const x = range(ropeRng, -100, 100), z = range(ropeRng, 44, 56);
      const coils = rangeInt(ropeRng, 3, 5);
      for (let i = 0; i < coils; i++) {
        const t = new THREE.TorusGeometry(0.42 - i * 0.05, 0.09, 6, 14);
        t.rotateX(-Math.PI / 2);
        t.translate(x, 0.1 + i * 0.16, z);
        ropeGeos.push(t);
      }
    }
    group.add(meshOf(mergeAll(ropeGeos),
      new THREE.MeshStandardMaterial({ color: 0x9a7a4e, roughness: 1, metalness: 0 }), true, true));
  }

  // ================= weeds at concrete seams (merged alpha, 1 call) =================
  {
    const weedGeos: THREE.BufferGeometry[] = [];
    const weedRng = saltStream(WORLD_SEED, SALTS.props + 37);
    const weedTex = TX.makeWeedTexture(weedRng);
    const tufts = Math.floor(46 * density);
    let placed = 0;
    let wguard = 0;
    while (placed < tufts && wguard++ < 600) {
      const pick = weedRng();
      let x: number, z: number;
      if (pick < 0.4) { x = range(weedRng, -118, 118); z = range(weedRng, 40, 58); }
      else if (pick < 0.7) { x = range(weedRng, -80, -40); z = range(weedRng, -54, -26); }
      else if (pick < 0.85) { x = range(weedRng, -4, 64); z = range(weedRng, -5, -3); }
      else { x = range(weedRng, -4, 64); z = range(weedRng, 33, 35); }
      if (insideAny(x, z, 0.4)) continue;
      const s = range(weedRng, 0.5, 1.1);
      for (const ry of [weedRng() * Math.PI, weedRng() * Math.PI + Math.PI / 2]) {
        const g = new THREE.PlaneGeometry(0.9 * s, 0.9 * s);
        g.rotateY(ry);
        g.translate(x, 0.45 * s, z);
        weedGeos.push(g);
      }
      placed++;
    }
    if (weedGeos.length) {
      group.add(meshOf(mergeAll(weedGeos),
        new THREE.MeshStandardMaterial({ map: weedTex, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 1, metalness: 0 }),
        false, false));
    }
  }

  // ================= gulls (instanced, 1 call, animated) =================
  const gullN = tier.shadows ? 6 : 4;
  const gullIM = (() => {
    const gv = new Float32Array([
      -0.9, 0, 0, 0, 0.14, 0.2, 0, 0.14, -0.2,
      0.9, 0, 0, 0, 0.14, -0.2, 0, 0.14, 0.2,
    ]);
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.BufferAttribute(gv, 3));
    gg.computeVertexNormals();
    const im = new THREE.InstancedMesh(gg,
      new THREE.MeshBasicMaterial({ color: 0xd8d4ce, side: THREE.DoubleSide }), gullN);
    im.frustumCulled = false;
    return im;
  })();
  const gullPrm: Array<{ r: number; h: number; sp: number; ph: number }> = [];
  {
    const gRng = saltStream(WORLD_SEED, SALTS.props + 41);
    for (let i = 0; i < gullN; i++) {
      gullPrm.push({
        r: range(gRng, 25, 70), h: range(gRng, 18, 34),
        sp: range(gRng, 0.08, 0.2), ph: gRng() * 6.28,
      });
    }
  }
  group.add(gullIM);
  let gullT = 0;
  function updateGulls(dt: number): void {
    gullT += dt;
    for (let i = 0; i < gullN; i++) {
      const p = gullPrm[i];
      const a = gullT * p.sp + p.ph;
      _e.set(0, -a, Math.sin(gullT * 5 + p.ph) * 0.3);
      _q.setFromEuler(_e);
      _p.set(Math.cos(a) * p.r, p.h + Math.sin(gullT * 0.7 + p.ph) * 1.5, 110 + Math.sin(a) * p.r * 0.7);
      _s.set(1.7, 1.7, 1.7);
      _m.compose(_p, _q, _s);
      gullIM.setMatrixAt(i, _m);
    }
    gullIM.instanceMatrix.needsUpdate = true;
  }

  // ================= skyline across the water (merged, 1 call) =================
  const skyGeos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 15; i++) {
    const w = range(propRng, 20, 40);
    const h = range(propRng, 40, 120);
    const x = -300 + i * 42 + range(propRng, -12, 12);
    const z = range(propRng, 260, 420);
    const g = new THREE.BoxGeometry(w, h, 20);
    scaleUV(g, w / 22, h / 22);
    g.translate(x, h / 2 - 2, z);
    skyGeos.push(g);
  }
  // Wave 5: mid-ground far-shore warehouses — lower blocks in front of the
  // skyline proper, merged into the same bucket/draw. Front faces at z=244
  // carry the neon signs placed earlier.
  {
    const farWh: Array<[number, number, number]> = [
      [-210, 38, 12], [-150, 42, 15], [-90, 36, 11], [-30, 44, 14],
      [40, 34, 10], [70, 40, 13], [150, 46, 16], [215, 38, 12],
    ];
    for (const [fx, fw, fh] of farWh) {
      const g = new THREE.BoxGeometry(fw, fh, 18);
      scaleUV(g, fw / 22, fh / 22);
      g.translate(fx, fh / 2 - 0.5, 253);
      skyGeos.push(g);
    }
  }
  const skylineTex = TX.makeWindowsTexture(texRng, 10, 16);
  const skylineMat = tier.skylineWindows
    ? new THREE.MeshBasicMaterial({ map: skylineTex, fog: false })
    : new THREE.MeshBasicMaterial({ color: 0x0c0d14, fog: false });
  if (tier.skylineWindows) skylineMat.color.setScalar(1.8); // lit windows >1 for bloom; facades stay near-black
  group.add(meshOf(mergeAll(skyGeos), skylineMat, false, false));

  // Fake AO discs (mobile only — desktop has real shadows): soft radial
  // gradients under the big static masses, one merged draw.
  if (!tier.shadows) {
    const aoGeos: THREE.BufferGeometry[] = [];
    const disc = (cx: number, cz: number, rx: number, rz: number, y: number): void => {
      const g = new THREE.CircleGeometry(1, 20);
      g.scale(rx, rz, 1);
      g.rotateX(-Math.PI / 2);
      g.translate(cx, y, cz);
      aoGeos.push(g);
    };
    for (const w of warehouses) disc(w.x, w.z, w.w / 2 + 2.5, w.d / 2 + 2.5, 0.045);
    for (const [cx, cz] of [[-40, 48], [60, 48]] as Array<[number, number]>) disc(cx, cz, 5.5, 5.5, 0.085);
    for (const b of contAABBs) {
      disc((b.min.x + b.max.x) / 2, (b.min.z + b.max.z) / 2,
        (b.max.x - b.min.x) / 2 + 1.2, (b.max.z - b.min.z) / 2 + 1.2, 0.045);
    }
    for (const car of carDefs) {
      const swap = Math.abs(Math.sin(car.ry)) > 0.5;
      disc(car.x, car.z, swap ? 2.1 : 3.1, swap ? 3.1 : 2.1, 0.045);
    }
    disc(-44, -16, 3.2, 3.2, 0.045); // police car
    disc(24, 52, 3.2, 3.2, 0.045);   // wreck
    group.add(meshOf(mergeAll(aoGeos),
      new THREE.MeshBasicMaterial({ map: TX.makeAODiscTexture(), transparent: true, depthWrite: false }),
      false, false));
  }

  scene.add(group);

  const api: WorldAPI = {
    group,
    colliders,
    groundHeight(x: number, z: number): number {
      if (z > 60 || Math.abs(x) > 160) return -2;
      return 0;
    },
    bounds: { minX: -160, maxX: 160, minZ: -160, maxZ: 60 },
    playerSpawn: new THREE.Vector3(0, 0, 20),
    questGiverSpawn: new THREE.Vector3(-38, 0, -18),
    gangCampSpawns: [
      new THREE.Vector3(3, 0, 18),
      new THREE.Vector3(62, 0, 18),
      new THREE.Vector3(30, 0, -8),
      new THREE.Vector3(-33, 0, 48),
      new THREE.Vector3(62, 0, 54),
    ],
    crateYardSpawns: [
      new THREE.Vector3(3, 0, 12),
      new THREE.Vector3(62, 0, 8),
      new THREE.Vector3(30, 0, 30),
    ],
    waterLevel: 0,
    lampPositions,
    update(dt: number): void {
      waterTex.offset.x = (waterTex.offset.x + dt * 0.02) % 1;
      waterNormTex.offset.x = (waterNormTex.offset.x + dt * 0.015) % 1;
      waterNormTex.offset.y = (waterNormTex.offset.y + dt * 0.006) % 1;
      skyUniforms.uTime.value += dt;
      updateGulls(dt);
      updateTraffic(dt);
      updateFire(dt);
    },
  };
  return api;
}
