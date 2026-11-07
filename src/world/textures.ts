// Procedural canvas textures for DUSKFALL worldgen. Zero external assets.
// All canvases are 128-256px, SRGBColorSpace, anisotropy 4.
// Deterministic: every generator takes the rng stream to use.

import * as THREE from 'three';
import type { RNG } from '../core/rng.js';
import { rangeInt, range } from '../core/rng.js';

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function toTexture(c: HTMLCanvasElement, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  return t;
}

function speckle(ctx: CanvasRenderingContext2D, rng: RNG, w: number, h: number, n: number, alpha: number): void {
  for (let i = 0; i < n; i++) {
    const g = rangeInt(rng, 0, 60);
    ctx.fillStyle = `rgba(${g},${g},${g},${alpha})`;
    ctx.fillRect(rangeInt(rng, 0, w - 1), rangeInt(rng, 0, h - 1), 1, 1);
  }
}

// Red-brown brick courses with mortar lines; optional painted sign band.
export function makeBrickTexture(rng: RNG, sign: string | null): THREE.CanvasTexture {
  const [c, ctx] = canvas(256, 256);
  ctx.fillStyle = '#7a3b26';
  ctx.fillRect(0, 0, 256, 256);
  const bh = 16, bw = 42;
  for (let y = 0; y < 256; y += bh) {
    const off = (y / bh) % 2 === 0 ? 0 : bw / 2;
    for (let x = -bw; x < 256 + bw; x += bw) {
      const r = rangeInt(rng, 100, 140);
      ctx.fillStyle = `rgb(${r},${rangeInt(rng, 48, 66)},${rangeInt(rng, 32, 44)})`;
      ctx.fillRect(x + off + 1, y + 1, bw - 2, bh - 2);
      // per-brick grime
      ctx.fillStyle = `rgba(0,0,0,${range(rng, 0, 0.18).toFixed(2)})`;
      ctx.fillRect(x + off + 1, y + 1, bw - 2, bh - 2);
    }
  }
  ctx.fillStyle = '#b9a98f'; // mortar showing through gaps is the bg
  speckle(ctx, rng, 256, 256, 900, 0.25);
  if (sign) {
    // painted sign band
    ctx.fillStyle = 'rgba(232,222,200,0.92)';
    ctx.fillRect(8, 88, 240, 80);
    ctx.fillStyle = '#23304a';
    ctx.font = 'bold 30px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const words = sign.split(' ');
    if (sign.length > 16 && words.length > 1) {
      const mid = Math.ceil(words.length / 2);
      ctx.fillText(words.slice(0, mid).join(' '), 128, 112);
      ctx.fillText(words.slice(mid).join(' '), 128, 144);
    } else {
      ctx.fillText(sign, 128, 128);
    }
    // worn paint: knock out speckles
    speckle(ctx, rng, 256, 256, 500, 0.35);
  }
  return toTexture(c);
}

