import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import { EventSink, type SimEvent } from '@/sim/events';
import { buildAtlas, type AtlasFull } from '@/game/textures';
import { ViewPools } from '@/game/views';
import { SpriteLib } from '@/game/sprites';
import { FxLayer } from '@/game/fx';
import { TerrainLayer, TerritoryLayer, RallyLayer, Minimap } from '@/game/layers';
import { IntentOverlay } from '@/game/intent';
import { Controls } from '@/game/controls';
import { VIEW_W, VIEW_H, VIEW_BOUNDS } from '@/game/viewproj';
import { EVO_NAMES } from '@/data/units';

/** BattleScene 与 App 之间的接口（避免循环依赖） */
export interface SceneHost {
  battle: Battle | null;
  battleEvents: EventSink | null;
  paused: boolean;
  speed: number;
  settings: { showBars: boolean; showIntent: boolean; eliteMark: boolean; particles: number };
  onSimEvent(e: SimEvent): void;
  onBattleEnd(): void;
  onMechMove(dx: number, dy: number, dt: number): void;
  onMechAim(active: boolean, angle: number, holdMs: number): void;
  onMechDash(): void;
  onTapWorld(x: number, y: number): void;
  onTapUnit(x: number, y: number, longPress?: boolean): void;
  onBriefingTick(b: Battle): void;
}

export class BattleScene extends Phaser.Scene {
  static KEY = 'battle';
  host!: SceneHost;
  atlas!: AtlasFull;
  views!: ViewPools;
  spriteLib: SpriteLib | null = null;
  fx!: FxLayer;
  terrainL!: TerrainLayer;
  territoryL!: TerritoryLayer;
  rallyL!: RallyLayer;
  minimap!: Minimap;
  intent!: IntentOverlay;
  controls!: Controls;
  fps = 60;

  private worldLayer!: Phaser.GameObjects.Container;
  private unitLayer!: Phaser.GameObjects.Container;
  private fxLayer!: Phaser.GameObjects.Container;
  private acc = 0;
  private fpsAcc = 0;
  private fpsCount = 0;
  private created = false;
  /** 待适配镜头（战场屏从隐藏变为可见后 scale 尺寸就绪时执行） */
  private fitPending = false;
  /** 用户已手动缩放/拖拽（之后不再自动适配） */
  userCam = false;

  constructor() {
    super(BattleScene.KEY);
  }

  create() {
    if (!this.host) {
      // 等待 App 注入 host（游戏重建/极端时序下重试）
      this.time.delayedCall(80, () => this.create());
      return;
    }
    this.worldLayer = this.add.container(0, 0);
    this.unitLayer = this.add.container(0, 0);
    this.fxLayer = this.add.container(0, 0);
    // 等距画布整体平移 X_OFF，使坐标非负
    this.worldLayer.setPosition(0, 0);
    this.unitLayer.setPosition(0, 0);
    this.fxLayer.setPosition(0, 0);

    this.atlas = buildAtlas(this);
    this.terrainL = new TerrainLayer(this, this.atlas, this.worldLayer);
    this.territoryL = new TerritoryLayer(this, this.worldLayer);
    this.rallyL = new RallyLayer(this, this.atlas, this.worldLayer);
    this.views = new ViewPools(this, this.atlas, this.unitLayer, this.fxLayer);
    this.fx = new FxLayer(this, this.atlas, this.fxLayer);
    this.intent = new IntentOverlay(this, this.fxLayer);

    // Open Duelyst 精灵库（CC0）异步加载，失败静默回退程序化渲染
    SpriteLib.load(this).then((lib) => {
      if (lib) {
        this.spriteLib = lib;
        this.views.attachSpriteLib(lib);
      }
    });

    const cam = this.cameras.main;
    cam.setBounds(VIEW_BOUNDS.x, VIEW_BOUNDS.y, VIEW_BOUNDS.w, VIEW_BOUNDS.h);

    const minimapCanvas = document.getElementById('minimap') as HTMLCanvasElement;
    this.minimap = new Minimap(minimapCanvas, (fx, fy) => {
      this.controls.centerOnWorld(fx * VIEW_W, fy * VIEW_H);
    });

    this.controls = new Controls(this, {
      onTapWorld: (x, y) => this.host.onTapWorld(x, y),
      onTapUnit: (x, y, lp) => this.host.onTapUnit(x, y, lp),
      onMechMove: (dx, dy, dt) => this.host.onMechMove(dx, dy, dt),
      onMechAim: (a, ang, hold) => this.host.onMechAim(a, ang, hold),
      onMechDash: () => this.host.onMechDash(),
    });
    this.controls.camS.setBounds(VIEW_BOUNDS.x, VIEW_BOUNDS.y, VIEW_BOUNDS.w, VIEW_BOUNDS.h);
    this.controls.fitCamera();

    // 视口跟随小地图
    this.scale.on('resize', () => {
      // 屏幕尺寸就绪/变化时重新适配镜头（用户未手动操控过的情况下）
      if (!this.userCam && this.host?.battle) this.fitPending = true;
    });
    this.refreshMinimapViewport();
    this.created = true;
  }

