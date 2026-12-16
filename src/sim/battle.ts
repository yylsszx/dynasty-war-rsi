import { Rng } from '@/core/rng';
import { clamp } from '@/core/math';
import { CONFIG, ENGINE, WORLD_W, WORLD_H } from '@/config/constants';
import { EVO_DIRECTIONS, REPRO_POOL, UNIT_TYPES } from '@/data/units';
import { TECH_CATEGORIES, TECH_MAX_TIER, TECH_TIER_COST, techBuffOf, techTierUnlocks, isTechCategory, TECH_CAT_NAMES } from '@/data/techtree';
import { TERRAIN_IDS, type TerrainId } from '@/data/terrains';
import { BUILDING_TYPES, BUILDING_IDS, type BuildingType } from '@/data/buildings';
import { ORDERS } from '@/data/strategies';
import { MAPS } from '@/data/maps';
import type { CustomMapData } from '@/data/custommaps';
import type { FactionSeed } from '@/data/factions';
import { EventSink, NullSink } from '@/sim/events';
import { Terrain } from '@/sim/terrain';
import { Occupation } from '@/sim/occupation';
import { SpatialHash } from '@/core/spatialhash';
import { FactionState } from '@/sim/faction';
import { SimUnit } from '@/sim/unit';
import { SimBuilding } from '@/sim/building';
import { ProjectilePool } from '@/sim/projectile';
import { Commander } from '@/sim/commander';
import { Diplomacy } from '@/sim/diplomacy';
import { RewardLedger, type RewardStyle } from '@/sim/ledger';
import { tickAction } from '@/sim/actionexec';
import { SquadBook } from '@/sim/squads';
import { assess } from '@/sim/staff';

export interface MacroDecision { stance: number; rally: number; repro: number; tech: number }

/** RSI 网络的决策钩子（模拟核心对“大脑”的全部需求） */
export interface AgentHooks {
  micro?(b: Battle, u: SimUnit): number | null;
  evolution?(b: Battle, u: SimUnit, mask: number[]): number | null;
  macro?(b: Battle, f: FactionState, menu: string[]): MacroDecision | null;
}

export interface BattleResult {
  winner: string | null;
  reason: 'annihilation' | 'timeout';
  ticks: number;
}

export interface BattleOpts {
  seed: number;
  mapId: string;
  factionSeeds: FactionSeed[];
  hooks?: AgentHooks;
  events?: EventSink | NullSink;
  maxUnits?: number;
  rewardStyle?: RewardStyle;
  /** 自定义地图（地图工坊产物）：提供时优先于 mapId 应用 */
  customMap?: CustomMapData;
  /** 战场时限（tick，默认 ENGINE.battleTimeoutTicks）：战役层可用更短时限 */
  maxTicks?: number;
  /** 时限到达后的裁决方式：adjudicate 按占领+军力裁定胜者（遭遇战）；none 两军罢战、不分胜负（战役解算） */
  timeoutWinner?: 'adjudicate' | 'none';
}

const SECTOR_W = WORLD_W / 3;
const SECTOR_H = WORLD_H / 3;
const MENU_SIZE = 12;

export class Battle {
  rng: Rng;
  events: EventSink | NullSink;
  ledger: RewardLedger;
  hooks: AgentHooks;
  maxUnits: number;
  mapId: string;
  maxTicks: number;
  timeoutWinner: 'adjudicate' | 'none';

  factions: FactionState[] = [];
  commanders = new Map<string, Commander>();
  diplomacy = new Diplomacy();
  terrain = new Terrain();
  occupation: Occupation;
  spatial = new SpatialHash(ENGINE.spatialCellSize, WORLD_W, WORLD_H);
  units: SimUnit[] = [];
  buildings: SimBuilding[] = [];
  projectiles = new ProjectilePool();
  /** 部曲编制（军队整体大脑的空间骨架：集火/锚位/协同） */
  squads = new SquadBook();

  readonly WORLD_W = WORLD_W;
  readonly WORLD_H = WORLD_H;
  tickIndex = 0;
  time = 0;
  finished = false;
  result: BattleResult | null = null;
  onEnd: ((r: BattleResult) => void) | null = null;
  /** 阵亡回调（首次观测到死亡时触发，供流关闭） */
  onUnitDeath: ((u: SimUnit) => void) | null = null;

