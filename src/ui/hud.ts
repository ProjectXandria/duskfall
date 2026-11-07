import type { Vector3 } from 'three';
import type { EventBus } from '../core/types';
import type { Input } from '../core/input';
import type { GameClock, RPGAPI } from '../rpg/rpg';
import type { QuestAPI } from '../rpg/quests';
import type { PlayerAPI } from '../player/index';
import type { CombatAPI } from '../combat/index';
import type { NPCSystemAPI } from '../npcs/index';

// ---------------------------------------------------------------------------
// HUD: GTA-III-style DOM overlay into #hud.
//  - mission tracker top-left (quest title + objectiveText)
//  - top-right: clock, cash, weapon + ammo, health bar (+XP bar), wanted stars
//  - bottom-left: circular canvas radar minimap @ 4Hz (player arrow, N,
//    objective amber diamond, giver yellow !)
//  - center dot crosshair, damage vignette, toasts, E-prompt, lock hint.
//
// DEVIATIONS (see HANDOFF.md):
//  - deps take questsProvider: () => QuestAPI | null instead of a direct
//    quests dep (breaks the hud<->quests creation cycle).
//  - Minimap is a player-centered radar (90 m range); it does not need the
//    world. NPC dots are NOT drawn: NPCSystemAPI exposes no positions.
//    (Suggested one-liner for the NPC stream: npcRadar() -> {x,z,kind}[].)
// ---------------------------------------------------------------------------

export interface HUDDeps {
  player: PlayerAPI;
  combat: CombatAPI;
  rpg: RPGAPI;
  npcs: NPCSystemAPI;
  questsProvider: () => QuestAPI | null;
  clock: GameClock;
  input: Input;
  events: EventBus;
}

export interface HUDApi {
  update(dt: number): void;
  toast(text: string): void;
  setObjectiveMarker(pos: Vector3 | null): void;
  setGiverMarker(pos: Vector3 | null): void;
}