export function makeAsphaltTexture(rng: RNG): THREE.CanvasTexture {
  const [c, ctx] = canvas(256, 256);
  ctx.fillStyle = '#333336';
  ctx.fillRect(0, 0, 256, 256);
  // patch variation: large soft darker/lighter blotches (blended ground detail)
  for (let i = 0; i < 14; i++) {
    const x = rng() * 256, y = rng() * 256, r = 22 + rng() * 60;
    const g = ctx.createRadialGradient(x, y, 2, x, y, r);
    const dark = rng() < 0.6;
    g.addColorStop(0, dark ? 'rgba(12,12,14,0.35)' : 'rgba(96,96,102,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // aggregate speckle: two-tone stones
  speckle(ctx, rng, 256, 256, 2600, 0.5);
  for (let i = 0; i < 500; i++) {
    const g = rangeInt(rng, 90, 130);
    ctx.fillStyle = `rgba(${g},${g},${g + 6},0.5)`;
    ctx.fillRect(rangeInt(rng, 0, 255), rangeInt(rng, 0, 255), 2, 2);
  }
  // cracks
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 8; i++) {
    ctx.beginPath();
    let x = rangeInt(rng, 0, 256), y = rangeInt(rng, 0, 256);
    ctx.moveTo(x, y);
    for (let s = 0; s < 7; s++) {
      x += rangeInt(rng, -18, 18);
      y += rangeInt(rng, -18, 18);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // worn tire-polish bands
  ctx.fillStyle = 'rgba(10,10,12,0.16)';
  for (let i = 0; i < 5; i++) {
    const y = rng() * 256;
    ctx.fillRect(0, y, 256, 4 + rng() * 7);
  }
  // faint painted parking ticks (worn)
  ctx.fillStyle = 'rgba(210,190,120,0.20)';
  for (let i = 0; i < 4; i++) ctx.fillRect(20 + i * 60, 200, 26, 5);
  return toTexture(c);
}

export function makeConcreteTexture(rng: RNG): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  ctx.fillStyle = '#8d8d90';
  ctx.fillRect(0, 0, 128, 128);
  speckle(ctx, rng, 128, 128, 1000, 0.3);
  // expansion joints
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, 128, 128);
  return toTexture(c);
}

// Grayscale vertical ribs; tinted via instanceColor for container colors.
export function makeCorrugatedTexture(rng: RNG): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  for (let x = 0; x < 128; x += 8) {
    const g = rangeInt(rng, 195, 235);
    ctx.fillStyle = `rgb(${g},${g},${g})`;
    ctx.fillRect(x, 0, 8, 128);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(x, 0, 2, 128);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(x + 5, 0, 2, 128);
  }
  // rust streaks
  for (let i = 0; i < 26; i++) {
    ctx.fillStyle = `rgba(${rangeInt(rng, 120, 170)},60,20,${range(rng, 0.1, 0.3).toFixed(2)})`;
    ctx.fillRect(rangeInt(rng, 0, 126), rangeInt(rng, 0, 100), 2, rangeInt(rng, 8, 28));
  }
  return toTexture(c);
}

// Transparent chain-link: gray diamond wires, alphaTest cutout.
export function makeChainlinkTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  ctx.clearRect(0, 0, 128, 128);
  ctx.strokeStyle = 'rgba(150,155,160,1)';
  ctx.lineWidth = 3;
  const s = 16;
  for (let y = -s; y < 128 + s; y += s) {
    for (let x = -s; x < 128 + s; x += s) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + s, y + s);
      ctx.moveTo(x + s, y);
      ctx.lineTo(x, y + s);
      ctx.stroke();
    }
  }
  const t = toTexture(c);
  return t;
}

// Dark facade with lit warm windows, painted frames + sills. cols x rows grid.
export function makeWindowsTexture(rng: RNG, cols: number, rows: number): THREE.CanvasTexture {
  const [c, ctx] = canvas(256, 256);
  ctx.fillStyle = '#0c0d14';
  ctx.fillRect(0, 0, 256, 256);
  const cw = 256 / cols, rh = 256 / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const x = col * cw, y = r * rh;
      // concrete frame
      ctx.fillStyle = '#2a2d36';
      ctx.fillRect(x + 1, y + 1, cw - 2, rh - 2);
      // sill shadow + highlight lip
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(x + 1, y + rh - 5, cw - 2, 4);
      ctx.fillStyle = 'rgba(200,200,210,0.28)';
      ctx.fillRect(x + 1, y + rh - 7, cw - 2, 2);
      // glass
      if (rng() < 0.42) {
        const warm = rangeInt(rng, 0, 1) === 0;
        const grad = ctx.createLinearGradient(0, y, 0, y + rh);
        if (warm) {
          grad.addColorStop(0, `rgb(255,${rangeInt(rng, 190, 220)},120)`);
          grad.addColorStop(1, `rgb(230,${rangeInt(rng, 130, 160)},70)`);
        } else {
          grad.addColorStop(0, '#bfe0ff');
          grad.addColorStop(1, '#7fa8d8');
        }
        ctx.fillStyle = grad;
        ctx.fillRect(x + 4, y + 4, cw - 8, rh - 12);
        // mullion cross
        ctx.fillStyle = 'rgba(10,10,14,0.85)';
        ctx.fillRect(x + cw / 2 - 1, y + 4, 2, rh - 12);
        ctx.fillRect(x + 4, y + rh / 2 - 1, cw - 8, 2);
        // curtain hint on some
        if (rng() < 0.3) {
          ctx.fillStyle = 'rgba(20,16,20,0.6)';
          ctx.fillRect(x + 4, y + 4, (cw - 8) / 2, rh - 12);
        }
      } else {
        ctx.fillStyle = '#11141d';
        ctx.fillRect(x + 4, y + 4, cw - 8, rh - 12);
        // faint sky reflection on dark glass
        ctx.fillStyle = 'rgba(150,120,150,0.12)';
        ctx.fillRect(x + 4, y + 4, cw - 8, 4);
      }
    }
  }
  return toTexture(c);
}

