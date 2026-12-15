import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import type { SimUnit } from '@/sim/unit';
import type { SimBuilding } from '@/sim/building';
import { worldToIso } from '@/game/isometric';
import type { AtlasFull } from '@/game/textures';
import { EVO_DIRECTIONS } from '@/data/units';

/**
 * 视图池 —— sim 实体 → Phaser 精灵（uid 索引，增删同步）。
 * 单位：字纹（染阵营色）+ 等距阴影 + 血条/耐力条 + 状态图标 + 精英环。
 */

interface UnitView {
  root: Phaser.GameObjects.Container;
  glyph: Phaser.GameObjects.Image;
  hpBg: Phaser.GameObjects.Image;
  hpFg: Phaser.GameObjects.Image;
  stFg: Phaser.GameObjects.Image;
  evoG: Phaser.GameObjects.Graphics;
  status: Phaser.GameObjects.Image[];
  eliteRing: Phaser.GameObjects.Image;
  auraRing: Phaser.GameObjects.Image;
  uid: number;
}

interface BuildingView {
  root: Phaser.GameObjects.Container;
  glyph: Phaser.GameObjects.Image;
  hpBg: Phaser.GameObjects.Image;
  hpFg: Phaser.GameObjects.Image;
  levelPips: Phaser.GameObjects.Image[];
  id: SimBuilding;
}

interface ProjView {
  sprite: Phaser.GameObjects.Image;
  shadow: Phaser.GameObjects.Image;
  active: boolean;
}

interface ParticleView {
  sprite: Phaser.GameObjects.Image;
  vx: number; vy: number; life: number; maxLife: number;
  active: boolean;
}

const STATUS_CAP = 600;

export class ViewPools {
  private scene: Phaser.Scene;
  private atlas: AtlasFull;
  private unitLayer: Phaser.GameObjects.Container;
  private fxLayer: Phaser.GameObjects.Container;
  units = new Map<number, UnitView>();
  buildings = new Map<SimBuilding, BuildingView>();
  private projPool: ProjView[] = [];
  private partPool: ParticleView[] = [];
  private hpColor = { good: 0x2ecc71, mid: 0xf39c12, bad: 0xe74c3c };

  constructor(scene: Phaser.Scene, atlas: AtlasFull, unitLayer: Phaser.GameObjects.Container, fxLayer: Phaser.GameObjects.Container) {
    this.scene = scene;
    this.atlas = atlas;
    this.unitLayer = unitLayer;
    this.fxLayer = fxLayer;
  }

  private tintOf(hex: string): number {
    return Phaser.Display.Color.HexStringToColor(hex).color;
  }

  private makeUnitView(u: SimUnit): UnitView {
    const scene = this.scene;
    const atlas = this.atlas;
    const root = scene.add.container(0, 0);
    const scale = 0.55 + u.size / 22;
    const glyph = scene.add.image(0, 0, atlas.key, atlas.glyphFrame(u.def.letter)).setScale(scale * 0.9);
    glyph.setTint(this.tintOf('#ffffff'));
    const hpBg = scene.add.image(0, -20 * scale, atlas.key, atlas.frames['bar:bg']!).setScale(scale * 0.9, scale * 0.9);
    const hpFg = scene.add.image(0, -20 * scale, atlas.key, atlas.frames['bar:hp']!).setScale(1, 1).setOrigin(0.5, 0.5);
    const stFg = scene.add.image(0, -20 * scale + 3, atlas.key, atlas.frames['bar:st']!).setScale(1, 1);
    const evoG = scene.add.graphics();
    const eliteRing = scene.add.image(0, 2, atlas.key, atlas.frames['ring:elite']!).setScale(scale * 1.1).setAlpha(0.9);
    const auraRing = scene.add.image(0, 2, atlas.key, atlas.frames['ring:aura']!).setScale(scale * 1.2).setAlpha(0.35);
    const status: Phaser.GameObjects.Image[] = [];
    root.add([auraRing, eliteRing, evoG, glyph, hpBg, hpFg, stFg, ...status]);
    this.unitLayer.add(root);
    return { root, glyph, hpBg, hpFg, stFg, evoG, status, eliteRing, auraRing, uid: u.uid };
  }

