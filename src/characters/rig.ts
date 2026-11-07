import * as THREE from 'three';
import type { TierConfig } from '../core/config';
import { mulberry32, type RNG } from '../core/rng';

// ---------------------------------------------------------------------------
// Wave 5: articulated procedural humanoids.
//
// One SkinnedMesh per character (1 draw) driven by a real bone hierarchy —
// hips/spine/chest/neck/head, clavicle→upperArm→foreArm→hand,
// thigh→shin→foot — with rigid per-segment skinning (each vertex weighted
// 1.0 to its segment's bone), so limbs bend at elbows/knees/wrists/ankles
// exactly like a low-poly game rig. Geometry is shaped (tapered torso,
// jawed head + modeled nose, hair geometry, cop cap) and UV-mapped into ONE
// 512px texture atlas per character (face + outfit painted per character).
// Geometry is shared per (LOD, hair style); only the atlas/material differ.
// ---------------------------------------------------------------------------

export type HairStyle = 'cap' | 'short' | 'bald' | 'policeCap';
export type TopStyle = 'jacket' | 'shirt' | 'tee' | 'uniform';

export interface HumanoidSpec {
  skin: string;
  hair: string;
  hairStyle: HairStyle;
  top: TopStyle;
  topColor: string;
  sleeves: 'long' | 'short';
  pants: string;
  shoes: string;
  stubble: boolean;
  seed: number;
}

// ---------------------------------------------------------------------------
// Atlas layout (512×512 canvas, pixel rects)
// ---------------------------------------------------------------------------

const A = {
  FACE: [0, 0, 128, 128], HSIDE: [128, 0, 128, 128], HTOP: [256, 0, 128, 128], HBACK: [384, 0, 128, 128],
  TORF: [0, 128, 192, 192], TORB: [192, 128, 192, 192], TORSIDE: [384, 128, 128, 192],
  AUP: [448, 128, 64, 128], ALO: [448, 256, 64, 128],
  LEG: [0, 320, 160, 192], PELV: [160, 320, 128, 64], SHOE: [288, 320, 96, 64],
  HAND: [384, 320, 64, 64], SKIN: [384, 384, 64, 64], CAPC: [288, 384, 160, 64],
  HAIRC: [448, 384, 64, 64], BADGE: [448, 448, 64, 64], NECK: [384, 448, 64, 64],
} as const;
type Rect = readonly [number, number, number, number];

/** pixel rect -> [u0, v0, u1, v1] (v flipped: canvas y is down). */
function uvRect(r: Rect): [number, number, number, number] {
  const [x, y, w, h] = r;
  return [x / 512, 1 - (y + h) / 512, (x + w) / 512, 1 - y / 512];
}

// ---------------------------------------------------------------------------
// Atlas painting
// ---------------------------------------------------------------------------

function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.max(0, Math.round(((n >> 16) & 255) * f)));
  const g = Math.min(255, Math.max(0, Math.round(((n >> 8) & 255) * f)));
  const b = Math.min(255, Math.max(0, Math.round((n & 255) * f)));
  return `rgb(${r},${g},${b})`;
}

function fillRect(g: CanvasRenderingContext2D, r: Rect, color: string): void {
  g.fillStyle = color;
  g.fillRect(r[0], r[1], r[2], r[3]);
}

function speckleIn(g: CanvasRenderingContext2D, rng: RNG, r: Rect, n: number, alpha: number, light = false): void {
  g.fillStyle = light ? `rgba(255,255,255,${alpha})` : `rgba(0,0,0,${alpha})`;
  for (let i = 0; i < n; i++) {
    g.fillRect(r[0] + rng() * r[2], r[1] + rng() * r[3], 2, 2);
  }
}

function weaveIn(g: CanvasRenderingContext2D, r: Rect): void {
  g.fillStyle = 'rgba(0,0,0,0.05)';
  for (let y = r[1]; y < r[1] + r[3]; y += 4) g.fillRect(r[0], y, r[2], 1);
  g.fillStyle = 'rgba(255,255,255,0.035)';
  for (let x = r[0]; x < r[0] + r[2]; x += 4) g.fillRect(x, r[1], 1, r[3]);
}