  private uidCounter = 1;
  private _scratchU: SimUnit[] = [];
  private _scratchB: SimBuilding[] = [];
  private _spawnScratch: SimUnit[] = [];
  private _unitsByFaction = new Map<string, SimUnit[]>();
  private _snapshots = new Map<string, { atk: number; def: number; regen: number; spd: number }>();
  private _commanderUnits = new Map<string, SimUnit>();
  private _credited = new Set<number>();
  private _startRegulars = 0;
  private _eventTimer = 0;
  private _bases = new Map<string, { x: number; y: number }>();

  constructor(opts: BattleOpts) {
    this.rng = new Rng(opts.seed);
    this.events = opts.events ?? new NullSink();
    this.hooks = opts.hooks ?? {};
    this.maxUnits = opts.maxUnits ?? CONFIG.maxUnits;
    this.mapId = opts.mapId in MAPS ? opts.mapId : 'random';
    this.maxTicks = opts.maxTicks ?? ENGINE.battleTimeoutTicks;
    this.timeoutWinner = opts.timeoutWinner ?? 'adjudicate';
    this.ledger = new RewardLedger(opts.rewardStyle ?? 'aggressive');

    for (const seed of opts.factionSeeds) this.factions.push(new FactionState(seed));
    this.occupation = new Occupation(this.factions.map((f) => f.id));

    for (const f of this.factions) {
      if (!f.wild && !f.player) {
        this.commanders.set(f.id, new Commander(f.id));
        f.biomass = CONFIG.naturalSelection.biomassStart;
      } else {
        f.biomass = 20;
      }
      (f as FactionState & { macroTimer?: number }).macroTimer = 0;
    }
    for (const f of this.factions) this.diplomacy.initPersonality(f.id, this);
    this.diplomacy.initRelations(this.factions.map((f) => f.id));

    MAPS[this.mapId].setup(this);
    if (opts.customMap) this.applyCustomMap(opts.customMap);
    for (const u of this.units) this.spatial.addUnit(u);
    for (const b of this.buildings) this.spatial.addBuilding(b);
    this.refreshBases();
    this._startRegulars = this.aliveRegularIds().length;
    this.ledger.reset();
  }

  // ————————————————— 查询 —————————————————

  factionState(fid: string): FactionState {
    return this.factions.find((f) => f.id === fid) ?? this.factions[0]!;
  }
  factionName(fid: string): string { return this.factionState(fid).name; }
  factionColor(fid: string): string { return this.factionState(fid).color; }
  factionLight(fid: string): string { return this.factionState(fid).colorLight; }
  factionIndex(fid: string): number { return this.factions.findIndex((f) => f.id === fid); }
  commanderOf(fid: string): Commander | undefined { return this.commanders.get(fid); }
  unitsOf(fid: string): SimUnit[] { return this._unitsByFaction.get(fid) ?? []; }
  factionSnapshot(fid: string) {
    return this._snapshots.get(fid) ?? { atk: 1, def: 1, regen: 0, spd: 1 };
  }
  commanderUnit(fid: string): SimUnit | undefined { return this._commanderUnits.get(fid); }
  borrowScratchUnits(): SimUnit[] { return this._scratchU; }
  borrowScratchBuildings(): SimBuilding[] { return this._scratchB; }

  isFriendlyZone(u: SimUnit): boolean {
    const c = Math.floor(u.x / CONFIG.worldCellSize);
    const r = Math.floor(u.y / CONFIG.worldCellSize);
    const cell = this.occupation.cells[r * CONFIG.gridCols + c];
    if (!cell) return false;
    let mine = 0, other = 0;
    for (const fid of Object.keys(cell.by)) {
      if (fid === u.factionId) mine = cell.by[fid] ?? 0;
      else other = Math.max(other, cell.by[fid] ?? 0);
    }
    return mine > other;
  }

  rallyPointOf(fid: string): { x: number; y: number } {
    const f = this.factionState(fid);
    if (f.rally) return f.rally;
    const cmd = this.commanderUnit(fid);
    if (cmd) return { x: cmd.x, y: cmd.y };
    return this.getFactionBase(fid);
  }

