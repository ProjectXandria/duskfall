import { SAVE_KEY } from '../core/config';
import type { EventBus } from '../core/types';

// ---------------------------------------------------------------------------
// RPG: cash, XP, levels, save/load. Quest progress rides inside the save blob
// via a hook the quest system registers (see quests.ts).
// ---------------------------------------------------------------------------

/** Quest progress snapshot carried inside the RPG save blob. */
export interface QuestSaveState {
  questsDone: string[];
  activeQuest: string | null;
  questStage: number;
  questProgress: Record<string, { stage: number; progress: number; flag: boolean }>;
}

export function emptyQuestSaveState(): QuestSaveState {
  return { questsDone: [], activeQuest: null, questStage: 0, questProgress: {} };
}

export interface RPGAPI {
  cash: number;
  xp: number;
  level: number;
  addCash(n: number): void;
  addXP(n: number): void;
  save(slot?: string): void;
  load(slot?: string): boolean;
  reset(): void;
  statDamageMul(): number;
  statMaxHealth(): number;
  /** XP currently banked toward the next level (for HUD bars). */
  xpForNext(): number;
  setQuestSaveHook(
    get: () => QuestSaveState,
    apply: (s: QuestSaveState) => void,
  ): void;
}

export interface RPGDeps {
  events: EventBus;
}

/** XP needed to go from `level` to `level + 1`: floor(100 * level^1.5). */
export function xpForLevel(level: number): number {
  return Math.floor(100 * Math.pow(Math.max(1, level), 1.5));
}

interface SaveData {
  v: 1;
  cash: number;
  xp: number;
  level: number;
  questsDone: string[];
  activeQuest: string | null;
  questStage: number;
  questProgress: QuestSaveState['questProgress'];
}

function keyFor(slot?: string): string {
  return slot ? `${SAVE_KEY}-${slot}` : SAVE_KEY;
}

export function createRPG(deps: RPGDeps): RPGAPI {
  const { events } = deps;
  let getQS: (() => QuestSaveState) | null = null;
  let applyQS: ((s: QuestSaveState) => void) | null = null;

  const api: RPGAPI = {
    cash: 0,
    xp: 0,
    level: 1,

    addCash(n: number): void {
      api.cash = Math.max(0, Math.floor(api.cash + n));
    },

    addXP(n: number): void {
      if (!(n > 0)) return;
      api.xp += Math.floor(n);
      while (api.xp >= xpForLevel(api.level)) {
        api.xp -= xpForLevel(api.level);
        api.level += 1;
        // Main wires the heal: events.on('levelUp', () => player.heal(player.maxHealth))
        // after setting player.maxHealth = rpg.statMaxHealth().
        events.emit('levelUp', { level: api.level });
        events.emit('toast', {
          text: `LEVEL UP — LV ${api.level}  (+25 max HP, +12% damage)`,
        });
      }
    },

    save(slot?: string): void {
      const q = getQS ? getQS() : emptyQuestSaveState();
      const data: SaveData = {
        v: 1,
        cash: api.cash,
        xp: api.xp,
        level: api.level,
        questsDone: q.questsDone,
        activeQuest: q.activeQuest,
        questStage: q.questStage,
        questProgress: q.questProgress,
      };
      try {
        localStorage.setItem(keyFor(slot), JSON.stringify(data));
      } catch {
        /* storage unavailable/blocked — play session simply won't persist */
      }
    },

    load(slot?: string): boolean {
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(keyFor(slot));
      } catch {
        return false;
      }
      if (!raw) return false;
      let data: Partial<SaveData>;
      try {
        data = JSON.parse(raw) as Partial<SaveData>;
      } catch {
        return false;
      }
      if (
        typeof data.cash !== 'number' ||
        typeof data.xp !== 'number' ||
        typeof data.level !== 'number'
      ) {
        return false;
      }
      api.cash = Math.max(0, Math.floor(data.cash));
      api.xp = Math.max(0, Math.floor(data.xp));
      api.level = Math.max(1, Math.floor(data.level));
      if (applyQS) {
        applyQS({
          questsDone: Array.isArray(data.questsDone)
            ? data.questsDone.filter((x): x is string => typeof x === 'string')
            : [],
          activeQuest:
            typeof data.activeQuest === 'string' ? data.activeQuest : null,
          questStage:
            typeof data.questStage === 'number'
              ? Math.max(0, Math.floor(data.questStage))
              : 0,
          questProgress:
            data.questProgress && typeof data.questProgress === 'object'
              ? data.questProgress
              : {},
        });
      }
      return true;
    },

    reset(): void {
      api.cash = 0;
      api.xp = 0;
      api.level = 1;
      if (applyQS) applyQS(emptyQuestSaveState());
    },

    statDamageMul(): number {
      return 1 + 0.12 * (api.level - 1);
    },

    statMaxHealth(): number {
      return 100 + 25 * (api.level - 1);
    },

    xpForNext(): number {
      return xpForLevel(api.level);
    },

    setQuestSaveHook(get, apply): void {
      getQS = get;
      applyQS = apply;
    },
  };

  return api;
}

// ---------------------------------------------------------------------------
// GameClock: dusk drift. Starts 18.7 (18:42, like the reference screenshot),
// advances 1 game-hour per 4 real minutes (240 s). Main calls update(dt);
// HUD reads fmt().
// ---------------------------------------------------------------------------

export class GameClock {
  hours: number;

  constructor(startHours = 18.7) {
    this.hours = startHours;
  }

  update(dt: number): void {
    this.hours = (this.hours + dt / 240) % 24;
  }

  fmt(): string {
    const h = Math.floor(this.hours) % 24;
    const m = Math.floor((this.hours - Math.floor(this.hours)) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
}
