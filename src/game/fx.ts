import Phaser from 'phaser';
import type { AtlasFull } from '@/game/textures';

/**
 * 战斗特效层 —— 兵种差异化的可感知打击感。
 * 斩击弧 / 链电折线 / 龙息锥 / 溅射环 / 治疗辉光 / 召唤法阵 / 暴击星爆+飘字。
 * 对象全部池化；Canvas 渲染器不支持 tint，颜色以预烘焙帧表达。
 */
interface FxItem {
  img: Phaser.GameObjects.Image;
  born: number;
  life: number;
  from: { x: number; y: number } | null;
  to: { x: number; y: number } | null;
  kind: 'img' | 'bolt';
}

export interface FxSpec {
  frame: string;
  x: number; y: number;
  angle?: number;
  scale?: number;
  life?: number;
  grow?: number;
  rise?: number;
  boltTo?: { x: number; y: number };
}

const MAX_FX = 220;

export class FxLayer {
  private scene: Phaser.Scene;
  private atlas: AtlasFull;
  private layer: Phaser.GameObjects.Container;
  private pool: Phaser.GameObjects.Image[] = [];
  private active: FxItem[] = [];
  private bolts: Phaser.GameObjects.Graphics;
  private textPool: Phaser.GameObjects.Text[] = [];
  private textActive: { t: Phaser.GameObjects.Text; born: number; life: number }[] = [];

  constructor(scene: Phaser.Scene, atlas: AtlasFull, layer: Phaser.GameObjects.Container) {
    this.scene = scene;
    this.atlas = atlas;
    this.layer = layer;
    this.bolts = scene.add.graphics();
    layer.add(this.bolts);
  }

  spawn(spec: FxSpec) {
    if (this.active.length >= MAX_FX) return;
    let img = this.pool.pop();
    if (!img) {
      img = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames[spec.frame] ?? this.atlas.frames.dot!);
      this.layer.add(img);
    }
    img.setTexture(this.atlas.key, this.atlas.frames[spec.frame] ?? this.atlas.frames.dot!);
    img.setPosition(spec.x, spec.y);
    img.setRotation(spec.angle ?? 0);
    img.setScale(spec.scale ?? 1);
    img.setAlpha(1);
    img.setVisible(true);
    img.setDepth(spec.y + 400);
    this.active.push({
      img, born: this.scene.time.now, life: spec.life ?? 260,
      from: spec.boltTo ? { x: spec.x, y: spec.y } : null,
      to: spec.boltTo ?? null,
      kind: spec.boltTo ? 'bolt' : 'img',
    });
  }

  /** 飘字（暴击/关键事件） */
  floatText(x: number, y: number, text: string, color = '#ffd66e', size = 13) {
    if (this.textActive.length >= 28) return;
    let t = this.textPool.pop();
    if (!t) {
      t = this.scene.add.text(0, 0, '', {
        fontFamily: '"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif',
        fontSize: '13px', stroke: 'rgba(20,22,28,0.9)', strokeThickness: 3,
      });
      this.layer.add(t);
    }
    t.setText(text);
    t.setColor(color);
    t.setFontSize(size);
    t.setPosition(x - t.width / 2, y - 46);
    t.setAlpha(1);
    t.setDepth(y + 600);
    this.textActive.push({ t, born: this.scene.time.now, life: 820 });
  }

  update() {
    const now = this.scene.time.now;
    this.bolts.clear();
    for (let i = this.active.length - 1; i >= 0; i--) {
      const f = this.active[i]!;
      const p = (now - f.born) / f.life;
      if (p >= 1) {
        f.img.setVisible(false);
        this.pool.push(f.img);
        this.active.splice(i, 1);
        continue;
      }
      if (f.kind === 'bolt' && f.from && f.to) {
        // 链电折线（每帧微抖 → 活体电弧）
        const g = this.bolts;
        g.lineStyle(2.6, 0xfff3b0, (1 - p) * 0.95);
        g.beginPath();
        g.moveTo(f.from.x, f.from.y);
        const segs = 4;
        for (let k = 1; k < segs; k++) {
          const t = k / segs;
          const nx = f.from.x + (f.to.x - f.from.x) * t + (Math.random() - 0.5) * 14;
          const ny = f.from.y + (f.to.y - f.from.y) * t + (Math.random() - 0.5) * 14;
          g.lineTo(nx, ny);
        }
        g.lineTo(f.to.x, f.to.y);
        g.strokePath();
        g.lineStyle(1.2, 0xffffff, (1 - p) * 0.8);
        g.beginPath();
        g.moveTo(f.from.x, f.from.y);
        g.lineTo(f.to.x, f.to.y);
        g.strokePath();
      } else {
        f.img.setAlpha(p < 0.7 ? 1 : 1 - (p - 0.7) / 0.3);
        f.img.setScale(f.img.scaleX * 1.012, f.img.scaleY * 1.012);
      }
    }
    for (let i = this.textActive.length - 1; i >= 0; i--) {
      const ft = this.textActive[i]!;
      const p = (now - ft.born) / ft.life;
      if (p >= 1) {
        ft.t.setVisible(false);
        this.textPool.push(ft.t);
        this.textActive.splice(i, 1);
        continue;
      }
      ft.t.setAlpha(p < 0.75 ? 1 : 1 - (p - 0.75) / 0.25);
      ft.t.y -= 0.55;
    }
  }

  clear() {
    for (const f of this.active) { f.img.setVisible(false); this.pool.push(f.img); }
    this.active.length = 0;
    for (const ft of this.textActive) { ft.t.setVisible(false); this.textPool.push(ft.t); }
    this.textActive.length = 0;
    this.bolts.clear();
  }
}
