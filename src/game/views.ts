import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import type { SimUnit } from '@/sim/unit';
import type { SimBuilding } from '@/sim/building';
import type { AtlasFull } from '@/game/textures';
import type { SpriteLib, FrameDef, AnimName } from '@/game/sprites';
import { EVO_DIRECTIONS } from '@/data/units';
import { paletteIndex } from '@/data/factions';

/**
 * 视图池 —— sim 实体 → Phaser 精灵（uid 索引，增删同步）。
 * 精灵模式：Open Duelyst 帧动画（idle/run/attack）+ 阵营地面环 + 柔影 +
 *           血条/耐力条/进化条 + 精英环/护盾环 + 状态图标 + 等级星；
 *           死亡 → 死亡动画池（kill 事件驱动，一次性播完淡出）。
 * 回退模式：无精灵数据时保留原版"彩圆白字"形式。
 * 丝滑关键：sim 为 60tps 固定步长，渲染帧率任意（46/60/120Hz…），
 * 每帧按 alpha∈[0,1) 在上一 tick 位置(px,py)与当前位置(x,y)之间插值；
 * 玩家机甲每帧直移，不插值。
 */

interface UnitView {
  root: Phaser.GameObjects.Container;
  shadow: Phaser.GameObjects.Image;
  glyph: Phaser.GameObjects.Image;
  letter: Phaser.GameObjects.Image;
  spr: Phaser.GameObjects.Image | null;
  gring: Phaser.GameObjects.Image | null;
  flash: Phaser.GameObjects.Image;
  hpBg: Phaser.GameObjects.Image;
  hpFg: Phaser.GameObjects.Image;
  stFg: Phaser.GameObjects.Image;
  evoG: Phaser.GameObjects.Graphics;
  status: Phaser.GameObjects.Image[];
  eliteRing: Phaser.GameObjects.Image;
  auraRing: Phaser.GameObjects.Image;
  stars: Phaser.GameObjects.Image[];
  uid: number;
  // —— 动画状态（仅精灵模式）——
  anim: AnimName;
  animIdx: number;
  animAcc: number;
  attackT: number;
  prevAtk: number;
  faceLeft: boolean;
  curFrame: string;
  dispH: number;
}

interface BuildingView {
  root: Phaser.GameObjects.Container;
  glyph: Phaser.GameObjects.Image;
  letter: Phaser.GameObjects.Image;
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

interface DyingView {
  root: Phaser.GameObjects.Container;
  spr: Phaser.GameObjects.Image;
  shadow: Phaser.GameObjects.Image;
  type: string;
  frames: FrameDef[];
  idx: number;
  acc: number;
  fps: number;
  sc: number;
  faceLeft: boolean;
  phase: 'anim' | 'fade';
  fadeT: number;
}

const STATUS_CAP = 600;
const DYING_CAP = 96;

export class ViewPools {
  private scene: Phaser.Scene;
  private atlas: AtlasFull;
  private lib: SpriteLib | null = null;
  private unitLayer: Phaser.GameObjects.Container;
  private fxLayer: Phaser.GameObjects.Container;
  units = new Map<number, UnitView>();
  buildings = new Map<SimBuilding, BuildingView>();
  private dying: DyingView[] = [];
  private dyingPool: DyingView[] = [];
  private projPool: ProjView[] = [];
  private partPool: ParticleView[] = [];

  constructor(scene: Phaser.Scene, atlas: AtlasFull, unitLayer: Phaser.GameObjects.Container, fxLayer: Phaser.GameObjects.Container) {
    this.scene = scene;
    this.atlas = atlas;
    this.unitLayer = unitLayer;
    this.fxLayer = fxLayer;
  }

  /** 精灵库就绪后注入（异步加载，失败则永久回退） */
  attachSpriteLib(lib: SpriteLib) {
    this.lib = lib;
    // 既有视图在下一帧同步时逐个升级为精灵模式
  }

  private tintOf(hex: string): number {
    return Phaser.Display.Color.HexStringToColor(hex).color;
  }

