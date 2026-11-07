// DUSKFALL smoke gate (frame-driven: robust under software GL).
// Checks: spawn / walk / shoot / dialogue / quest accept, zero console errors,
// draw-call budget per tier, screenshots.
// Usage: node scripts/smoke.mjs [--tier desktop|mobile|both]
import { chromium } from '@playwright/test';
import { spawn } from 'child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import net from 'net';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = join(ROOT, 'qa', 'screenshots');
mkdirSync(SHOTS, { recursive: true });

const tierArg = process.argv.includes('--tier')
  ? process.argv[process.argv.indexOf('--tier') + 1]
  : 'both';
const tiers = tierArg === 'both' ? ['desktop', 'mobile'] : [tierArg];
const BUDGET = { desktop: 400, mobile: 150 };

// Incremental report: each tier's gameplay gate is written to disk the
// moment its checks complete, so a browser death during the (heavy, purely
// cosmetic) screenshot phase can never void a passed gate.
const results = [];
function writeReport() {
  // Merge with any tiers already on disk so split runs (--tier desktop,
  // then --tier mobile) compose into one report instead of overwriting.
  let merged = results;
  try {
    const prev = JSON.parse(readFileSync(join(ROOT, 'qa', 'smoke-report.json'), 'utf8'));
    const done = new Set(results.map((r) => r.tier));
    merged = [...results, ...prev.results.filter((r) => !done.has(r.tier))];
  } catch { /* first write */ }
  writeFileSync(join(ROOT, 'qa', 'smoke-report.json'), JSON.stringify({
    at: new Date().toISOString(), results: merged,
  }, null, 2));
}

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
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`[console.error] ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));
  const ev = (fn, arg) => page.evaluate(fn, arg);

  const out = { tier, errors, checks: {}, notes: [] };
  results.push(out);
  const cdp = await page.context().newCDPSession(page);
  async function shot(path, locator) {
    try {
      if (locator) await locator.screenshot({ path, timeout: 15000 });
      else await page.screenshot({ path, timeout: 15000, animations: 'disabled' });
    } catch {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path, Buffer.from(data, 'base64'));
      out.notes.push(`cdp-fallback used for ${path}`);
    }
  }
  // Frame-driven wait: robust when fps is ~1 under swiftshader.
  async function waitFrames(n, timeoutMs = 60000) {
    const f0 = await ev(() => window.__game.frames());
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const f = await ev(() => window.__game.frames());
      if (f - f0 >= n) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return false;
  }
  const state = () => ev(() => window.__game.state());

  try {
    await page.goto(`http://localhost:${port}/?tier=${tier}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__game !== undefined, null, { timeout: 30000 });
    // Wave 4 harness tuning: the desktop tier costs seconds per frame under
    // SwiftShader (post chain + reflection), so settle waits are trimmed to
    // the minimum that still presents the posed scene. All behavioral
    // assertions (movement / ammo / dialogue state) are unchanged.
    await waitFrames(12);
    const st0 = await state();
    out.checks.spawn = st0 && st0.hp > 0 && !st0.dead;
    out.checks.spawnPos = st0.pos;

    // Focus + walk: hold W across real frames, verify input reaches the game.
    // Under SwiftShader (~1fps) a fixed frame count may never elapse in the
    // timeout, so the assertion is on MOVEMENT while W is held, not frames.
    await page.mouse.click(480, 270);
    await page.keyboard.down('KeyW');
    await waitFrames(5);
    const axes = await ev(() => ({ ...window.__game.input.axes }));
    out.checks.inputReachesGame = axes.z === 1;
    const pA = (await state()).pos;
    const fA = await ev(() => window.__game.frames());
    await waitFrames(45, 120000);
    await page.keyboard.up('KeyW');
    const pB = (await state()).pos;
    out.checks.walkFrames = (await ev(() => window.__game.frames())) - fA;
    const moved = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
    out.checks.walk = moved > 1.5;
    out.checks.walkDist = Math.round(moved * 10) / 10;

    // Shoot: debugFire until ammo drops (semi-auto: release between shots)
    let ammo0 = (await state()).ammo;
    let shotOk = false;
    for (let i = 0; i < 6 && !shotOk; i++) {
      await ev(() => window.__game.debugFire());
      await waitFrames(8, 20000);
      shotOk = (await state()).ammo < ammo0;
    }
    out.checks.shoot = shotOk;
    out.checks.ammo = [ammo0, (await state()).ammo];

    // Quest: warp to Vic, E to open dialogue, advance until q1 accepted + closed
    await ev(() => window.__game.warp(-36, -16));
    await waitFrames(10);
    let dlgOpened = false;
    for (let i = 0; i < 6 && !dlgOpened; i++) {
      await page.keyboard.press('KeyE');
      await waitFrames(4, 15000);
      dlgOpened = await ev(() => window.__game.dialogue.isOpen());
    }
    out.checks.dialogue = dlgOpened;
    let accepted = false;
    for (let i = 0; i < 30 && !accepted; i++) {
      const s = await state();
      const open = await ev(() => window.__game.dialogue.isOpen());
      if (s.activeQuest === 'q1' && !open) { accepted = true; break; }
      await page.keyboard.press('KeyE');
      await waitFrames(4, 15000);
    }
    const st3 = await state();
    out.checks.questAccepted = st3.activeQuest === 'q1';
    out.checks.objective = st3.objective;
    out.checks.gangCount = st3.counts.gang;

    // Wave 4: clear combat before the beauty shots. The "yellow streak" in
    // the Wave 3 wide shot was a live tracer frozen in the captured frame
    // (gang fire near the docks) — no hostiles, no tracers, clean stills.
    await ev(() => window.__game.npcs.clearAllHostiles());
    await waitFrames(6);

    // Perf snapshot at the canonical docks pose, taken BEFORE the screenshot
    // phase: under SwiftShader the shared sandbox box has killed the browser
    // mid-screenshots twice, and the gameplay gate must not die with it.
    await ev(() => { window.__game.warp(-10, 42); window.__game.player.yaw = 0; });
    await waitFrames(3);
    out.checks.draws = await ev(() => window.__game.draws());
    out.checks.tris = await ev(() => window.__game.tris());
    out.finalState = await state();
    writeReport(); // gameplay gate is on disk from here on

    // ---- screenshots at full res (best-effort: a dead browser here costs
    // stills, never the gate) ----
    try {
      await page.setViewportSize({ width: 1280, height: 720 });
      await waitFrames(5);
      // 1. docks at dusk, wide: face south over the water (yaw=0 -> +z)
      await ev(() => { window.__game.warp(-10, 42); window.__game.player.yaw = 0; });
      await waitFrames(5);
      await shot(join(SHOTS, `docks-dusk-${tier}.png`));
      // 2. character close-up, LIT: on the pier, player facing away from the
      //    sun so the camera sees the sunlit back + rim (no more black shots).
      //    Sun azimuth ~ (-140, 270) -> face (0.46, -0.89): yaw = atan2(0.46, -0.89).
      await ev(() => {
        const g = window.__game;
        g.warp(10, 30);
        g.player.yaw = Math.atan2(0.46, -0.89);
      });
      await waitFrames(5);
      await shot(join(SHOTS, `character-closeup-${tier}.png`));
      // 2b. dialogue framing: face Vic (NPC + quest giver in frame)
      await ev(() => {
        const g = window.__game;
        g.warp(-35.2, -15.2);
        const dx = -38 - -35.2, dz = -18 - -15.2;
        g.player.yaw = Math.atan2(dx, dz);
      });
      await waitFrames(5);
      await shot(join(SHOTS, `character-vic-${tier}.png`));
      // 2c. Wave 5 headline: FRONT three-quarter of the new player model,
      //     sun on the face (camera south, model held at 3/4 via shot-yaw)
      await ev(() => {
        const g = window.__game;
        g.warp(10, 30);
        g.player.yaw = Math.PI;
        g.setShotYaw(0.65);
      });
      await waitFrames(5);
      await shot(join(SHOTS, `character-front-${tier}.png`));
      await ev(() => window.__game.setShotYaw(null));
      // 2d. Wave 5: FRONT three-quarter of a cop (uniform + cap + badge):
      //     spawn one, warp just south of it so it turns to face the camera
      await ev(() => {
        const g = window.__game;
        g.warp(0, 20);
        g.player.yaw = Math.PI;
        g.npcs.setWanted(2);
        g.npcs.spawnCops(1, g.player.position);
      });
      await waitFrames(8, 30000);
      const cop = await ev(() => window.__game.npcs.radarBlips().find((b) => b.kind === 'cop'));
      if (cop) {
        await ev((c) => {
          const g = window.__game;
          g.warp(c.x, c.z + 9.5);
          g.player.yaw = Math.PI;
        }, cop);
        await waitFrames(5);
        await shot(join(SHOTS, `character-cop-${tier}.png`));
      }
      await ev(() => window.__game.npcs.clearAllHostiles());
      // 3b. Wave 5 life: the burning wreck on the pier (fire + smoke), with
      //     the far-shore traffic band across the water behind it
      await ev(() => {
        const g = window.__game;
        g.warp(19, 43);
        g.player.yaw = Math.atan2(26 - 19, 51 - 43);
      });
      await waitFrames(5);
      await shot(join(SHOTS, `life-fire-${tier}.png`));
      // 3. lamp-lit evening: along the pier, facing west toward the cranes
      await ev(() => { window.__game.warp(30, 45); window.__game.player.yaw = -Math.PI / 2; });
      await waitFrames(5);
      await shot(join(SHOTS, `pier-lamps-${tier}.png`));
      // 4. HUD close-up via element screenshot
      await shot(join(SHOTS, `hud-closeup-${tier}.png`), page.locator('.df-topright'));
    } catch (e) {
      out.notes.push(`screenshot phase failed: ${String(e).split('\n')[0]}`);
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return out;
}

