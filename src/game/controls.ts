import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import type { BattleScene } from '@/game/scene';
import { VIEW_W, VIEW_H } from '@/game/viewproj';

/**
 * 战场操控 —— 相机（拖拽平移/双指捏合/滚轮缩放）+ 点击（召唤/建造/集结/选中）。
 * 开发者机甲：移动端双摇杆 / 桌面 WASD + 空格蓄能光束 + E 冲刺。
 */
export interface ControlActions {
  onTapWorld(x: number, y: number): void;
  onTapUnit(x: number, y: number): void;
  onMechMove(dx: number, dy: number, dt: number): void;
  onMechAim(active: boolean, angle: number, holdMs: number): void;
  onMechDash(): void;
}

export class Controls {
  private scene: Phaser.Scene;
  private actions: ControlActions;
  private pointers = new Map<number, { x: number; y: number; sx: number; sy: number; t: number }>();
  private pinchDist: number | null = null;
  private dragMoved = 0;
  private keys: Record<string, boolean> = {};
  private beamHoldStart: number | null = null;
  private aimAngle = 0;
  // 摇杆
  joyLeft: { active: boolean; dx: number; dy: number } = { active: false, dx: 0, dy: 0 };
  joyRight: { active: boolean; dx: number; dy: number } = { active: false, dx: 0, dy: 0 };

  constructor(scene: Phaser.Scene, actions: ControlActions) {
    this.scene = scene;
    this.actions = actions;
    const cam = scene.cameras.main;
    cam.setBackgroundColor('#0a0f14');

    const markUserCam = () => { (scene as BattleScene).userCam = true; };

    scene.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      this.pointers.set(p.id, { x: p.x, y: p.y, sx: p.x, sy: p.y, t: Date.now() });
      this.dragMoved = 0;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinchDist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      }
    });

    scene.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      const rec = this.pointers.get(p.id);
      if (!rec) return;
      const dx = p.x - rec.x, dy = p.y - rec.y;
      rec.x = p.x; rec.y = p.y;
      this.dragMoved += Math.abs(dx) + Math.abs(dy);
      if (this.pointers.size === 1) {
        cam.scrollX -= dx / cam.zoom;
        cam.scrollY -= dy / cam.zoom;
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (this.pinchDist && d > 4) {
          markUserCam();
          const before = cam.zoom;
          cam.setZoom(Phaser.Math.Clamp(before * (d / this.pinchDist), 0.14, 3));
          this.pinchDist = d;
          this.keepCursor(p, before);
        }
      }
    });

    const endPointer = (p: Phaser.Input.Pointer) => {
      const rec = this.pointers.get(p.id);
      this.pointers.delete(p.id);
      if (this.pointers.size < 2) this.pinchDist = null;
      if (!rec) return;
      const dist = Math.hypot(p.x - rec.sx, p.y - rec.sy);
      const time = Date.now() - rec.t;
      if (dist < 14 && time < 400 && this.pointers.size === 0) {
        this.handleTap(p.x, p.y);
      }
    };
    scene.input.on('pointerup', endPointer);
    scene.input.on('pointerupoutside', endPointer);

    scene.input.on('wheel', (p: Phaser.Input.Pointer, _o: unknown, _dx: number, dy: number) => {
      markUserCam();
      const cam2 = scene.cameras.main;
      const before = cam2.zoom;
      cam2.setZoom(Phaser.Math.Clamp(before * (dy < 0 ? 1.12 : 1 / 1.12), 0.14, 3));
      this.keepCursor(p, before);
    });

    // 键盘（机甲）
    scene.input.keyboard!.on('keydown', (e: KeyboardEvent) => {
      this.keys[e.code] = true;
      if (e.code === 'KeyE') this.actions.onMechDash();
    });
    scene.input.keyboard!.on('keyup', (e: KeyboardEvent) => {
      this.keys[e.code] = false;
      if (e.code === 'Space') {
        if (this.beamHoldStart !== null) {
          this.actions.onMechAim(true, this.aimAngle, Date.now() - this.beamHoldStart);
          this.beamHoldStart = null;
        }
      }
    });
  }

  private keepCursor(p: Phaser.Input.Pointer, beforeZoom: number) {
    const cam = this.scene.cameras.main;
    // 保持指针下的世界点不动
    const wx = (p.x - cam.width / 2) / beforeZoom + cam.midPoint.x;
    const wy = (p.y - cam.height / 2) / beforeZoom + cam.midPoint.y;
    cam.centerOn(wx, wy);
  }

  private handleTap(px: number, py: number) {
    const cam = this.scene.cameras.main;
    const w = cam.getWorldPoint(px, py);
    if (w.x < 0 || w.x > VIEW_W || w.y < 0 || w.y > VIEW_H) return;
    this.actions.onTapUnit(w.x, w.y);
  }

  /** 每帧驱动机甲 */
  tick(dt: number, battle: Battle) {
    const mech = battle.units.find((u) => u.playerControlled && u.hp > 0);
    let mx = 0, my = 0;
    if (mech) {
      if (this.keys['KeyW'] || this.keys['ArrowUp']) my -= 1;
      if (this.keys['KeyS'] || this.keys['ArrowDown']) my += 1;
      if (this.keys['KeyA'] || this.keys['ArrowLeft']) mx -= 1;
      if (this.keys['KeyD'] || this.keys['ArrowRight']) mx += 1;
      if (this.joyLeft.active) { mx = this.joyLeft.dx; my = this.joyLeft.dy; }
      const len = Math.hypot(mx, my);
      if (len > 1) { mx /= len; my /= len; }
      if (len > 0.05) this.actions.onMechMove(mx, my, dt);
      if (this.joyRight.active && (this.joyRight.dx !== 0 || this.joyRight.dy !== 0)) {
        if (this.beamHoldStart === null) this.beamHoldStart = Date.now();
        this.aimAngle = Math.atan2(this.joyRight.dy, this.joyRight.dx);
      } else if (this.beamHoldStart !== null && !this.keys['Space']) {
        this.actions.onMechAim(true, this.aimAngle, Date.now() - this.beamHoldStart);
        this.beamHoldStart = null;
      }
      if (this.keys['Space'] && this.beamHoldStart === null) this.beamHoldStart = Date.now();
    }
  }
}

