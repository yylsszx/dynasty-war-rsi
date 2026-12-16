import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import type { BattleScene } from '@/game/scene';
import { VIEW_W, VIEW_H } from '@/game/viewproj';

/**
 * 战场操控 —— 极致丝滑触控：
 * · 单指拖拽 = 1:1 直Manipulation平移（零延迟），松手惯性滑行（指数衰减 + 边界橡皮筋）
 * · 双指捏合 = 以两指中点为锚的缩放（缩放期间可同时平移，目标值 + 帧间平滑逼近）
 * · 滚轮 = 平滑变焦（光标锚定）
 * · 手势：轻点（选中/召唤/建造/集结）· 长按（查看单位）· 双击（放大）· 双指双击（缩小）
 * 开发者机甲：移动端双摇杆 / 桌面 WASD + 空格蓄能光束 + E 冲刺。
 */
export interface ControlActions {
  onTapWorld(x: number, y: number): void;
  onTapUnit(x: number, y: number, longPress?: boolean): void;
  onMechMove(dx: number, dy: number, dt: number): void;
  onMechAim(active: boolean, angle: number, holdMs: number): void;
  onMechDash(): void;
}

export { CamState } from '@/game/camstate';
import { CamState } from '@/game/camstate';

interface PtrRec {
  x: number; y: number; sx: number; sy: number; t: number;
  vx: number; vy: number; lt: number; // 速度采样
}

export class Controls {
  private scene: Phaser.Scene;
  private actions: ControlActions;
  private pointers = new Map<number, PtrRec>();
  private dragMoved = 0;
  private keys: Record<string, boolean> = {};
  private beamHoldStart: number | null = null;
  private aimAngle = 0;
  camS = new CamState();
  /** 手势状态 */
  private lastTapT = 0;
  private lastTapX = 0;
  private lastTapY = 0;
  private longPressTimer: number | null = null;
  private pinchStart: { dist: number; zoom: number } | null = null;
  // 摇杆
  joyLeft: { active: boolean; dx: number; dy: number } = { active: false, dx: 0, dy: 0 };
  joyRight: { active: boolean; dx: number; dy: number } = { active: false, dx: 0, dy: 0 };