  /** 阵营色 → 预烘焙圆底帧（双渲染器一致，不依赖 tint） */
  private baseFrameOf(fid: string, battle?: Battle): string {
    const hex = fid === 'player' ? '#ffd700'
      : battle ? battle.factionColor(fid)
        : fid === 'nature' ? '#5cb85c' : fid === 'abyss' ? '#4a90d9' : fid === 'magma' ? '#e85d3a' : fid === 'void' ? '#8b4dc4' : '#c0392b';
    return this.atlas.baseFrameOf(paletteIndex(hex));
  }

  private gringFrameOf(fid: string, battle: Battle): string {
    const hex = fid === 'player' ? '#ffd700' : battle.factionColor(fid);
    return this.atlas.gringFrameOf(paletteIndex(hex));
  }

  private arrowFrameOf(fid: string, battle: Battle): string {
    return this.atlas.arrowFrameOf(paletteIndex(fid === 'player' ? '#ffd700' : battle.factionColor(fid)));
  }

  private makeUnitView(u: SimUnit): UnitView {
    const scene = this.scene;
    const atlas = this.atlas;
    const root = scene.add.container(0, 0);
    const scale = 0.6 + u.size / 24;
    const shadow = scene.add.image(0, 3 * scale, atlas.key, atlas.frames['unit:shadow']!).setScale(scale * 1.05).setAlpha(0.85);
    const glyph = scene.add.image(0, 0, atlas.key, atlas.baseFrameOf(0)).setScale(scale);
    const letter = scene.add.image(0, 0, atlas.key, atlas.letterFrame(u.def.letter)).setScale(scale);
    const flash = scene.add.image(0, 0, atlas.key, atlas.frames['unit:flash']!).setScale(scale).setAlpha(0);
    const dispH = 34 + u.def.size * 2.2;
    const barY = -(22 * scale + (this.lib?.has(u.type) ? dispH * 0.55 : 0));
    const hpBg = scene.add.image(0, barY, atlas.key, atlas.frames['bar:bg']!).setScale(scale * 0.85, scale * 0.85);
    const hpFg = scene.add.image(0, barY, atlas.key, atlas.frames['bar:hp']!).setScale(1, 1);
    const stFg = scene.add.image(0, barY + 3, atlas.key, atlas.frames['bar:st']!).setScale(1, 1);
    const evoG = scene.add.graphics();
    const eliteRing = scene.add.image(0, 0, atlas.key, atlas.frames['ring:elite']!).setScale(scale * 1.05).setAlpha(0.95);
    const auraRing = scene.add.image(0, 0, atlas.key, atlas.frames['ring:aura']!).setScale(scale * 1.1).setAlpha(0.35);
    const status: Phaser.GameObjects.Image[] = [];
    const stars: Phaser.GameObjects.Image[] = [];
    let spr: Phaser.GameObjects.Image | null = null;
    let gring: Phaser.GameObjects.Image | null = null;
    if (this.lib?.has(u.type)) {
      spr = scene.add.image(0, 0, '', undefined);
      gring = scene.add.image(0, 1, atlas.key, atlas.gringFrameOf(0)).setVisible(true);
    }
    root.add([shadow, auraRing, eliteRing, ...(gring ? [gring] : []), glyph, flash, ...(spr ? [spr] : []), letter, evoG, hpBg, hpFg, stFg, ...status, ...stars]);
    this.unitLayer.add(root);
    if (spr) { glyph.setVisible(false); letter.setVisible(false); }
    return { root, shadow, glyph, letter, spr, gring, flash, hpBg, hpFg, stFg, evoG, status, eliteRing, auraRing, stars, uid: u.uid, anim: 'idle', animIdx: 0, animAcc: 0, attackT: 0, prevAtk: 0, faceLeft: false, curFrame: '', dispH };
  }