/** DOM 双摇杆（触屏） */
export class DomJoysticks {
  private layer: HTMLElement;
  private left!: { base: HTMLElement; knob: HTMLElement };
  private right!: { base: HTMLElement; knob: HTMLElement };
  state = {
    left: { active: false, dx: 0, dy: 0 },
    right: { active: false, dx: 0, dy: 0 },
  };
  onDash?: () => void;

  constructor(layer: HTMLElement) {
    this.layer = layer;
    this.build();
  }

  private build() {
    this.layer.innerHTML = `
      <div class="joy" id="joy-l" style="left:76px"><div class="joy-knob"></div></div>
      <div class="joy joy-fire" id="joy-r" style="right:76px"><div class="joy-knob"></div></div>`;
    const R = 56;
    const mk = (id: string, side: 'left' | 'right') => {
      const base = this.layer.querySelector(id)! as HTMLElement;
      const knob = base.querySelector('.joy-knob')! as HTMLElement;
      const st = this.state[side];
      let pid: number | null = null;
      let cx = 0, cy = 0;
      let downAt = 0;
      base.addEventListener('pointerdown', (e) => {
        pid = e.pointerId;
        const r = base.getBoundingClientRect();
        cx = r.left + r.width / 2; cy = r.top + r.height / 2;
        downAt = Date.now();
        st.active = true;
        base.setPointerCapture(pid);
        e.preventDefault();
      });
      base.addEventListener('pointermove', (e) => {
        if (pid !== e.pointerId) return;
        let dx = e.clientX - cx, dy = e.clientY - cy;
        const d = Math.hypot(dx, dy);
        if (d > R) { dx = (dx / d) * R; dy = (dy / d) * R; }
        st.dx = dx / R; st.dy = dy / R;
        knob.style.transform = `translate(${dx}px, ${dy}px)`;
      });
      const up = (e: PointerEvent) => {
        if (pid !== e.pointerId) return;
        pid = null;
        // 左摇杆双击 = 冲刺
        if (side === 'left' && Date.now() - downAt < 220) this.onDash?.();
        st.active = false; st.dx = 0; st.dy = 0;
        knob.style.transform = 'translate(0,0)';
      };
      base.addEventListener('pointerup', up);
      base.addEventListener('pointercancel', up);
    };
    this.left = { base: this.layer.querySelector('#joy-l')! as HTMLElement, knob: this.layer.querySelector('#joy-l .joy-knob')! as HTMLElement };
    this.right = { base: this.layer.querySelector('#joy-r')! as HTMLElement, knob: this.layer.querySelector('#joy-r .joy-knob')! as HTMLElement };
    mk('#joy-l', 'left');
    mk('#joy-r', 'right');
  }

  setVisible(v: boolean) {
    this.layer.style.display = v ? 'block' : 'none';
  }
}

export const VIEW_SIZE = { w: VIEW_W, h: VIEW_H };
