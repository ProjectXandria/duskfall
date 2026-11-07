// DUSKFALL beauty-stills capture — re-shoots the required stills without
// re-running the full smoke gate (gameplay assertions live in smoke.mjs).
// Boots fresh per tier, warps to the canonical poses, captures, exits.
// Usage: node scripts/stills.mjs [--tier desktop|mobile|both] [--only a,b,c]
//
// Wave 5 finisher: the FRONT and COP shots are TRUE close-ups. The follow
// boom cannot get closer than ~5 m, so those two poses pin the camera via
// the QA-only __game.setCamOverride hook (null in gameplay) at ~2.5 m,
// front three-quarter, sun on the face. The HUD close-up is a CDP clip of
// the .df-topright element (Playwright's locator screenshot times out
// waiting for "stability" under SwiftShader).
import { chromium } from '@playwright/test';
import { spawn } from 'child_process';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import net from 'net';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = join(ROOT, 'qa', 'screenshots');
mkdirSync(SHOTS, { recursive: true });

const argOf = (flag) => (process.argv.includes(flag)
  ? process.argv[process.argv.indexOf(flag) + 1]
  : null);
const tierArg = argOf('--tier') || 'both';
const tiers = tierArg === 'both' ? ['desktop', 'mobile'] : [tierArg];
const ONLY = argOf('--only') ? new Set(argOf('--only').split(',')) : null;
const want = (name) => !ONLY || ONLY.has(name);
const VIEWPORT = {
  desktop: { width: 1280, height: 720 },
  mobile: { width: 960, height: 540 },
};

async function waitForPort(port, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://localhost:${port}/`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('vite server did not come up');
}