async function main() {
  // Grab a genuinely free port first: never test against a stale server.
  const PORT = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port; s.close(() => resolve(p));
    });
  });
  // detached:true + group kill: shell:true leaves orphaned vite servers otherwise.
  const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT, stdio: 'ignore', shell: true, detached: true,
  });
  try {
    await waitForPort(PORT);
    for (const tier of tiers) {
      console.log(`--- smoke: ${tier} ---`);
      try {
        await runTier(tier, PORT);
      } catch (e) {
        // A hard crash (e.g. browser killed under sandbox memory pressure)
        // fails THIS tier in the report instead of voiding the whole run.
        if (!results.some((r) => r.tier === tier)) {
          results.push({ tier, errors: [`harness crash: ${String(e).split('\n')[0]}`], checks: {}, notes: [] });
        } else {
          results.find((r) => r.tier === tier).errors.push(`harness crash: ${String(e).split('\n')[0]}`);
        }
        writeReport();
      }
    }
  } finally {
    try { process.kill(-vite.pid, 'SIGKILL'); } catch { /* already gone */ }
  }
  writeReport();
  let failed = false;
  for (const r of results) {
    console.log(`\n== ${r.tier} ==`);
    for (const [k, v] of Object.entries(r.checks)) console.log(`  ${k}: ${JSON.stringify(v)}`);
    if (r.notes.length) r.notes.forEach((n) => console.log(`  note: ${n}`));
    console.log(`  console errors: ${r.errors.length}`);
    r.errors.slice(0, 10).forEach((e) => console.log(`    ${e}`));
    for (const m of ['spawn', 'inputReachesGame', 'walk', 'shoot', 'dialogue', 'questAccepted']) {
      if (!r.checks[m]) { console.log(`  GATE FAIL: ${m}`); failed = true; }
    }
    if (r.errors.length > 0) { console.log('  GATE FAIL: console errors'); failed = true; }
    const budget = BUDGET[r.tier];
    if (typeof r.checks.draws === 'number') {
      if (r.checks.draws > budget) { console.log(`  GATE FAIL: draws ${r.checks.draws} > ${budget}`); failed = true; }
      else console.log(`  draws ${r.checks.draws} <= ${budget} OK`);
    }
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