function paintFace(g: CanvasRenderingContext2D, rng: RNG, spec: HumanoidSpec): void {
  const r = A.FACE;
  const [x, y] = [r[0], r[1]];
  fillRect(g, r, spec.skin);
  // skin tone variation
  for (let i = 0; i < 26; i++) {
    g.fillStyle = `rgba(120,60,30,${0.04 + rng() * 0.06})`;
    g.beginPath();
    g.arc(x + rng() * 128, y + rng() * 128, 6 + rng() * 18, 0, 7);
    g.fill();
  }
  // cheek shading
  for (const cx of [x + 34, x + 94]) {
    const rg = g.createRadialGradient(cx, y + 74, 4, cx, y + 74, 32);
    rg.addColorStop(0, 'rgba(150,80,45,0.18)');
    rg.addColorStop(1, 'rgba(150,80,45,0)');
    g.fillStyle = rg;
    g.fillRect(cx - 32, y + 42, 64, 64);
  }
  // jaw shade at the bottom edge so the chin reads against the neck
  const jg = g.createLinearGradient(0, y + 96, 0, y + 128);
  jg.addColorStop(0, 'rgba(60,30,10,0)');
  jg.addColorStop(1, 'rgba(60,30,10,0.28)');
  g.fillStyle = jg;
  g.fillRect(x, y + 96, 128, 32);
  // hair fringe across the forehead (geometry hair sits above this)
  g.fillStyle = spec.hairStyle === 'bald' ? shade(spec.skin, 0.94) : spec.hair;
  g.fillRect(x, y, 128, 16);
  g.fillRect(x, y, 12, 44);
  g.fillRect(x + 116, y, 12, 44);
  // brows
  g.fillStyle = shade(spec.hair, 0.8);
  const browY = spec.top === 'uniform' ? y + 38 : y + 40;
  g.fillRect(x + 22, browY, 30, 7);
  g.fillRect(x + 76, browY, 30, 7);
  if (spec.top === 'uniform') { // sterner: angled inner ends
    g.fillRect(x + 46, browY + 2, 8, 6);
    g.fillRect(x + 74, browY + 2, 8, 6);
  }
  // eyes
  for (const ex of [x + 26, x + 80]) {
    g.fillStyle = '#f2ece0';
    g.fillRect(ex, y + 52, 22, 13);
    g.fillStyle = 'rgba(20,10,5,0.85)';
    g.fillRect(ex, y + 52, 22, 4);
    g.fillStyle = '#161009';
    g.beginPath();
    g.arc(ex + 11, y + 59, 5, 0, 7);
    g.fill();
    g.fillStyle = '#fff';
    g.fillRect(ex + 12, y + 56, 3, 3);
    g.strokeStyle = 'rgba(60,30,15,0.5)';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(ex, y + 65);
    g.lineTo(ex + 22, y + 65);
    g.stroke();
  }
  // nose shading (the modeled nose geometry sits over the middle of this)
  g.fillStyle = 'rgba(120,65,35,0.35)';
  g.fillRect(x + 59, y + 66, 10, 18);
  g.fillStyle = 'rgba(40,20,10,0.7)';
  g.fillRect(x + 54, y + 84, 7, 5);
  g.fillRect(x + 67, y + 84, 7, 5);
  // mouth
  g.fillStyle = '#5c2e20';
  g.fillRect(x + 46, y + 100, 36, 7);
  g.fillStyle = 'rgba(170,100,75,0.5)';
  g.fillRect(x + 46, y + 100, 36, 3);
  // stubble
  if (spec.stubble) {
    g.fillStyle = 'rgba(35,25,18,0.5)';
    for (let i = 0; i < 260; i++) {
      g.fillRect(x + 18 + rng() * 92, y + 88 + rng() * 36, 2, 2);
    }
  }
}

function paintTorsoFront(g: CanvasRenderingContext2D, rng: RNG, spec: HumanoidSpec): void {
  const r = A.TORF;
  const [x, y, w, h] = [r[0], r[1], r[2], r[3]];
  fillRect(g, r, spec.topColor);
  weaveIn(g, r);
  const dark = shade(spec.topColor, 0.72);
  const darker = shade(spec.topColor, 0.55);
  if (spec.top === 'jacket') {
    g.fillStyle = dark;
    g.fillRect(x, y, w, 16); // collar shade
    g.fillStyle = darker;
    g.fillRect(x + w / 2 - 4, y + 10, 8, h - 10); // zipper
    g.fillStyle = shade(spec.topColor, 1.25);
    for (let yy = y + 18; yy < y + h; yy += 12) g.fillRect(x + w / 2 - 4, yy, 8, 3); // teeth
    g.strokeStyle = dark;
    g.lineWidth = 3;
    g.strokeRect(x + 16, y + 84, 34, 26);
    g.strokeRect(x + w - 50, y + 84, 34, 26); // pocket flaps
    g.fillStyle = shade(spec.topColor, 1.3);
    g.fillRect(x + 4, y + 18, 26, 12);
    g.fillRect(x + w - 30, y + 18, 26, 12); // epaulets
    g.fillStyle = darker;
    g.fillRect(x, y + h - 18, w, 18); // belt line
    g.fillStyle = '#99824f';
    g.fillRect(x + w / 2 - 8, y + h - 16, 16, 12); // buckle
    // worn highlight across the shoulders (what the camera mostly sees)
    const hl = g.createLinearGradient(0, y, 0, y + 56);
    hl.addColorStop(0, 'rgba(255,220,170,0.16)');
    hl.addColorStop(1, 'rgba(255,220,170,0)');
    g.fillStyle = hl;
    g.fillRect(x, y, w, 56);
  } else if (spec.top === 'uniform') {
    g.fillStyle = darker;
    g.fillRect(x, y, w, 14); // collar
    g.fillStyle = '#10131f';
    g.fillRect(x + w / 2 - 6, y + 12, 12, 74); // tie
    g.fillStyle = shade(spec.topColor, 1.35);
    for (let i = 0; i < 4; i++) g.fillRect(x + w / 2 + 12, y + 26 + i * 26, 6, 6); // buttons
    g.fillStyle = shade(spec.topColor, 1.3);
    g.fillRect(x + 6, y + 16, 30, 10);
    g.fillRect(x + w - 36, y + 16, 30, 10); // epaulets
    g.strokeStyle = dark;
    g.lineWidth = 3;
    g.strokeRect(x + 14, y + 96, 36, 30); // breast pockets
    g.strokeRect(x + w - 50, y + 96, 36, 30);
    // badge: gold star on the wearer's left chest
    const bx = x + w - 34, by = y + 52;
    g.fillStyle = '#d8a83c';
    g.beginPath();
    g.arc(bx, by, 11, 0, 7);
    g.fill();
    g.fillStyle = '#8a6420';
    g.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i * 4 * Math.PI) / 5;
      const px = bx + Math.cos(a) * 7, py = by + Math.sin(a) * 7;
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    g.closePath();
    g.fill();
    g.fillStyle = darker;
    g.fillRect(x, y + h - 16, w, 16); // duty belt
    g.fillStyle = '#c8c8d0';
    g.fillRect(x + w / 2 - 7, y + h - 14, 14, 10);
  } else {
    // shirt / tee
    g.fillStyle = dark;
    if (spec.top === 'shirt') {
      g.fillRect(x + w / 2 - 4, y, 8, h); // placket
      g.fillStyle = shade(spec.topColor, 1.3);
      for (let i = 0; i < 5; i++) g.fillRect(x + w / 2 - 3, y + 24 + i * 30, 6, 6); // buttons
      g.strokeStyle = dark;
      g.lineWidth = 3;
      g.strokeRect(x + 16, y + 70, 32, 26); // pocket
    } else {
      // tee: crew collar + a faded chest print block
      g.fillStyle = dark;
      g.fillRect(x + w / 2 - 22, y, 44, 10);
      g.fillStyle = 'rgba(255,255,255,0.13)';
      g.fillRect(x + w / 2 - 30, y + 52, 60, 44);
      g.fillStyle = 'rgba(0,0,0,0.18)';
      g.fillRect(x + w / 2 - 30, y + 88, 60, 8);
    }
    g.fillStyle = 'rgba(255,225,180,0.07)';
    g.fillRect(x, y, w, 40);
  }
  speckleIn(g, rng, r, 190, 0.06);
}