async function runTier(tier, port) {
  const browser = await chromium.launch({
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  });
  const page = await browser.newPage({ viewport: VIEWPORT[tier] });
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const cdp = await page.context().newCDPSession(page);
  const shot = async (name) => {
    const path = join(SHOTS, `${name}-${tier}.png`);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    writeFileSync(path, Buffer.from(data, 'base64'));
    console.log(`shot: ${name}-${tier}.png`);
  };
  const shotHud = async () => {
    const rect = await ev(() => {
      const el = document.querySelector('.df-topright');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    if (!rect) { console.log(`WARN: .df-topright not found for ${tier}`); return; }
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png', fromSurface: true,
      clip: { ...rect, scale: 1 },
    });
    writeFileSync(join(SHOTS, `hud-closeup-${tier}.png`), Buffer.from(data, 'base64'));
    console.log(`shot: hud-closeup-${tier}.png`);
  };
  const waitFrames = async (n) => {
    const f0 = await ev(() => window.__game.frames());
    const start = Date.now();
    while (Date.now() - start < 240000) {
      const f = await ev(() => window.__game.frames());
      if (f - f0 >= n) return;
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error('frame wait timed out');
  };

  try {
    await page.goto(`http://localhost:${port}/?tier=${tier}`, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__game !== undefined, null, { timeout: 30000 });
    await waitFrames(10);
    // Dismiss the click-to-lock banner (same as the smoke harness): on the
    // fast mobile tier it is still up for the early poses and crosses the
    // close-ups' faces.
    const vp = VIEWPORT[tier];
    await page.mouse.click(vp.width / 2, vp.height / 2);
    await waitFrames(2);
    // No combat anywhere near a fresh spawn; clear hostiles anyway so no
    // tracer can ever sit in a captured frame (the Wave 3 streak lesson).
    await ev(() => window.__game.npcs.clearAllHostiles());

    // 1. docks at dusk, wide
    if (want('docks-dusk')) {
      await ev(() => { window.__game.warp(-10, 42); window.__game.player.yaw = 0; });
      await waitFrames(6);
      await shot('docks-dusk');
    }

    // 2. character close-up, LIT back + rim (Wave 4 semantics: the camera
    //    sees the sunlit back, never a black silhouette)
    if (want('character-closeup')) {
      await ev(() => {
        const g = window.__game;
        g.warp(10, 30);
        g.player.yaw = Math.atan2(0.46, -0.89);
      });
      await waitFrames(6);
      await shot('character-closeup');
    }

    // 2b. dialogue framing: Vic (NPC + quest giver) in frame
    if (want('character-vic')) {
      await ev(() => {
        const g = window.__game;
        g.warp(-35.2, -15.2);
        g.player.yaw = Math.atan2(-38 - -35.2, -18 - -15.2);
      });
      await waitFrames(6);
      await shot('character-vic');
    }

    // 2c. Wave 5 headline: FRONT three-quarter CLOSE-UP of the new player
    //     model. Model facing = sun azimuth rotated 0.55 rad (three-quarter
    //     with the face still sunlit); camera pinned ~2.6 m out on that
    //     facing, slightly to the side, at head height.
    if (want('character-front')) {
      await ev(() => {
        const g = window.__game;
        g.warp(10, 30);
        g.player.yaw = Math.PI;
        const L = [-0.46, 0.887]; // horizontal sun azimuth (sun at (-140,45,270))
        const th = 0.55, c = Math.cos(th), s = Math.sin(th);
        const F = [L[0] * c + L[1] * s, -L[0] * s + L[1] * c]; // model facing (x,z)
        g.setShotYaw(Math.atan2(F[0], F[1]));
        const perp = [F[1], -F[0]];
        g.setCamOverride({
          pos: [10 + F[0] * 2.6 + perp[0] * 0.85, 1.5, 30 + F[1] * 2.6 + perp[1] * 0.85],
          look: [10, 1.22, 30],
        });
      });
      await waitFrames(5);
      await shot('character-front');
      await ev(() => {
        window.__game.setShotYaw(null);
        window.__game.setCamOverride(null);
      });
    }

    // 2d. Wave 5 headline: FRONT three-quarter CLOSE-UP of a cop (uniform +
    //     cap + badge). Cops hold a standoff distance and face the player,
    //     so there is no "settle near the player" to wait for: take the
    //     first blip, and pin the camera ~2.3 m in front of the cop on the
    //     cop->player axis.
    if (want('character-cop')) {
      await ev(() => {
        const g = window.__game;
        g.warp(0, 20);
        g.player.yaw = Math.PI;
        g.npcs.setWanted(2);
        g.npcs.spawnCops(1, g.player.position);
      });
      await waitFrames(8);
      let cop = null;
      for (let i = 0; i < 10 && !cop; i++) {
        cop = await ev(() => {
          const g = window.__game;
          const b = g.npcs.radarBlips().find((x) => x.kind === 'cop');
          if (!b) return null;
          const pp = g.player.position;
          return { x: b.x, z: b.z, px: pp.x, pz: pp.z };
        });
        if (!cop) await waitFrames(3);
      }
      if (cop) {
        await ev((c) => {
          const g = window.__game;
          let dx = c.px - c.x, dz = c.pz - c.z;
          const len = Math.hypot(dx, dz) || 1;
          dx /= len; dz /= len;
          const px = -dz, pz = dx;
          g.setCamOverride({
            pos: [c.x + dx * 2.3 + px * 0.8, 1.5, c.z + dz * 2.3 + pz * 0.8],
            look: [c.x, 1.26, c.z],
          });
        }, cop);
        await waitFrames(3);
        await shot('character-cop');
        await ev(() => window.__game.setCamOverride(null));
      } else {
        console.log(`WARN: no cop blip found for ${tier}; character-cop-${tier}.png not captured`);
      }
      await ev(() => window.__game.npcs.clearAllHostiles());
    }

    // 3. lamp-lit evening along the pier
    if (want('pier-lamps')) {
      await ev(() => { window.__game.warp(30, 45); window.__game.player.yaw = -Math.PI / 2; });
      await waitFrames(6);
      await shot('pier-lamps');
    }

    // 3b. burning wreck on the pier + far-shore traffic behind it
    if (want('life-fire')) {
      await ev(() => {
        const g = window.__game;
        g.warp(19, 43);
        g.player.yaw = Math.atan2(26 - 19, 51 - 43);
      });
      await waitFrames(6);
      await shot('life-fire');
    }

    // 3c. the police car by warehouse 1
    if (want('life-police')) {
      await ev(() => {
        const g = window.__game;
        g.warp(-37, -9);
        g.player.yaw = Math.atan2(-44 - -37, -16 - -9);
      });
      await waitFrames(6);
      await shot('life-police');
    }

    // 4. HUD close-up (CDP clip of the top-right HUD cluster)
    if (want('hud-closeup')) await shotHud();

    console.log(`[${tier}] console errors: ${errors.length}`);
    errors.forEach((e) => console.log(`  ${e}`));
  } finally {
    await browser.close().catch(() => {});
  }
}

async function main() {
  const PORT = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port; s.close(() => resolve(p));
    });
  });
  const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT, stdio: 'ignore', shell: true, detached: true,
  });
  try {
    await waitForPort(PORT);
    for (const tier of tiers) {
      console.log(`--- stills: ${tier} ---`);
      await runTier(tier, PORT);
    }
  } finally {
    try { process.kill(-vite.pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

main().catch((e) => { console.error(e); process.exit(2); });