  private refreshMinimapViewport() {
    // 占位（update 中每帧刷新）
  }

  attachBattle(b: Battle) {
    this.views.clearAll();
    this.terrainL.attach(b, this.atlas);
    this.userCam = false;
    this.fitPending = true; // 延迟到 scale 尺寸就绪的那一帧再适配（战场屏可能刚从隐藏变为可见）
    this.acc = 0;
  }

  private fitCamera() {
    this.controls.fitCamera();
  }

  override update(_time: number, delta: number) {
    const host = this.host;
    if (!this.created || !host) return;
    // 镜头适配（scale 尺寸就绪后）
    if (this.fitPending && this.scale.width > 100) {
      this.fitPending = false;
      this.fitCamera();
    }
    const dt = Math.min(50, delta) / 1000;
    const battle = host.battle;

    // 相机推进（平滑变焦/惯性/回弹 —— 丝滑触控核心）
    this.controls.update(dt);

    // FPS
    this.fpsAcc += delta;
    this.fpsCount++;
    if (this.fpsAcc >= 500) {
      this.fps = Math.round((this.fpsCount * 1000) / this.fpsAcc);
      this.fpsAcc = 0;
      this.fpsCount = 0;
    }

    if (battle && !host.paused) {
      // 固定步长推进（倍速=多 tick）
      this.acc += delta * host.speed;
      const stepMs = 1000 / 60;
      let steps = Math.floor(this.acc / stepMs);
      this.acc -= steps * stepMs;
      if (steps > 12) steps = 12;
      const events = host.battleEvents;
      if (events) events.particleQuota = host.settings.particles;
      for (let i = 0; i < steps && !battle.finished; i++) battle.step();
      if (battle.finished) host.onBattleEnd();
      host.onBriefingTick(battle);
      // 机甲（每帧驱动；与倍速半解耦——高倍速下保持可控，避免 4×/8× 时失控漂移）
      this.controls.tick(dt * Math.min(2, host.speed), battle);

      // 同步渲染：alpha = 本 tick 内的插值进度（0..1），
      // 消除"渲染帧事1~2个模拟tick"造成的顿挫（46/60/120Hz 均丝滑）
      const alpha = Math.min(1, this.acc / stepMs);
      this.views.syncBattle(battle, { showBars: host.settings.showBars, eliteMark: host.settings.eliteMark, dt, speed: host.speed }, alpha);
      this.views.syncProjectiles(battle, alpha);
      this.views.tick(dt);
      this.territoryL.update(battle, dt);
      this.rallyL.update(battle);
      this.intent.update(battle, dt, host.settings.showIntent, alpha);
      this.fx.update();

      // 消费事件
      if (events) this.consumeEvents(events.drain());
    }
    this.views.updateParticles(dt);

    // 小地图视口
    const cam = this.cameras.main;
    if (battle) {
      const vw = cam.width / cam.zoom, vh = cam.height / cam.zoom;
      const vx = (cam.scrollX + cam.width / 2 - vw / 2) / VIEW_W;
      const vy = (cam.scrollY + cam.height / 2 - vh / 2) / VIEW_H;
      this.minimap.setViewport(vx, vy, vw / VIEW_W, vh / VIEW_H);
      this.minimap.update(battle, dt);
    }
  }

