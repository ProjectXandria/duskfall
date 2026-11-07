# RPG + Quests — HANDOFF

Workstream: QUESTS + RPG. Files: `src/rpg/rpg.ts`, `src/rpg/quests.ts`, `src/rpg/wiring.ts`.

## Exports

- `createRPG(deps { events }): RPGAPI`
- `GameClock` — `hours` (starts **18.7** = 18:42), `update(dt)` (1 game-hour / 240 real seconds), `fmt()` → `"HH:MM"`.
- `xpForLevel(level)` → `floor(100 * level^1.5)`; also `RPGAPI.xpForNext()`.
- `createQuestSystem(deps { world, player, npcs, combat, rpg, events, dialogue, hud, input }): QuestAPI`
- `wireEconomy(deps { player, rpg, events })` — kill/pickup → cash/XP/heal (see below).
- Types: `RPGAPI`, `QuestAPI`, `QuestDef`, `QuestStageDef`, `QuestRuntime`, `QuestSaveState`, `emptyQuestSaveState()`.

## RPG rules

- `addCash(n)` floors and clamps at 0. `addXP(n)` loops level-ups.
- Level-up: `statMaxHealth() = 100 + 25*(level-1)`, `statDamageMul() = 1 + 0.12*(level-1)`.
  rpg emits `levelUp {level}` + `toast {text}` — **main must wire the heal**:
  ```ts
  events.on('levelUp', () => {
    player.maxHealth = rpg.statMaxHealth();
    player.heal(player.maxHealth); // heal to full
  });
  ```
  and apply `rpg.statDamageMul()` to outgoing player damage (suggested: in main's
  hitscan resolver or combat wrapper).
- Save format (localStorage, key `duskfall-save-v1`, or `duskfall-save-v1-<slot>`):
  ```json
  { "v": 1, "cash": 1250, "xp": 40, "level": 2,
    "questsDone": ["q1"], "activeQuest": "q2", "questStage": 1,
    "questProgress": { "q1": {"stage": 2, "progress": 5, "flag": false},
                       "q2": {"stage": 0, "progress": 1, "flag": true} } }
  ```
  `load()` returns false on missing/corrupt data (never throws). `reset()` zeroes
  RPG state and resets quests via the save hook. Autosave fires on every mission
  completion.

## Quest flow (sequential: q1 → q2 → q3, one active at a time)

| Quest | Stage | Objective text | Trigger / completion |
|---|---|---|---|
| q1 Dockside Cleanup | offer | `Talk to Vic to start: Dockside Cleanup.` | Near Vic (<4m) + E → offer dialogue → E past last line auto-accepts |
| | kill | `Take out the gang members at the docks.` | `spawnGangSquad(gangCampSpawns, {aggro:true})` on accept; `npcKilled {kind:'gang'}` counts to 5 |
| | return | `Return to Vic.` | Near Vic + E → return dialogue → onDone completes. **$500 / 100 XP** |
| q2 Hot Cargo | offer | (same pattern) | Near Vic + E → dialogue → accept |
| | collect | `Steal 3 crates from the container yard.` | E within 2.5m of a `crateYardSpawns` marker (first 3); **first grab spawns 3 guards aggro** |
| | deliver | `Deliver the crates to the truck by the pier.` | Within 6m of truck point `(0, 0, 52)` (y from `world.groundHeight`) |
| | return | `Return to Vic.` | Dialogue → complete. **$800 / 150 XP + `combat.unlockWeapon(1)` (SMG)** |
| q3 Heat Wave | offer | (same pattern) | Near Vic + E → dialogue → accept |
| | heat | `Cause some chaos — get the heat on you (3 stars).` | `npcs.getWanted() >= 3` |
| | evade | `Lose the heat.` | `npcs.getWanted() === 0` |
| | return | `Return to Vic.` | Dialogue → complete. **$1000 / 200 XP** |

- Stages are data (`{ id, objective, target, enter, check, exit }`); dialogue is a
  thin shell — offer/return/hint lines live on the quest def.
- Talking to Vic mid-mission (<4m + E) shows a hint line without changing state.
- 3D markers: amber octahedron over the current objective, yellow over Vic —
  owned by the quest system, parented to `world.group` (2 draw calls, bob + spin
  in `update`). Minimap dots go through `hud.setObjectiveMarker/setGiverMarker`.
- `objectiveText()` feeds the HUD tracker; `promptText()` feeds the HUD "E — …"
  prompt (extension beyond BRIEF, see deviations).
- Q1's kill stage on **save-restore** tops up gang spawns (`need - alive`) instead
  of blindly respawning; Q2 restore re-marks collected crates and respawns guards
  only if they were already triggered and none are alive.

## Economy wiring (`wireEconomy`)

- `npcKilled {kind:'gang'}` → +$40, +25 XP, toast `+$40`
- `npcKilled {kind:'cop'}` → +40 XP (no cash), toast `+40 XP`
- `pickup {type:'cash', amount}` → `rpg.addCash(amount)` (HUD toasts the amount)
- `pickup {type:'health'}` → `player.heal(30)` (HUD toasts `+30 HP`)

## Suggested main wiring

```ts
import './ui/hud.css';
const events = new EventBus();
const rpg = createRPG({ events });
const clock = new GameClock(); // 18.7
const dialogue = createDialogue({ input, player });
let quests: QuestAPI | null = null; // filled below; hud reads via getter
const hud = createHUD({ player, combat, rpg, npcs, questsProvider: () => quests, clock, input, events });
quests = createQuestSystem({ world, player, npcs, combat, rpg, events, dialogue, hud, input });
wireEconomy({ player, rpg, events });
rpg.load(); // AFTER all systems exist (restores quest progress, may spawn NPCs)
// heal-on-level-up wiring (see RPG rules above)
// per frame: clock.update(dt); quests.update(dt); dialogue.update(dt); hud.update(dt); input.endFrame();
```

## Deviations from BRIEF.md / task notes

1. `createQuestSystem` takes an extra `input` dep (not in BRIEF). Required for
   E-to-talk / E-to-grab; there is no other way to read `justPressed`.
2. `QuestAPI` gains `promptText(): string | null` (contextual E prompt for HUD).
3. `createHUD` takes `questsProvider: () => QuestAPI | null` instead of `quests`
   — the task itself prescribed this to break the hud↔quests creation cycle.
4. HUD minimap has no NPC dots: `NPCSystemAPI` exposes no positions. Suggested
   one-liner for a later NPC-stream pass: `npcRadar(): { x, z, kind }[]`.
5. Player arrow rotation assumes `player.yaw` is THREE `rotation.y` with facing
   `(-sin yaw, -cos yaw)` (canvas rotate by `-yaw`).
6. `combat.unlockWeapon(1)` exists on the real CombatAPI (called directly).
   If it ever throws on a stub, Q2 still completes — rewards are applied before it.