function paintTorsoBack(g: CanvasRenderingContext2D, rng: RNG, spec: HumanoidSpec): void {
  const r = A.TORB;
  const [x, y, w, h] = [r[0], r[1], r[2], r[3]];
  fillRect(g, r, shade(spec.topColor, 0.94));
  weaveIn(g, r);
  g.strokeStyle = shade(spec.topColor, 0.7);
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(x + 22, y);
  g.lineTo(x + 22, y + h);
  g.moveTo(x + w - 22, y);
  g.lineTo(x + w - 22, y + h);
  g.stroke();
  if (spec.top === 'jacket') {
    g.beginPath();
    g.moveTo(x, y + 66);
    g.lineTo(x + w, y + 66);
    g.stroke(); // back seam
    const hl = g.createLinearGradient(0, y, 0, y + 60);
    hl.addColorStop(0, 'rgba(255,220,170,0.14)');
    hl.addColorStop(1, 'rgba(255,220,170,0)');
    g.fillStyle = hl;
    g.fillRect(x, y, w, 60);
  }
  if (spec.top === 'uniform') {
    g.fillStyle = 'rgba(230,230,240,0.75)';
    g.font = 'bold 26px monospace';
    g.textAlign = 'center';
    g.fillText('POLICE', x + w / 2, y + 58);
  }
  speckleIn(g, rng, r, 170, 0.06);
}

