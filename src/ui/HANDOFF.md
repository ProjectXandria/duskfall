# HUD + Dialogue — HANDOFF

Workstream: QUESTS + RPG (UI half). Files: `src/ui/hud.ts`, `src/ui/dialogue.ts`, `src/ui/hud.css`.

**Main must import the stylesheet once:** `import './ui/hud.css';`
(dialogue.ts creates its DOM with classes defined there.)

## Exports

- `createHUD(deps { player, combat, rpg, npcs, questsProvider, clock, input, events }): HUDApi`
- `HUDApi { update(dt), toast(text), setObjectiveMarker(pos: Vector3|null), setGiverMarker(pos: Vector3|null) }`
- `createDialogue(deps { input, player }): DialogueAPI`
- `DialogueAPI { open(speaker, lines, onDone?), isOpen(), update(dt) }`

## Layout (DOM built into `#hud`, created if missing)

| Zone | Content |
|---|---|
| top-left | Mission tracker: quest title (amber) + `objectiveText()` |
| top-right | Clock `HH:MM` · cash `$00048275` (green, 8-digit) · `WEAPON  mag / reserve` · health bar + thin XP bar · 5 wanted stars (filled amber) |
| bottom-left | 140px circular canvas radar minimap @ 4Hz: player arrow (rotated by yaw), amber diamond = objective, yellow `!` = quest giver, `N` indicator, range rings |
| center | White dot crosshair |
| full-screen | Damage vignette (red radial, opacity from hits; pulses when HP < 30%) |
| bottom-center | Toast stack (max 4, 2.6s fade) · contextual `E — …` prompt above it |
| center | Blinking `CLICK TO LOCK MOUSE` until pointer locked (hidden on touch) |
| bottom-center modal | Dialogue panel: speaker name (amber), line text, `E ▸` hint; E or click advances |

## Behavior notes

- **No per-frame DOM churn:** every text node is cached and only written on
  change; bar widths only on ≥0.5% change; star classes only on wanted change;
  minimap redraws at 4Hz (accumulator), everything else is event/cached driven.
- **Dialogue:** `open()` while already open is ignored; empty line arrays call
  `onDone` immediately. `player.setMoveEnabled(false)` on open, restored on
  close (even if `onDone` throws — the callback runs after re-enable). A 0.25s
  input cooldown swallows the E press that opened the panel.
- **Damage vignette:** HUD assigns `player.onDamaged` (the settable hook the
  player stream provided for this purpose) → +0.5 opacity per hit, decays
  0.9/s. Low-HP pulse is a CSS class, not JS animation.
- **Level-up:** rpg.ts emits `levelUp` + the toast; HUD only plays a gold flash.
- **Events consumed:** `toast {text}`, `wantedChanged {stars}` ("WANTED — ★★★"
  / "You lost the heat."), `levelUp`, `pickup {type, amount}` (`+$N` / `+30 HP`).
- **Minimap radar:** player-centered, 90m range, dots clamped to the circle.
  Land/water terrain is NOT drawn (stylized dark scope + rings) — the HUD takes
  no world dep by design.
- **Touch:** lock hint hidden when `input.touchMode`; E/FIRE/JMP buttons come
  from `input.ts` itself.

## CSS classes (for reference / overrides)

`#hud`, `.df-topleft`, `.df-quest-title`, `.df-quest-obj`, `.df-topright`,
`.df-clock`, `.df-cash`, `.df-weapon`, `.df-healthbar`, `.df-healthfill`,
`.df-xpbar`, `.df-xpfill`, `.df-stars`, `.df-star(.on)`, `.df-minimap`,
`.df-crosshair`, `.df-vignette(.lowhp)`, `.df-toasts`, `.df-toast`,
`.df-prompt`, `.df-lockhint`, `.df-dialogue(.hidden)`, `.df-dlg-name`,
`.df-dlg-text`, `.df-dlg-hint`, `#hud.df-levelup`. Responsive shrink at ≤760px.

## Deviations

1. `questsProvider` getter instead of direct `quests` dep (prescribed by the task;
   breaks the hud↔quests creation cycle — see rpg/HANDOFF.md for order).
2. Minimap is a player-centered radar, not a world-map with land/water — no
   world dep needed; NPC dots omitted (no positions on NPCSystemAPI).
3. Player arrow assumes yaw = THREE `rotation.y` (rotate canvas by `-yaw`).
4. Small addition beyond spec: thin XP bar under the health bar.
