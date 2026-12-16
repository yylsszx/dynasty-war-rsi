import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import type { SimUnit } from '@/sim/unit';
import type { SimBuilding } from '@/sim/building';
import type { AtlasFull } from '@/game/textures';
import { UNIT_GLYPHS } from '@/data/units';
import { BUILDING_GLYPHS } from '@/data/buildings';
import { EVO_DIRECTIONS } from '@/data/units';
import { paletteIndex } from '@/data/factions';

/**
 * 视图池（v2.0 水墨令牌风）—— sim 实体 → 将棋驹令牌棋子。
 * 单位 = 阵营地面环 + 墨影 + 五边形令牌（阵营缘环）+ 汉字兵符 + 朝向墨签 +
 *        （统帅/部曲首领）军旗 + 血条/耐力条/进化条 + 精英环/护盾环 + 状态图标/等级星。
 * 死亡 = 墨溅（fx:inkdeath）+ 阵营色墨点飞散。
 * 丝滑：sim 60tps 固定步长，渲染按 alpha∈[0,1) 在 (px,py)→(x,y) 插值；
 *       朝向墨签角度做最短弧插值（平滑转向）；玩家机甲每帧直移不插值。
 */

interface UnitView {
  root: Phaser.GameObjects.Container;
  shadow: Phaser.GameObjects.Image;
  gring: Phaser.GameObjects.Image;
  token: Phaser.GameObjects.Image;
  glyph: Phaser.GameObjects.Image;
  tick: Phaser.GameObjects.Image;
  flash: Phaser.GameObjects.Image;
  banner: Phaser.GameObjects.Image | null;
  hpBg: Phaser.GameObjects.Image;
  hpFg: Phaser.GameObjects.Image;
  stFg: Phaser.GameObjects.Image;
  evoG: Phaser.GameObjects.Graphics;
  status: Phaser.GameObjects.Image[];
  eliteRing: Phaser.GameObjects.Image;
  auraRing: Phaser.GameObjects.Image;
  stars: Phaser.GameObjects.Image[];
  uid: number;
  dispH: number;
  /** 朝向墨签平滑角 */
  tickAng: number;
  bannerT: number;
}

