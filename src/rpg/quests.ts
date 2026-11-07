import * as THREE from 'three';
import { TMP } from '../core/types';
import type { EventBus, Updateable } from '../core/types';
import type { Input } from '../core/input';
import type { WorldAPI } from '../world/index';
import type { PlayerAPI } from '../player/index';
import type { NPCSystemAPI } from '../npcs/index';
import type { CombatAPI } from '../combat/index';
import type { DialogueAPI } from '../ui/dialogue';
import type { HUDApi } from '../ui/hud';
import type { RPGAPI, QuestSaveState } from './rpg';

// ---------------------------------------------------------------------------
// Quest system: three sequential missions as data-driven stage state machines.
// Stages are { enter, check, exit } — the dialogue is a thin shell around them,
// never the mission logic itself.
//
// DEVIATION (documented in HANDOFF.md): deps include `input`, which BRIEF.md
// did not list for createQuestSystem. E-to-talk / E-to-grab needs it.
// ---------------------------------------------------------------------------

export interface QuestDeps {
  world: WorldAPI;
  player: PlayerAPI;
  npcs: NPCSystemAPI;
  combat: CombatAPI;
  rpg: RPGAPI;
  events: EventBus;
  dialogue: DialogueAPI;
  hud: HUDApi;
  input: Input;
}

export type QuestStatus = 'locked' | 'available' | 'active' | 'done';
export type StageTarget = 'giver' | 'point' | 'none';

export interface QuestRuntime {
  def: QuestDef;
  status: QuestStatus;
  stageIndex: number;
  progress: number; // kills / crates collected, per quest
  flag: boolean; // one-shot latch (e.g. "guards spawned")
}

/** What stage enter/check/exit receive. */
export interface StageCtx {
  world: WorldAPI;
  player: PlayerAPI;
  npcs: NPCSystemAPI;
  rt: QuestRuntime;
  toast(text: string): void;
}

export interface QuestStageDef {
  id: string;
  objective: string;
  target: StageTarget;
  /** restored=true when re-entering from a save (top-up, don't blindly respawn). */
  enter(c: StageCtx, restored: boolean): void;
  /** Return true when the stage is complete. */
  check(c: StageCtx, dt: number): boolean;
  exit?(c: StageCtx): void;
}

export interface QuestRewardCtx {
  combat: CombatAPI;
  toast(text: string): void;
}

export interface QuestDef {
  id: string;
  title: string;
  giverName: string;
  offerLines: string[];
  hintLines: string[];
  returnLines: string[];
  rewardCash: number;
  rewardXP: number;
  stages: QuestStageDef[];
  /** Current 3D/minimap objective position for a stage (null = no fixed point). */
  markerFor(stageId: string): THREE.Vector3 | null;
  onReward?(r: QuestRewardCtx): void;
}

export interface QuestAPI extends Updateable {
  quests: QuestDef[];
  activeId: string | null;
  acceptQuest(id: string): void;
  objectiveText(): string;
  /** Contextual "E — ..." prompt for the HUD, or null. (Extension beyond BRIEF.) */
  promptText(): string | null;
  update(dt: number): void;
}

const GIVER_RADIUS = 4;
const CRATE_RADIUS = 2.5;
const TRUCK_RADIUS = 6;
const TRUCK_POS = new THREE.Vector3(0, 0, 52);
const N_CRATES = 3;

export function createQuestSystem(deps: QuestDeps): QuestAPI {
  return new QuestSystem(deps);
}

class QuestSystem implements QuestAPI {
  quests: QuestDef[];
  activeId: string | null = null;

  private world: WorldAPI;
  private player: PlayerAPI;
  private npcs: NPCSystemAPI;
  private combat: CombatAPI;
  private rpg: RPGAPI;
  private events: EventBus;
  private dialogue: DialogueAPI;
  private hud: HUDApi;
  private input: Input;

  private runtimes = new Map<string, QuestRuntime>();
  private order = ['q1', 'q2', 'q3'];
  private prompt: string | null = null;
  private crates: boolean[] = new Array<boolean>(N_CRATES).fill(false);
  private campCenter = new THREE.Vector3();
  private truckPos = new THREE.Vector3();
  private markerT = 0;
  private objectiveMesh: THREE.Mesh;
  private giverMesh: THREE.Mesh;