// Dark blue water with horizontal orange glint streaks; offset-animated.
export function makeWaterStreakTexture(rng: RNG): THREE.CanvasTexture {
  const [c, ctx] = canvas(256, 256);
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#0a1c38');
  grad.addColorStop(1, '#081426');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 40; i++) {
    const y = rangeInt(rng, 0, 256);
    const wdt = rangeInt(rng, 20, 110);
    const a = range(rng, 0.08, 0.4);
    ctx.fillStyle = `rgba(255,${rangeInt(rng, 110, 150)},50,${a.toFixed(2)})`;
    ctx.fillRect(rangeInt(rng, 0, 256), y, wdt, rangeInt(rng, 1, 3));
  }
  return toTexture(c);
}

export function makeSignTexture(lines: string[], accent: string, rng: RNG): THREE.CanvasTexture {
  const [c, ctx] = canvas(512, 256);
  // aged cream board
  ctx.fillStyle = '#e4dcc8';
  ctx.fillRect(0, 0, 512, 256);
  const age = ctx.createLinearGradient(0, 0, 0, 256);
  age.addColorStop(0, 'rgba(120,90,60,0.18)');
  age.addColorStop(0.5, 'rgba(120,90,60,0)');
  age.addColorStop(1, 'rgba(60,40,25,0.28)');
  ctx.fillStyle = age;
  ctx.fillRect(0, 0, 512, 256);
  // double border
  ctx.strokeStyle = accent;
  ctx.lineWidth = 14;
  ctx.strokeRect(10, 10, 492, 236);
  ctx.lineWidth = 3;
  ctx.strokeRect(30, 30, 452, 196);
  // type with hard drop shadow, tracked out
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const n = lines.length;
  lines.forEach((ln, i) => {
    const size = n > 1 ? 64 : 84;
    const y = (256 / (n + 1)) * (i + 1);
    ctx.font = `900 ${size}px "Arial Narrow", Arial, sans-serif`;
    const tracked = ln.split('').join('  ');
    ctx.fillStyle = 'rgba(20,16,12,0.55)';
    ctx.fillText(tracked, 258, y + 5);
    ctx.fillStyle = accent;
    ctx.fillText(tracked, 254, y);
    // worn paint: knock out speckles along the letters
    ctx.fillStyle = 'rgba(228,220,200,0.5)';
    for (let k = 0; k < 40; k++) {
      ctx.fillRect(range(rng, 60, 452), y - size / 2 + range(rng, 0, size), 3, 2);
    }
  });
  // rust bleed under the board
  ctx.fillStyle = 'rgba(120,60,25,0.35)';
  for (let x = 40; x < 512; x += 46) ctx.fillRect(x, 246, 5, 10);
  const t = toTexture(c);
  return t;
}

// Vertical dusk gradient: deep indigo zenith -> burnt orange horizon.
export function makeSkyTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(4, 256);
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, '#141232');
  grad.addColorStop(0.35, '#2c1f52');
  grad.addColorStop(0.55, '#5c2b52');
  grad.addColorStop(0.68, '#a34a3a');
  grad.addColorStop(0.78, '#e2703a');
  grad.addColorStop(0.88, '#ff9a4d');
  grad.addColorStop(1.0, '#3a1e2e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 4, 256);
  const t = toTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

export function makeSunTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,240,210,1)');
  grad.addColorStop(0.25, 'rgba(255,200,120,0.95)');
  grad.addColorStop(0.6, 'rgba(255,150,70,0.35)');
  grad.addColorStop(1, 'rgba(255,130,50,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const t = toTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

export function makeWoodTexture(rng: RNG): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  ctx.fillStyle = '#8a6a42';
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 21) {
    ctx.fillStyle = `rgba(60,40,20,${range(rng, 0.2, 0.5).toFixed(2)})`;
    ctx.fillRect(0, y, 128, 2);
    for (let i = 0; i < 8; i++) {
      ctx.strokeStyle = `rgba(70,48,24,${range(rng, 0.2, 0.5).toFixed(2)})`;
      ctx.lineWidth = 1;
      const gy = y + rangeInt(rng, 3, 19);
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(40, gy + rangeInt(rng, -3, 3), 90, gy + rangeInt(rng, -3, 3), 128, gy);
      ctx.stroke();
    }
  }
  speckle(ctx, rng, 128, 128, 300, 0.25);
  return toTexture(c);
}