/** Paints the full 512px atlas for one character into the given canvas. */
export function paintAtlas(canvas: HTMLCanvasElement, spec: HumanoidSpec): void {
  const g = canvas.getContext('2d')!;
  const rng = mulberry32(spec.seed || 1);
  g.fillStyle = spec.skin;
  g.fillRect(0, 0, 512, 512);

  paintFace(g, rng, spec);
  // head sides / top / back: hair mass with skin at the lower edge (sideburns, neck)
  for (const r of [A.HSIDE, A.HTOP, A.HBACK]) {
    fillRect(g, r, spec.hairStyle === 'bald' ? spec.skin : spec.hair);
    if (spec.hairStyle !== 'bald') {
      g.strokeStyle = 'rgba(0,0,0,0.35)';
      g.lineWidth = 3;
      for (let i = 0; i < 12; i++) {
        const sx = r[0] + 8 + rng() * (r[2] - 16);
        g.beginPath();
        g.moveTo(sx, r[1] + 6);
        g.lineTo(sx + 4, r[1] + 30 + rng() * 30);
        g.stroke();
      }
    }
    g.fillStyle = spec.skin;
    g.fillRect(r[0], r[1] + r[3] - 26, r[2], 26); // lower edge: skin/neck
    if (r === A.HTOP) fillRect(g, r, spec.hairStyle === 'bald' ? spec.skin : spec.hair); // top stays hair
  }
  fillRect(g, A.SKIN, spec.skin);
  speckleIn(g, rng, A.SKIN, 30, 0.05);
  fillRect(g, A.NECK, shade(spec.skin, 0.88));

  paintTorsoFront(g, rng, spec);
  paintTorsoBack(g, rng, spec);
  fillRect(g, A.TORSIDE, shade(spec.topColor, 0.88));
  weaveIn(g, A.TORSIDE);

  // arms: long sleeve = top color throughout; short = sleeve then skin
  if (spec.sleeves === 'long') {
    fillRect(g, A.AUP, spec.topColor);
    fillRect(g, A.ALO, shade(spec.topColor, 0.9));
  } else {
    fillRect(g, A.AUP, spec.topColor);
    g.fillStyle = spec.skin;
    g.fillRect(A.AUP[0], A.AUP[1] + A.AUP[3] * 0.62, A.AUP[2], A.AUP[3] * 0.38);
    fillRect(g, A.ALO, spec.skin);
  }
  weaveIn(g, A.AUP);
  speckleIn(g, rng, A.ALO, 40, 0.05);
  fillRect(g, A.HAND, spec.skin);
  g.strokeStyle = 'rgba(60,30,15,0.4)';
  g.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    g.beginPath();
    g.moveTo(A.HAND[0] + 14 + i * 14, A.HAND[1] + 8);
    g.lineTo(A.HAND[0] + 14 + i * 14, A.HAND[1] + 40);
    g.stroke();
  }

  // legs: pants with stitch + pocket shading at the top
  fillRect(g, A.LEG, spec.pants);
  weaveIn(g, A.LEG);
  g.strokeStyle = 'rgba(0,0,0,0.3)';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(A.LEG[0] + A.LEG[2] / 2, A.LEG[1]);
  g.lineTo(A.LEG[0] + A.LEG[2] / 2, A.LEG[1] + A.LEG[3]);
  g.stroke();
  g.fillStyle = 'rgba(0,0,0,0.16)';
  g.fillRect(A.LEG[0], A.LEG[1], A.LEG[2], 26);
  speckleIn(g, rng, A.LEG, 150, 0.06);
  fillRect(g, A.PELV, shade(spec.pants, 0.85));
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.fillRect(A.PELV[0], A.PELV[1], A.PELV[2], 8); // belt shadow

  fillRect(g, A.SHOE, spec.shoes);
  g.fillStyle = 'rgba(255,255,255,0.14)';
  g.fillRect(A.SHOE[0], A.SHOE[1], A.SHOE[2], 10); // toe sheen band
  g.fillStyle = 'rgba(0,0,0,0.4)';
  g.fillRect(A.SHOE[0], A.SHOE[1] + A.SHOE[3] - 12, A.SHOE[2], 12); // sole

  fillRect(g, A.HAIRC, spec.hair);
  g.strokeStyle = 'rgba(0,0,0,0.3)';
  g.lineWidth = 3;
  for (let i = 0; i < 8; i++) {
    const sx = A.HAIRC[0] + 6 + rng() * (A.HAIRC[2] - 12);
    g.beginPath();
    g.moveTo(sx, A.HAIRC[1] + 4);
    g.lineTo(sx + 3, A.HAIRC[1] + A.HAIRC[3] - 6);
    g.stroke();
  }
  // cop cap: navy with a lighter band; badge medallion gold
  fillRect(g, A.CAPC, '#232c4e');
  g.fillStyle = '#39406b';
  g.fillRect(A.CAPC[0], A.CAPC[1] + 34, A.CAPC[2], 14);
  g.fillStyle = 'rgba(255,255,255,0.10)';
  g.fillRect(A.CAPC[0], A.CAPC[1], A.CAPC[2], 12);
  fillRect(g, A.BADGE, '#8a6420');
  g.fillStyle = '#d8a83c';
  g.beginPath();
  g.arc(A.BADGE[0] + 32, A.BADGE[1] + 32, 24, 0, 7);
  g.fill();
}

// ---------------------------------------------------------------------------
// Geometry: shaped parts in character space (bind pose: standing, arms
// hanging), each part rigid-bound to one bone, UVs into the atlas.
// Heights: ankle .09, knee .49, hip .93, chest 1.28, shoulder 1.46,
// head joint 1.59, crown 1.84 — about 7.5 heads.
// ---------------------------------------------------------------------------

export const BONE = {
  hips: 0, spine: 1, chest: 2, neck: 3, head: 4,
  clavL: 5, uArmL: 6, fArmL: 7, handL: 8,
  clavR: 9, uArmR: 10, fArmR: 11, handR: 12,
  thighL: 13, shinL: 14, footL: 15, thighR: 16, shinR: 17, footR: 18,
} as const;
const BONE_COUNT = 19;

interface BoneDef { parent: number; x: number; y: number; z: number }
const BONE_DEFS: BoneDef[] = [
  { parent: -1, x: 0, y: 0.98, z: 0 },        // hips
  { parent: 0, x: 0, y: 0.10, z: 0 },         // spine
  { parent: 1, x: 0, y: 0.20, z: 0 },         // chest (abs 1.28)
  { parent: 2, x: 0, y: 0.24, z: 0 },         // neck  (abs 1.52)
  { parent: 3, x: 0, y: 0.07, z: 0 },         // head  (abs 1.59)
  { parent: 2, x: -0.13, y: 0.17, z: 0 },     // clavL
  { parent: 5, x: -0.14, y: 0.01, z: 0 },     // uArmL (abs -0.27, 1.46)
  { parent: 6, x: -0.015, y: -0.28, z: 0.005 }, // fArmL (elbow, abs 1.18)
  { parent: 7, x: -0.005, y: -0.26, z: 0 },  // handL (wrist, abs 0.92)
  { parent: 2, x: 0.13, y: 0.17, z: 0 },      // clavR
  { parent: 9, x: 0.14, y: 0.01, z: 0 },     // uArmR
  { parent: 10, x: 0.015, y: -0.28, z: 0.005 }, // fArmR
  { parent: 11, x: 0.005, y: -0.26, z: 0 },  // handR
  { parent: 0, x: -0.11, y: -0.05, z: 0 },   // thighL (abs 0.93)
  { parent: 13, x: 0, y: -0.44, z: 0 },      // shinL (knee, abs 0.49)
  { parent: 14, x: 0, y: -0.40, z: 0.01 },   // footL (ankle, abs 0.09)
  { parent: 0, x: 0.11, y: -0.05, z: 0 },    // thighR
  { parent: 16, x: 0, y: -0.44, z: 0 },      // shinR
  { parent: 17, x: 0, y: -0.40, z: 0.01 },   // footR
];