  getStartPositions(): { x: number; y: number }[] {
    // 只为"会出生兵力的常规阵营"分席（四野/玩家不占座）——
    // 否则红蓝在七分圆上相邻 ~51°，开局即贴脸（v2.0 修复：两军对峙感 + 观战节奏）。
    const seated = this.factions.filter((f) => !f.wild && !f.player);
    const ring = seated.length > 0 ? seated : this.factions;
    const out: { x: number; y: number }[] = [];
    const total = ring.length;
    const step = (Math.PI * 2) / total;
    const radius = Math.min(WORLD_W, WORLD_H) * (total <= 2 ? 0.26 : 0.32);
    for (let i = 0; i < total; i++) {
      const a = step * i - Math.PI / 2;
      out.push({
        x: clamp(WORLD_W / 2 + Math.cos(a) * radius, 60, WORLD_W - 60),
        y: clamp(WORLD_H / 2 + Math.sin(a) * radius, 50, WORLD_H - 50),
      });
    }
    return out;
  }

  getFactionBase(fid: string): { x: number; y: number } {
    return this._bases.get(fid) ?? { x: WORLD_W / 2, y: WORLD_H / 2 };
  }

  refreshBases() {
    const pos = this.getStartPositions();
    this.factions.forEach((f, i) => this._bases.set(f.id, pos[i % pos.length]!));
  }

  unitDisplayName(t: SimUnit | SimBuilding): string {
    return t._kind === 'unit'
      ? (UNIT_TYPES[(t as SimUnit).type]?.name ?? '?')
      : BUILDING_TYPES[(t as SimBuilding).type].name;
  }

  aliveRegularIds(): string[] {
    const alive = new Set<string>();
    for (const u of this.units) if (u.hp > 0) alive.add(u.factionId);
    return this.factions.filter((f) => !f.wild && !f.player && alive.has(f.id)).map((f) => f.id);
  }

  // ————————————————— 生成 —————————————————

  /** 某阵营某兵种是否已解锁（野系/玩家不受科技限制） */
  techUnlocked(fid: string, unitType: string): boolean {
    const f = this.factionState(fid);
    if (f.wild || f.player) return true;
    const def = UNIT_TYPES[unitType];
    if (!def) return false;
    if (!isTechCategory(def.category)) return true;
    return techTierUnlocks(f.tech.tiers[def.category] ?? 0, def.techReq);
  }

  techTierOf(fid: string, category: string): number {
    return this.factionState(fid).tech.tiers[category] ?? 0;
  }

  spawnUnit(factionId: string, type: string, x: number, y: number, enforceTech = false, disperse = true): SimUnit | null {
    if (this.units.length >= this.maxUnits) return null;
    if (enforceTech && !this.techUnlocked(factionId, type)) return null;
    let fx = clamp(x, 12, WORLD_W - 12);
    let fy = clamp(y, 12, WORLD_H - 12);
    if (disperse) {
      // 出生落点避让：与现有单位硬重叠时按确定性黄金螺旋外移（不消耗 RNG 流，保持同种子复现）。
      // 编辑器布阵（applyCustomMap）传 disperse=false 以尊重作者原意。
      const seed = this.uidCounter;
      const list = this._spawnScratch;
      for (let k = 0; k < 9; k++) {
        list.length = 0;
        this.spatial.collectUnits(fx, fy, 34, list);
        let hit = false;
        for (const o of list) {
          if (Math.hypot(o.x - fx, o.y - fy) < (10 + o.size)) { hit = true; break; }
        }
        if (!hit) break;
        const a = (seed + k * 11) * 2.39996323;
        const r = 9 + k * 7;
        fx = clamp(x + Math.cos(a) * r, 12, WORLD_W - 12);
        fy = clamp(y + Math.sin(a) * r, 12, WORLD_H - 12);
      }
    }
    const u = new SimUnit(factionId, type, fx, fy);
    u.uid = this.uidCounter++;
    u.flankSide = u.uid % 2 === 0 ? 1 : -1;
    u.decisionTimer = u.uid % ENGINE.decisionInterval;
    u.birthTime = this.time;
    // 科技被动增益（新造单位生效；确定性）
    const f = this.factionState(factionId);
    if (!f.wild && !f.player && isTechCategory(u.def.category)) {
      const buff = techBuffOf(u.def.category, f.tech.tiers[u.def.category] ?? 0);
      if (buff.hpMul !== 1) { u.maxHp = Math.round(u.maxHp * buff.hpMul); u.hp = u.maxHp; }
      if (buff.spdMul !== 1) { u.baseSpeed *= buff.spdMul; u.speed = u.baseSpeed; }
      if (buff.rngMul !== 1) { u.baseRange *= buff.rngMul; u.range = u.baseRange; }
      if (buff.dmgMul !== 1) { u.baseDamage *= buff.dmgMul; u.damage = u.baseDamage; }
    }
    this.units.push(u);
    this.spatial.addUnit(u);
    this.events.emit({ t: 'spawn', x: u.x, y: u.y, factionId, color: this.factionColor(factionId) });
    return u;
  }