interface BuildingView {
  root: Phaser.GameObjects.Container;
  gring: Phaser.GameObjects.Image;
  token: Phaser.GameObjects.Image;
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

interface InkDeathView {
  root: Phaser.GameObjects.Container;
  img: Phaser.GameObjects.Image;
  glyph: Phaser.GameObjects.Image | null;
  t: number;
  dur: number;
  sc: number;
}

const STATUS_CAP = 600;
const INK_CAP = 96;

/** 最短弧角插值 */
function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export class ViewPools {
  private scene: Phaser.Scene;
  private atlas: AtlasFull;
  private unitLayer: Phaser.GameObjects.Container;
  private fxLayer: Phaser.GameObjects.Container;
  units = new Map<number, UnitView>();
  buildings = new Map<SimBuilding, BuildingView>();
  private inkDeaths: InkDeathView[] = [];
  private inkPool: InkDeathView[] = [];
  private projPool: ProjView[] = [];
  private partPool: ParticleView[] = [];
  /** 密度感知：局部邻居数（uid → 0..6），节流刷新 */
  private crowdOf = new Map<number, number>();
  private densityTick = 0;

  constructor(scene: Phaser.Scene, atlas: AtlasFull, unitLayer: Phaser.GameObjects.Container, fxLayer: Phaser.GameObjects.Container) {
    this.scene = scene;
    this.atlas = atlas;
    this.unitLayer = unitLayer;
    this.fxLayer = fxLayer;
  }

  private gringFrameOf(fid: string, battle: Battle): string {
    return this.atlas.gringFrameOf(paletteIndex(fid === 'player' ? '#ffd700' : battle.factionColor(fid)));
  }
  private bannerFrameOf(fid: string, battle: Battle): string {
    return this.atlas.bannerFrameOf(paletteIndex(fid === 'player' ? '#ffd700' : battle.factionColor(fid)));
  }
  private arrowFrameOf(fid: string, battle: Battle): string {
    return this.atlas.arrowFrameOf(paletteIndex(fid === 'player' ? '#ffd700' : battle.factionColor(fid)));
  }
  private tokenFrameOf(fid: string, battle: Battle): string {
    return this.atlas.baseFrameOf(paletteIndex(fid === 'player' ? '#ffd700' : battle.factionColor(fid)));
  }

  private makeUnitView(u: SimUnit): UnitView {
    const scene = this.scene;
    const atlas = this.atlas;
    const root = scene.add.container(0, 0);
    const scale = 0.5 + u.size / 34; // 令牌整体缩放（兵种体积感；留足阵列间隙）
    const shadow = scene.add.image(0, 4, atlas.key, atlas.frames['unit:shadow']!).setScale(scale * 1.05).setAlpha(0.8);
    const gring = scene.add.image(0, 3, atlas.key, atlas.frames['dot']!).setVisible(false); // 帧在 sync 中按阵营刷新
    const token = scene.add.image(0, 0, atlas.key, atlas.frames['base:0']!).setScale(scale);
    const glyph = scene.add.image(0, 1.5 * scale, atlas.key, atlas.letterFrame(UNIT_GLYPHS[u.type] ?? '兵')).setScale(scale * 0.92);
    const tick = scene.add.image(0, 0, atlas.key, atlas.frames['tick:facing']!).setScale(scale);
    const flash = scene.add.image(0, -4 * scale, atlas.key, atlas.frames['unit:flash']!).setScale(scale * 0.8).setAlpha(0);
    const dispH = 19 * scale;
    const barY = -dispH - 11;
    const hpBg = scene.add.image(0, barY, atlas.key, atlas.frames['bar:bg']!).setScale(scale * 0.85, scale * 0.85);
    const hpFg = scene.add.image(0, barY, atlas.key, atlas.frames['bar:hp']!).setScale(1, 1);
    const stFg = scene.add.image(0, barY + 3.5, atlas.key, atlas.frames['bar:st']!).setScale(1, 1);
    const evoG = scene.add.graphics();
    const eliteRing = scene.add.image(0, 0, atlas.key, atlas.frames['ring:elite']!).setScale(scale * 1.0).setAlpha(0.95);
    const auraRing = scene.add.image(0, 0, atlas.key, atlas.frames['ring:aura']!).setScale(scale * 1.08).setAlpha(0.35);
    const status: Phaser.GameObjects.Image[] = [];
    const stars: Phaser.GameObjects.Image[] = [];
    root.add([shadow, gring, eliteRing, auraRing, token, glyph, tick, flash, evoG, hpBg, hpFg, stFg, ...status, ...stars]);
    this.unitLayer.add(root);
    return {
      root, shadow, gring, token, glyph, tick, flash, banner: null, hpBg, hpFg, stFg, evoG, status, eliteRing, auraRing, stars,
      uid: u.uid, dispH, tickAng: u.facing, bannerT: 0,
    };
  }

  syncBattle(b: Battle, opts: { showBars: boolean; eliteMark: boolean; dt?: number; speed?: number }, alpha = 1) {
    const t = alpha <= 0 ? 0 : alpha >= 1 ? 1 : alpha;
    const dt = opts.dt ?? 1 / 60;
    // —— 密度感知（节流）：每 8 帧统计一次局部邻居数，堆叠区令牌微缩透气 ——
    this.densityTick++;
    if (this.densityTick >= 8) {
      this.densityTick = 0;
      const scratch = b.borrowScratchUnits();
      for (const u of b.units) {
        scratch.length = 0;
        b.spatial.collectUnits(u.x, u.y, 30, scratch);
        let n = 0;
        for (const o of scratch) if (o !== u && o.hp > 0) n++;
        this.crowdOf.set(u.uid, Math.min(6, n));
      }
      scratch.length = 0;
    }
    // 增
    for (const u of b.units) {
      if (!this.units.has(u.uid)) this.units.set(u.uid, this.makeUnitView(u));
    }
    // 删（死亡视图交给 kill 事件 → 墨溅池）
    for (const [uid, view] of this.units) {
      if (!b.units.some((x) => x.uid === uid)) {
        view.root.destroy();
        this.units.delete(uid);
      }
    }
    // 同步
    for (const u of b.units) {
      const view = this.units.get(u.uid)!;
      let rx = u.x, ry = u.y;
      if (!u.playerControlled) {
        rx = u.px + (u.x - u.px) * t;
        ry = u.py + (u.y - u.py) * t;
      }
      view.root.setPosition(rx, ry);
      view.root.setDepth(ry);
      // 密度感知缩放：局部 4+ 邻居时微缩（最低 0.82），堆叠区透气不糊片
      const crowd = this.crowdOf.get(u.uid) ?? 0;
      const crowdScale = crowd >= 2 ? Math.max(0.82, 1 - (crowd - 1) * 0.045) : 1;
      const scale = (0.5 + u.size / 34) * crowdScale;
      // 阵营令牌 + 兵符 + 地面环（体积变化：暗物质成长等按 size 调整）
      const effScale = u.size !== u.def.size ? scale * (0.5 + u.size / 34) / (0.5 + u.def.size / 34) : scale;
      view.token.setScale(effScale).setFrame(this.tokenFrameOf(u.factionId, b));
      view.glyph.setScale(effScale * 0.92).setPosition(0, 1.5 * effScale);
      view.gring.setFrame(this.gringFrameOf(u.factionId, b)).setPosition(0, 3).setVisible(true);
      // 朝向墨签：角度平滑（最短弧插值）
      view.tickAng = lerpAngle(view.tickAng, u.facing, Math.min(1, dt * 14));
      const tr = 16.5 * effScale;
      view.tick.setPosition(Math.cos(view.tickAng) * tr, Math.sin(view.tickAng) * tr + 1);
      view.tick.setRotation(view.tickAng);
      view.tick.setScale(effScale);
      // 军旗（统帅常驻 / 部曲首领战时竖旗）：轻摇；失位即收旗
      const squad = b.squads.squadOf(u);
      const isLeader = !!squad && squad.leader === u;
      const wantBanner = u.type === 'commander' || isLeader;
      if (wantBanner) {
        if (!view.banner) {
          view.banner = this.scene.add.image(11 * effScale, -26 * effScale, this.atlas.key, this.bannerFrameOf(u.factionId, b));
          view.root.add(view.banner);
          view.bannerT = 0;
        } else {
          view.banner.setFrame(this.bannerFrameOf(u.factionId, b));
        }
        view.banner.setScale(u.type === 'commander' ? 0.85 : 0.7);
        view.bannerT += dt;
        view.banner.setPosition(11 * effScale, -26 * effScale + Math.sin(view.bannerT * 2.2) * 1.6);
      } else if (view.banner) {
        view.banner.destroy();
        view.banner = null;
      }
      // 透明度：潜行/钻地
      let visA = 1;
      if (u.def.stealth && u.stealthTimer > 0) visA = 0.45;
      if (u.burrowedTicks > 0) visA = 0.35;
      view.token.setAlpha(visA);
      // 密堆区兵符淡出：只留令牌形状+阵营色，避免字标重叠成糊
      const glyphA = crowd >= 4 ? 0.3 : crowd >= 3 ? 0.55 : 1;
      view.glyph.setAlpha(visA * glyphA);
      view.tick.setAlpha(visA * 0.9);
      view.shadow.setAlpha(0.8 * visA);
      view.gring.setAlpha(visA);
      view.banner?.setAlpha(visA);
      // 攻击白闪
      if (u.attackTimer > 0) {
        view.flash.setAlpha(Math.min(0.4, (u.attackTimer / 8) * 0.4));
        view.flash.setPosition(0, -4 * effScale);
        view.flash.setScale(effScale * (0.85 + (8 - u.attackTimer) * 0.012));
      } else view.flash.setAlpha(0);
      // 血条
      const barY = -view.dispH - 11;
      view.hpBg.setPosition(0, barY);
      view.hpFg.setPosition(view.hpBg.x, view.hpBg.y);
      view.stFg.setPosition(view.hpBg.x, view.hpBg.y + 3.5);
      const hpFrac = Math.max(0, u.hp / u.maxHp);
      view.hpBg.setVisible(opts.showBars || hpFrac < 1);
      view.hpFg.setVisible(opts.showBars || hpFrac < 1);
      const w = 50 * scale;
      view.hpBg.setScale(scale * 0.85, scale * 0.85);
      view.hpFg.setScale((hpFrac * w) / 60, scale * 0.85);
      view.hpFg.setPosition(view.hpBg.x - (w / 2) * (1 - hpFrac), view.hpBg.y);
      view.hpFg.setFrame(this.atlas.hpBarFrame(hpFrac));
      const stFrac = Math.max(0, u.stamina / u.maxStamina);
      view.stFg.setVisible(opts.showBars);
      view.stFg.setScale((stFrac * w) / 60, scale * 0.85);
      view.stFg.setPosition(view.hpBg.x - (w / 2) * (1 - stFrac), view.hpBg.y + 3.5);
      // 进化条（6 段）
      view.evoG.clear();
      const evoTotal = EVO_DIRECTIONS.reduce((s, d) => s + (u.evolutions[d] ?? 0), 0);
      if (evoTotal > 0) {
        const colors = [0x8a3a32, 0x3a6a8a, 0x3f8f6b, 0xc9862e, 0x70548a, 0xb5893a];
        let x0 = -w / 2;
        for (let i = 0; i < 6; i++) {
          const lv = u.evolutions[EVO_DIRECTIONS[i]!] ?? 0;
          const seg = (w / 6) * (lv / 5);
          view.evoG.fillStyle(colors[i]!, 0.9);
          view.evoG.fillRect(x0, view.hpBg.y + 6, seg - 0.5, 2);
          x0 += w / 6;
        }
      }
      // 精英环/护盾环
      view.eliteRing.setVisible(opts.eliteMark && u.elite);
      view.auraRing.setVisible(u.shield > 0.5);
      view.auraRing.setAlpha(0.32);
      // 状态图标（最多2个）
      const icons: string[] = [];
      if (u.burnTimer > 0) icons.push('icon:burn');
      if (u.freezeTimer > 0) icons.push('icon:freeze');
      if (u.danceTimer > 0) icons.push('icon:dance');
      while (view.status.length < 2) {
        const img = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['dot']!).setScale(0.5);
        view.root.add(img);
        view.status.push(img);
      }
      view.status.forEach((img, i) => {
        if (i < icons.length && i < 2) {
          img.setFrame(this.atlas.frames[icons[i]!]!).setVisible(true);
          img.setPosition(-13 + i * 26, view.hpBg.y - 12);
        } else img.setVisible(false);
      });
      // 等级星
      const starN = Math.min(4, u.level - 1);
      while (view.stars.length < starN) {
        const pip = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['pip:star']!).setScale(0.38);
        view.root.add(pip);
        view.stars.push(pip);
      }
      view.stars.forEach((pip, i) => {
        if (i < starN) {
          pip.setVisible(true);
          pip.setPosition(-((starN - 1) * 5.5) + i * 11, view.hpBg.y - 10);
        } else pip.setVisible(false);
      });
    }

