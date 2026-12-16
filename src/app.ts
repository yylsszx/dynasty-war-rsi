import Phaser from 'phaser';
import { Battle } from '@/sim/battle';
import { EventSink, type SimEvent } from '@/sim/events';
import { SimUnit } from '@/sim/unit';
import { FactionState } from '@/sim/faction';
import { Commander } from '@/sim/commander';
import { BriefingTracker, type Briefing } from '@/sim/briefing';
import { Brain, type RecorderHooks } from '@/rl/brain';
import { HybridHooks } from '@/rl/hybrid';
import { Trainer } from '@/rl/trainer';
import { serializeNet, rebuildNet, normFrom, type BrainFile } from '@/rl/serialize';
import { MICRO_OBS_DIM } from '@/rl/obs-micro';
import { MACRO_OBS_DIM } from '@/rl/obs-macro';
import { loadPretrained } from '@/rl/pretrained';
import { Rng } from '@/core/rng';
import { INITIAL_FACTIONS, RULER_NAMES, type FactionSeed } from '@/data/factions';
import { UNIT_CATEGORIES, WILD_CATEGORY_IDS } from '@/data/categories';
import { UNIT_TYPES } from '@/data/units';
import { TECH_CAT_NAMES } from '@/data/techtree';
import { BUILDING_TYPES, type BuildingType } from '@/data/buildings';
import { CONFIG, ENGINE } from '@/config/constants';
import { BattleScene } from '@/game/scene';
import { DomJoysticks } from '@/game/controls';
import { loadSettings, saveSettings, saveBrainLocal, loadBrainLocal, clearBrainLocal, type AppSettings } from '@/persistence/store';
import type { CustomMapData } from '@/data/custommaps';

/** 渲染器选择：SwiftShader/软件渲染 → Canvas 2D（无头与低端设备稳妥），否则 WebGL */
function pickRenderer(): number {
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return Phaser.CANVAS;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    if (/swiftshader|llvmpipe|software|basic render/i.test(renderer)) return Phaser.CANVAS;
    return Phaser.AUTO;
  } catch {
    return Phaser.CANVAS;
  }
}

/**
 * 应用组合根 —— 连接：Phaser 场景 ↔ 模拟战场 ↔ RSI 大脑 ↔ DOM UI。
 * 实现 SceneHost，因此渲染层只认识它。
 */
export class App {
  battle: Battle | null = null;
  battleEvents: EventSink | null = null;
  paused = true;
  speed = 1;
  settings: AppSettings;
  brain: Brain;
  trainer: Trainer | null = null;
  scene!: BattleScene;
  game!: Phaser.Game;
  joysticks: DomJoysticks | null = null;

  selectedFactionId = 'red';
  selectedUnit = 'swordsman';
  selectedCategory = 'infantry';
  buildType: BuildingType | null = null;
  rallyMode = false;
  inspectedUid: number | null = null;
  playerMech: SimUnit | null = null;
  mechSpawnCount = 3;
  mechDashCd = 0;
  customFactions: FactionSeed[] = [];
  mapId = 'random';
  /** 当前对局的自定义地图（地图工坊试玩时设置；换内置图时清空） */
  customMap: CustomMapData | null = null;
  battleNo = 0;
  recorder: RecorderHooks | null = null;
  briefing: BriefingTracker | null = null;
  private updateRng = new Rng(0xA11CE);

  /** UI 注入的回调 */
  ui = {
    onLog: (_msg: string) => {},
    onToast: (_msg: string) => {},
    onTactic: (_text: string) => {},
    onBattleStateChange: () => {},
    onInspectChange: () => {},
    onBrainInfo: () => {},
    onBriefing: (_b: Briefing) => {},
  };

  constructor() {
    this.settings = loadSettings();
    this.brain = new Brain(0xD7A9_01);
    this.brain.stableMode = this.settings.stableMode;
    this.speed = this.settings.speed;
    // 调试/QA 句柄：无副作用，供自动化验证与排查（window.__dw）
    (globalThis as Record<string, unknown>).__dw = this;
  }

