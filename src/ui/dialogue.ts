import type { Input } from '../core/input';
import type { PlayerAPI } from '../player/index';

// ---------------------------------------------------------------------------
// Dialogue: modal bottom-center panel. E / click advances lines; player
// movement is disabled while open and restored on close. The onDone callback
// carries quest state changes (accept / complete) — dialogue emits nothing.
// Styling lives in ui/hud.css (main must import it once).
// ---------------------------------------------------------------------------

export interface DialogueDeps {
  input: Input;
  player: PlayerAPI;
}

export interface DialogueAPI {
  open(speaker: string, lines: string[], onDone?: () => void): void;
  isOpen(): boolean;
  update(dt: number): void;
}

export function createDialogue(deps: DialogueDeps): DialogueAPI {
  const { input, player } = deps;

  const root = document.createElement('div');
  root.id = 'df-dialogue';
  root.className = 'df-dialogue hidden';
  const nameEl = document.createElement('div');
  nameEl.className = 'df-dlg-name';
  const textEl = document.createElement('div');
  textEl.className = 'df-dlg-text';
  const hintEl = document.createElement('div');
  hintEl.className = 'df-dlg-hint';
  hintEl.innerHTML = 'E &#9656;';
  root.append(nameEl, textEl, hintEl);
  document.body.appendChild(root);

  let open = false;
  let lines: string[] = [];
  let idx = 0;
  let onDone: (() => void) | undefined;
  let cooldown = 0;

  function show(i: number): void {
    textEl.textContent = lines[i] ?? '';
  }

  function close(): void {
    open = false;
    root.classList.add('hidden');
    player.setMoveEnabled(true);
    const cb = onDone;
    onDone = undefined;
    if (cb) cb();
  }

  function advance(): void {
    idx += 1;
    if (idx >= lines.length) close();
    else show(idx);
  }

  root.addEventListener('click', () => {
    if (open && cooldown <= 0) advance();
  });

  return {
    open(speaker: string, ls: string[], done?: () => void): void {
      if (open) return; // one conversation at a time
      if (!ls.length) {
        if (done) done();
        return;
      }
      lines = ls.slice();
      idx = 0;
      onDone = done;
      nameEl.textContent = speaker;
      show(0);
      root.classList.remove('hidden');
      open = true;
      // Ignore the E press that opened the panel (same-frame justPressed).
      cooldown = 0.25;
      player.setMoveEnabled(false);
    },

    isOpen(): boolean {
      return open;
    },

    update(dt: number): void {
      if (!open) return;
      if (cooldown > 0) {
        cooldown -= dt;
        return;
      }
      if (input.justPressed('interact')) advance();
    },
  };
}