export interface LodSpec { radial: number; heightSeg: number }
export const LOD_DESKTOP: LodSpec = { radial: 20, heightSeg: 2 };
export const LOD_MOBILE: LodSpec = { radial: 12, heightSeg: 2 };

const _geos: THREE.BufferGeometry[] = [];
function track(geo: THREE.BufferGeometry, bone: number): void {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.attributes.position.count;
  const si = new Uint16Array(n * 4);
  const sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { si[i * 4] = bone; sw[i * 4] = 1; }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  _geos.push(g);
}

/** Remap one BoxGeometry face block's UVs (authored 0..1) into an atlas
 *  rect. Face order: px, nx, py, ny, pz, nz; block sizes depend on the
 *  segment counts, so callers pass the running vertex offset. */
function boxFaceUV(geo: THREE.BufferGeometry, start: number, count: number, r: Rect): void {
  const [u0, v0, u1, v1] = uvRect(r);
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = start; i < start + count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  }
}

function boxPart(
  w: number, h: number, d: number, wSeg: number, hSeg: number, dSeg: number,
  x: number, y: number, z: number, bone: number,
  faces: { px?: Rect; nx?: Rect; py?: Rect; ny?: Rect; pz?: Rect; nz?: Rect },
  taper?: (px: number, py: number, pz: number) => [number, number, number],
): void {
  const geo = new THREE.BoxGeometry(w, h, d, wSeg, hSeg, dSeg);
  if (taper) {
    const p = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const [nx, ny, nz] = taper(p.getX(i), p.getY(i), p.getZ(i));
      p.setXYZ(i, nx, ny, nz);
    }
    geo.computeVertexNormals();
  }
  const F = [faces.px, faces.nx, faces.py, faces.ny, faces.pz, faces.nz];
  // BoxGeometry face blocks: px/nx use (dSeg+1)*(hSeg+1) verts,
  // py/ny use (wSeg+1)*(dSeg+1), pz/nz use (wSeg+1)*(hSeg+1).
  const counts = [
    (dSeg + 1) * (hSeg + 1), (dSeg + 1) * (hSeg + 1),
    (wSeg + 1) * (dSeg + 1), (wSeg + 1) * (dSeg + 1),
    (wSeg + 1) * (hSeg + 1), (wSeg + 1) * (hSeg + 1),
  ];
  let start = 0;
  for (let f = 0; f < 6; f++) {
    if (F[f]) boxFaceUV(geo, start, counts[f], F[f]!);
    start += counts[f];
  }
  geo.translate(x, y, z);
  track(geo, bone);
}

function cylPart(
  rTop: number, rBottom: number, h: number, lod: LodSpec, open: boolean,
  x: number, y: number, z: number, bone: number, r: Rect,
): void {
  const geo = new THREE.CylinderGeometry(rTop, rBottom, h, lod.radial, lod.heightSeg, open);
  const [u0, v0, u1, v1] = uvRect(r);
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  }
  geo.scale(1, 1, 1.06); // slightly elliptical cross-section
  geo.translate(x, y, z);
  track(geo, bone);
}