  constructor(deps: QuestDeps) {
    this.world = deps.world;
    this.player = deps.player;
    this.npcs = deps.npcs;
    this.combat = deps.combat;
    this.rpg = deps.rpg;
    this.events = deps.events;
    this.dialogue = deps.dialogue;
    this.hud = deps.hud;
    this.input = deps.input;

    // Quest marker meshes (amber diamond = objective, yellow = quest giver).
    // Owned here, parented to world.group — 2 draw calls, zero alloc per frame.
    this.objectiveMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.55),
      new THREE.MeshBasicMaterial({ color: 0xffb300 }),
    );
    this.giverMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.42),
      new THREE.MeshBasicMaterial({ color: 0xffe14d }),
    );
    this.objectiveMesh.visible = false;
    this.giverMesh.visible = false;
    this.world.group.add(this.objectiveMesh, this.giverMesh);

    // Camp center + truck ground height from the real world data.
    const camps = this.world.gangCampSpawns;
    if (camps.length) {
      for (const p of camps) this.campCenter.add(p);
      this.campCenter.multiplyScalar(1 / camps.length);
    }
    this.truckPos.copy(TRUCK_POS);
    this.truckPos.y = this.world.groundHeight(TRUCK_POS.x, TRUCK_POS.z);

    this.quests = this.buildDefs();
    for (const def of this.quests) {
      this.runtimes.set(def.id, {
        def,
        status: def.id === 'q1' ? 'available' : 'locked',
        stageIndex: 0,
        progress: 0,
        flag: false,
      });
    }

    // Gang kills feed Q1 progress.
    this.events.on('npcKilled', (d) => {
      const kind = (d as { kind?: string } | undefined)?.kind;
      if (kind !== 'gang' || !this.activeId) return;
      const rt = this.runtimes.get(this.activeId);
      if (
        rt &&
        rt.def.id === 'q1' &&
        rt.def.stages[rt.stageIndex]?.id === 'kill'
      ) {
        rt.progress += 1;
        this.toast(`Gang down — ${Math.min(rt.progress, 5)}/5`);
      }
    });

    // Save/load hook: quest progress rides inside the RPG save blob.
    this.rpg.setQuestSaveHook(
      () => this.getSaveState(),
      (s) => this.applySaveState(s),
    );
  }

  // ------------------------------------------------------------------ defs --

  private buildDefs(): QuestDef[] {
    const sys = this;

    const q1: QuestDef = {
      id: 'q1',
      title: 'Dockside Cleanup',
      giverName: 'Vic',
      offerLines: [
        "Vic: You the new muscle? Name's Vic. I run the night shift at Pier 9.",
        'Vic: Got a gang problem down at the docks. Scaring off my drivers, skimming cargo.',
        'Vic: Take out five of them and there\'s $500 in it for you.  (E) Accept',
      ],
      hintLines: [
        "Vic: The gang's still crawling around the docks. Five of them. Finish it.",
      ],
      returnLines: [
        'Vic: Docks are quiet again. You work fast.',
        "Vic: Here's your cut. I got more work if you want it.",
      ],
      rewardCash: 500,
      rewardXP: 100,
      stages: [
        {
          id: 'kill',
          objective: 'Take out the gang members at the docks.',
          target: 'point',
          enter(c, restored) {
            if (!restored) c.rt.progress = 0;
            const need = 5 - c.rt.progress;
            if (need <= 0) return;
            const alive = c.npcs.counts().gang;
            if (alive < need) {
              const spots = c.world.gangCampSpawns.slice(
                0,
                Math.max(0, need - alive),
              );
              if (spots.length) c.npcs.spawnGangSquad(spots, { aggro: true });
            }
          },
          check(c) {
            return c.rt.progress >= 5;
          },
        },
        {
          id: 'return',
          objective: 'Return to Vic.',
          target: 'giver',
          enter() {},
          check() {
            return false; // completes via the return dialogue in update()
          },
        },
      ],
      markerFor(stageId) {
        return stageId === 'kill' ? sys.campCenter : null;
      },
    };

    const q2: QuestDef = {
      id: 'q2',
      title: 'Hot Cargo',
      giverName: 'Vic',
      offerLines: [
        'Vic: Back for more? Good. Got a shipment sitting in the container yard.',
        'Vic: Three crates. Grab them and bring them to my truck by the pier.',
        "Vic: The yard's guarded, so keep your head down. Or don't. $800 either way.  (E) Accept",
      ],
      hintLines: [
        'Vic: Crates, kid. The container yard. Then my truck by the pier.',
      ],
      returnLines: [
        'Vic: Clean work. The buyer pays double for half the questions.',
        'Vic: Take this SMG too. Docks are getting hot — you\'ll need it.',
      ],
      rewardCash: 800,
      rewardXP: 150,
      stages: [
        {
          id: 'collect',
          objective: 'Steal 3 crates from the container yard.',
          target: 'point',
          enter(c, restored) {
            if (!restored) {
              c.rt.progress = 0;
              c.rt.flag = false;
              sys.crates.fill(false);
            } else {
              for (
                let i = 0;
                i < Math.min(c.rt.progress, sys.crates.length);
                i++
              ) {
                sys.crates[i] = true;
              }
              if (c.rt.flag && c.npcs.counts().gang === 0) {
                c.npcs.spawnGangSquad(
                  c.world.crateYardSpawns.slice(0, N_CRATES),
                  { aggro: true },
                );
              }
            }
          },
          check(c) {
            return c.rt.progress >= N_CRATES;
          },
        },
        {
          id: 'deliver',
          objective: 'Deliver the crates to the truck by the pier.',
          target: 'point',
          enter() {},
          check(c) {
            return sys.distTo(sys.truckPos) < TRUCK_RADIUS;
          },
        },
        {
          id: 'return',
          objective: 'Return to Vic.',
          target: 'giver',
          enter() {},
          check() {
            return false; // completes via the return dialogue in update()
          },
        },
      ],
      markerFor(stageId) {
        if (stageId === 'collect') return sys.nearestCrate();
        if (stageId === 'deliver') return sys.truckPos;
        return null;
      },
      onReward(r) {
        r.combat.unlockWeapon(1); // SMG
        r.toast('SMG unlocked');
      },
    };

    const q3: QuestDef = {
      id: 'q3',
      title: 'Heat Wave',
      giverName: 'Vic',
      offerLines: [
        "Vic: Last job, and it's a weird one. The cops have been sniffing around my operation.",
        'Vic: I need them looking the other way. Cause some chaos — get the heat on YOU.',
        'Vic: Three stars. Then shake them. $1000 when the docks go quiet.  (E) Accept',
      ],
      hintLines: [
        'Vic: You need three stars on you, then lose them. Make some noise out there.',
      ],
      returnLines: [
        "Vic: Beautiful. Cops are chasing ghosts while my trucks roll.",
        "Vic: Here's your grand. The docks are yours now, kid.",
      ],
      rewardCash: 1000,
      rewardXP: 200,
      stages: [
        {
          id: 'heat',
          objective: 'Cause some chaos — get the heat on you (3 stars).',
          target: 'none',
          enter(c) {
            c.toast('Raise your wanted level to 3 stars.');
          },
          check(c) {
            return c.npcs.getWanted() >= 3;
          },
        },
        {
          id: 'evade',
          objective: 'Lose the heat.',
          target: 'none',
          enter(c) {
            c.toast('Now shake them — break line of sight.');
          },
          check(c) {
            return c.npcs.getWanted() === 0;
          },
        },
        {
          id: 'return',
          objective: 'Return to Vic.',
          target: 'giver',
          enter() {},
          check() {
            return false; // completes via the return dialogue in update()
          },
        },
      ],
      markerFor() {
        return null;
      },
    };

    return [q1, q2, q3];
  }

  // ---------------------------------------------------------------- helpers --

  private toast(text: string): void {
    this.events.emit('toast', { text });
  }

  /** XZ distance from player to a point — no allocation. */
  private distTo(p: THREE.Vector3): number {
    TMP.v1.copy(this.player.position).sub(p);
    TMP.v1.y = 0;
    return TMP.v1.length();
  }

  private nearestCrate(): THREE.Vector3 | null {
    const spots = this.world.crateYardSpawns;
    let best: THREE.Vector3 | null = null;
    let bd = Infinity;
    for (let i = 0; i < Math.min(N_CRATES, spots.length); i++) {
      if (this.crates[i]) continue;
      const d = this.distTo(spots[i]);
      if (d < bd) {
        bd = d;
        best = spots[i];
      }
    }
    return best;
  }

  private allDone(): boolean {
    return this.order.every(
      (id) => this.runtimes.get(id)?.status === 'done',
    );
  }

  private ctxFor(rt: QuestRuntime): StageCtx {
    return {
      world: this.world,
      player: this.player,
      npcs: this.npcs,
      rt,
      toast: (t) => this.toast(t),
    };
  }

  // ------------------------------------------------------------------ flow --

  acceptQuest(id: string): void {
    const rt = this.runtimes.get(id);
    if (!rt || rt.status !== 'available' || this.activeId) return;
    rt.status = 'active';
    rt.stageIndex = 0;
    rt.progress = 0;
    rt.flag = false;
    this.activeId = id;
    rt.def.stages[0].enter(this.ctxFor(rt), false);
    this.toast(`NEW MISSION: ${rt.def.title}`);
  }

  private advanceStage(rt: QuestRuntime): void {
    const stages = rt.def.stages;
    stages[rt.stageIndex].exit?.(this.ctxFor(rt));
    rt.stageIndex += 1;
    if (rt.stageIndex >= stages.length) {
      this.completeQuest(rt.def.id);
      return;
    }
    stages[rt.stageIndex].enter(this.ctxFor(rt), false);
  }

  private completeQuest(id: string): void {
    const rt = this.runtimes.get(id);
    if (!rt || rt.status !== 'active') return;
    rt.status = 'done';
    this.activeId = null;
    this.rpg.addCash(rt.def.rewardCash);
    this.rpg.addXP(rt.def.rewardXP);
    rt.def.onReward?.({
      combat: this.combat,
      toast: (t) => this.toast(t),
    });
    const idx = this.order.indexOf(id);
    const next = idx >= 0 ? this.runtimes.get(this.order[idx + 1]) : undefined;
    if (next && next.status === 'locked') next.status = 'available';
    this.toast(`MISSION PASSED  +$${rt.def.rewardCash}`);
    this.rpg.save(); // autosave on mission complete
  }

  objectiveText(): string {
    if (this.activeId) {
      const rt = this.runtimes.get(this.activeId);
      if (rt) return rt.def.stages[rt.stageIndex]?.objective ?? '';
      return '';
    }
    const avail = this.order
      .map((id) => this.runtimes.get(id))
      .find((rt) => rt?.status === 'available');
    if (avail) return `Talk to ${avail.def.giverName} to start: ${avail.def.title}.`;
    return this.allDone() ? 'Docks secured. Free roam.' : '';
  }

  promptText(): string | null {
    return this.prompt;
  }

  // ---------------------------------------------------------------- update --

  update(dt: number): void {
    this.markerT += dt;
    if (this.dialogue.isOpen()) {
      this.updateMarkers(dt);
      return; // dialogue owns E while open
    }
    this.prompt = null;
    const giverPos = this.world.questGiverSpawn;

    if (!this.activeId) {
      const avail = this.order
        .map((id) => this.runtimes.get(id))
        .find((rt) => rt?.status === 'available');
      if (avail && this.distTo(giverPos) < GIVER_RADIUS) {
        this.prompt = `E — Talk to ${avail.def.giverName}`;
        if (this.input.justPressed('interact')) {
          this.dialogue.open(avail.def.giverName, avail.def.offerLines, () =>
            this.acceptQuest(avail.def.id),
          );
        }
      } else if (!avail && this.allDone() && this.distTo(giverPos) < GIVER_RADIUS) {
        this.prompt = 'E — Talk to Vic';
        if (this.input.justPressed('interact')) {
          this.dialogue.open('Vic', [
            'Vic: Docks are yours now, kid. Stay sharp.',
          ]);
        }
      }
    } else {
      const rt = this.runtimes.get(this.activeId);
      if (rt) {
        const stage = rt.def.stages[rt.stageIndex];
        const c = this.ctxFor(rt);
        const nearGiver = this.distTo(giverPos) < GIVER_RADIUS;

        if (stage.target === 'giver' && nearGiver) {
          this.prompt = `E — Talk to ${rt.def.giverName}`;
          if (this.input.justPressed('interact')) {
            this.dialogue.open(rt.def.giverName, rt.def.returnLines, () =>
              this.completeQuest(rt.def.id),
            );
          }
        } else {
          if (rt.def.id === 'q2' && stage.id === 'collect') {
            this.crateInteract(c);
          }
          if (!this.prompt && nearGiver && rt.def.hintLines.length) {
            this.prompt = `E — Talk to ${rt.def.giverName}`;
            if (this.input.justPressed('interact')) {
              this.dialogue.open(rt.def.giverName, rt.def.hintLines);
            }
          }
        }

        if (stage.check(c, dt)) this.advanceStage(rt);
      }
    }

    this.updateMarkers(dt);
  }

  /** E-to-grab on the nearest uncollected crate; first grab spawns guards. */
  private crateInteract(c: StageCtx): void {
    const spots = this.world.crateYardSpawns;
    let best = -1;
    let bd = CRATE_RADIUS;
    for (let i = 0; i < Math.min(N_CRATES, spots.length); i++) {
      if (this.crates[i]) continue;
      const d = this.distTo(spots[i]);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    if (best < 0) return;
    this.prompt = 'E — Grab crate';
    if (this.input.justPressed('interact')) {
      this.crates[best] = true;
      c.rt.progress += 1;
      this.toast(`Crate secured (${c.rt.progress}/${N_CRATES})`);
      if (!c.rt.flag) {
        c.rt.flag = true;
        c.npcs.spawnGangSquad(spots.slice(0, N_CRATES), { aggro: true });
        this.toast('They saw you — move!');
      }
    }
  }

  private updateMarkers(dt: number): void {
    let objPos: THREE.Vector3 | null = null;
    let giverPos: THREE.Vector3 | null = null;

    if (this.activeId) {
      const rt = this.runtimes.get(this.activeId);
      if (rt) {
        const stage = rt.def.stages[rt.stageIndex];
        if (stage.target === 'giver') {
          giverPos = this.world.questGiverSpawn;
        } else if (stage.target === 'point') {
          objPos = rt.def.markerFor(stage.id);
        }
      }
    } else {
      const avail = this.order
        .map((id) => this.runtimes.get(id))
        .find((rt) => rt?.status === 'available');
      if (avail) giverPos = this.world.questGiverSpawn;
    }

    this.placeMarker(this.objectiveMesh, objPos, dt);
    this.placeMarker(this.giverMesh, giverPos, dt);
    this.hud.setObjectiveMarker(objPos);
    this.hud.setGiverMarker(giverPos);
  }

  private placeMarker(
    mesh: THREE.Mesh,
    pos: THREE.Vector3 | null,
    dt: number,
  ): void {
    if (!pos) {
      mesh.visible = false;
      return;
    }
    mesh.visible = true;
    const gy = this.world.groundHeight(pos.x, pos.z);
    mesh.position.set(
      pos.x,
      gy + 2.3 + Math.sin(this.markerT * 3) * 0.25,
      pos.z,
    );
    mesh.rotation.y += dt * 2.5;
  }

  // ------------------------------------------------------------------ save --

  private getSaveState(): QuestSaveState {
    const questProgress: QuestSaveState['questProgress'] = {};
    for (const [id, rt] of this.runtimes) {
      questProgress[id] = {
        stage: rt.stageIndex,
        progress: rt.progress,
        flag: rt.flag,
      };
    }
    return {
      questsDone: this.order.filter(
        (id) => this.runtimes.get(id)?.status === 'done',
      ),
      activeQuest: this.activeId,
      questStage: this.activeId
        ? (this.runtimes.get(this.activeId)?.stageIndex ?? 0)
        : 0,
      questProgress,
    };
  }

  private applySaveState(s: QuestSaveState): void {
    for (const rt of this.runtimes.values()) {
      rt.status = 'locked';
      rt.stageIndex = 0;
      rt.progress = 0;
      rt.flag = false;
    }
    this.crates.fill(false);
    this.activeId = null;

    for (const id of s.questsDone) {
      const rt = this.runtimes.get(id);
      if (rt) rt.status = 'done';
    }
    const next = this.order.find(
      (id) => this.runtimes.get(id)?.status !== 'done',
    );
    if (next) {
      const rt = this.runtimes.get(next);
      if (rt) {
        if (s.activeQuest === next) {
          rt.status = 'active';
          this.activeId = next;
        } else {
          rt.status = 'available';
        }
      }
    }

    for (const [id, p] of Object.entries(s.questProgress)) {
      const rt = this.runtimes.get(id);
      if (!rt || typeof p !== 'object' || !p) continue;
      rt.stageIndex = Math.min(
        Math.max(0, Math.floor(p.stage)),
        rt.def.stages.length - 1,
      );
      rt.progress = Math.max(0, Math.floor(p.progress));
      rt.flag = !!p.flag;
    }

    if (this.activeId) {
      const rt = this.runtimes.get(this.activeId);
      if (rt) {
        if (rt.def.id === 'q2') {
          for (
            let i = 0;
            i < Math.min(rt.progress, this.crates.length);
            i++
          ) {
            this.crates[i] = true;
          }
        }
        rt.def.stages[rt.stageIndex].enter(this.ctxFor(rt), true);
      } else {
        this.activeId = null;
      }
    }
  }
}
