import { VIEW_W, VIEW_H } from '@/game/viewproj';

/** 相机纯数学（可单测，零 Phaser 依赖）：状态 + 平滑推进
 * 丝滑触控核心：目标变焦指数逼近 + 锚点保持 + 惯性衰减 + 边界橡皮筋。 */
export class CamState {
  cx = 0; cy = 0; z = 1;
  tz = 1;
  vcx = 0; vcy = 0;
  /** 缩放锚点（屏幕点 + 其下世界点），缩放过渡期间保持不动 */
  anchor: { sx: number; sy: number; wx: number; wy: number } | null = null;
  bounds = { x: 0, y: 0, w: VIEW_W, h: VIEW_H };
  viewW = 1280; viewH = 720;
  minZoom = 0.14; maxZoom = 3;

  setBounds(x: number, y: number, w: number, h: number) {
    this.bounds = { x, y, w, h };
  }

  clampZoom(z: number): number {
    return Math.max(this.minZoom, Math.min(this.maxZoom, z));
  }

  /** 视口半宽（世界单位）下的中心活动范围 */
  centerRange() {
    const hw = this.viewW / (2 * this.z), hh = this.viewH / (2 * this.z);
    const b = this.bounds;
    const minX = b.w < hw * 2 ? b.x + b.w / 2 : b.x + hw;
    const maxX = b.w < hw * 2 ? b.x + b.w / 2 : b.x + b.w - hw;
    const minY = b.h < hh * 2 ? b.y + b.h / 2 : b.y + hh;
    const maxY = b.h < hh * 2 ? b.y + b.h / 2 : b.y + b.h - hh;
    return { minX, maxX, minY, maxY };
  }

  clampCenter() {
    const r = this.centerRange();
    this.cx = Math.max(r.minX, Math.min(r.maxX, this.cx));
    this.cy = Math.max(r.minY, Math.min(r.maxY, this.cy));
  }

  /** 平滑推进一帧：变焦插值（锚定）+ 惯性 + 橡皮筋回弹 */
  step(dt: number) {
    // 变焦逼近（临界阻尼感的指数逼近）
    if (Math.abs(this.z - this.tz) > 1e-4) {
      const nz = this.z + (this.tz - this.z) * Math.min(1, dt * 11);
      // 锚定：保持 anchor 世界点在 anchor 屏幕点下
      if (this.anchor) {
        const a = this.anchor;
        this.cx += (a.sx - this.viewW / 2) / this.z - (a.sx - this.viewW / 2) / nz;
        this.cy += (a.sy - this.viewH / 2) / this.z - (a.sy - this.viewH / 2) / nz;
      }
      this.z = nz;
    } else {
      this.z = this.tz;
      if (this.anchor && Math.abs(this.z - this.tz) <= 1e-4) this.anchor = null;
    }
    // 惯性
    if (this.vcx !== 0 || this.vcy !== 0) {
      this.cx += this.vcx * dt;
      this.cy += this.vcy * dt;
      const decay = Math.exp(-4.2 * dt);
      this.vcx *= decay;
      this.vcy *= decay;
      if (Math.hypot(this.vcx, this.vcy) < 3) { this.vcx = 0; this.vcy = 0; }
    }
    // 越界橡皮筋回拉
    const r = this.centerRange();
    const ox = this.cx < r.minX ? r.minX - this.cx : this.cx > r.maxX ? r.maxX - this.cx : 0;
    const oy = this.cy < r.minY ? r.minY - this.cy : this.cy > r.maxY ? r.maxY - this.cy : 0;
    if (ox !== 0) { this.cx += ox * Math.min(1, dt * 9); this.vcx = 0; }
    if (oy !== 0) { this.cy += oy * Math.min(1, dt * 9); this.vcy = 0; }
  }

  /** 拖拽位移（1:1 直Manipulation） */
  panBy(dxScreen: number, dyScreen: number) {
    this.cx -= dxScreen / this.z;
    this.cy -= dyScreen / this.z;
    // 越界阻尼（拉扯感）
    const r = this.centerRange();
    if (this.cx < r.minX) this.cx += (this.cx - r.minX) * -0.55;
    if (this.cx > r.maxX) this.cx += (this.cx - r.maxX) * -0.55;
    if (this.cy < r.minY) this.cy += (this.cy - r.minY) * -0.55;
    if (this.cy > r.maxY) this.cy += (this.cy - r.maxY) * -0.55;
  }

  /** 屏幕点 → 世界点 */
  screenToWorld(sx: number, sy: number) {
    return {
      x: this.cx + (sx - this.viewW / 2) / this.z,
      y: this.cy + (sy - this.viewH / 2) / this.z,
    };
  }

  /** 以某屏幕点为锚设置目标变焦 */
  zoomAt(sx: number, sy: number, targetZoom: number) {
    const w = this.screenToWorld(sx, sy);
    this.anchor = { sx, sy, wx: w.x, wy: w.y };
    // 立即按目标zoom计算中心（step 的锚定插值会平滑跟随）
    this.tz = this.clampZoom(targetZoom);
    if (this.anchor) {
      const a = this.anchor;
      this.cx = a.wx - (a.sx - this.viewW / 2) / this.tz;
      this.cy = a.wy - (a.sy - this.viewH / 2) / this.tz;
      // 重新以当前 z 为基准（cx 由 step 锚定插值补齐）
      this.cx = a.wx - (a.sx - this.viewW / 2) / this.z;
      this.cy = a.wy - (a.sy - this.viewH / 2) / this.z;
    }
  }
}