  async init() {
    // 1) 权重：localStorage > 预训练 > 全新（维度不兼容时自动降级并清理）
    const local = loadBrainLocal();
    let loaded = false;
    if (local) loaded = this.loadBrainFiles(local.micro, local.macro);
    if (!loaded) {
      const pre = await loadPretrained();
      if (pre && this.loadBrainFiles(pre.micro, pre.macro)) {
        // 预训练权重直接立为冠军
        this.brain.promote(`出厂策略（${pre.micro.meta.updates} 次更新）`);
        loaded = true;
      }
    }
    if (local && !loaded) clearBrainLocal(); // 陈旧权重清理
    // 2) Phaser（WebGL 启动看门狗：异常环境自动回退 Canvas）
    this.createGame(pickRenderer());
    await new Promise<void>((resolve) => {
      if (this.scene) { resolve(); return; }
      const done = () => { if (this.scene) { clearTimeout(timer); resolve(); } };
      const timer = setTimeout(() => {
        if (!this.scene) {
          console.warn('WebGL 启动异常，回退 Canvas 渲染');
          this.createGame(Phaser.CANVAS);
        }
        resolve();
      }, 3000);
      this.game.events.once('ready', () => setTimeout(done, 120));
      setTimeout(done, 700);
    });
    // 3) 摇杆
    const joyLayer = document.getElementById('joystick-layer');
    if (joyLayer) {
      this.joysticks = new DomJoysticks(joyLayer);
      this.joysticks.onDash = () => this.onMechDash();
      this.joysticks.setVisible(false);
    }
  }

  private createGame(type: number) {
    try { this.game?.destroy(true); } catch { /* 首次 */ }
    this.game = new Phaser.Game({
      type,
      parent: 'battlefield',
      width: '100%' as unknown as number,
      height: '100%' as unknown as number,
      scale: { mode: Phaser.Scale.RESIZE, autoCenter: Phaser.Scale.NO_CENTER },
      backgroundColor: '#d9cca8',
      scene: [BattleScene],
      fps: { target: 60 },
      render: { antialias: true },
    });
    // 轮询注入 host（免疫一切启动时序）
    let tries = 0;
    const timer = setInterval(() => {
      const scene = this.game.scene.getScene(BattleScene.KEY) as BattleScene | null;
      if (scene && !scene.host) {
        scene.host = this;
        this.scene = scene;
      }
      if (this.scene || ++tries > 60) clearInterval(timer);
    }, 100);
  }

  // ————————————————— 大脑权重 —————————————————

  loadBrainFiles(microFile: BrainFile, macroFile: BrainFile): boolean {
    // 维度/头部结构守卫：不兼容的旧权重直接拒绝（避免静默错乱）
    if (microFile.net.inDim !== MICRO_OBS_DIM || macroFile.net.inDim !== MACRO_OBS_DIM) return false;
    const mNet = rebuildNet(microFile.net);
    const mNorm = normFrom(microFile.net.norm, MICRO_OBS_DIM);
    const aNet = rebuildNet(macroFile.net);
    const aNorm = normFrom(macroFile.net.norm, MACRO_OBS_DIM);
    if (!mNet || !mNorm || !aNet || !aNorm) return false;
    const copyInto = (src: typeof mNet, dst: typeof mNet) => {
      const s = src.allLayers(), d = dst.allLayers();
      for (let i = 0; i < Math.min(s.length, d.length); i++) {
        d[i]!.W.set(s[i]!.W);
        d[i]!.b.set(s[i]!.b);
      }
    };
    copyInto(mNet, this.brain.microNet);
    copyInto(aNet, this.brain.macroNet);
    this.brain.microNorm.restore(mNorm.mean, mNorm.var, mNorm.count);
    this.brain.macroNorm.restore(aNorm.mean, aNorm.var, aNorm.count);
    this.brain.metrics.microSteps = microFile.meta.steps;
    this.brain.metrics.microUpdates = microFile.meta.updates;
    this.brain.metrics.macroSteps = macroFile.meta.steps;
    this.brain.metrics.macroUpdates = macroFile.meta.updates;
    this.brain.metrics.championVersion = microFile.meta.championVersion;
    this.ui.onBrainInfo();
    return true;
  }

  exportWeights(): { micro: BrainFile; macro: BrainFile } {
    const meta = {
      steps: this.brain.metrics.microSteps,
      updates: this.brain.metrics.microUpdates,
      championVersion: this.brain.metrics.championVersion,
      createdAt: Date.now(),
      note: 'user export',
    };
    return {
      micro: serializeNet(this.brain.microNet, this.brain.microNorm, 'micro', meta),
      macro: serializeNet(this.brain.macroNet, this.brain.macroNorm, 'macro', meta),
    };
  }