  tryBuild(fid: string, type: BuildingType, x: number, y: number): boolean {
    if (this.buildings.length >= 64) return false;
    const eng = this.units.find(
      (u) => u.factionId === fid && u.type === 'engineer' && u.buildCd === 0 && Math.hypot(u.x - x, u.y - y) < 80,
    );
    if (!eng) return false;
    eng.buildCd = 100;
    const b = new SimBuilding(fid, type, clamp(x, 30, WORLD_W - 30), clamp(y, 30, WORLD_H - 30));
    this.buildings.push(b);
    this.spatial.addBuilding(b);
    this.events.emit({ t: 'log', msg: `${this.factionName(fid)} 建造了${BUILDING_TYPES[type].name}` });
    return true;
  }

  onBuildingDestroyed(b: SimBuilding) {
    const idx = this.buildings.indexOf(b);
    if (idx >= 0) this.buildings.splice(idx, 1);
    this.spatial.removeBuilding(b);
  }

  setTerrain(r: number, c: number, id: TerrainId) { this.terrain.set(r, c, id); }
  clearTerrain() {
    this.terrain.init();
    this.occupation.init(this.factions.map((f) => f.id));
  }

  /** 应用自定义地图：地形覆盖 + 初始兵力/工事（确定性，不受科技门槛限制） */
  applyCustomMap(m: CustomMapData) {
    // 自定义地形完全覆盖内置布局
    for (let r = 0; r < CONFIG.gridRows && r * CONFIG.gridCols < m.terrains.length; r++) {
      for (let c = 0; c < CONFIG.gridCols; c++) {
        const id = m.terrains[r * CONFIG.gridCols + c];
        if (id) this.terrain.set(r, c, id);
      }
    }
    // 清空内置初始兵力/工事（同步从空间哈希移除，杜绝幽灵单位）
    for (const u of this.units) this.spatial.removeUnitAt(u, u._cellCol, u._cellRow);
    this.units.length = 0;
    for (const b of this.buildings) this.spatial.removeBuilding(b);
    this.buildings.length = 0;
    this._unitsByFaction.clear();
    // 编辑器布阵（spawnUnit 自身入列+入哈希；不散布，尊重作者原意）
    for (const su of m.units) {
      if (!this.factionState(su.fid)) continue;
      this.spawnUnit(su.fid, su.type, su.x, su.y, false, false);
    }
    for (const sb of m.buildings) {
      if (!this.factionState(sb.fid) || !(sb.type in BUILDING_TYPES)) continue;
      const b = new SimBuilding(sb.fid, sb.type as BuildingType, clamp(sb.x, 30, WORLD_W - 30), clamp(sb.y, 30, WORLD_H - 30));
      this.buildings.push(b);
      this.spatial.addBuilding(b);
    }
  }

  shake(power: number) {
    this.events.emit({ t: 'shake', power });
  }

  // ————————————————— 进化请求 —————————————————