function buildHumanoidGeometry(lod: LodSpec, hairStyle: HairStyle): THREE.BufferGeometry {
  _geos.length = 0;
  // pelvis + torso
  boxPart(0.38, 0.18, 0.24, 1, 1, 1, 0, 1.0, 0, BONE.hips,
    { px: A.PELV, nx: A.PELV, py: A.PELV, ny: A.PELV, pz: A.PELV, nz: A.PELV });
  boxPart(0.46, 0.54, 0.26, 2, 2, 2, 0, 1.29, 0, BONE.chest,
    { px: A.TORSIDE, nx: A.TORSIDE, py: A.TORSIDE, ny: A.PELV, pz: A.TORF, nz: A.TORB },
    (px, py, pz) => {
      const t = (py + 0.27) / 0.54; // 0 waist -> 1 shoulders
      const sx = 0.8 + 0.26 * t;
      const sz = 0.82 + 0.18 * t;
      return [px * sx, py, pz * sz];
    });
  // neck + head (jaw taper: bottom ring narrower)
  cylPart(0.055, 0.062, 0.13, lod, true, 0, 1.545, 0, BONE.neck, A.NECK);
  boxPart(0.24, 0.26, 0.25, 2, 2, 2, 0, 1.71, 0, BONE.head,
    { px: A.HSIDE, nx: A.HSIDE, py: A.HTOP, ny: A.SKIN, pz: A.FACE, nz: A.HBACK },
    (px, py, pz) => {
      const t = (py + 0.13) / 0.26;
      const s = t < 0.4 ? 0.84 + 0.4 * t : 1.0; // jaw narrower than cranium
      return [px * s, py, pz * (t < 0.4 ? 0.9 + 0.25 * t : 1.0)];
    });
  // modeled nose
  boxPart(0.05, 0.085, 0.05, 1, 1, 1, 0, 1.685, 0.135, BONE.head,
    { px: A.SKIN, nx: A.SKIN, py: A.SKIN, ny: A.SKIN, pz: A.SKIN, nz: A.SKIN });
  // hair / cap geometry
  if (hairStyle === 'cap') {
    boxPart(0.26, 0.1, 0.27, 1, 1, 1, 0, 1.815, -0.005, BONE.head,
      { px: A.HAIRC, nx: A.HAIRC, py: A.HAIRC, ny: A.HAIRC, pz: A.HAIRC, nz: A.HAIRC });
    boxPart(0.26, 0.2, 0.055, 1, 1, 1, 0, 1.73, -0.115, BONE.head,
      { px: A.HAIRC, nx: A.HAIRC, py: A.HAIRC, ny: A.HAIRC, pz: A.HAIRC, nz: A.HAIRC });
  } else if (hairStyle === 'short') {
    boxPart(0.255, 0.055, 0.265, 1, 1, 1, 0, 1.832, -0.003, BONE.head,
      { px: A.HAIRC, nx: A.HAIRC, py: A.HAIRC, ny: A.HAIRC, pz: A.HAIRC, nz: A.HAIRC });
  } else if (hairStyle === 'policeCap') {
    cylPart(0.135, 0.148, 0.095, lod, false, 0, 1.828, 0, BONE.head, A.CAPC);
    boxPart(0.2, 0.018, 0.11, 1, 1, 1, 0, 1.788, 0.145, BONE.head,
      { px: A.CAPC, nx: A.CAPC, py: A.CAPC, ny: A.CAPC, pz: A.CAPC, nz: A.CAPC });
    boxPart(0.04, 0.05, 0.012, 1, 1, 1, 0, 1.845, 0.128, BONE.head,
      { px: A.BADGE, nx: A.BADGE, py: A.BADGE, ny: A.BADGE, pz: A.BADGE, nz: A.BADGE });
  }
  // arms (both sides share shapes, mirrored by x sign)
  for (const s of [-1, 1]) {
    const uA = s < 0 ? BONE.uArmL : BONE.uArmR;
    const fA = s < 0 ? BONE.fArmL : BONE.fArmR;
    const hd = s < 0 ? BONE.handL : BONE.handR;
    boxPart(0.145, 0.13, 0.145, 1, 1, 1, s * 0.27, 1.445, 0, uA,
      { px: A.AUP, nx: A.AUP, py: A.AUP, ny: A.AUP, pz: A.AUP, nz: A.AUP }); // deltoid cap
    cylPart(0.054, 0.047, 0.28, lod, true, s * 0.278, 1.32, 0.002, uA, A.AUP);
    cylPart(0.045, 0.037, 0.26, lod, true, s * 0.288, 1.05, 0.004, fA, A.ALO);
    boxPart(0.075, 0.15, 0.045, 1, 1, 1, s * 0.29, 0.845, 0.005, hd,
      { px: A.HAND, nx: A.HAND, py: A.HAND, ny: A.HAND, pz: A.HAND, nz: A.HAND });
  }
  // legs
  for (const s of [-1, 1]) {
    const th = s < 0 ? BONE.thighL : BONE.thighR;
    const sh = s < 0 ? BONE.shinL : BONE.shinR;
    const ft = s < 0 ? BONE.footL : BONE.footR;
    cylPart(0.088, 0.064, 0.44, lod, true, s * 0.11, 0.71, 0, th, A.LEG);
    cylPart(0.062, 0.046, 0.40, lod, true, s * 0.11, 0.29, 0, sh, A.LEG);
    boxPart(0.105, 0.09, 0.26, 1, 1, 1, s * 0.11, 0.045, 0.045, ft,
      { px: A.SHOE, nx: A.SHOE, py: A.SHOE, ny: A.SHOE, pz: A.SHOE, nz: A.SHOE });
  }
  // merge all parts
  let total = 0;
  for (const g of _geos) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  const si = new Uint16Array(total * 4);
  const sw = new Float32Array(total * 4);
  let o = 0;
  for (const g of _geos) {
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array as Float32Array, o * 3);
    nor.set(g.attributes.normal.array as Float32Array, o * 3);
    uv.set(g.attributes.uv.array as Float32Array, o * 2);
    si.set(g.attributes.skinIndex.array as Uint16Array, o * 4);
    sw.set(g.attributes.skinWeight.array as Float32Array, o * 4);
    o += n;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  out.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  return out;
}

const _geoCache = new Map<string, THREE.BufferGeometry>();
export function humanoidGeometry(lod: LodSpec, hairStyle: HairStyle): THREE.BufferGeometry {
  const key = `${lod.radial}x${lod.heightSeg}:${hairStyle}`;
  let geo = _geoCache.get(key);
  if (!geo) {
    geo = buildHumanoidGeometry(lod, hairStyle);
    _geoCache.set(key, geo);
  }
  return geo;
}