  saveLocal() {
    const w = this.exportWeights();
    saveBrainLocal(w.micro, w.macro);
  }

  resetBrain() {
    clearBrainLocal();
    this.brain = new Brain(0xD7A9_01);
    this.brain.stableMode = this.settings.stableMode;
    this.ui.onBrainInfo();
  }

  // ————————————————— 战场 —————————————————

  get regularFactions() {
    return (this.battle?.factions ?? []).filter((f) => !f.wild && !f.player);
  }

  newBattle(mapId = this.mapId, customMap?: CustomMapData) {
    this.mapId = mapId;
    this.customMap = customMap ?? null;
    const seeds: FactionSeed[] = [...INITIAL_FACTIONS, ...this.customFactions];
    this.battleEvents = new EventSink();
    this.battleEvents.particleQuota = this.settings.particles;
    const b = new Battle({
      seed: (Date.now() % 100000) * 1000 + this.battleNo,
      mapId,
      customMap: customMap ?? undefined,
      factionSeeds: seeds,
      events: this.battleEvents,
    });
    this.battle = b;
    this.briefing = new BriefingTracker(1800);
    // 大脑挂钩：幕僚混合（默认）/纯幕僚/纯网络 —— 在线学习时记录同策略样本
    const recMode = this.settings.onlineLearning ? 'deploy-record' : 'deploy';
    this.recorder = new HybridHooks(this.brain, 900000, recMode, this.settings.aiMode);
    this.recorder.currentBattle = b;
    b.hooks = this.recorder;
    b.onUnitDeath = (u) => this.recorder?.onUnitDeath?.(u);
    this.playerMech = null;
    this.battleNo++;
    this.inspectedUid = null;
    this.ui.onInspectChange();
    this.scene.attachBattle(b);
    this.paused = false;
    this.ui.onBattleStateChange();
    this.ui.onLog('王朝战争序幕拉开，纵横捭阖，万类霜天竞自由…');
  }

  setPaused(p: boolean) {
    this.paused = p;
    this.ui.onBattleStateChange();
  }

  setSpeed(s: number) {
    this.speed = s;
    this.settings.speed = s;
    saveSettings(this.settings);
    this.ui.onBattleStateChange();
  }

  onBattleEnd() {
    const b = this.battle;
    if (!b) return;
    this.recorder?.closeBattle(b);
    this.paused = true;
    // 在线学习：结算后异步更新
    if (this.settings.onlineLearning) {
      setTimeout(() => {
        this.brain.updateMicroIfReady(this.updateRng);
        this.brain.updateMacroIfReady(this.updateRng);
        this.saveLocal();
        this.ui.onBrainInfo();
      }, 150);
    }
    this.ui.onBattleStateChange();
  }

  // ————————————————— SceneHost —————————————————

  onSimEvent(e: SimEvent) {
    if (e.t === 'log') this.ui.onLog(e.msg);
    else if (e.t === 'toast') this.ui.onToast(e.msg);
    else if (e.t === 'tactic') this.ui.onTactic(e.text);
    else if (e.t === 'order') {
      const f = this.battle?.factionState(e.factionId);
      this.ui.onTactic(`${f?.name ?? ''} · ${e.order === 'totalwar' ? '全军总攻' : e.order}`);
      this.ui.onBattleStateChange();
    } else if (e.t === 'kill') {
      this.ui.onBattleStateChange();
    }
    if (this.battle && this.briefing && (e.t === 'kill' || e.t === 'order' || e.t === 'log')) {
      this.briefing.note(this.battle, e);
    }
  }

  /** 简报采样（场景每帧驱动，到点产出新刊） */
  onBriefingTick(b: Battle) {
    const br = this.briefing?.sample(b);
    if (br) this.ui.onBriefing(br);
  }

  onMechMove(dx: number, dy: number, dt: number) {
    const mech = this.playerMech;
    if (!mech || mech.hp <= 0 || !this.battle) return;
    const speed = mech.def.speed * 4 * 60 * dt; // 原版 speed*4/帧@60fps
    this.battle.playerMoveBy(mech, dx * speed, dy * speed);
    if (dx || dy) mech.facing = Math.atan2(dy, dx);
  }