  requestEvolution(u: SimUnit): string | null {
    const mask: number[] = [];
    for (let i = 0; i < EVO_DIRECTIONS.length; i++) {
      const d = EVO_DIRECTIONS[i]!;
      mask.push((u.evolutions[d] ?? 0) < CONFIG.maxEvoLevel ? 1 : 0);
    }
    const idx = this.hooks.evolution?.(this, u, mask) ?? null;
    if (idx == null || idx < 0 || idx >= EVO_DIRECTIONS.length || mask[idx] !== 1) return null;
    return EVO_DIRECTIONS[idx]!;
  }

  // ————————————————— 主循环 —————————————————

  step() {
    if (this.finished) return;
    this.tickIndex++;
    this.time = this.tickIndex / ENGINE.tps;

    // 插值快照：留档本 tick 起始位置，渲染层在两 tick 之间按 alpha 插值（丝滑行动的关键）
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i]!;
      u.px = u.x; u.py = u.y;
    }

    this._unitsByFaction.clear();
    this._snapshots.clear();
    this._commanderUnits.clear();
    for (const u of this.units) {
      if (u.hp <= 0) continue;
      let arr = this._unitsByFaction.get(u.factionId);
      if (!arr) { arr = []; this._unitsByFaction.set(u.factionId, arr); }
      arr.push(u);
      if (u.type === 'commander' && !this._commanderUnits.has(u.factionId)) this._commanderUnits.set(u.factionId, u);
    }
    for (const f of this.factions) {
      const cmd = this.commanders.get(f.id);
      this._snapshots.set(f.id, cmd ? cmd.getBuff() : { atk: 1, def: 1, regen: 0, spd: 1 });
      cmd?.tick();
    }

    // 随机战场事件
    this._eventTimer++;
    if (this._eventTimer >= CONFIG.eventInterval) {
      this._eventTimer = 0;
      if (this.rng.chance(CONFIG.eventChance)) this.triggerRandomEvent();
    }

    // 生物质经济
    for (const f of this.factions) {
      if (f.biomass <= 0) f.biomass = 20;
      f.biomass += CONFIG.naturalSelection.biomassRegen / 60;
      f.biomass -= this.unitsOf(f.id).length * CONFIG.naturalSelection.maintainCost / 60;
    }

    this.diplomacy.updateBalanceOfPower(this);

    // 单位主循环
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i]!;
      if (u.hp <= 0) continue;
      if (u.command) {
        u.command.duration--;
        if (u.command.duration <= 0) u.command = null;
      }
      u.passiveUpdate(this);
      if (u.hp <= 0) continue;
      if (u.evoPoints >= CONFIG.evolutionThresholds[0]) u.tryEvolve(this);
      if (u.hp <= 0) continue;
      if (!u.playerControlled) {
        if (u.decisionTimer > 0) u.decisionTimer--;
        // 事件闪断：受击/目标阵亡 → 本拍立即重决策（极速反应）
        if (u._decisionFlash) { u.decisionTimer = 0; u._decisionFlash = false; }
        if (u.decisionTimer <= 0) {
          this.resolveDecision(u);
          // 交战加速决策：目标在手 → 0.2s 一拍（v2.0 极速反应）
          u.decisionTimer = u.target && u.target.hp > 0 ? ENGINE.decisionCombat : ENGINE.decisionInterval;
        }
        tickAction(this, u);
      }
    }

    // 空间哈希随移动刷新：否则离开出生格的单位对所有近邻查询“隐身”，
    // 分离力失效（部队坨成一团）、选敌失真（决策看似迟钝）。
    for (let i = 0; i < this.units.length; i++) this.spatial.moveUnit(this.units[i]!);

    // 宏观层
    for (const f of this.factions) {
      if (f.wild || f.player) continue;
      const holder = f as FactionState & { macroTimer?: number };
      holder.macroTimer = (holder.macroTimer ?? 0) - 1;
      if ((holder.macroTimer ?? 0) <= 0) {
        holder.macroTimer = ENGINE.macroInterval + ((this.factionIndex(f.id) * 17) % 60);
        this.macroTick(f);
      }
    }

    for (const b of this.buildings) b.update(this);
    this.projectiles.update(this);

    this.occupation.decayDirty();
    this.occupation.apply(this.units);

    // 清扫阵亡
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i]!;
      if (u.hp > 0) continue;
      if (!this._credited.has(u.uid)) {
        this._credited.add(u.uid);
        this.factionState(u.factionId).biomass += u.maxHp * CONFIG.naturalSelection.biomassPerDeathFactor;
        this.onUnitDeath?.(u);
      }
      this.spatial.removeUnitAt(u, u._cellCol, u._cellRow);
      this.occupation.markDirty(Math.floor(u.y / CONFIG.worldCellSize), Math.floor(u.x / CONFIG.worldCellSize));
      this.units.splice(i, 1);
    }

    this.checkTermination();
  }

  private resolveDecision(u: SimUnit) {
    let forced: number | null = null;
    if (u.command) {
      const t = u.command.type;
      if (t === 'assault' || t === 'totalwar') forced = 0;
      else if (t === 'defend') forced = 3;
      else if (t === 'fortify') forced = 4;
    }
    let action: number;
    if (forced != null) {
      action = forced;
    } else {
      const a = this.hooks.micro?.(this, u) ?? null;
      action = a != null && a >= 0 && a < 12 ? a : 3;
    }
    if (action !== 5) u.flankReady = false;
    u.lastActionId = action;
    u.target = null;
  }

  // ————————————————— 宏观 tick —————————————————

  private macroTick(f: FactionState) {
    const fid = f.id;
    const cmd = this.commanders.get(fid);
    const my = this.unitsOf(fid);
    // 军团方略评估（幕僚态势：attack/hold/defend）+ 部曲编制重建（军队整体大脑）
    f.doctrine = assess(this, f).doctrine;
    this.squads.refreshFaction(this, f);
    this.squads.syncAnchors(this);
    if (!cmd || my.length === 0) return;

    // 自然选择事务：精英标记 + 淘汰
    const sorted = [...my].sort((a, b) => b.fitness - a.fitness);
    const eliteCount = Math.max(1, Math.floor(my.length * 0.2));
    for (let i = 0; i < sorted.length; i++) sorted[i]!.elite = i < eliteCount;
    const cullCount = Math.floor(my.length * CONFIG.naturalSelection.cullThreshold);
    if (cullCount > 0 && my.length > CONFIG.naturalSelection.minPopulationForReproduction) {
      for (const u of sorted.slice(-cullCount)) {
        if (u.hp > 0) {
          this.events.emit({ t: 'log', msg: `自然选择：${UNIT_TYPES[u.type].name} 因适应度垫底被淘汰` });
          u.processDeath(this, null);
        }
      }
    }

    this.ledger.settleMacroDelta(this, fid);

    // 科技研发：按既定方向投资（方向由宏观网络/玩家指定）
    const focus = f.tech.focus;
    if (focus && (f.tech.tiers[focus] ?? 0) < TECH_MAX_TIER) {
      const tier = f.tech.tiers[focus] ?? 0;
      const cost = TECH_TIER_COST[tier]!;
      if (f.biomass >= cost) {
        f.biomass -= cost;
        f.tech.tiers[focus] = tier + 1;
        const catName = TECH_CAT_NAMES[focus as keyof typeof TECH_CAT_NAMES] ?? focus;
        this.events.emit({ t: 'log', msg: `${f.name}研发${catName}军备至 Lv.${tier + 1}，解锁新兵种` });
        this.events.emit({ t: 'toast', msg: `${f.name}·${catName}军备 Lv.${tier + 1}` });
        const base = this.getFactionBase(fid);
        this.events.emit({ t: 'particle', x: base.x, y: base.y, color: '#9fe6ff', speed: 2.5, life: 22, size: 5, count: 10 });
        this.ledger.research(fid);
        if (f.tech.tiers[focus]! >= TECH_MAX_TIER) f.tech.focus = null;
      }
    }

    // 繁衍门槛/菜单（候选池按已解锁兵种过滤）
    const ns = CONFIG.naturalSelection;
    const gateOpen =
      f.biomass >= ns.reproductionCost &&
      my.length < this.maxUnits * 0.8 &&
      my.length >= ns.minPopulationForReproduction;
    const menu: string[] = [];
    let p1: SimUnit | null = null, p2: SimUnit | null = null;
    if (gateOpen && eliteCount >= 2) {
      const parents = sorted.slice(0, eliteCount);
      p1 = this.rng.pick(parents);
      let tries = 0;
      do { p2 = this.rng.pick(parents); tries++; } while (p2 === p1 && tries < 12);
      if (p1) menu.push(p1.type);
      if (p2 && p2 !== p1) menu.push(p2.type);
      const pool = REPRO_POOL.filter((t) => this.techUnlocked(fid, t));
      while (menu.length < MENU_SIZE && pool.length > menu.length) {
        const cand = this.rng.pick(pool);
        if (!menu.includes(cand)) menu.push(cand);
      }
      f.lastMenu = menu;
    }

    const dec = this.hooks.macro?.(this, f, menu) ?? null;
    if (!dec) return;

    // 战令
    const orderIdx = Math.max(0, Math.min(ORDERS.length - 1, dec.stance | 0));
    if (ORDERS[orderIdx]!.id !== 'normal') {
      cmd.useStrategicOrder(ORDERS[orderIdx]!.id, this, true);
      f.lastOrder = ORDERS[orderIdx]!.id;
    }
    // 集结扇区
    const sector = Math.max(0, Math.min(8, dec.rally | 0));
    f.rally = { x: ((sector % 3) + 0.5) * SECTOR_W, y: (Math.floor(sector / 3) + 0.5) * SECTOR_H };
    // 研发方向（0=暂停；1..6=六系军备）——玩家接管期间不覆盖（按宏观拍递减）
    if (f.tech.holdTicks > 0) {
      f.tech.holdTicks -= 1;
    } else {
      const techChoice = Math.max(0, Math.min(6, dec.tech | 0));
      f.tech.focus = techChoice === 0 ? null : TECH_CATEGORIES[techChoice - 1] ?? null;
    }
    // 繁衍
    if (gateOpen && menu.length && p1 && p2) {
      const idx = Math.max(0, Math.min(menu.length - 1, dec.repro | 0));
      const childType = menu[idx]!;
      if (UNIT_TYPES[childType]) {
        const child = this.spawnUnit(fid, childType, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
        if (child) {
          child.generation = Math.max(p1.generation, p2.generation) + 1;
          child.parent1Id = p1.type;
          child.parent2Id = p2.type;
          child.birthTime = this.time;
          child.mutant = childType !== p1.type && childType !== p2.type;
          for (const d of EVO_DIRECTIONS) {
            child.evolutions[d] = Math.floor(((p1.evolutions[d] ?? 0) + (p2.evolutions[d] ?? 0)) / 2);
          }
          child.applyEvoEffects();
          child.hp = child.maxHp;
          f.biomass -= ns.reproductionCost;
          this.events.emit({ t: 'promote', factionId: fid, childType, generation: child.generation });
          this.events.emit({
            t: 'log',
            msg: `繁衍：${UNIT_TYPES[childType].name} 第 ${child.generation} 代诞生（${child.mutant ? '变异' : '传承'}）`,
          });
          this.events.emit({ t: 'particle', x: child.x, y: child.y, color: '#ffcc00', speed: 2, life: 15, size: 6, count: 5 });
          this.ledger.reproduction(fid);
        }
      }
    }
  }

  // ————————————————— 随机事件 —————————————————

  private triggerRandomEvent() {
    this.ledger.stats.eventsTriggered++;
    const kind = this.rng.int(0, 2);
    if (kind === 0) {
      const f = this.rng.pick(this.factions);
      const count = this.rng.int(2, 5);
      const base = this.getFactionBase(f.id);
      for (let i = 0; i < count; i++)
        this.spawnUnit(f.id, 'swordsman', base.x + this.rng.float(-30, 30), base.y + this.rng.float(-30, 30));
      this.toast(`${f.name}援军抵达！`);
    } else if (kind === 1) {
      for (const u of this.units) if (u.hp > 0 && this.rng.chance(0.3)) u.shield = 40;
      this.toast('英灵庇佑！全军获盾');
    } else {
      const f = this.rng.pick(this.factions);
      for (const u of this.unitsOf(f.id)) u.stamina = Math.min(u.maxStamina, u.stamina + 60);
      this.toast(`${f.name}补给车队赶到！`);
    }
  }

  toast(msg: string) {
    this.events.emit({ t: 'toast', msg });
    this.events.emit({ t: 'log', msg });
  }

  // ————————————————— 终局 —————————————————

  private checkTermination() {
    if (this.finished) return;
    const alive = this.aliveRegularIds();
    const timeout = this.tickIndex >= this.maxTicks;
    const annihilated = alive.length <= 1 && alive.length < this._startRegulars;
    if (!annihilated && !timeout) return;
    let winner: string | null = alive[0] ?? null;
    if (timeout) {
      if (this.timeoutWinner === 'none') {
        // 两军罢战：久攻不决，各自收兵 —— 不裁定胜者（战役层无限演算的终止保障）
        winner = null;
      } else {
        let best = -Infinity;
        for (const fid of alive) {
          const power = this.unitsOf(fid).reduce((s, u) => s + u.hp + u.stamina, 0);
          const score = power + this.occupation.share(fid).frac * 5000;
          if (score > best) { best = score; winner = fid; }
        }
      }
    }
    if (alive.length === 0) winner = null;
    this.result = { winner, reason: timeout ? 'timeout' : 'annihilation', ticks: this.tickIndex };
    this.finished = true;
    const wname = winner ? this.factionName(winner) : '无（两败俱伤）';
    const how = timeout ? (this.timeoutWinner === 'none' ? '罢战' : '裁定') : '歼灭';
    this.events.emit({ t: 'log', msg: `战局终了：${wname} 称雄（${how}）` });
    if (winner === null && timeout && this.timeoutWinner === 'none') {
      this.events.emit({ t: 'log', msg: '久攻不决，两军各自收兵。' });
    }
    this.onEnd?.(this.result);
  }

  // ————————————————— 玩家机甲 API —————————————————

  playerMoveBy(u: SimUnit, dx: number, dy: number) {
    if (u.hp <= 0) return;
    u.x = clamp(u.x + dx, 30, WORLD_W - 30);
    u.y = clamp(u.y + dy, 30, WORLD_H - 30);
    // 机甲每帧直移：同步插值锚点与哈希格子，避免渲染层回拉/查询失真
    u.px = u.x; u.py = u.y;
    this.spatial.moveUnit(u);
  }

  playerAutoFire(u: SimUnit): boolean {
    if (u.hp <= 0 || u.cooldown > 0 || u.stamina < 3) return false;
    const list = this.borrowScratchUnits();
    this.spatial.collectUnits(u.x, u.y, u.vision, list);
    let best: SimUnit | null = null, bd = Infinity;
    for (const e of list) {
      if (e.factionId === u.factionId) continue;
      const d = Math.hypot(e.x - u.x, e.y - u.y);
      if (d < bd) { bd = d; best = e; }
    }
    if (!best) return false;
    u.stamina -= 3;
    u.cooldown = 15;
    for (let i = 0; i < 3; i++) {
      this.projectiles.spawn(
        { x: u.x, y: u.y, target: best, damage: u.damage * 0.7, factionId: u.factionId, kind: 'magic', color: '#FFD700' },
        this,
      );
    }
    return true;
  }

  playerBeam(u: SimUnit, angle: number) {
    if (u.hp <= 0) return;
    u.specialCd = 60;
    for (let i = 1; i <= 10; i++) {
      const bx = u.x + Math.cos(angle) * i * 30;
      const by = u.y + Math.sin(angle) * i * 30;
      if (bx < 0 || bx > WORLD_W || by < 0 || by > WORLD_H) break;
      this.events.emit({ t: 'particle', x: bx, y: by, color: '#FFD700', speed: 2, life: 15, size: 5, count: 2 });
      const list = this.borrowScratchUnits();
      this.spatial.collectUnits(bx, by, 40, list);
      for (const e of list) {
        if (e.factionId !== u.factionId && e.hp > 0 && Math.hypot(e.x - bx, e.y - by) < 40) {
          e.takeDamage(80, this, u);
        }
      }
    }
    this.shake(6);
  }

  terrainIdList(): readonly TerrainId[] { return TERRAIN_IDS; }
  buildingIdList(): readonly BuildingType[] { return BUILDING_IDS; }
}