const MM_SIZE = 140;
const MM_RADIUS = 64;
const MM_RANGE_M = 90; // radar range in meters

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function createHUD(deps: HUDDeps): HUDApi {
  const { player, combat, rpg, npcs, questsProvider, clock, input, events } =
    deps;

  let root = document.getElementById('hud');
  if (!root) {
    root = document.createElement('div');
    root.id = 'hud';
    document.body.appendChild(root);
  }
  const hudRoot = root;

  hudRoot.innerHTML =
    '<div class="df-vignette"></div>' +
    '<div class="df-topleft"><div class="df-quest-title"></div>' +
    '<div class="df-quest-obj"></div></div>' +
    '<div class="df-topright"><div class="df-clock"></div>' +
    '<div class="df-cash"></div><div class="df-weapon"></div>' +
    '<div class="df-healthbar"><div class="df-healthfill"></div></div>' +
    '<div class="df-xpbar"><div class="df-xpfill"></div></div>' +
    '<div class="df-stars"></div></div>' +
    '<canvas class="df-minimap" width="' +
    MM_SIZE +
    '" height="' +
    MM_SIZE +
    '"></canvas>' +
    '<div class="df-crosshair"></div>' +
    '<div class="df-prompt hidden"></div>' +
    '<div class="df-toasts"></div>' +
    '<div class="df-lockhint hidden">CLICK TO LOCK MOUSE</div>';

  const q = (sel: string): HTMLElement => {
    const el = hudRoot.querySelector(sel);
    if (!el) throw new Error(`HUD: missing node ${sel}`);
    return el as HTMLElement;
  };
  const titleEl = q('.df-quest-title');
  const objEl = q('.df-quest-obj');
  const clockEl = q('.df-clock');
  const cashEl = q('.df-cash');
  const weaponEl = q('.df-weapon');
  const healthFill = q('.df-healthfill');
  const xpFill = q('.df-xpfill');
  const starsEl = q('.df-stars');
  const promptEl = q('.df-prompt');
  const toastsEl = q('.df-toasts');
  const lockEl = q('.df-lockhint');
  const vignetteEl = q('.df-vignette');
  const mmCanvas = q('.df-minimap') as HTMLCanvasElement;
  const mm = mmCanvas.getContext('2d');

  const starSpans: HTMLElement[] = [];
  for (let i = 0; i < 5; i++) {
    const s = document.createElement('span');
    s.className = 'df-star';
    s.textContent = '★';
    starsEl.appendChild(s);
    starSpans.push(s);
  }

  // Cached values — DOM is touched only on change.
  const last = {
    clock: '',
    cash: '',
    weapon: '',
    stars: -1,
    title: '',
    obj: '',
    prompt: '\0',
    healthPct: -1,
    xpPct: -1,
    lock: false,
    vig: -1,
    lowhp: false,
  };

  let objMark: { x: number; z: number } | null = null;
  let giverMark: { x: number; z: number } | null = null;
  let vig = 0;
  let time = 0;
  let mmAcc = 1; // draw on first frame

  function setText(el: HTMLElement, key: keyof typeof last, v: string): void {
    if ((last[key] as string) !== v) {
      (last[key] as string) = v;
      el.textContent = v;
    }
  }

  const api: HUDApi = {
    update(dt: number): void {
      time += dt;

      // Clock
      setText(clockEl, 'clock', clock.fmt());

      // Cash: $00048275 style
      setText(
        cashEl,
        'cash',
        '$' + String(Math.max(0, Math.floor(rpg.cash))).padStart(8, '0'),
      );

      // Weapon + ammo
      const w = combat.weapons[combat.currentIndex];
      const wStr = w
        ? `${w.name.toUpperCase()}  ${combat.ammoInMag} / ${combat.reserveAmmo}`
        : '—';
      setText(weaponEl, 'weapon', wStr);

      // Health / XP bars (width writes only on >=0.5% change)
      const hpPct = Math.round(
        clamp01(player.health / Math.max(1, player.maxHealth)) * 200,
      );
      if (hpPct !== last.healthPct) {
        last.healthPct = hpPct;
        healthFill.style.width = `${hpPct / 2}%`;
      }
      const xpPct = Math.round(
        clamp01(rpg.xp / Math.max(1, rpg.xpForNext())) * 200,
      );
      if (xpPct !== last.xpPct) {
        last.xpPct = xpPct;
        xpFill.style.width = `${xpPct / 2}%`;
      }
      const lowhp = player.health < player.maxHealth * 0.3 && !player.isDead();
      if (lowhp !== last.lowhp) {
        last.lowhp = lowhp;
        vignetteEl.classList.toggle('lowhp', lowhp);
      }

      // Wanted stars
      const stars = Math.max(0, Math.min(5, Math.round(npcs.getWanted())));
      if (stars !== last.stars) {
        last.stars = stars;
        for (let i = 0; i < 5; i++) {
          starSpans[i].classList.toggle('on', i < stars);
        }
      }

      // Damage vignette decay
      if (vig > 0) vig = Math.max(0, vig - dt * 0.9);
      const vigShown = vig < 0.01 ? 0 : Math.round(vig * 100) / 100;
      if (vigShown !== last.vig) {
        last.vig = vigShown;
        vignetteEl.style.opacity = vigShown === 0 ? '0' : String(vigShown);
      }

      // Mission tracker
      const qa = questsProvider();
      let title = 'DUSKFALL';
      let obj = 'Explore the docks.';
      if (qa) {
        if (qa.activeId) {
          const def = qa.quests.find((d) => d.id === qa.activeId);
          if (def) title = def.title.toUpperCase();
        }
        obj = qa.objectiveText();
      }
      setText(titleEl, 'title', title);
      setText(objEl, 'obj', obj);

      // Contextual E prompt
      const prompt = qa?.promptText() ?? null;
      const promptKey = prompt ?? '\0';
      if (promptKey !== last.prompt) {
        last.prompt = promptKey;
        if (prompt) {
          promptEl.textContent = prompt;
          promptEl.classList.remove('hidden');
        } else {
          promptEl.classList.add('hidden');
        }
      }

      // Pointer-lock hint
      const wantLock = !input.locked && !input.touchMode;
      if (wantLock !== last.lock) {
        last.lock = wantLock;
        lockEl.classList.toggle('hidden', !wantLock);
      }

      // Minimap @ 4Hz
      mmAcc += dt;
      if (mmAcc >= 0.25) {
        mmAcc = 0;
        drawMinimap();
      }
    },

    toast(text: string): void {
      while (toastsEl.children.length >= 4) {
        toastsEl.firstChild?.remove();
      }
      const el = document.createElement('div');
      el.className = 'df-toast';
      el.textContent = text;
      toastsEl.appendChild(el);
      window.setTimeout(() => el.remove(), 2600);
    },

    setObjectiveMarker(pos: Vector3 | null): void {
      objMark = pos ? { x: pos.x, z: pos.z } : null;
    },

    setGiverMarker(pos: Vector3 | null): void {
      giverMark = pos ? { x: pos.x, z: pos.z } : null;
    },
  };

  function drawMinimap(): void {
    if (!mm) return;
    const cx = MM_SIZE / 2;
    const cy = MM_SIZE / 2;
    mm.clearRect(0, 0, MM_SIZE, MM_SIZE);
    mm.save();
    mm.beginPath();
    mm.arc(cx, cy, MM_RADIUS, 0, Math.PI * 2);
    mm.clip();

    // Radar scope background
    mm.fillStyle = '#0d1220';
    mm.fillRect(0, 0, MM_SIZE, MM_SIZE);
    mm.strokeStyle = 'rgba(130,150,190,0.22)';
    mm.lineWidth = 1;
    for (const rr of [MM_RADIUS / 3, (2 * MM_RADIUS) / 3, MM_RADIUS - 1]) {
      mm.beginPath();
      mm.arc(cx, cy, rr, 0, Math.PI * 2);
      mm.stroke();
    }
    mm.strokeStyle = 'rgba(130,150,190,0.12)';
    mm.beginPath();
    mm.moveTo(cx - MM_RADIUS, cy);
    mm.lineTo(cx + MM_RADIUS, cy);
    mm.moveTo(cx, cy - MM_RADIUS);
    mm.lineTo(cx, cy + MM_RADIUS);
    mm.stroke();

    const k = MM_RADIUS / MM_RANGE_M;
    const px = player.position.x;
    const pz = player.position.z;
    const plot = (x: number, z: number): [number, number] => {
      let dx = (x - px) * k;
      let dz = (z - pz) * k;
      const d = Math.hypot(dx, dz);
      const max = MM_RADIUS - 6;
      if (d > max && d > 0) {
        dx = (dx / d) * max;
        dz = (dz / d) * max;
      }
      return [cx + dx, cy + dz];
    };

    // NPC blips: peds gray, gang red, cops blue (flashing)
    try {
      const blips = npcs.radarBlips();
      const t = performance.now() / 350;
      const copOn = t % 2 < 1;
      for (let i = 0; i < blips.length; i++) {
        const b = blips[i];
        if (b.kind === 'cop' && !copOn) continue;
        const [x, y] = plot(b.x, b.z);
        mm.fillStyle = b.kind === 'gang' ? '#ff3b30' : b.kind === 'cop' ? '#3b82f6' : '#9aa3b2';
        mm.beginPath();
        mm.arc(x, y, 2.6, 0, Math.PI * 2);
        mm.fill();
      }
    } catch {
      /* radar is best-effort */
    }

    // Objective: amber diamond
    if (objMark) {
      const [x, y] = plot(objMark.x, objMark.z);
      mm.fillStyle = '#ffb300';
      mm.strokeStyle = '#000';
      mm.lineWidth = 1.5;
      mm.beginPath();
      mm.moveTo(x, y - 5);
      mm.lineTo(x + 5, y);
      mm.lineTo(x, y + 5);
      mm.lineTo(x - 5, y);
      mm.closePath();
      mm.fill();
      mm.stroke();
    }

    // Quest giver: yellow "!"
    if (giverMark) {
      const [x, y] = plot(giverMark.x, giverMark.z);
      mm.font = 'bold 15px "Arial Black", Arial, sans-serif';
      mm.textAlign = 'center';
      mm.textBaseline = 'middle';
      mm.fillStyle = '#ffe14d';
      mm.fillText('!', x, y);
    }

    // Player arrow: model forward is local +z -> world (sin yaw, 0, cos yaw);
    // canvas up = -z, so rotate by (PI - yaw)
    mm.save();
    mm.translate(cx, cy);
    mm.rotate(Math.PI - player.yaw);
    mm.fillStyle = '#ffffff';
    mm.strokeStyle = '#000';
    mm.lineWidth = 1.5;
    mm.beginPath();
    mm.moveTo(0, -7);
    mm.lineTo(5, 6);
    mm.lineTo(-5, 6);
    mm.closePath();
    mm.fill();
    mm.stroke();
    mm.restore();

    // N indicator
    mm.font = 'bold 11px Arial, sans-serif';
    mm.textAlign = 'center';
    mm.textBaseline = 'top';
    mm.fillStyle = '#cfd6e4';
    mm.fillText('N', cx, 4);

    mm.restore();
  }

  // ---- event wiring ----

  events.on('toast', (d) => {
    const text = (d as { text?: string } | undefined)?.text;
    if (typeof text === 'string' && text) api.toast(text);
  });

  events.on('wantedChanged', (d) => {
    const stars = (d as { stars?: number } | undefined)?.stars ?? 0;
    api.toast(
      stars > 0 ? `WANTED — ${'★'.repeat(Math.min(5, stars))}` : 'You lost the heat.',
    );
  });

  events.on('levelUp', () => {
    // Gold flash across the HUD; the level-up toast itself comes from rpg.ts.
    hudRoot.classList.add('df-levelup');
    window.setTimeout(() => hudRoot.classList.remove('df-levelup'), 900);
  });

  events.on('pickup', (d) => {
    const p = d as { type?: string; amount?: number } | undefined;
    if (p?.type === 'cash' && p.amount) api.toast(`+$${Math.floor(p.amount)}`);
    else if (p?.type === 'health') api.toast('+30 HP');
  });

  // Damage vignette. PlayerAPI exposes onDamaged as a settable hook owned by HUD.
  player.onDamaged = () => {
    vig = Math.min(0.9, vig + 0.5);
  };

  return api;
}