  syncBattle(b: Battle, opts: { showBars: boolean; eliteMark: boolean }) {
    // 增
    for (const u of b.units) {
      if (!this.units.has(u.uid)) this.units.set(u.uid, this.makeUnitView(u));
    }
    // 删
    for (const [uid, view] of this.units) {
      if (!b.units.some((u) => u.uid === uid)) {
        view.root.destroy();
        this.units.delete(uid);
      }
    }
    // 同步
    for (const u of b.units) {
      const view = this.units.get(u.uid)!;
      const { ix, iy } = worldToIso(u.x, u.y);
      view.root.setPosition(ix, iy);
      view.root.setDepth(iy);
      const scale = 0.55 + u.size / 22;
      const color = Phaser.Display.Color.HexStringToColor(
        u.factionId === 'player' ? '#ffd700' : u.factionId === 'nature' ? '#5cb85c' : u.factionId === 'abyss' ? '#4a90d9' : u.factionId === 'magma' ? '#e85d3a' : u.factionId === 'void' ? '#8b4dc4' : '#d8d2c2',
      ).color;
      view.glyph.setTint(color);
      // 透明度：潜行/钻地
      let alpha = 1;
      if (u.def.stealth && u.stealthTimer > 0) alpha = 0.45;
      if (u.burrowedTicks > 0) alpha = 0.35;
      view.root.setAlpha(alpha);
      // 血条
      const hpFrac = Math.max(0, u.hp / u.maxHp);
      view.hpBg.setVisible(opts.showBars || hpFrac < 1);
      view.hpFg.setVisible(opts.showBars || hpFrac < 1);
      const w = 54 * scale;
      view.hpBg.setScale(scale, scale);
      view.hpFg.setScale((hpFrac * w) / 60, 1);
      view.hpFg.setPosition(view.hpBg.x - (w / 2) * (1 - hpFrac), view.hpBg.y);
      view.hpFg.setTint(hpFrac > 0.5 ? this.hpColor.good : hpFrac > 0.25 ? this.hpColor.mid : this.hpColor.bad);
      const stFrac = Math.max(0, u.stamina / u.maxStamina);
      view.stFg.setVisible(opts.showBars);
      view.stFg.setScale((stFrac * w) / 60, 1);
      view.stFg.setPosition(view.hpBg.x - (w / 2) * (1 - stFrac), view.hpBg.y + 3.5);
      // 进化条
      view.evoG.clear();
      const evoTotal = EVO_DIRECTIONS.reduce((s, d) => s + (u.evolutions[d] ?? 0), 0);
      if (evoTotal > 0) {
        const colors = [0xe74c3c, 0x3498db, 0x2ecc71, 0xf39c12, 0x9b59b6, 0xf1c40f];
        let x0 = -w / 2;
        for (let i = 0; i < 6; i++) {
          const lv = u.evolutions[EVO_DIRECTIONS[i]!] ?? 0;
          const seg = (w / 6) * (lv / 5);
          view.evoG.fillStyle(colors[i]!, 0.9);
          view.evoG.fillRect(x0, view.hpBg.y + 6, seg - 0.5, 2);
          x0 += w / 6;
        }
      }
      // 精英环/光环
      view.eliteRing.setVisible(opts.eliteMark && u.elite);
      view.auraRing.setVisible(u.shield > 0.5);
      view.auraRing.setAlpha(0.3);
      // 状态图标（最多2个）
      const icons: string[] = [];
      if (u.burnTimer > 0) icons.push('icon:burn');
      if (u.freezeTimer > 0) icons.push('icon:freeze');
      if (u.danceTimer > 0) icons.push('icon:dance');
      while (view.status.length < 2) {
        const img = this.scene.add.image(0, 0, this.atlas.key, 0).setScale(0.5);
        view.root.add(img);
        view.status.push(img);
      }
      view.status.forEach((img, i) => {
        if (i < icons.length && i < 2) {
          img.setFrame(this.atlas.frames[icons[i]!]!).setVisible(true);
          img.setPosition(-12 + i * 24, -34 * scale);
        } else img.setVisible(false);
      });
    }

    // 建筑
    for (const bl of b.buildings) {
      if (!this.buildings.has(bl)) {
        const scene = this.scene;
        const atlas = this.atlas;
        const root = scene.add.container(0, 0);
        const scale = 0.7 + bl.size / 30;
        const glyph = scene.add.image(0, 0, atlas.key, atlas.glyphFrame(bl.type[0]!.toUpperCase())).setScale(scale);
        const pad = scene.add.graphics();
        pad.fillStyle(0x000000, 0.35);
        pad.fillEllipse(0, 8 * scale, 46 * scale, 20 * scale);
        pad.lineStyle(1.5, 0xffffff, 0.16);
        pad.strokeEllipse(0, 8 * scale, 46 * scale, 20 * scale);
        const hpBg = scene.add.image(0, -30 * scale, atlas.key, atlas.frames['bar:bg']!).setScale(scale * 0.8);
        const hpFg = scene.add.image(0, -30 * scale, atlas.key, atlas.frames['bar:hp']!).setScale(1, 1);
        const levelPips: Phaser.GameObjects.Image[] = [];
        root.add([pad, glyph, hpBg, hpFg]);
        this.unitLayer.add(root);
        this.buildings.set(bl, { root, glyph, hpBg, hpFg, levelPips, id: bl });
      }
    }
    for (const [bl, view] of this.buildings) {
      if (!b.buildings.includes(bl)) {
        view.root.destroy();
        this.buildings.delete(bl);
        continue;
      }
      const { ix, iy } = worldToIso(bl.x, bl.y);
      view.root.setPosition(ix, iy);
      view.root.setDepth(iy);
      view.glyph.setTint(this.tintOf(
        bl.factionId === 'player' ? '#ffd700' : bl.factionId === 'nature' ? '#5cb85c' : bl.factionId === 'abyss' ? '#4a90d9' : bl.factionId === 'magma' ? '#e85d3a' : bl.factionId === 'void' ? '#8b4dc4' : '#cfd8e3',
      ));
      const frac = Math.max(0, bl.hp / bl.maxHp);
      const w = 50;
      view.hpFg.setScale((frac * w) / 60, 1);
      view.hpFg.setPosition(view.hpBg.x - (w / 2) * (1 - frac), view.hpBg.y);
      view.hpFg.setTint(frac > 0.5 ? this.hpColor.good : frac > 0.25 ? this.hpColor.mid : this.hpColor.bad);
      // 等级星
      while (view.levelPips.length < Math.min(4, bl.level - 1)) {
        const pip = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['pip:star']!).setScale(0.45);
        view.root.add(pip);
        view.levelPips.push(pip);
      }
      view.levelPips.forEach((pip, i) => pip.setPosition(-16 + i * 11, view.hpBg.y - 10));
    }
  }

  syncProjectiles(b: Battle) {
    let i = 0;
    for (const p of b.projectiles.active) {
      if (i >= STATUS_CAP) break;
      const v = this.projPool[i] ?? this.newProj();
      const { ix, iy } = worldToIso(p.x, p.y);
      const lift = p.kind === 'lob' ? -(p.height || 0) : 0;
      v.sprite.setPosition(ix, iy + lift);
      v.sprite.setDepth(iy + lift + 1);
      v.shadow.setPosition(ix, iy + 4);
      const frame = p.kind === 'arrow' ? 'proj:arrow' : p.kind === 'magic' ? 'proj:magic' : p.kind === 'heal' ? 'proj:heal' : 'proj:lob';
      v.sprite.setFrame(this.atlas.frames[frame]!);
      if (p.kind === 'arrow') {
        v.sprite.setRotation(Math.atan2(p.vy * 0.31, p.vx * 0.62));
        v.sprite.setTint(0xffffff);
      } else if (p.kind === 'magic') {
        v.sprite.setTint(0xd9b8ff);
      } else if (p.kind === 'heal') {
        v.sprite.setTint(0x9fe6a8);
      }
      v.sprite.setVisible(true);
      v.shadow.setVisible(p.kind === 'lob');
      i++;
    }
    for (let k = i; k < this.projPool.length; k++) {
      this.projPool[k]!.sprite.setVisible(false);
      this.projPool[k]!.shadow.setVisible(false);
    }
  }

  private newProj(): ProjView {
    const sprite = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['proj:arrow']!).setScale(0.8);
    const shadow = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['dot']!).setScale(0.25, 0.12).setAlpha(0.25).setVisible(false);
    this.fxLayer.add(sprite);
    this.fxLayer.add(shadow);
    const v = { sprite, shadow, active: true };
    this.projPool.push(v);
    return v;
  }

  spawnParticle(x: number, y: number, color: string, speed: number, life: number, size: number, count = 1) {
    for (let n = 0; n < count; n++) {
      let v = this.partPool.find((p) => !p.active);
      if (!v) {
        if (this.partPool.length >= STATUS_CAP) return;
        const sprite = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['dot']!).setVisible(false);
        this.fxLayer.add(sprite);
        v = { sprite, vx: 0, vy: 0, life: 0, maxLife: 1, active: false };
        this.partPool.push(v);
      }
      const { ix, iy } = worldToIso(x, y);
      const a = Math.random() * Math.PI * 2;
      v.vx = Math.cos(a) * speed * 0.62;
      v.vy = Math.sin(a) * speed * 0.31 - 0.3;
      v.sprite.setPosition(ix, iy);
      v.sprite.setTint(Phaser.Display.Color.HexStringToColor(color).color);
      v.sprite.setScale((size / 8) * (0.6 + Math.random() * 0.5));
      v.sprite.setAlpha(1);
      v.sprite.setVisible(true);
      v.life = life;
      v.maxLife = life;
      v.active = true;
    }
  }

  updateParticles(dt: number) {
    for (const v of this.partPool) {
      if (!v.active) continue;
      v.life -= dt * 60;
      const f = Math.max(0, v.life / v.maxLife);
      if (f <= 0) { v.active = false; v.sprite.setVisible(false); continue; }
      v.sprite.x += v.vx * dt * 60;
      v.sprite.y += v.vy * dt * 60;
      v.vy += 0.02;
      v.sprite.setAlpha(f);
      v.sprite.setScale(v.sprite.scaleX * 0.995);
    }
  }

  clearAll() {
    for (const v of this.units.values()) v.root.destroy();
    this.units.clear();
    for (const v of this.buildings.values()) v.root.destroy();
    this.buildings.clear();
    for (const v of this.projPool) { v.sprite.setVisible(false); v.shadow.setVisible(false); }
    for (const v of this.partPool) { v.active = false; v.sprite.setVisible(false); }
  }
}