  onMechAim(_active: boolean, angle: number, holdMs: number) {
    const mech = this.playerMech;
    if (!mech || mech.hp <= 0 || !this.battle) return;
    if (holdMs > 400) this.battle.playerBeam(mech, angle);
  }

  onMechDash() {
    const mech = this.playerMech;
    if (!mech || mech.hp <= 0 || !this.battle) return;
    if (this.mechDashCd > 0) return;
    this.mechDashCd = 240;
    this.battle.playerMoveBy(mech, Math.cos(mech.facing) * 120, Math.sin(mech.facing) * 120);
    this.battleEvents?.emit({ t: 'particle', x: mech.x, y: mech.y, color: '#FFD700', speed: 4, life: 15, size: 8, count: 6 });
  }

  onTapUnit(x: number, y: number, longPress = false) {
    if (!this.battle) return;
    // 先找单位（半径 28 世界单位）
    let best: SimUnit | null = null, bd = 28;
    for (const u of this.battle.units) {
      const d = Math.hypot(u.x - x, u.y - y);
      if (d < bd) { bd = d; best = u; }
    }
    if (best) {
      this.inspectedUid = best.uid;
      this.ui.onInspectChange();
      return;
    }
    if (longPress) return; // 长按空地不触发召唤（防误触）
    this.onTapWorld(x, y);
  }

  onTapWorld(x: number, y: number) {
    if (!this.battle) return;
    if (this.buildType) {
      const ok = this.battle.tryBuild(this.selectedFactionId, this.buildType, x, y);
      if (!ok) this.ui.onToast('需要一名工程师在附近督造！');
      else this.buildType = null;
      this.ui.onBattleStateChange();
      return;
    }
    if (this.rallyMode) {
      const f = this.battle.factionState(this.selectedFactionId);
      f.rally = { x, y };
      this.rallyMode = false;
      this.ui.onToast(`${f.name} 集结于此`);
      this.ui.onBattleStateChange();
      return;
    }
    // 召唤（科技门槛：未解锁兵种拦截并提示）
    const fid = WILD_CATEGORY_IDS.includes(this.selectedCategory as (typeof WILD_CATEGORY_IDS)[number])
      ? this.selectedCategory : this.selectedFactionId;
    if (!this.battle.techUnlocked(fid, this.selectedUnit)) {
      this.ui.onToast('军备未解锁 —— 在指挥台「科技」页研发对应兵系');
      return;
    }
    const u = this.battle.spawnUnit(fid, this.selectedUnit, x, y, true);
    if (!u) { this.ui.onToast('兵力已满！'); return; }
    const color = this.battle.factionColor(fid);
    this.battleEvents?.emit({ t: 'particle', x: u.x, y: u.y, color, speed: 2, life: 12, size: 3, count: 6 });
  }

  // ————————————————— 阵营 —————————————————

  addFaction(name: string, color: string): boolean {
    if (!this.battle) return false;
    const regulars = this.battle.factions.filter((f) => !f.wild && !f.player);
    if (regulars.length >= ENGINE.maxRegularFactions) return false;
    const seed: FactionSeed = {
      id: `faction_${Date.now() % 1000000}`,
      name, color, colorLight: color + 'aa',
      ruler: RULER_NAMES[this.battle.rng.int(0, RULER_NAMES.length - 1)]!,
    };
    this.customFactions.push(seed);
    const fs = new FactionState(seed);
    fs.biomass = CONFIG.naturalSelection.biomassStart;
    (fs as FactionState & { macroTimer?: number }).macroTimer = 60;
    this.battle.factions.push(fs);
    this.battle.commanders.set(fs.id, new Commander(fs.id));
    this.battle.occupation.init(this.battle.factions.map((f) => f.id));
    this.battle.diplomacy.initPersonality(fs.id, this.battle);
    this.battle.diplomacy.initRelations(this.battle.factions.map((f) => f.id));
    this.battle.refreshBases();
    this.ui.onLog(`${name} 加入战局！`);
    this.ui.onBattleStateChange();
    return true;
  }

  issueOrder(orderId: string) {
    if (!this.battle) return;
    const cmd = this.battle.commanderOf(this.selectedFactionId);
    if (!cmd) return;
    const f = this.battle.factionState(this.selectedFactionId);
    const ok = cmd.useStrategicOrder(orderId as never, this.battle, false);
    if (ok) f.lastOrder = orderId;
    else this.ui.onToast('战令冷却中…');
  }