  constructor(scene: Phaser.Scene, actions: ControlActions) {
    this.scene = scene;
    this.actions = actions;
    const cam = scene.cameras.main;
    cam.setBackgroundColor('#0a0f14');

    const markUserCam = () => { (scene as BattleScene).userCam = true; };

    scene.input.addPointer(3); // 多点触控余量
    scene.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      const now = Date.now();
      this.pointers.set(p.id, { x: p.x, y: p.y, sx: p.x, sy: p.y, t: now, vx: 0, vy: 0, lt: now });
      this.dragMoved = 0;
      this.cancelLongPress();
      if (this.pointers.size === 1) {
        // 长按检测（单指且未拖动时触发查看）
        this.longPressTimer = window.setTimeout(() => {
          if (this.pointers.size === 1 && this.dragMoved < 10) {
            this.longPressTimer = null;
            this.handleLongPress(p.x, p.y);
          }
        }, 430);
      }
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinchStart = { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y), zoom: this.camS.tz };
        markUserCam();
      }
    });

    scene.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      const rec = this.pointers.get(p.id);
      if (!rec) return;
      const now = Date.now();
      const dt = Math.max(1, now - rec.lt);
      const dx = p.x - rec.x, dy = p.y - rec.y;
      rec.vx = (dx / dt) * 1000 * 0.6 + rec.vx * 0.4; // 平滑速度采样
      rec.vy = (dy / dt) * 1000 * 0.6 + rec.vy * 0.4;
      rec.lt = now;
      rec.x = p.x; rec.y = p.y;
      this.dragMoved += Math.abs(dx) + Math.abs(dy);
      if (this.pointers.size === 1) {
        if (this.dragMoved > 10) this.cancelLongPress();
        markUserCam();
        this.camS.panBy(dx, dy);
        this.camS.vcx = 0; this.camS.vcy = 0; // 拖拽中无惯性
      } else if (this.pointers.size === 2 && this.pinchStart) {
        const [a, b] = [...this.pointers.values()];
        const mx = (a!.x + b!.x) / 2, my = (a!.y + b!.y) / 2;
        const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (d > 8 && this.pinchStart.dist > 8) {
          // 以中点为锚：捏合缩放 + 双指平移（同一公式）
          const w = this.camS.screenToWorld(mx, my);
          this.camS.anchor = { sx: mx, sy: my, wx: w.x, wy: w.y };
          this.camS.tz = this.camS.clampZoom(this.pinchStart.zoom * (d / this.pinchStart.dist));
          this.camS.cx = w.x - (mx - this.camS.viewW / 2) / this.camS.tz;
          this.camS.cy = w.y - (my - this.camS.viewH / 2) / this.camS.tz;
        }
      }
    });

    const endPointer = (p: Phaser.Input.Pointer) => {
      const rec = this.pointers.get(p.id);
      this.pointers.delete(p.id);
      this.cancelLongPress();
      if (this.pointers.size < 2) this.pinchStart = null;
      if (!rec) return;
      const dist = Math.hypot(p.x - rec.sx, p.y - rec.sy);
      const time = Date.now() - rec.t;
      if (this.pointers.size === 0) {
        if (dist < 12 && time < 260) {
          this.handleTapGesture(p.x, p.y);
        } else if (dist >= 12) {
          // 惯性滑行（世界速度 = 屏幕速度 / zoom；上限防高速甩屏失控）
          const MAXV = 2600;
          const vx = Math.max(-MAXV, Math.min(MAXV, rec.vx / this.camS.z));
          const vy = Math.max(-MAXV, Math.min(MAXV, rec.vy / this.camS.z));
          if (Math.hypot(vx, vy) > 60) {
            this.camS.vcx = -vx;
            this.camS.vcy = -vy;
          }
        }
      }
    };
    scene.input.on('pointerup', endPointer);
    scene.input.on('pointerupoutside', endPointer);

    scene.input.on('wheel', (p: Phaser.Input.Pointer, _o: unknown, _dx: number, dy: number) => {
      markUserCam();
      const cur = this.camS.tz;
      this.camS.zoomAt(p.x, p.y, cur * (dy < 0 ? 1.18 : 1 / 1.18));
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

  private cancelLongPress() {
    if (this.longPressTimer !== null) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  /** 双击/双指双击缩放 */
  private handleTapGesture(px: number, py: number) {
    const now = Date.now();
    const isDouble = now - this.lastTapT < 300 && Math.hypot(px - this.lastTapX, py - this.lastTapY) < 42;
    this.lastTapT = now;
    this.lastTapX = px;
    this.lastTapY = py;
    if (isDouble) {
      this.camS.zoomAt(px, py, this.camS.tz * 1.6);
      return;
    }
    this.handleTap(px, py);
  }

  private handleTap(px: number, py: number) {
    const w = this.camS.screenToWorld(px, py);
    if (w.x < 0 || w.x > VIEW_W || w.y < 0 || w.y > VIEW_H) return;
    this.actions.onTapUnit(w.x, w.y);
  }

  private handleLongPress(px: number, py: number) {
    const w = this.camS.screenToWorld(px, py);
    if (w.x < 0 || w.x > VIEW_W || w.y < 0 || w.y > VIEW_H) return;
    this.actions.onTapUnit(w.x, w.y, true);
  }

  /** 适配战场（初始/换图） */
  fitCamera() {
    const s = this.camS;
    s.viewW = this.scene.scale.width;
    s.viewH = this.scene.scale.height;
    // 默认取景：按"两军跨度"（≈1150 世界像素）适配 —— 开局两军同屏、令牌可读；
    // 小地图与捏合手势仍可随时纵览全局。
    s.tz = Math.max(0.62, Math.min(1.1, s.viewH / 1150));
    s.z = s.tz;
    s.cx = VIEW_W / 2;
    s.cy = VIEW_H / 2;
    s.anchor = null;
    s.vcx = 0; s.vcy = 0;
  }

  /** 小地图点击直达（带平滑过渡） */
  centerOnWorld(x: number, y: number) {
    this.camS.vcx = 0; this.camS.vcy = 0;
    // 平滑飞行：设一个短惯性代替瞬移（保持手感）
    this.camS.cx = x; this.camS.cy = y;
  }

  /** 每帧：相机推进（在 scene.update 中于渲染前调用） */
  update(dt: number) {
    const s = this.camS;
    s.viewW = this.scene.scale.width;
    s.viewH = this.scene.scale.height;
    s.step(dt);
    const cam = this.scene.cameras.main;
    cam.setZoom(s.z);
    cam.centerOn(s.cx, s.cy);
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
