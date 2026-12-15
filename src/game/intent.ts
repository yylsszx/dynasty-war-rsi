import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import { worldToIso } from '@/game/isometric';

/**
 * AI 意图可视化 —— 让 RSI 神经网络的决策“看得见”：
 * 每个单位按当前动作类别画一条指向线（决策色环），可整层开关。
 */
export const INTENT_COLORS: Record<string, number> = {
  0: 0xff7755, // 突进·近敌
  1: 0xff5566, // 突进·弱敌
  2: 0xff4499, // 突进·高值
  3: 0xc8a96e, // 阵守
  4: 0x7cc98a, // 撤退
  5: 0xffaa33, // 侧翼
  6: 0x66e0a0, // 支援
  7: 0x66ccee, // 集结
  8: 0xff5544, // 推进
  9: 0xbb77ee, // 风筝
  10: 0x8899aa, // 按兵
  11: 0xff77cc, // 游击
};

export class IntentOverlay {
  private g: Phaser.GameObjects.Graphics;
  private acc = 999;

  constructor(scene: Phaser.Scene, layer: Phaser.GameObjects.Container) {
    this.g = scene.add.graphics();
    this.g.setDepth(200000);
    layer.add(this.g);
  }

  update(b: Battle, dt: number, enabled: boolean) {
    if (!enabled) {
      if (this.g.visible) { this.g.clear(); this.g.setVisible(false); }
      return;
    }
    this.g.setVisible(true);
    this.acc += dt;
    if (this.acc < 0.12) return;
    this.acc = 0;
    this.g.clear();
    let drawn = 0;
    for (const u of b.units) {
      if (u.playerControlled || u.lastActionId < 0) continue;
      if (drawn++ > 450) break;
      const color = INTENT_COLORS[String(u.lastActionId)] ?? 0xffffff;
      const from = worldToIso(u.x, u.y);
      let tx = u.x, ty = u.y;
      if (u.target && u.target.hp > 0) {
        tx = u.target.x; ty = u.target.y;
      } else {
        // 无目标：按动作画短箭头
        const a = u.facing;
        tx = u.x + Math.cos(a) * 40; ty = u.y + Math.sin(a) * 40;
      }
      const to = worldToIso(tx, ty);
      this.g.lineStyle(1.4, color, 0.42);
      this.g.beginPath();
      this.g.moveTo(from.ix, from.iy);
      this.g.lineTo(to.ix, to.iy);
      this.g.strokePath();
      this.g.fillStyle(color, 0.7);
      this.g.fillCircle(to.ix, to.iy, 1.8);
    }
  }
}