// Ribbed steel drum with a stenciled label band. Near-white base so the
// per-instance color tints still read (rust red, olive, gray...).
export function makeBarrelTexture(rng: RNG): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  ctx.fillStyle = '#d8d4cc';
  ctx.fillRect(0, 0, 128, 128);
  // vertical rib shading
  for (let x = 0; x < 128; x += 10) {
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(x, 0, 2, 128);
    ctx.fillStyle = 'rgba(255,255,255,0.20)';
    ctx.fillRect(x + 6, 0, 3, 128);
  }
  // rolled hoops
  for (const y of [26, 102]) {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(0, y, 128, 5);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(0, y + 5, 128, 2);
  }
  // stenciled label band
  ctx.fillStyle = 'rgba(240,236,226,0.92)';
  ctx.fillRect(14, 44, 100, 40);
  ctx.fillStyle = '#3a3f46';
  ctx.font = '900 22px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labels = ['OIL', 'FUEL', 'LUBE', 'WASTE', 'TAR'];
  ctx.fillText(labels[rangeInt(rng, 0, labels.length - 1)], 64, 58);
  ctx.font = '700 11px Arial, sans-serif';
  ctx.fillText('DUSKFALL DOCKS', 64, 74);
  // rust bleed from the top rim
  for (let i = 0; i < 30; i++) {
    ctx.fillStyle = `rgba(${rangeInt(rng, 110, 150)},60,25,${range(rng, 0.15, 0.4).toFixed(2)})`;
    ctx.fillRect(rangeInt(rng, 0, 126), rangeInt(rng, 0, 30), 2, rangeInt(rng, 6, 26));
  }
  speckle(ctx, rng, 128, 128, 350, 0.2);
  return toTexture(c);
}

// Weeds: alpha-tested crossed blades for concrete seams. 1-bit-ish alpha.
export function makeWeedTexture(rng: RNG): THREE.CanvasTexture {
  const [c, ctx] = canvas(64, 64);
  ctx.clearRect(0, 0, 64, 64);
  for (let i = 0; i < 9; i++) {
    const x0 = 8 + rng() * 48;
    const lean = (rng() - 0.5) * 26;
    const h = 26 + rng() * 34;
    const w = 3 + rng() * 3;
    const g = rangeInt(rng, 60, 110);
    ctx.fillStyle = `rgb(${Math.round(g * 0.55)},${g},${Math.round(g * 0.4)})`;
    ctx.beginPath();
    ctx.moveTo(x0 - w / 2, 64);
    ctx.quadraticCurveTo(x0 + lean * 0.4, 64 - h * 0.6, x0 + lean, 64 - h);
    ctx.lineTo(x0 + w / 2, 64);
    ctx.closePath();
    ctx.fill();
  }
  const t = toTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// Tangent-space normal map from a smooth noise heightfield (water).
// NoColorSpace — three.js expects raw normal data here.
export function makeWaterNormalTexture(rng: RNG): THREE.CanvasTexture {
  const S = 128;
  const [c, ctx] = canvas(S, S);
  const img = ctx.createImageData(S, S);
  const p1 = rng() * 10, p2 = rng() * 10, p3 = rng() * 10;
  const h = (x: number, y: number): number => {
    const u = x / S, v = y / S;
    return Math.sin(u * 12.6 + p1) * Math.cos(v * 9.4 + p2) * 0.5
      + Math.sin(u * 25.1 + v * 17.3 + p3) * 0.3
      + Math.sin(u * 47.0 - v * 39.0 + p1 * 2.0) * 0.2;
  };
  const e = 1 / S;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) / (2 * e * S) * 2.2;
      const dy = (h(x, y + 1) - h(x, y - 1)) / (2 * e * S) * 2.2;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const i = (y * S + x) * 4;
      img.data[i] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      img.data[i + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      img.data[i + 2] = Math.round(inv * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

// ================= Wave 4: PBR surface maps =================
// Painters below record a heightfield alongside the diffuse canvas (same
// loops, same rng draws where feasible), then derive a tangent-space normal
// map (wrapped Sobel) and a roughness map from that height/detail painting.
// All derived maps are linear (NoColorSpace) — never pass them through
// toTexture(), which stamps SRGB.

export interface SurfaceMaps {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

type HeightField = Float32Array;

function toDataTexture(c: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

function hRect(h: HeightField, S: number, x: number, y: number, w: number, hh: number, v: number): void {
  const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(S, Math.ceil(x + w)), y1 = Math.min(S, Math.ceil(y + hh));
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) h[yy * S + xx] = v;
  }
}

function hBlotch(h: HeightField, S: number, cx: number, cy: number, r: number, v: number): void {
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(S - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(S - 1, Math.ceil(cy + r));
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      const d = Math.hypot(xx - cx, yy - cy) / r;
      if (d >= 1) continue;
      const t = (1 - d * d) * 0.9;
      const i = yy * S + xx;
      h[i] += (v - h[i]) * t;
    }
  }
}

function hLine(h: HeightField, S: number, x0: number, y0: number, x1: number, y1: number, v: number): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + (x1 - x0) * (i / steps));
    const y = Math.round(y0 + (y1 - y0) * (i / steps));
    if (x < 0 || y < 0 || x >= S || y >= S) continue;
    h[y * S + x] = v;
    if (x + 1 < S) h[y * S + x + 1] = v;
    if (y + 1 < S) h[(y + 1) * S + x] = v;
  }
}