    // 建筑
    for (const bl of b.buildings) {
      if (!this.buildings.has(bl)) {
        const scene = this.scene;
        const atlas = this.atlas;
        const root = scene.add.container(0, 0);
        const scale = 0.9 + bl.size / 34;
        const gring = scene.add.image(0, 2, atlas.key, atlas.frames['dot']!).setScale(scale * 1.5, scale * 0.62);
        const token = scene.add.image(0, 0, atlas.key, atlas.buildingTokenFrameOf(0)).setScale(scale);
        const glyph = scene.add.image(0, 1, atlas.key, atlas.letterFrame(BUILDING_GLYPHS[bl.type] ?? '营')).setScale(scale * 0.9);
        const hpBg = scene.add.image(0, -30 * scale, atlas.key, atlas.frames['bar:bg']!).setScale(scale * 0.8);
        const hpFg = scene.add.image(0, -30 * scale, atlas.key, atlas.frames['bar:hp']!).setScale(1, 1);
        const levelPips: Phaser.GameObjects.Image[] = [];
        root.add([gring, token, glyph, hpBg, hpFg]);
        this.unitLayer.add(root);
        this.buildings.set(bl, { root, gring, token, glyph, hpBg, hpFg, levelPips, id: bl });
      }
    }
    for (const [bl, view] of this.buildings) {
      if (!b.buildings.includes(bl)) {
        view.root.destroy();
        this.buildings.delete(bl);
        continue;
      }
      view.root.setPosition(bl.x, bl.y);
      view.root.setDepth(bl.y);
      const pIdx = paletteIndex(bl.factionId === 'player' ? '#ffd700' : b.factionColor(bl.factionId));
      view.token.setFrame(this.atlas.buildingTokenFrameOf(pIdx));
      view.gring.setFrame(this.atlas.gringFrameOf(pIdx));
      const frac = Math.max(0, bl.hp / bl.maxHp);
      const w = 50;
      view.hpFg.setScale((frac * w) / 60, 1);
      view.hpFg.setPosition(view.hpBg.x - (w / 2) * (1 - frac), view.hpBg.y);
      view.hpFg.setFrame(this.atlas.hpBarFrame(frac));
      // 等级星
      while (view.levelPips.length < Math.min(4, bl.level - 1)) {
        const pip = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['pip:star']!).setScale(0.42);
        view.root.add(pip);
        view.levelPips.push(pip);
      }
      view.levelPips.forEach((pip, i) => pip.setPosition(-16 + i * 11, view.hpBg.y - 10));
    }
  }

  /** 死亡：墨溅 + 阵营色墨点飞散（kill 事件驱动） */
  playDeath(b: Battle, x: number, y: number, type: string, factionId: string) {
    // 墨点飞散（阵营色）
    const color = factionId === 'player' ? '#ffd700' : b.factionColor(factionId);
    this.spawnParticle(x, y, color, 2.6, 20, 4, 7);
    this.spawnParticle(x, y, '#2a241e', 2.2, 26, 5, 5);
    // 朵状墨溅
    if (this.inkDeaths.length >= INK_CAP) {
      const oldest = this.inkDeaths.shift()!;
      this.retireInk(oldest);
    }
    let dv = this.inkPool.pop();
    if (!dv) {
      const root = this.scene.add.container(0, 0);
      const img = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['fx:inkdeath']!);
      const glyph = this.scene.add.image(0, -2, this.atlas.key, this.atlas.letterFrame('殁')).setScale(0.5).setAlpha(0.85);
      root.add([img, glyph]);
      this.unitLayer.add(root);
      dv = { root, img, glyph, t: 0, dur: 0.5, sc: 1 };
    }
    const sizeScale = 0.7 + (UNIT_GLYPHS[type] ? 0.35 : 0.2);
    dv.t = 0;
    dv.dur = 0.5;
    dv.sc = sizeScale;
    dv.root.setPosition(x, y);
    dv.root.setDepth(y + 2);
    dv.root.setAlpha(1);
    dv.root.setScale(0.4);
    dv.root.setVisible(true);
    this.inkDeaths.push(dv);
  }

  private retireInk(dv: InkDeathView) {
    dv.root.setVisible(false);
    this.inkPool.push(dv);
  }

  private stepInk(dt: number) {
    for (let i = this.inkDeaths.length - 1; i >= 0; i--) {
      const dv = this.inkDeaths[i]!;
      dv.t += dt;
      const p = dv.t / dv.dur;
      if (p >= 1) {
        this.retireInk(dv);
        this.inkDeaths.splice(i, 1);
        continue;
      }
      // 弹出（0→0.25 过冲）→ 定格 → 淡出
      const pop = p < 0.25 ? 0.4 + (p / 0.25) * 0.75 : 1.15 - (p - 0.25) * 0.2;
      dv.root.setScale(pop * dv.sc);
      dv.root.setAlpha(p < 0.6 ? 1 : 1 - (p - 0.6) / 0.4);
    }
  }

  syncProjectiles(b: Battle, alpha = 1) {
    const t = alpha <= 0 ? 0 : alpha >= 1 ? 1 : alpha;
    let i = 0;
    for (const p of b.projectiles.active) {
      if (i >= STATUS_CAP) break;
      const v = this.projPool[i] ?? this.newProj();
      v.sprite.setPosition(p.px + (p.x - p.px) * t, p.py + (p.y - p.py) * t);
      v.sprite.setDepth(p.y + 1);
      v.shadow.setPosition(p.px + (p.x - p.px) * t, p.py + (p.y - p.py) * t + 4);
      const frame = p.kind === 'arrow' ? this.arrowFrameOf(p.factionId, b)
        : p.kind === 'magic' ? this.atlas.frames['proj:magic']!
        : p.kind === 'heal' ? this.atlas.frames['proj:heal']!
        : p.kind === 'bullet' ? this.atlas.frames['proj:bullet']!
        : this.atlas.frames['proj:lob']!;
      v.sprite.setFrame(frame);
      if (p.kind === 'arrow' || p.kind === 'bullet') {
        v.sprite.setRotation(Math.atan2(p.vy, p.vx));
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
    const sprite = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['proj:arrow']!).setScale(0.85);
    const shadow = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['dot']!).setScale(0.22, 0.12).setAlpha(0.22).setVisible(false);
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
      const a = Math.random() * Math.PI * 2;
      v.vx = Math.cos(a) * speed;
      v.vy = Math.sin(a) * speed - 0.25;
      v.sprite.setPosition(x, y);
      v.sprite.setDepth(y + 500);
      // 色相量化帧（Canvas 渲染器无 tint，用预烘焙彩色圆点）
      v.sprite.setFrame(this.atlas.dotFrameOf(color));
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
      v.vy += 0.018;
      v.sprite.setAlpha(f);
      v.sprite.setScale(v.sprite.scaleX * 0.995);
    }
  }

  /** 每渲染帧调用（墨溅步进） */
  tick(dt: number) {
    if (this.inkDeaths.length > 0) this.stepInk(dt);
  }

  clearAll() {
    for (const v of this.units.values()) v.root.destroy();
    this.units.clear();
    for (const v of this.buildings.values()) v.root.destroy();
    this.buildings.clear();
    for (const dv of this.inkDeaths) this.retireInk(dv);
    this.inkDeaths.length = 0;
    for (const v of this.projPool) { v.sprite.setVisible(false); v.shadow.setVisible(false); }
    for (const v of this.partPool) { v.active = false; v.sprite.setVisible(false); }
  }
}