  /** 帧步进：切换纹理 + 原点（锚点=脚底中心，per-frame 修正） */
  private stepFrame(view: UnitView, type: string, anim: AnimName, idx: number, effScale: number) {
    const lib = this.lib!;
    const def = lib.animOf(type, anim);
    if (!def || def.f.length === 0) return;
    const f = def.f[idx % def.f.length]!;
    const name = `dw:${type}:${anim}:${idx % def.f.length}`;
    if (view.curFrame !== name) {
      view.curFrame = name;
      view.spr!.setTexture(lib.pageKey(f.p), name);
      view.spr!.setOrigin(Math.min(1.2, Math.max(-0.2, -f.dx / f.w)), Math.min(1.2, Math.max(-0.2, -f.dy / f.h)));
    }
    view.spr!.setScale(effScale);
    view.spr!.setFlipX(view.faceLeft);
  }

  syncBattle(b: Battle, opts: { showBars: boolean; eliteMark: boolean; dt?: number; speed?: number }, alpha = 1) {
    const t = alpha <= 0 ? 0 : alpha >= 1 ? 1 : alpha;
    const dt = opts.dt ?? 1 / 60;
    const simSpeed = opts.speed ?? 1;
    // 增
    for (const u of b.units) {
      if (!this.units.has(u.uid)) this.units.set(u.uid, this.makeUnitView(u));
    }
    // 删（死亡视图交给 kill 事件 → 死亡动画池）
    for (const [uid, view] of this.units) {
      if (!b.units.some((x) => x.uid === uid)) {
        view.root.destroy();
        this.units.delete(uid);
      }
    }
    // 同步（插值定位：丝滑行动）
    for (const u of b.units) {
      const view = this.units.get(u.uid)!;
      let rx = u.x, ry = u.y;
      if (!u.playerControlled) {
        rx = u.px + (u.x - u.px) * t;
        ry = u.py + (u.y - u.py) * t;
      }
      view.root.setPosition(rx, ry);
      view.root.setDepth(ry);
      const scale = 0.6 + u.size / 24;
      const sd = this.lib?.units[u.type];
      if (sd) {
        // ———— 精灵模式 ————
        if (!view.spr) {
          // 库延迟就绪后的热升级
          view.spr = this.scene.add.image(0, 0, '', undefined);
          view.gring = this.scene.add.image(0, 1, this.atlas.key, this.gringFrameOf(u.factionId, b));
          view.root.add(view.gring);
          view.root.add(view.spr);
          view.glyph.setVisible(false);
          view.letter.setVisible(false);
        }
        view.gring?.setFrame(this.gringFrameOf(u.factionId, b));
        // 攻击触发（attackTimer 0→8）
        if (u.attackTimer > 0 && view.prevAtk === 0) {
          const ad = sd.anims.attack;
          view.attackT = ad ? ad.f.length / ad.fps : 0.35;
          view.anim = 'attack';
          view.animIdx = 0;
          view.animAcc = 0;
        }
        view.prevAtk = u.attackTimer;
        if (view.attackT > 0) view.attackT -= dt * Math.max(0.4, simSpeed);
        // 移动判定（本 tick 位移）
        const moving = Math.abs(u.x - u.px) + Math.abs(u.y - u.py) > 0.04 || Math.hypot(u.vx, u.vy) > 0.05;
        // 动画选择（缺帧时逐级回退：重力井等固定体无 run/attack 帧）
        const has = (a: AnimName) => (sd.anims[a]?.f.length ?? 0) > 0;
        let want: AnimName;
        if (view.attackT > 0 && has('attack')) want = 'attack';
        else if (moving && has('run')) want = 'run';
        else if (has('idle')) want = 'idle';
        else if (has('run')) want = 'run';
        else want = 'attack';
        if (want !== view.anim && view.anim !== 'attack') {
          view.anim = want;
          view.animIdx = 0;
          view.animAcc = 0;
        }
        if (view.anim === 'attack' && view.attackT <= 0) {
          view.anim = moving && has('run') ? 'run' : 'idle';
          view.animIdx = 0;
          view.animAcc = 0;
        }
        // 朝向（带迟滞，防近战抖动）
        const fx = Math.cos(u.facing);
        if (fx < -0.12) view.faceLeft = true;
        else if (fx > 0.12) view.faceLeft = false;
        // 体积变化（暗物质成长等）
        const effScale = u.size !== u.def.size
          ? sd.sc * ((34 + u.size * 2.2) / (34 + u.def.size * 2.2))
          : sd.sc;
        // 帧步进
        const def = sd.anims[view.anim];
        if (def && def.f.length > 0) {
          const fps = view.anim === 'run' ? Math.min(18, 8 + u.def.speed * 1.5) : def.fps;
          view.animAcc += dt * Math.max(0.4, simSpeed);
          const step = 1 / fps;
          while (view.animAcc >= step) {
            view.animAcc -= step;
            if (view.anim === 'attack' && view.animIdx >= def.f.length - 1) break; // 收招定格
            view.animIdx++;
          }
          this.stepFrame(view, u.type, view.anim, view.animIdx, effScale);
        }
        // 透明度：潜行/钻地
        let visA = 1;
        if (u.def.stealth && u.stealthTimer > 0) visA = 0.45;
        if (u.burrowedTicks > 0) visA = 0.35;
        view.spr.setAlpha(visA);
        view.shadow.setAlpha(0.85 * visA);
        view.gring?.setAlpha(visA);
        // 攻击白闪（叠加在精灵中上部）
        if (u.attackTimer > 0) {
          view.flash.setAlpha(Math.min(0.34, u.attackTimer / 8 * 0.34));
          view.flash.setPosition(0, -view.dispH * 0.42);
          view.flash.setScale(scale * (0.8 + (8 - u.attackTimer) * 0.014));
        } else view.flash.setAlpha(0);
        // 血条随精灵头顶
        const barY = -view.dispH - 12;
        view.hpBg.setPosition(0, barY);
        view.hpFg.setPosition(view.hpBg.x, view.hpBg.y);
        view.stFg.setPosition(view.hpBg.x, view.hpBg.y + 3.5);
      } else {
        // ———— 回退模式（彩圆白字）————
        view.glyph.setFrame(this.baseFrameOf(u.factionId, b));
        let visA = 1;
        if (u.def.stealth && u.stealthTimer > 0) visA = 0.45;
        if (u.burrowedTicks > 0) visA = 0.35;
        view.glyph.setAlpha(visA);
        view.letter.setAlpha(visA);
        view.shadow.setAlpha(0.85 * visA);
        if (u.attackTimer > 0) {
          view.flash.setAlpha(Math.min(0.42, u.attackTimer / 8 * 0.42));
          view.flash.setScale(scale * (1 + (8 - u.attackTimer) * 0.012));
        } else view.flash.setAlpha(0);
      }
      // 血条（两模式共用）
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
      // 等级星（原版形式：Lv2 起显示，至多 4 颗）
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
        const scale = 0.72 + bl.size / 30;
        const glyph = scene.add.image(0, 0, atlas.key, atlas.baseFrameOf(0)).setScale(scale);
        const letter = scene.add.image(0, 0, atlas.key, atlas.letterFrame(bl.type[0]!.toUpperCase())).setScale(scale);
        const pad = scene.add.graphics();
        const s = 30 * scale;
        pad.fillStyle(0x000000, 0.38);
        pad.fillRoundedRect(-s, -s, s * 2, s * 2, 6);
        pad.lineStyle(1.6, 0xc8a96e, 0.35);
        pad.strokeRoundedRect(-s, -s, s * 2, s * 2, 6);
        pad.lineStyle(1, 0xc8a96e, 0.16);
        pad.strokeRoundedRect(-s - 4, -s - 4, s * 2 + 8, s * 2 + 8, 8);
        const hpBg = scene.add.image(0, -34 * scale, atlas.key, atlas.frames['bar:bg']!).setScale(scale * 0.8);
        const hpFg = scene.add.image(0, -34 * scale, atlas.key, atlas.frames['bar:hp']!).setScale(1, 1);
        const levelPips: Phaser.GameObjects.Image[] = [];
        root.add([pad, glyph, letter, hpBg, hpFg]);
        this.unitLayer.add(root);
        this.buildings.set(bl, { root, glyph, letter, hpBg, hpFg, levelPips, id: bl });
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
      view.glyph.setFrame(this.baseFrameOf(bl.factionId, b));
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

  /** 死亡动画（kill 事件驱动）—— 无精灵数据时退化为快速淡出 */
  playDeath(b: Battle, x: number, y: number, type: string, _factionId: string) {
    const sd = this.lib?.units[type];
    if (!sd || !sd.anims.death || sd.anims.death.f.length === 0) {
      this.spawnParticle(x, y, '#ffaa00', 2.4, 18, 4, 6);
      return;
    }
    if (this.dying.length >= DYING_CAP) {
      const oldest = this.dying.shift()!;
      this.retireDying(oldest);
    }
    let dv = this.dyingPool.pop();
    if (!dv) {
      const root = this.scene.add.container(0, 0);
      const spr = this.scene.add.image(0, 0, '', undefined);
      const shadow = this.scene.add.image(0, 3, this.atlas.key, this.atlas.frames['unit:shadow']!).setAlpha(0.6);
      root.add([shadow, spr]);
      this.unitLayer.add(root);
      dv = { root, spr, shadow, type: '', frames: [], idx: 0, acc: 0, fps: 9, sc: 1, faceLeft: false, phase: 'anim', fadeT: 0 };
    }
    dv.type = type;
    dv.frames = sd.anims.death.f;
    dv.fps = sd.anims.death.fps;
    dv.sc = sd.sc;
    dv.idx = 0;
    dv.acc = 0;
    dv.phase = 'anim';
    dv.fadeT = 0;
    dv.faceLeft = Math.cos(Math.PI * (x / b.WORLD_W)) < 0;
    dv.root.setPosition(x, y);
    dv.root.setDepth(y);
    dv.root.setAlpha(1);
    dv.root.setVisible(true);
    this.dying.push(dv);
  }

  private retireDying(dv: DyingView) {
    dv.root.setVisible(false);
    this.dyingPool.push(dv);
  }

  private stepDying(dt: number) {
    const lib = this.lib;
    if (!lib) return;
    for (let i = this.dying.length - 1; i >= 0; i--) {
      const dv = this.dying[i]!;
      if (dv.phase === 'anim') {
        dv.acc += dt;
        const step = 1 / dv.fps;
        while (dv.acc >= step && dv.idx < dv.frames.length - 1) {
          dv.acc -= step;
          dv.idx++;
        }
        const f = dv.frames[Math.min(dv.idx, dv.frames.length - 1)]!;
        dv.spr.setTexture(lib.pageKey(f.p), `dw:${dv.type}:death:${dv.idx}`);
        dv.spr.setOrigin(Math.min(1.2, Math.max(-0.2, -f.dx / f.w)), Math.min(1.2, Math.max(-0.2, -f.dy / f.h)));
        dv.spr.setScale(dv.sc);
        dv.spr.setFlipX(dv.faceLeft);
        if (dv.idx >= dv.frames.length - 1 && dv.acc > step * 2) {
          dv.phase = 'fade';
        }
      } else {
        dv.fadeT += dt;
        dv.root.setAlpha(Math.max(0, 1 - dv.fadeT / 0.3));
        if (dv.fadeT >= 0.3) {
          this.retireDying(dv);
          this.dying.splice(i, 1);
        }
      }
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
    const sprite = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['proj:arrow']!).setScale(0.8);
    const shadow = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['dot']!).setScale(0.22, 0.12).setAlpha(0.25).setVisible(false);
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
      v.vy += 0.018;
      v.sprite.setAlpha(f);
      v.sprite.setScale(v.sprite.scaleX * 0.995);
    }
  }

  /** 每渲染帧调用（死亡动画步进） */
  tick(dt: number) {
    if (this.dying.length > 0) this.stepDying(dt);
  }

  clearAll() {
    for (const v of this.units.values()) v.root.destroy();
    this.units.clear();
    for (const v of this.buildings.values()) v.root.destroy();
    this.buildings.clear();
    for (const dv of this.dying) this.retireDying(dv);
    this.dying.length = 0;
    for (const v of this.projPool) { v.sprite.setVisible(false); v.shadow.setVisible(false); }
    for (const v of this.partPool) { v.active = false; v.sprite.setVisible(false); }
  }
}