// Wrapped Sobel -> tangent-space normal map. Same green-channel convention
// as makeWaterNormalTexture (canvas-space dy negated).
export function heightToNormalMap(h: HeightField, S: number, strength: number): THREE.CanvasTexture {
  const [c, ctx] = canvas(S, S);
  const img = ctx.createImageData(S, S);
  const at = (x: number, y: number): number => h[(((y + S) % S) * S) + ((x + S) % S)];
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const i = (y * S + x) * 4;
      img.data[i] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      img.data[i + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      img.data[i + 2] = Math.round(inv * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return toDataTexture(c);
}

// Roughness from the same heightfield: value = atZero + (atOne - atZero) * h.
export function heightToRoughnessMap(h: HeightField, S: number, atZero: number, atOne: number): THREE.CanvasTexture {
  const [c, ctx] = canvas(S, S);
  const img = ctx.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    let v = atZero + (atOne - atZero) * h[i];
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    const b = Math.round(v * 255);
    const j = i * 4;
    img.data[j] = b;
    img.data[j + 1] = b;
    img.data[j + 2] = b;
    img.data[j + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return toDataTexture(c);
}

// Brick at 512px (Wave 4): course size doubled vs the 256px painter so the
// world-space brick size is unchanged. Bricks sit high (0.8), mortar low
// (0.22); per-brick grime (same rng value as the diffuse overlay) dents the
// height slightly. Roughness: mortar ~0.94, brick faces ~0.79-0.83.
export function makeBrickMaps(rng: RNG, sign: string | null): SurfaceMaps {
  const S = 512;
  const [c, ctx] = canvas(S, S);
  const h: HeightField = new Float32Array(S * S).fill(0.22);
  ctx.fillStyle = '#7a3b26';
  ctx.fillRect(0, 0, S, S);
  const bh = 32, bw = 84;
  for (let y = 0; y < S; y += bh) {
    const off = (y / bh) % 2 === 0 ? 0 : bw / 2;
    for (let x = -bw; x < S + bw; x += bw) {
      const r = rangeInt(rng, 100, 140);
      ctx.fillStyle = `rgb(${r},${rangeInt(rng, 48, 66)},${rangeInt(rng, 32, 44)})`;
      ctx.fillRect(x + off + 2, y + 2, bw - 4, bh - 4);
      const ga = range(rng, 0, 0.18);
      ctx.fillStyle = `rgba(0,0,0,${ga.toFixed(2)})`;
      ctx.fillRect(x + off + 2, y + 2, bw - 4, bh - 4);
      hRect(h, S, x + off + 2, y + 2, bw - 4, bh - 4, 0.8 - ga * 0.8);
    }
  }
  speckle(ctx, rng, S, S, 3600, 0.25);
  if (sign) {
    ctx.fillStyle = 'rgba(232,222,200,0.92)';
    ctx.fillRect(16, 176, 480, 160);
    hRect(h, S, 16, 176, 480, 160, 0.5);
    ctx.fillStyle = '#23304a';
    ctx.font = 'bold 60px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const words = sign.split(' ');
    if (sign.length > 16 && words.length > 1) {
      const mid = Math.ceil(words.length / 2);
      ctx.fillText(words.slice(0, mid).join(' '), 256, 224);
      ctx.fillText(words.slice(mid).join(' '), 256, 288);
    } else {
      ctx.fillText(sign, 256, 256);
    }
    speckle(ctx, rng, S, S, 2000, 0.35);
  }
  return {
    map: toTexture(c),
    normalMap: heightToNormalMap(h, S, 2.4),
    roughnessMap: heightToRoughnessMap(h, S, 1.0, 0.74),
  };
}

// Asphalt at 512px (Wave 4): same painting recipe as makeAsphaltTexture,
// scaled up. Blotches push height down/up, cracks are carved lines, tire
// bands are polished flat. Roughness rides the heightfield (~0.88-1.0).
export function makeAsphaltMaps(rng: RNG): SurfaceMaps {
  const S = 512;
  const [c, ctx] = canvas(S, S);
  const h: HeightField = new Float32Array(S * S).fill(0.5);
  ctx.fillStyle = '#333336';
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 14; i++) {
    const x = rng() * S, y = rng() * S, r = 44 + rng() * 120;
    const dark = rng() < 0.6;
    const g = ctx.createRadialGradient(x, y, 2, x, y, r);
    g.addColorStop(0, dark ? 'rgba(12,12,14,0.35)' : 'rgba(96,96,102,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    hBlotch(h, S, x, y, r, dark ? 0.4 : 0.6);
  }
  speckle(ctx, rng, S, S, 10400, 0.5);
  for (let i = 0; i < 2000; i++) {
    const g = rangeInt(rng, 90, 130);
    ctx.fillStyle = `rgba(${g},${g},${g + 6},0.5)`;
    ctx.fillRect(rangeInt(rng, 0, S - 1), rangeInt(rng, 0, S - 1), 2, 2);
  }
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 8; i++) {
    let x = rangeInt(rng, 0, S), y = rangeInt(rng, 0, S);
    const pts: Array<[number, number]> = [[x, y]];
    for (let s = 0; s < 7; s++) {
      x += rangeInt(rng, -36, 36);
      y += rangeInt(rng, -36, 36);
      pts.push([x, y]);
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let s = 1; s < pts.length; s++) ctx.lineTo(pts[s][0], pts[s][1]);
    ctx.stroke();
    for (let s = 1; s < pts.length; s++) hLine(h, S, pts[s - 1][0], pts[s - 1][1], pts[s][0], pts[s][1], 0.12);
  }
  ctx.fillStyle = 'rgba(10,10,12,0.16)';
  for (let i = 0; i < 5; i++) {
    const y = rng() * S;
    const bh = 8 + rng() * 14;
    ctx.fillRect(0, y, S, bh);
    hRect(h, S, 0, y, S, bh, 0.44);
  }
  ctx.fillStyle = 'rgba(210,190,120,0.20)';
  for (let i = 0; i < 4; i++) ctx.fillRect(40 + i * 120, 400, 52, 10);
  return {
    map: toTexture(c),
    normalMap: heightToNormalMap(h, S, 1.4),
    roughnessMap: heightToRoughnessMap(h, S, 1.0, 0.88),
  };
}

// Concrete with recessed expansion joints (low height ring at the tile edge,
// which is exactly where the diffuse strokes its joint lines).
export function makeConcreteMaps(rng: RNG): SurfaceMaps {
  const S = 128;
  const [c, ctx] = canvas(S, S);
  const h: HeightField = new Float32Array(S * S).fill(0.62);
  ctx.fillStyle = '#8d8d90';
  ctx.fillRect(0, 0, S, S);
  speckle(ctx, rng, S, S, 1000, 0.3);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, S, S);
  hRect(h, S, 0, 0, S, 2, 0.15);
  hRect(h, S, 0, S - 2, S, 2, 0.15);
  hRect(h, S, 0, 0, 2, S, 0.15);
  hRect(h, S, S - 2, 0, 2, S, 0.15);
  return {
    map: toTexture(c),
    normalMap: heightToNormalMap(h, S, 1.2),
    roughnessMap: heightToRoughnessMap(h, S, 0.98, 0.84),
  };
}

// Corrugated metal: height is the rib profile (deterministic per column,
// matching the diffuse shadow/highlight placement); rust streaks are pitted
// (lower) and rougher (0.85 vs 0.5 painted metal) — roughness painted on its
// own canvas in the same loop, reusing the streak rects.
export function makeCorrugatedMaps(rng: RNG): SurfaceMaps {
  const S = 128;
  const [c, ctx] = canvas(S, S);
  const [rc, rctx] = canvas(S, S);
  const h: HeightField = new Float32Array(S * S);
  const prof = [0.25, 0.3, 0.45, 0.65, 0.85, 1.0, 0.9, 0.55];
  rctx.fillStyle = 'rgb(128,128,128)';
  rctx.fillRect(0, 0, S, S);
  for (let x = 0; x < S; x += 8) {
    const g = rangeInt(rng, 195, 235);
    ctx.fillStyle = `rgb(${g},${g},${g})`;
    ctx.fillRect(x, 0, 8, S);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(x, 0, 2, S);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(x + 5, 0, 2, S);
    for (let px = 0; px < 8; px++) hRect(h, S, x + px, 0, 1, S, prof[px]);
  }
  for (let i = 0; i < 26; i++) {
    const sx = rangeInt(rng, 0, 126), sy = rangeInt(rng, 0, 100), sh = rangeInt(rng, 8, 28);
    ctx.fillStyle = `rgba(${rangeInt(rng, 120, 170)},60,20,${range(rng, 0.1, 0.3).toFixed(2)})`;
    ctx.fillRect(sx, sy, 2, sh);
    rctx.fillStyle = 'rgb(217,217,217)';
    rctx.fillRect(sx, sy, 2, sh);
    hRect(h, S, sx, sy, 2, sh, 0.3);
  }
  return {
    map: toTexture(c),
    normalMap: heightToNormalMap(h, S, 2.6),
    roughnessMap: toDataTexture(rc),
  };
}

// Fake-AO helpers: a vertical grime gradient (dark at the canvas bottom,
// which flipY maps to v=0 = the base of a PlaneGeometry) and a soft radial
// AO disc. Both are plain black-with-alpha maps for MeshBasicMaterial.
export function makeGrimeGradientTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(16, 128);
  const g = ctx.createLinearGradient(0, 128, 0, 0);
  g.addColorStop(0, 'rgba(8,6,5,0.62)');
  g.addColorStop(0.55, 'rgba(8,6,5,0.28)');
  g.addColorStop(1, 'rgba(8,6,5,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 16, 128);
  const t = toTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// ================= Wave 5: glow / neon helpers =================
// Soft radial falloff (white core -> transparent edge). Used for lamp light
// pools, neon halos and wet streak reflections — all additive, so the map's
// alpha shape is what matters; tint comes from vertex colors / material color.
export function makeGlowTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.16)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = toTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// White block lettering on transparency — the caller tints it (cyan, magenta,
// amber...) via vertex colors, so one texture serves every neon sign.
export function makeNeonSignTexture(lines: string[]): THREE.CanvasTexture {
  const [c, ctx] = canvas(512, 128);
  ctx.clearRect(0, 0, 512, 128);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const n = lines.length;
  lines.forEach((ln, i) => {
    const size = n > 1 ? 44 : 62;
    const y = (128 / (n + 1)) * (i + 1);
    ctx.font = `900 ${size}px "Arial Narrow", Arial, sans-serif`;
    const tracked = ln.split('').join('  ');
    ctx.shadowColor = 'rgba(255,255,255,0.9)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(tracked, 256, y);
    ctx.fillText(tracked, 256, y);
  });
  const t = toTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

export function makeAODiscTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  g.addColorStop(0, 'rgba(5,4,6,0.55)');
  g.addColorStop(0.7, 'rgba(5,4,6,0.32)');
  g.addColorStop(1, 'rgba(5,4,6,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = toTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}