export function humanoidTris(lod: LodSpec, hairStyle: HairStyle): number {
  return humanoidGeometry(lod, hairStyle).attributes.position.count / 3;
}

// ---------------------------------------------------------------------------
// Humanoid: bones + skinned mesh + per-character atlas
// ---------------------------------------------------------------------------

export interface BoneSet {
  hips: THREE.Bone; spine: THREE.Bone; chest: THREE.Bone; neck: THREE.Bone; head: THREE.Bone;
  clavL: THREE.Bone; uArmL: THREE.Bone; fArmL: THREE.Bone; handL: THREE.Bone;
  clavR: THREE.Bone; uArmR: THREE.Bone; fArmR: THREE.Bone; handR: THREE.Bone;
  thighL: THREE.Bone; shinL: THREE.Bone; footL: THREE.Bone;
  thighR: THREE.Bone; shinR: THREE.Bone; footR: THREE.Bone;
}

const BONE_NAMES: (keyof BoneSet)[] = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'clavL', 'uArmL', 'fArmL', 'handL',
  'clavR', 'uArmR', 'fArmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR',
];

export class Humanoid {
  readonly group = new THREE.Group();
  readonly mesh: THREE.SkinnedMesh;
  readonly bones: BoneSet;
  private canvas: HTMLCanvasElement;
  private texture: THREE.CanvasTexture;
  private material: THREE.MeshStandardMaterial;
  private spec: HumanoidSpec;
  private lod: LodSpec;

  constructor(tier: TierConfig, spec: HumanoidSpec) {
    this.spec = spec;
    this.lod = tier.maxDrawCalls <= 150 ? LOD_MOBILE : LOD_DESKTOP;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = 512;
    paintAtlas(this.canvas, spec);
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.material = new THREE.MeshStandardMaterial({
      map: this.texture, roughness: 0.82, metalness: 0,
    });
    this.mesh = new THREE.SkinnedMesh(
      humanoidGeometry(this.lod, spec.hairStyle), this.material);
    this.mesh.castShadow = tier.shadows;
    this.mesh.frustumCulled = false;

    const boneObjs: THREE.Bone[] = [];
    for (let i = 0; i < BONE_COUNT; i++) boneObjs.push(new THREE.Bone());
    for (let i = 0; i < BONE_COUNT; i++) {
      const d = BONE_DEFS[i];
      boneObjs[i].position.set(d.x, d.y, d.z);
      if (d.parent >= 0) boneObjs[d.parent].add(boneObjs[i]);
    }
    this.mesh.add(boneObjs[BONE.hips]);
    this.group.add(this.mesh);
    this.group.updateMatrixWorld(true);
    this.mesh.bind(new THREE.Skeleton(boneObjs));
    const set = {} as BoneSet;
    BONE_NAMES.forEach((name, i) => { set[name] = boneObjs[i]; });
    this.bones = set;
  }

  /** Repaint the atlas + swap geometry when the hair style changes (spawn). */
  setSpec(spec: HumanoidSpec): void {
    const hairChanged = spec.hairStyle !== this.spec.hairStyle;
    this.spec = spec;
    paintAtlas(this.canvas, spec);
    this.texture.needsUpdate = true;
    if (hairChanged) this.mesh.geometry = humanoidGeometry(this.lod, spec.hairStyle);
  }

  get currentSpec(): HumanoidSpec { return this.spec; }

  dispose(): void {
    this.texture.dispose();
    this.material.dispose();
  }
}

export function createHumanoid(tier: TierConfig, spec: HumanoidSpec): Humanoid {
  return new Humanoid(tier, spec);
}

// ---------------------------------------------------------------------------
// Posing. All rotations are absolute writes (no accumulation) so callers can
// blend by lerping the option values. Sign conventions (bind pose = arms
// and legs hanging along -Y, facing +Z):
//   rotation.x negative -> limb swings FORWARD.
//   knee bend (heel back) -> shin.rotation.x positive.
//   elbow flex (forearm forward/up) -> fArm.rotation.x negative.
// ---------------------------------------------------------------------------

