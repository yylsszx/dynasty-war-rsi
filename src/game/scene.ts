import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import { EventSink, type SimEvent } from '@/sim/events';
import { buildAtlas, type AtlasFull } from '@/game/textures';
import { ViewPools } from '@/game/views';
import { TerrainLayer, TerritoryLayer, RallyLayer, Minimap } from '@/game/layers';
import { IntentOverlay } from '@/game/intent';
import { Controls } from '@/game/controls';
import { ISO_W, ISO_H, ISO_X_OFF } from '@/game/isometric';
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
  onTapUnit(x: number, y: number): void;
}

export class BattleScene extends Phaser.Scene {
  static KEY = 'battle';
  host!: SceneHost;
  atlas!: AtlasFull;
  views!: ViewPools;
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
    this.intent = new IntentOverlay(this, this.fxLayer);

    const cam = this.cameras.main;
    cam.setBounds(-ISO_X_OFF - 240, -240, ISO_W + 480, ISO_H + 480);

    const minimapCanvas = document.getElementById('minimap') as HTMLCanvasElement;
    this.minimap = new Minimap(minimapCanvas, (fx, fy) => {
      const ix = fx * ISO_W;
      const iy = fy * ISO_H;
      cam.centerOn(ix - ISO_X_OFF + ISO_X_OFF, iy);
    });

    this.controls = new Controls(this, {
      onTapWorld: (x, y) => this.host.onTapWorld(x, y),
      onTapUnit: (x, y) => this.host.onTapUnit(x, y),
      onMechMove: (dx, dy, dt) => this.host.onMechMove(dx, dy, dt),
      onMechAim: (a, ang, hold) => this.host.onMechAim(a, ang, hold),
      onMechDash: () => this.host.onMechDash(),
    });

    // 视口跟随小地图
    this.scale.on('resize', () => this.refreshMinimapViewport());
    this.refreshMinimapViewport();
    this.created = true;
  }

  private refreshMinimapViewport() {
    // 占位（update 中每帧刷新）
  }

  attachBattle(b: Battle) {
    this.views.clearAll();
    this.terrainL.attach(b, this.atlas);
    // 居中镜头于战场
    const cam = this.cameras.main;
    cam.setZoom(Math.max(0.35, Math.min(this.scale.width / ISO_W, this.scale.height / ISO_H) * 1.15));
    cam.centerOn(ISO_W / 2 - 400, ISO_H / 2);
    this.acc = 0;
  }

  override update(_time: number, delta: number) {
    const host = this.host;
    if (!this.created || !host) return;
    const dt = Math.min(50, delta) / 1000;
    const battle = host.battle;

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
      // 机甲（每帧驱动）
      this.controls.tick(dt * host.speed, battle);

      // 同步渲染
      this.views.syncBattle(battle, { showBars: host.settings.showBars, eliteMark: host.settings.eliteMark });
      this.views.syncProjectiles(battle);
      this.territoryL.update(battle, dt);
      this.rallyL.update(battle);
      this.intent.update(battle, dt, host.settings.showIntent);

      // 消费事件
      if (events) this.consumeEvents(events.drain());
    }
    this.views.updateParticles(dt);

    // 小地图视口
    const cam = this.cameras.main;
    if (battle) {
      const vw = cam.width / cam.zoom, vh = cam.height / cam.zoom;
      const vx = (cam.scrollX + cam.width / 2 - vw / 2 + ISO_X_OFF) / ISO_W;
      const vy = (cam.scrollY + cam.height / 2 - vh / 2) / ISO_H;
      this.minimap.setViewport(vx, vy, vw / ISO_W, vh / ISO_H);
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
        case 'shake':
          this.cameras.main.shake(160, Math.min(0.012, e.power * 0.0022));
          break;
        case 'tactic':
        case 'toast':
        case 'log':
        case 'order':
        case 'kill':
        case 'spawn':
          host.onSimEvent(e);
          break;
        case 'levelup':
          this.views.spawnParticle(e.x, e.y, '#ffe9a0', 2, 22, 4, 8);
          host.onSimEvent(e);
          break;
        case 'evo': {
          this.views.spawnParticle(e.x, e.y, '#9b59b6', 2, 20, 4, 8);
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
