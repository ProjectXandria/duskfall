// Unified input: keyboard + mouse (pointer lock) + basic touch.
// Game code reads axes / isDown / justPressed / consumeLook only.

export type Action =
  | 'forward' | 'back' | 'left' | 'right'
  | 'sprint' | 'jump' | 'fire' | 'reload' | 'interact' | 'melee';

const KEYMAP: Record<string, Action> = {
  KeyW: 'forward', ArrowUp: 'forward',
  KeyS: 'back', ArrowDown: 'back',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  ShiftLeft: 'sprint', ShiftRight: 'sprint',
  Space: 'jump',
  KeyR: 'reload',
  KeyE: 'interact',
  KeyF: 'melee', KeyV: 'melee',
};

export class Input {
  axes = { x: 0, z: 0 }; // x: strafe right+, z: forward+
  private down = new Set<Action>();
  private pressed = new Set<Action>();
  private lookDX = 0;
  private lookDY = 0;
  private pointerLocked = false;
  private stickActive = false;
  enabled = true;
  touchMode = false;

  constructor(private el: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const a = KEYMAP[e.code];
      if (a) {
        this.down.add(a);
        this.pressed.add(a);
        if (a === 'jump' || a === 'interact') e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => {
      const a = KEYMAP[e.code];
      if (a) this.down.delete(a);
    });
    window.addEventListener('blur', () => this.down.clear());
    el.addEventListener('mousedown', (e) => {
      if (e.button === 0 && this.pointerLocked) {
        this.down.add('fire');
        this.pressed.add('fire');
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.down.delete('fire');
    });
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === el;
      if (!this.pointerLocked) this.down.delete('fire');
    });
    document.addEventListener('mousemove', (e) => {
      if (this.pointerLocked && this.enabled) {
        this.lookDX += e.movementX;
        this.lookDY += e.movementY;
      }
    });
    el.addEventListener('click', () => {
      if (!this.pointerLocked && this.enabled && !this.touchMode) {
        el.requestPointerLock();
      }
    });
    this.initTouch();
  }

  isDown(a: Action): boolean {
    return this.enabled && this.down.has(a);
  }

  justPressed(a: Action): boolean {
    return this.enabled && this.pressed.has(a);
  }

  consumeLook(): { dx: number; dy: number } {
    const r = { dx: this.lookDX, dy: this.lookDY };
    this.lookDX = 0;
    this.lookDY = 0;
    // keyboard axes from held keys (touch stick writes axes directly)
    if (!this.stickActive) {
      const x = (this.isDown('right') ? 1 : 0) - (this.isDown('left') ? 1 : 0);
      const z = (this.isDown('forward') ? 1 : 0) - (this.isDown('back') ? 1 : 0);
      this.axes.x = x;
      this.axes.z = z;
    }
    return r;
  }

  endFrame(): void {
    this.pressed.clear();
  }

  get locked(): boolean {
    return this.pointerLocked;
  }

  // ---- touch: left-half virtual stick (move), right-half drag (look),
  // fire + interact + jump buttons. Only activates on touch devices.
  private initTouch(): void {
    if (!('ontouchstart' in window)) return;
    this.touchMode = true;
    const stick = { id: -1, ox: 0, oy: 0 };
    const look = { id: -1, lx: 0, ly: 0 };
    const mkBtn = (label: string, right: number, bottom: number, action: Action) => {
      const b = document.createElement('div');
      b.textContent = label;
      b.style.cssText = `position:fixed;right:${right}px;bottom:${bottom}px;width:64px;height:64px;border-radius:32px;background:rgba(255,255,255,0.15);border:2px solid rgba(255,255,255,0.4);color:#fff;display:flex;align-items:center;justify-content:center;font:14px sans-serif;z-index:50;user-select:none;touch-action:none;`;
      document.body.appendChild(b);
      b.addEventListener('touchstart', (e) => { e.preventDefault(); this.down.add(action); this.pressed.add(action); }, { passive: false });
      b.addEventListener('touchend', () => this.down.delete(action));
    };
    mkBtn('FIRE', 24, 120, 'fire');
    mkBtn('E', 104, 40, 'interact');
    mkBtn('JMP', 24, 200, 'jump');
    this.el.addEventListener('touchstart', (e) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.clientX < window.innerWidth / 2 && stick.id === -1) {
          stick.id = t.identifier; stick.ox = t.clientX; stick.oy = t.clientY;
          this.stickActive = true;
        } else if (look.id === -1) {
          look.id = t.identifier; look.lx = t.clientX; look.ly = t.clientY;
        }
      }
    }, { passive: true });
    this.el.addEventListener('touchmove', (e) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === stick.id) {
          const dx = (t.clientX - stick.ox) / 60;
          const dy = (t.clientY - stick.oy) / 60;
          this.axes.x = Math.max(-1, Math.min(1, dx));
          this.axes.z = Math.max(-1, Math.min(1, -dy));
          if (Math.abs(this.axes.x) > 0.15) { this.down.add(this.axes.x > 0 ? 'right' : 'left'); }
          if (Math.abs(this.axes.z) > 0.15) { this.down.add(this.axes.z > 0 ? 'forward' : 'back'); }
        } else if (t.identifier === look.id) {
          this.lookDX += (t.clientX - look.lx) * 2.2;
          this.lookDY += (t.clientY - look.ly) * 2.2;
          look.lx = t.clientX; look.ly = t.clientY;
        }
      }
      e.preventDefault();
    }, { passive: false });
    const endTouch = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === stick.id) {
          stick.id = -1; this.stickActive = false; this.axes.x = 0; this.axes.z = 0;
          this.down.delete('left'); this.down.delete('right');
          this.down.delete('forward'); this.down.delete('back');
        }
        if (t.identifier === look.id) look.id = -1;
      }
    };
    this.el.addEventListener('touchend', endTouch);
    this.el.addEventListener('touchcancel', endTouch);
  }
}