  /** 指定当前阵营的研发方向（null=暂停研发）；手动接管 60 秒（12 个宏观拍）内 AI 不覆盖 */
  setTechFocus(category: string | null) {
    if (!this.battle) return;
    const f = this.battle.factionState(this.selectedFactionId);
    if (f.wild || f.player) return;
    f.tech.focus = category;
    f.tech.holdTicks = category ? 12 : 0;
    this.ui.onBattleStateChange();
    if (category) {
      const nm = TECH_CAT_NAMES[category as keyof typeof TECH_CAT_NAMES] ?? category;
      this.ui.onToast(`研发方向已接管：${nm}军备（60 秒）`);
    } else {
      this.ui.onToast('研发已暂停（AI 将于下一拍恢复自主决断）');
    }
  }

  toggleManaged(fid: string) {
    if (!this.battle) return;
    const f = this.battle.factionState(fid);
    f.managed = !f.managed;
    this.ui.onBattleStateChange();
  }

  summonMech() {
    if (!this.battle) return;
    if (this.playerMech && this.playerMech.hp > 0) return;
    const x = this.battle.WORLD_W / 2 + this.battle.rng.float(-60, 60);
    const y = this.battle.WORLD_H / 2 + this.battle.rng.float(-60, 60);
    const mech = this.battle.spawnUnit('player', 'devMech', x, y);
    if (!mech) { this.ui.onToast('兵力已满！'); return; }
    mech.playerControlled = true;
    mech.shield = UNIT_TYPES.devMech.shieldCap ?? 200;
    this.playerMech = mech;
    this.joysticks?.setVisible(true);
    this.ui.onLog('开发者机甲已召唤（WASD 移动 / 空格蓄能光束 / E 冲刺）');
    this.ui.onBattleStateChange();
  }

  dismissMech() {
    if (!this.playerMech || !this.battle) return;
    this.playerMech.processDeath(this.battle, null);
    this.playerMech = null;
    this.joysticks?.setVisible(false);
    this.ui.onLog('开发者机甲已收回。');
    this.ui.onBattleStateChange();
  }

  spawnMinions() {
    if (!this.playerMech || !this.battle) return;
    const mech = this.playerMech;
    for (let i = 0; i < this.mechSpawnCount; i++) {
      const angle = (i / this.mechSpawnCount) * Math.PI * 2;
      this.battle.spawnUnit('player', 'miniMech', mech.x + Math.cos(angle) * 40, mech.y + Math.sin(angle) * 40);
    }
    this.ui.onLog(`召唤了 ${this.mechSpawnCount} 台从属机！`);
  }

  tickMechCooldowns(dtTicks: number) {
    if (this.mechDashCd > 0) this.mechDashCd = Math.max(0, this.mechDashCd - dtTicks);
  }

  // ————————————————— 训练中心 —————————————————

  ensureTrainer(envs = 6): Trainer {
    if (!this.trainer) {
      this.brain.stableMode = false; // 训练模式操作训练网
      this.trainer = new Trainer(this.brain, { envs });
    }
    return this.trainer;
  }

  // 选择器
  selectUnit(type: string) {
    this.selectedUnit = type;
    this.selectedCategory = UNIT_CATEGORIES[this.selectedCategory] && UNIT_CATEGORIES[this.selectedCategory].units.includes(type)
      ? this.selectedCategory
      : Object.keys(UNIT_CATEGORIES).find((k) => UNIT_CATEGORIES[k]!.units.includes(type)) ?? 'infantry';
  }

  categoryUnits(): string[] {
    return UNIT_CATEGORIES[this.selectedCategory]?.units ?? [];
  }

  unitDef(type: string) { return UNIT_TYPES[type]; }
  buildingDef(type: string) { return BUILDING_TYPES[type as BuildingType]; }

  mechFrameTick(dt: number) {
    // 机甲自动开火（原版逻辑）
    const mech = this.playerMech;
    if (mech && mech.hp > 0 && this.battle && !this.paused) {
      this.battle.playerAutoFire(mech);
    }
    this.tickMechCooldowns(dt * this.speed * 60);
  }
}