  private consumeEvents(events: SimEvent[]) {
    const host = this.host;
    for (const e of events) {
      switch (e.t) {
        case 'particle':
          this.views.spawnParticle(e.x, e.y, e.color, e.speed, e.life, e.size, e.count ?? 1);
          break;
        case 'fx': {
          const b = host.battle;
          if (!b) break;
          if (e.kind === 'slash') {
            this.fx.spawn({ frame: 'fx:slash', x: e.x, y: e.y, angle: (e.angle ?? 0) + Math.PI / 2, scale: 0.9, life: 240 });
          } else if (e.kind === 'bolt' && e.x2 !== undefined && e.y2 !== undefined) {
            this.fx.spawn({ frame: 'dot', x: e.x, y: e.y, life: 200, boltTo: { x: e.x2, y: e.y2 }, scale: 0.01 });
          } else if (e.kind === 'breath') {
            this.fx.spawn({ frame: 'fx:breath', x: e.x, y: e.y, angle: e.angle ?? 0, scale: 1, life: 300 });
          } else if (e.kind === 'ring') {
            const color = e.color === 'purple' ? 'purple' : e.color === 'green' ? 'green' : e.color === 'gold' ? 'gold' : e.color === 'cyan' ? 'cyan' : 'orange';
            this.fx.spawn({ frame: `fx:ring:${color}`, x: e.x, y: e.y, scale: 0.8, life: 340 });
          } else if (e.kind === 'heal') {
            this.fx.spawn({ frame: 'fx:heal', x: e.x, y: e.y, scale: 0.9, life: 420 });
          } else if (e.kind === 'portal') {
            this.fx.spawn({ frame: 'fx:portal', x: e.x, y: e.y, scale: 0.9, life: 520 });
          } else if (e.kind === 'crit') {
            this.fx.spawn({ frame: 'fx:crit', x: e.x, y: e.y, scale: 0.85, life: 300 });
            this.fx.floatText(e.x, e.y, '会心！', '#ffd66e', 13);
          }
          break;
        }
        case 'shake':
          this.cameras.main.shake(160, Math.min(0.012, e.power * 0.0022));
          break;
        case 'kill': {
          const b = host.battle;
          if (b && e.victimType) this.views.playDeath(b, e.x, e.y, e.victimType, e.factionId);
          host.onSimEvent(e);
          break;
        }
        case 'tactic':
        case 'toast':
        case 'log':
        case 'order':
        case 'spawn':
          host.onSimEvent(e);
          break;
        case 'levelup':
          this.views.spawnParticle(e.x, e.y, '#ffe9a0', 2, 22, 4, 8);
          this.fx.floatText(e.x, e.y, `Lv.${e.level}`, '#ffe9a0', 12);
          host.onSimEvent(e);
          break;
        case 'evo': {
          this.views.spawnParticle(e.x, e.y, '#9b59b6', 2, 20, 4, 8);
          this.fx.floatText(e.x, e.y, `${EVO_NAMES[e.dir as keyof typeof EVO_NAMES] ?? e.dir}↑`, '#c39bd3', 12);
          host.onSimEvent({
            t: 'log',
            msg: `${e.unitName} ${EVO_NAMES[e.dir as keyof typeof EVO_NAMES] ?? e.dir}强化 Lv.${e.lv}`,
          });
          break;
        }
        case 'promote':
          host.onSimEvent(e);
          break;
      }
    }
  }
}