export interface PoseOpts {
  /** walk/run cycle phase (radians) and amplitude 0..1 */
  walkPhase?: number;
  walkAmp?: number;
  /** aim blend 0..1, aim pitch (rad, + = up), recoil impulse 0..1 */
  aimBlend?: number;
  aimPitch?: number;
  recoil?: number;
  /** idle clock + variant 0 (weight shift) / 1 (look around) / 2 (arms crossed) */
  idleT?: number;
  idleVariant?: number;
  /** death limb splay 0..1 (the body fall itself is the caller's group rotation) */
  deathSplay?: number;
  /** head look yaw relative to facing (rad) */
  lookYaw?: number;
  /** spine pitch (player camera pitch bleed) */
  spinePitch?: number;
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function applyPose(h: Humanoid, o: PoseOpts): void {
  const b = h.bones;
  const amp = o.walkAmp ?? 0;
  const ph = o.walkPhase ?? 0;
  const aim = clamp(o.aimBlend ?? 0, 0, 1);
  const aimPitch = o.aimPitch ?? 0;
  const recoil = o.recoil ?? 0;
  const t = o.idleT ?? 0;
  const variant = o.idleVariant ?? 0;
  const death = clamp(o.deathSplay ?? 0, 0, 1);
  const idleW = clamp(1 - amp * 1.6, 0, 1) * (1 - aim);

  // --- legs: walk cycle with knee bend, else idle stance ---
  const sL = Math.sin(ph);
  const sR = Math.sin(ph + Math.PI);
  let thighL = sL * 0.58 * amp;
  let thighR = sR * 0.58 * amp;
  let shinL = Math.max(0.04, Math.sin(ph - 2.0)) * 0.95 * amp + 0.03;
  let shinR = Math.max(0.04, Math.sin(ph + Math.PI - 2.0)) * 0.95 * amp + 0.03;
  let footL = -(thighL + shinL) * 0.55;
  let footR = -(thighR + shinR) * 0.55;
  if (death > 0) {
    thighL = lerp(thighL, 0.18, death);
    thighR = lerp(thighR, -0.1, death);
    shinL = lerp(shinL, 0.35, death);
    shinR = lerp(shinR, 0.12, death);
    footL = lerp(footL, 0.3, death);
    footR = lerp(footR, -0.15, death);
  }
  b.thighL.rotation.set(thighL, 0, 0.02 * idleW);
  b.thighR.rotation.set(thighR, 0, -0.02 * idleW);
  b.shinL.rotation.set(shinL, 0, 0);
  b.shinR.rotation.set(shinR, 0, 0);
  b.footL.rotation.set(footL, 0, 0);
  b.footR.rotation.set(footR, 0, 0);

  // --- hips/spine: walk bob, idle weight shift, aim/recoil lean ---
  const bob = Math.abs(Math.cos(ph)) * 0.04 * amp;
  b.hips.position.y = 0.98 - 0.025 * amp + bob - death * 0.02;
  b.hips.rotation.set(0, Math.sin(ph) * 0.05 * amp, Math.sin(t * 0.5) * 0.028 * idleW * (variant === 0 ? 1 : 0.4));
  b.spine.rotation.set((o.spinePitch ?? 0) - recoil * 0.04, Math.sin(ph) * -0.06 * amp, 0);
  b.chest.rotation.set(-recoil * 0.05, 0, 0);
  b.chest.position.y = 0.20 + Math.sin(t * 2) * 0.004 * idleW; // breathing

  // --- head: look-around idle / aim tracking ---
  let headYaw = (o.lookYaw ?? 0);
  if (variant === 1) headYaw += Math.sin(t * 0.42) * 0.5 * idleW;
  else headYaw += Math.sin(t * 0.3) * 0.14 * idleW;
  b.head.rotation.set(
    -aimPitch * 0.55 * aim + Math.sin(t * 0.31) * 0.05 * idleW + death * 0.25,
    clamp(headYaw, -0.85, 0.85),
    death * 0.2,
  );
  b.neck.rotation.set(0, clamp(headYaw, -0.85, 0.85) * 0.35, 0);

  // --- arms: walk swing / idle / crossed / aim ---
  // right arm
  let uRx = -sR * 0.5 * amp;             // walk swing (opposite leg)
  let uRz = -0.06 - 0.02 * idleW;
  let fRx = -0.22 * amp - 0.12 * idleW - 0.06;
  // left arm
  let uLx = -sL * 0.5 * amp;
  let uLz = 0.06 + 0.02 * idleW;
  let fLx = fRx;
  if (variant === 2 && idleW > 0.5) {
    // arms crossed over the chest
    const k = (idleW - 0.5) * 2;
    uLx = lerp(uLx, -0.32, k); uLz = lerp(uLz, 0.34, k); fLx = lerp(fLx, -2.05, k);
    uRx = lerp(uRx, -0.38, k); uRz = lerp(uRz, -0.3, k); fRx = lerp(fRx, -1.95, k);
  }
  if (aim > 0) {
    // both hands to the gun: right arm straight at the target, left supports
    uRx = lerp(uRx, -1.52 - aimPitch * 0.92 - recoil * 0.16, aim);
    uRz = lerp(uRz, -0.05, aim);
    fRx = lerp(fRx, -0.07, aim);
    uLx = lerp(uLx, -1.12 - aimPitch * 0.7, aim);
    uLz = lerp(uLz, 0.42, aim);
    fLx = lerp(fLx, -0.55, aim);
  }
  if (death > 0) {
    uLz = lerp(uLz, 0.75, death);
    uRz = lerp(uRz, -0.65, death);
    uLx = lerp(uLx, -0.3, death);
    uRx = lerp(uRx, 0.25, death);
    fLx = lerp(fLx, -0.2, death);
    fRx = lerp(fRx, -0.35, death);
  }
  b.uArmL.rotation.set(uLx, 0, uLz);
  b.fArmL.rotation.set(fLx, 0, 0);
  b.uArmR.rotation.set(uRx, 0, uRz);
  b.fArmR.rotation.set(fRx, 0, 0);
  b.clavL.rotation.set(0, 0, 0);
  b.clavR.rotation.set(0, 0, 0);
  b.handL.rotation.set(0, 0, 0);
  b.handR.rotation.set(-0.15 * aim, 0, 0);
}
