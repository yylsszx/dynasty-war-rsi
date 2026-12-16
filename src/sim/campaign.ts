import { Rng } from '@/core/rng';
import { CONFIG } from '@/config/constants';
import { Battle } from '@/sim/battle';
import type { FactionSeed } from '@/data/factions';
import { NullSink } from '@/sim/events';
import { staffMicroCandidates, staffMacroDecision } from '@/sim/staff';
import type { SimUnit } from '@/sim/unit';
import type { TerrainId } from '@/data/terrains';
import {
  PROVINCES, PROVINCE_MAP, KINGDOMS, ERA_NAMES, GENERAL_SURNAMES, GENERAL_GIVEN,
  FLAVOR_EVENTS, cnYear, ARMY_TIERS,
} from '@/data/campaign';
import {
  type ChronNote, type WarStats, economyTick, developmentTick, checkEpoch,
  pruneAncient, stampOf, migrateCampaignState, CAMPAIGN_BATTLE_TIMEOUT_TICKS,
} from '@/sim/civilization';

/**
 * 天下大势 · 万世引擎 —— 无限文明发展竞争战役（v3）。
 *
 * 没有时间上限，没有终局：多个文明从诞生开始发展竞争，
 * 兴衰无常 —— 诞生（肇基/民变/崩解）→ 发展（经济/文治/国祚/军械）→
 * 竞争（朝议攻伐/真实战场解算）→ 鼎盛 → 衰亡 → 崩解 → 新文明诞生，周而复始。
 * 合久必分，分久必合；一统只是治世的开始，治久生腐终将天下大乱。
 *
 * 每季流程：经济 → 民庶恢复 → 风物事件 → 朝议攻伐（真实 60tps 模拟解算）→
 * 文明发展（文治/国祚/疲惫/军械）→ 纪元检查（统一/崩析/民变）→
 * 岁时推进 → 不变量清扫 → 往古归档。
 *
 * 确定性：每季随机流由 (seed, 总季数) 派生 —— 存档/读档后演算轨迹一致。
 */

export type ChronicleTone = 'war' | 'fall' | 'rise' | 'diplomacy' | 'flavor' | 'end';

export interface ChronicleEntry {
  id: number;
  year: number;
  season: number;
  tone: ChronicleTone;
  text: string;
  /** 纪元快照（v3：跨改元后编年史分组仍正确） */
  eraName?: string;
  eraYear?: number;
}

export interface CampaignGeneral {
  id: number;
  name: string;
  fid: string;
  kills: number;
  battles: number;
  renown: number;
  alive: boolean;
}

export interface ProvinceState {
  id: string;
  owner: string;
  prosperity: number;
  garrison: number;
}

export interface KingdomState {
  id: string;
  name: string;
  color: string;
  colorLight: string;
  ruler: string;
  alive: boolean;
  capital: string;
  treasury: number;
  tech: number;
  aggression: number;
  /** 玩家本年度国策：agri 兴农 / drill 练兵 / ally 攻心 */
  policy: 'none' | 'agri' | 'drill' | 'ally';
  /** 国祚（5..100）：低则政令不行、危殆崩解 */
  stability: number;
  /** 文治（0..100）：承平养文，征战损文；高则民庶增速加成 */
  culture: number;
  /** 战争疲惫（0..10）：抑制攻伐欲望 */
  warExhaustion: number;
  /** 军械进度（累积至 3+tech*1.2 革新一档） */
  techProgress: number;
  /** 诞生年（绝对年） */
  bornYear: number;
  /** 灭国年（存活时为 null） */
  fellYear: number | null;
  /** 朝代序（同名复国时 +1，预留给后世"中兴"） */
  dynastyNo: number;
  /** 极盛州数（文明档案用） */
  peakProvinces: number;
}

/** 往古文明档案（亡国逾一甲子归档） */
export interface Tombstone {
  name: string;
  born: number;
  fell: number;
  peak: number;
}

export interface CampaignStats {
  wars: number;
  battles: number;
  provincesFlipped: number;
  /** 天下一统次数 */
  unifications: number;
  /** 民变立国次数 */
  uprisings: number;
  /** 帝国崩解次数 */
  splits: number;
  /** 改元次数 */
  eras: number;
}

export interface BattleReport {
  atkFid: string;
  defFid: string;
  provId: string;
  winnerFid: string | null;
  atkUnits: number;
  defUnits: number;
  atkDead: number;
  defDead: number;
  heroName: string | null;
  heroFid: string | null;
  heroDied: boolean;
  ticks: number;
}

export interface SeasonReport {
  year: number;
  season: number;
  battles: BattleReport[];
  captured: { provId: string; byFid: string }[];
  defected: { provId: string; byFid: string }[];
  fallen: string[];
  newChronicle: ChronicleEntry[];
  ended: boolean;
  /** 纪元大事速递（统一/崩析/民变），UI 优先展示 */
  flash?: string;
}

export interface CampaignState {
  format: 'dw-campaign';
  /** 存档结构版本（v3 = 万世引擎） */
  rev: number;
  seed: number;
  era: string;
  /** 绝对年（1 起，无上限） */
  year: number;
  /** 当朝纪元内年数（改元归一） */
  eraYear: number;
  season: number;
  turnCount: number;
  /** 天下相位：warring 群雄逐鹿 / unified 一统之世 */
  phase: 'warring' | 'unified';
  /** 一统肇始年（非一统时 null） */
  unifiedSinceYear: number | null;
  kingdoms: KingdomState[];
  provinces: ProvinceState[];
  generals: CampaignGeneral[];
  chronicle: ChronicleEntry[];
  tombstones: Tombstone[];
  playerFid: string | null;
  /** 仅旧档兼容：万世引擎下恒为 false */
  finished: boolean;
  winnerId: string | null;
  endText: string | null;
  nextEntryId: number;
  nextGeneralId: number;
  /** 新生文明序号（dyn1, dyn2, …） */
  nextDynastyId: number;
  nameCursor: { s: number; g: number; era: number[]; pool: number; ruler: number };
  stats: CampaignStats;
}

const FORCE_PER_UNIT = 8;
const ATTACK_COST = 22;
const MAX_BATTLE_UNITS = 120;
/** 攻方集结上限（万世引擎 v3.1：从 96 提至 140 —— 后期驻军满员时攻伐仍可成行，多极僵局可破） */
const MAX_ATK_FORCE = 140;
/** 新朝现立，列国观望：诞生未满此年数者不可被攻（给新生文明立足之地） */
const NEWBORN_GRACE_YEARS = 4;

// ————————————————— 幕僚战场钩子（纯规则，零依赖网络权重）—————————————————

const campaignHooks = {
  micro: (_b: Battle, u: SimUnit): number => staffMicroCandidates(_b, u)[0] ?? 3,
  macro: (b: Battle, f: Parameters<typeof staffMacroDecision>[1], menu: string[]) => staffMacroDecision(b, f, menu),
};

// ————————————————— 创建 —————————————————

export function newCampaign(seed: number, playerFid: string | null = null): CampaignState {
  const rng0 = new Rng(seed ^ 0xC7A4A10);
  const usedEras: number[] = [];
  const eraIdx = rng0.int(0, ERA_NAMES.length - 1);
  usedEras.push(eraIdx);
  const state: CampaignState = {
    format: 'dw-campaign',
    rev: 3,
    seed,
    era: ERA_NAMES[eraIdx]!,
    year: 1,
    eraYear: 1,
    season: 0,
    turnCount: 0,
    phase: 'warring',
    unifiedSinceYear: null,
    kingdoms: [],
    provinces: [],
    generals: [],
    chronicle: [],
    tombstones: [],
    playerFid,
    finished: false,
    winnerId: null,
    endText: null,
    nextEntryId: 1,
    nextGeneralId: 1,
    nextDynastyId: 1,
    nameCursor: { s: 0, g: 0, era: usedEras, pool: 0, ruler: 0 },
    stats: { wars: 0, battles: 0, provincesFlipped: 0, unifications: 0, uprisings: 0, splits: 0, eras: 0 },
  };
  for (const k of KINGDOMS) {
    state.kingdoms.push({
      id: k.id, name: k.name, color: k.color, colorLight: k.colorLight, ruler: k.ruler,
      alive: true, capital: k.provinces[0]!, treasury: 40, tech: k.tech,
      aggression: k.aggression, policy: 'none',
      stability: 65, culture: 30, warExhaustion: 0, techProgress: 1.4,
      bornYear: 1, fellYear: null, dynastyNo: 1, peakProvinces: k.provinces.length,
    });
  }
  for (const p of PROVINCES) {
    const owner = KINGDOMS.find((k) => k.provinces.includes(p.id))!;
    const cap = 40 + p.prosperity * 0.6;
    state.provinces.push({ id: p.id, owner: owner.id, prosperity: p.prosperity, garrison: Math.round(cap * 0.7) });
  }
  chronicle(state, 'rise', `${state.era}元年启祚，七雄并立：${KINGDOMS.map((k) => k.name).join('、')} 各据州郡、肇基草创。天下扰攘，万世之局自此而始。`);
  return state;
}

// ————————————————— 工具 —————————————————

function rngOf(state: CampaignState): Rng {
  return new Rng((state.seed ^ Math.imul(state.turnCount + 1, 0x9E3779B1)) >>> 0);
}

function chronicle(state: CampaignState, tone: ChronicleTone, text: string): ChronicleEntry {
  const e: ChronicleEntry = {
    id: state.nextEntryId++, year: state.year, season: state.season, tone, text,
    eraName: state.era, eraYear: state.eraYear,
  };
  state.chronicle.push(e);
  return e;
}

function kingdom(state: CampaignState, fid: string): KingdomState | undefined {
  return state.kingdoms.find((k) => k.id === fid);
}

function province(state: CampaignState, pid: string): ProvinceState | undefined {
  return state.provinces.find((p) => p.id === pid);
}

function provincesOf(state: CampaignState, fid: string): ProvinceState[] {
  return state.provinces.filter((p) => p.owner === fid);
}

function nextGeneralName(state: CampaignState): string {
  const s = GENERAL_SURNAMES[state.nameCursor.s % GENERAL_SURNAMES.length]!;
  const g = GENERAL_GIVEN[state.nameCursor.g % GENERAL_GIVEN.length]!;
  state.nameCursor.s++;
  state.nameCursor.g++;
  return s + g;
}

function garrisonCap(prosperity: number): number {
  return 40 + prosperity * 0.6;
}

/** 邻接我方边界的敌州（可攻目标） */
function attackTargets(state: CampaignState, fid: string): { pid: string; from: Map<string, number> }[] {
  const mine = provincesOf(state, fid);
  const targets = new Map<string, Map<string, number>>();
  for (const p of mine) {
    const def = PROVINCE_MAP[p.id]!;
    for (const adjId of def.adj) {
      const ap = province(state, adjId);
      if (ap && ap.owner !== fid) {
        let from = targets.get(adjId);
        if (!from) { from = new Map(); targets.set(adjId, from); }
        const contribute = Math.min(p.garrison * 0.5, p.garrison - 8);
        if (contribute > 4) from.set(p.id, contribute);
      }
    }
  }
  return [...targets.entries()].map(([pid, from]) => ({ pid, from }));
}

/** 灭国登记（fellYear 入档，名将同殁） */
function fellKingdom(state: CampaignState, fid: string, rep: SeasonReport): void {
  const fallen = kingdom(state, fid);
  if (!fallen || !fallen.alive) return;
  fallen.alive = false;
  fallen.fellYear = state.year;
  for (const g of state.generals) if (g.fid === fid) g.alive = false;
  rep.fallen.push(fid);
}

// ————————————————— 战场解算（真实 60tps 模拟 + 幕僚 AI）—————————————————

function terrainPattern(kind: ProvinceMapTerrain, rng: Rng, out: TerrainId[]): void {
  const cols = CONFIG.gridCols, rows = CONFIG.gridRows;
  out.fill('plain');
  if (kind === 'forest') {
    for (let i = 0; i < 6; i++) {
      const c = rng.int(1, cols - 3), r = rng.int(1, rows - 3);
      out[r * cols + c] = 'forest'; out[r * cols + c + 1] = 'forest';
      out[(r + 1) * cols + c] = 'forest';
    }
  } else if (kind === 'hill') {
    for (let i = 0; i < 7; i++) out[rng.int(0, rows - 1) * cols + rng.int(0, cols - 1)] = 'hill';
  } else if (kind === 'swamp') {
    for (let i = 0; i < 5; i++) {
      const c = rng.int(0, cols - 2), r = rng.int(0, rows - 2);
      out[r * cols + c] = 'swamp'; out[r * cols + c + 1] = 'swamp';
    }
  } else if (kind === 'river') {
    const col = rng.int(Math.floor(cols * 0.4), Math.floor(cols * 0.6));
    for (let r = 0; r < rows; r++) {
      out[r * cols + Math.max(0, Math.min(cols - 1, col + (r % 3 === 0 ? 1 : 0)))] = 'river';
    }
  }
}
type ProvinceMapTerrain = ProvinceState extends never ? never : (typeof PROVINCE_MAP)[string]['terrain'];

function deployArmy(
  rng: Rng, fid: string, tech: number, n: number,
  x0: number, x1: number, yCenter: number,
  units: { fid: string; type: string; x: number; y: number }[],
): void {
  const tier = ARMY_TIERS[Math.max(0, Math.min(ARMY_TIERS.length - 1, tech))]!;
  const cols = Math.min(8, Math.ceil(n / 6));
  for (let i = 0; i < n; i++) {
    const type = tier[Math.floor(rng.next() * tier.length)]!;
    const col = i % cols, row = Math.floor(i / cols);
    const x = x0 + ((x1 - x0) * (col + 0.5)) / cols;
    const y = yCenter + (row - 2.5) * 34 + rng.float(-6, 6);
    units.push({ fid, type, x, y });
  }
}

export interface ResolvedBattle {
  report: BattleReport;
  atkSurvRatio: number;
  defSurvRatio: number;
}

/** 打一场真实的战役（幕僚 AI 对幕僚 AI），返回战报与双方存率。无时限裁定：到点两军罢战。 */
export function fightCampaignBattle(
  state: CampaignState,
  rng: Rng,
  atk: KingdomState,
  def: KingdomState,
  provId: string,
  atkUnitsN: number,
  defUnitsN: number,
): ResolvedBattle {
  const provDef = PROVINCE_MAP[provId]!;
  const terrains: TerrainId[] = new Array(CONFIG.gridCols * CONFIG.gridRows);
  terrainPattern(provDef.terrain, rng, terrains);
  const units: { fid: string; type: string; x: number; y: number }[] = [];
  const atkTech = atk.policy === 'drill' ? atk.tech + 1 : atk.tech;
  deployArmy(rng, atk.id, atkTech, atkUnitsN, 260, 620, CONFIG.gridRows * CONFIG.worldCellSize * 0.5, units);
  deployArmy(rng, def.id, def.tech, defUnitsN, 1780, 2140, CONFIG.gridRows * CONFIG.worldCellSize * 0.5, units);
  const seeds: FactionSeed[] = [
    { id: atk.id, name: atk.name, color: atk.color, colorLight: atk.colorLight, ruler: atk.ruler },
    { id: def.id, name: def.name, color: def.color, colorLight: def.colorLight, ruler: def.ruler },
  ];
  const b = new Battle({
    seed: rng.int(1, 0x7ffffff0),
    mapId: 'random',
    factionSeeds: seeds,
    hooks: campaignHooks as never,
    events: new NullSink(),
    maxUnits: MAX_BATTLE_UNITS,
    maxTicks: CAMPAIGN_BATTLE_TIMEOUT_TICKS,
    timeoutWinner: 'none',
    customMap: {
      format: 'dw-custommap', name: provDef.name, terrains, units, buildings: [], createdAt: 0,
    },
  });
  // 阵亡计数（onUnitDeath 在单位清扫前回调）
  const dead = { atk: 0, def: 0 };
  const fallenHeroes: SimUnit[] = [];
  b.onUnitDeath = (u) => {
    if (u.factionId === atk.id) dead.atk++; else dead.def++;
    if (u.kills >= 2) fallenHeroes.push(u);
  };
  while (!b.finished) b.step();
  const winnerFid = b.result?.winner ?? null;
  // 名将：双方阵中斩获最高者（含阵亡名单）
  let hero: SimUnit | null = null;
  let heroDied = false;
  const consider = (u: SimUnit) => {
    if (!hero || u.kills > hero.kills) hero = u;
  };
  for (const u of b.units) if (u.factionId === atk.id || u.factionId === def.id) consider(u);
  for (const u of fallenHeroes) {
    if (!hero || u.kills > hero.kills) { hero = u; heroDied = true; }
  }
  if (hero && (hero as SimUnit).hp > 0) heroDied = false;
  const heroUnit = hero as SimUnit | null;
  const report: BattleReport = {
    atkFid: atk.id, defFid: def.id, provId,
    winnerFid,
    atkUnits: atkUnitsN, defUnits: defUnitsN,
    atkDead: dead.atk, defDead: dead.def,
    heroName: null, heroFid: heroUnit ? heroUnit.factionId : null,
    heroDied: heroDied && !!heroUnit && heroUnit.kills >= 2,
    ticks: b.tickIndex,
  };
  state.stats.battles++;
  return {
    report,
    atkSurvRatio: Math.max(0, 1 - dead.atk / Math.max(1, atkUnitsN)),
    defSurvRatio: Math.max(0, 1 - dead.def / Math.max(1, defUnitsN)),
  };
}

// ————————————————— 名将册 —————————————————

function honorGeneral(state: CampaignState, report: BattleReport, rng: Rng): string | null {
  if (!report.heroFid) return null;
  const fid = report.heroFid;
  const k = state.kingdoms.find((x) => x.id === fid);
  if (!k || !k.alive) return null;
  const aliveGens = state.generals.filter((g) => g.fid === fid && g.alive);
  let gen = aliveGens[0] ?? null;
  for (const g of aliveGens) if (g.renown > gen!.renown) gen = g;
  const heroKills = Math.max(2, Math.round(rng.float(2, 6)));
  if (!gen) {
    if (aliveGens.length >= 4) return null;
    gen = { id: state.nextGeneralId++, name: nextGeneralName(state), fid, kills: heroKills, battles: 1, renown: heroKills * 3, alive: true };
    state.generals.push(gen);
    return gen.name;
  }
  gen.kills += heroKills;
  gen.battles++;
  gen.renown += heroKills * 2;
  return gen.name;
}

// ————————————————— 不变量清扫 —————————————————

/** 每州必有存活属主：无主之地就近过继给邻接存活国（防御性，正常演算不可达） */
function sweepOrphans(state: CampaignState, note: ChronNote): void {
  const aliveIds = new Set(state.kingdoms.filter((k) => k.alive).map((k) => k.id));
  if (!aliveIds.size) return;
  let repaired = 0;
  for (const p of state.provinces) {
    if (aliveIds.has(p.owner)) continue;
    let owner: string | null = null;
    const queue = [p.id];
    const seen = new Set([p.id]);
    while (queue.length && !owner) {
      const cur = queue.shift()!;
      for (const adj of PROVINCE_MAP[cur]?.adj ?? []) {
        const ap = province(state, adj);
        if (ap && aliveIds.has(ap.owner)) { owner = ap.owner; break; }
        if (!seen.has(adj)) { seen.add(adj); queue.push(adj); }
      }
    }
    p.owner = owner ?? [...aliveIds][0]!;
    repaired++;
  }
  if (repaired > 0) {
    note('fall', `${stampOf(state)} 疆理无常，${repaired}州无主之地各归其邻。`);
  }
}

// ————————————————— 一季演算 —————————————————

export function setPlayerPolicy(state: CampaignState, policy: 'agri' | 'drill' | 'ally'): boolean {
  if (state.finished) return false;
  const k = state.playerFid ? kingdom(state, state.playerFid) : null;
  if (!k || !k.alive) return false;
  k.policy = policy;
  return true;
}

export function advanceSeason(state: CampaignState): SeasonReport {
  const rep: SeasonReport = {
    year: state.year, season: state.season, battles: [], captured: [], defected: [], fallen: [], newChronicle: [], ended: false,
  };
  if (state.finished) { rep.ended = true; return rep; }
  state.turnCount++;
  const rng = rngOf(state);
  const entryCount0 = state.chronicle.length;
  const note: ChronNote = (tone, text) => { chronicle(state, tone, text); };
  const warStats: WarStats = new Map();
  const bumpWar = (fid: string, fights: number, wins: number, losses: number, provLost: number) => {
    const cur = warStats.get(fid) ?? { fights: 0, wins: 0, losses: 0, provLost: 0 };
    cur.fights += fights; cur.wins += wins; cur.losses += losses; cur.provLost += provLost;
    warStats.set(fid, cur);
  };

  // 春：新年国策清零
  if (state.season === 0) for (const k of state.kingdoms) k.policy = 'none';

  // —— 经济（岁入×国祚系数 − 军费维持）——
  economyTick(state, note);

  // —— 民庶恢复 / 驻军补充（文治>60 民庶增速+20%；欠饷国恢复减半）——
  const byFid = new Map(state.kingdoms.map((k) => [k.id, k]));
  for (const p of state.provinces) {
    const owner = byFid.get(p.owner);
    if (!owner || !owner.alive) continue; // 不变量清扫兜底
    const cap = garrisonCap(p.prosperity);
    const poor = owner.treasury < 0 ? 0.5 : 1;
    const grow = owner.culture > 60 ? 1.2 : 1;
    p.garrison = Math.min(cap, p.garrison + (cap - p.garrison) * 0.14 * poor + 2.5 * poor);
    p.prosperity = Math.min(100, p.prosperity + 0.6 * grow);
  }

  // —— 风物事件 ——
  if (state.phase === 'unified') {
    const empire = state.kingdoms.find((k) => k.alive);
    if (empire) {
      if (rng.chance(empire.stability < 40 ? 0.14 : 0.06)) {
        empire.stability = Math.max(5, empire.stability - 3);
        chronicle(state, 'fall', `${stampOf(state)} ${rng.pick([...FLAVOR_EVENTS.decay])}。`);
      } else if (empire.stability > 60 && rng.chance(0.22)) {
        chronicle(state, 'flavor', `${stampOf(state)} ${rng.pick([...FLAVOR_EVENTS.peace])}。`);
      }
    }
  } else if (rng.chance(0.32)) {
    const kind = rng.int(0, 3);
    const p = rng.pick(state.provinces);
    const owner = kingdom(state, p.owner);
    if (kind === 0) {
      p.prosperity = Math.min(100, p.prosperity + 8);
      chronicle(state, 'flavor', `${stampOf(state)} ${rng.pick([...FLAVOR_EVENTS.harvest]).replaceAll('{p}', p.id ? PROVINCE_MAP[p.id]!.name : '')}。`);
    } else if (kind === 1) {
      p.prosperity = Math.max(12, p.prosperity - 10);
      p.garrison = Math.max(8, p.garrison - 8);
      if (owner?.alive) owner.stability = Math.max(5, owner.stability - 2);
      chronicle(state, 'flavor', `${stampOf(state)} ${rng.pick([...FLAVOR_EVENTS.plague]).replaceAll('{p}', PROVINCE_MAP[p.id]!.name)}。`);
    } else if (kind === 2 && owner?.alive) {
      owner.treasury += 26;
      owner.culture = Math.min(100, owner.culture + 2);
      chronicle(state, 'rise', `${stampOf(state)} ${rng.pick([...FLAVOR_EVENTS.sage]).replaceAll('{f}', owner.name)}。`);
    } else {
      p.prosperity = Math.max(10, p.prosperity - 6);
      p.garrison = Math.max(8, p.garrison - 12);
      if (owner?.alive) owner.stability = Math.max(5, owner.stability - 2);
      chronicle(state, 'flavor', `${stampOf(state)} ${rng.pick([...FLAVOR_EVENTS.unrest]).replaceAll('{p}', PROVINCE_MAP[p.id]!.name)}。`);
    }
  }

  // —— 朝议与攻伐（每国每季一动；战争疲惫抑制兴兵）——
  if (state.phase === 'warring') {
    const acted = new Set<string>();
    for (const k of state.kingdoms) {
      if (!k.alive || acted.has(k.id)) continue;
      const myProvinces = provincesOf(state, k.id);
      if (myProvinces.length === 0) continue;
      const dominance = myProvinces.length >= 8 ? 1.25 : 1; // 席卷天下之志：霸业近在咫尺，进取心更盛
      const aggression = (k.aggression + (myProvinces.length === 1 ? 0.15 : 0)) * (1 - k.warExhaustion * 0.06) * dominance;
      const targets = attackTargets(state, k.id);
      if (targets.length === 0) continue;
      const wantWar = k.treasury >= ATTACK_COST + 4 && rng.chance(aggression * 0.68);
      if (!wantWar) continue;
      // 目标评估：富庶 + 驻军薄弱 + 都城加分
      let best: { pid: string; from: Map<string, number>; score: number } | null = null;
      for (const t of targets) {
        const tp = province(state, t.pid);
        if (!tp) continue;
        const defK = kingdom(state, tp.owner);
        if (!defK || !defK.alive) continue;
        if (state.year - defK.bornYear < NEWBORN_GRACE_YEARS) continue; // 新朝未稳，列国观望
        const atkForce = [...t.from.values()].reduce((s, v) => s + v, 0) * (k.policy === 'drill' ? 1.25 : 1);
        const defForce = tp.garrison + 24;
        if (atkForce < 46 || atkForce / defForce < 0.76) continue;
        const score = tp.prosperity * 0.55 - tp.garrison * 0.5 + (tp.id === defK.capital ? 26 : 0)
          + (provincesOf(state, defK.id).length <= 2 ? 18 : 0) // 残国被优先收割，乱世归一
          + rng.float(-8, 8);
        if (!best || score > best.score) best = { ...t, score };
      }
      if (!best) continue;
      const tp = province(state, best.pid)!;
      const defK = kingdom(state, tp.owner)!;
      // 集结
      let atkForce = 0;
      for (const [srcId, contribute] of best.from) {
        const src = province(state, srcId);
        if (!src) continue;
        const real = Math.min(contribute, src.garrison - 8);
        atkForce += real;
        src.garrison -= real * 0.92;
      }
      atkForce *= k.policy === 'drill' ? 1.22 : 1;
      atkForce = Math.min(atkForce, MAX_ATK_FORCE);
      const atkN = Math.max(12, Math.min(44, Math.round(atkForce / FORCE_PER_UNIT)));
      const defForce = tp.garrison * 1.15 + 16;
      const defN = Math.max(10, Math.min(44, Math.round(defForce / FORCE_PER_UNIT)));
      k.treasury -= ATTACK_COST;
      state.stats.wars++;
      acted.add(k.id);
      bumpWar(k.id, 1, 0, 0, 0);
      bumpWar(defK.id, 1, 0, 0, 0);
      chronicle(state, 'war', `${stampOf(state)} ${k.name}兴兵伐${defK.name}，兵锋直指${PROVINCE_MAP[tp.id]!.name}。`);
      const { report, atkSurvRatio, defSurvRatio } = fightCampaignBattle(state, rng, k, defK, tp.id, atkN, defN);
      rep.battles.push(report);
      const atkName = k.name, defName = defK.name, provName = PROVINCE_MAP[tp.id]!.name;
      const heroName = honorGeneral(state, report, rng);
      report.heroName = heroName;
      if (report.winnerFid === k.id) {
        // 破城易主
        const prevOwner = tp.owner;
        tp.owner = k.id;
        tp.garrison = Math.max(10, atkForce * atkSurvRatio * 0.42);
        tp.prosperity = Math.max(12, tp.prosperity - rng.float(6, 12));
        state.stats.provincesFlipped++;
        bumpWar(defK.id, 0, 0, 1, 1);
        bumpWar(k.id, 0, 1, 0, 0);
        rep.captured.push({ provId: tp.id, byFid: k.id });
        chronicle(state, 'fall', `${stampOf(state)} ${provName}易主！${atkName}破城而入，${defName}守军溃散${heroName ? `，前锋${heroName}威名大振` : ''}。`);
        // 灭国检查
        if (provincesOf(state, prevOwner).length === 0) {
          fellKingdom(state, prevOwner, rep);
          const fallen = kingdom(state, prevOwner);
          if (fallen) chronicle(state, 'fall', `${stampOf(state)} ${fallen.name}社稷倾覆，${fallen.ruler}出降，国祚${cnYear(Math.max(1, state.year - fallen.bornYear + 1))}而终。`);
        }
        // 攻心：不战而屈人之兵
        if (k.policy === 'ally' && rng.chance(0.35)) {
          const neigh = PROVINCE_MAP[tp.id]!.adj
            .map((id) => province(state, id))
            .filter((p): p is ProvinceState => !!p && p.owner !== k.id)
            .map((p) => ({ p, k: kingdom(state, p.owner) }))
            .filter((x) => x.k?.alive)
            .sort((a, b) => a.p.garrison - b.p.garrison)[0];
          if (neigh) {
            const oldOwner = neigh.p.owner;
            neigh.p.owner = k.id;
            state.stats.provincesFlipped++;
            bumpWar(oldOwner, 0, 0, 0, 1);
            bumpWar(k.id, 0, 1, 0, 0);
            rep.defected.push({ provId: neigh.p.id, byFid: k.id });
            chronicle(state, 'diplomacy', `${stampOf(state)} ${PROVINCE_MAP[neigh.p.id]!.name}士民箪食壶浆，举州归附${k.name}。`);
            if (provincesOf(state, oldOwner).length === 0) {
              fellKingdom(state, oldOwner, rep);
              const fallen2 = kingdom(state, oldOwner);
              if (fallen2) chronicle(state, 'fall', `${stampOf(state)} ${fallen2.name}失其州郡，宗庙倾颓。`);
            }
          }
        }
      } else {
        // 攻势受挫（或两军罢战，久攻不下）
        tp.garrison = Math.max(8, defForce * defSurvRatio * 0.8);
        bumpWar(k.id, 0, 0, 1, 0);
        bumpWar(defK.id, 0, 1, 0, 0);
        if (report.winnerFid === null) {
          chronicle(state, 'war', `${stampOf(state)} ${atkName}久攻${provName}不下，粮秣渐尽，两军罢战而还${heroName ? `，${heroName}力战却敌` : ''}。`);
        } else if (heroName && report.heroDied) {
          const gen = state.generals.find((g) => g.name === heroName);
          if (gen) gen.alive = false;
          chronicle(state, 'war', `${stampOf(state)} ${atkName}攻势受挫，折兵而返；名将${heroName}殁于阵，天下惜之。`);
        } else {
          chronicle(state, 'war', `${stampOf(state)} ${atkName}攻势受挫，${defName}据${provName}自守${heroName && report.heroFid === defK.id ? `，${heroName}力却强敌` : ''}。`);
        }
      }
      // 胜方名将阵亡（罕见：胜方英雄战死）
      if (report.heroDied && report.winnerFid && heroName && report.heroFid === report.winnerFid) {
        const gen = state.generals.find((g) => g.name === heroName);
        if (gen) gen.alive = false;
        chronicle(state, 'fall', `${stampOf(state)} 名将${heroName}虽胜而殁，马革裹尸。`);
      }
    }
  }

  // —— 文明发展（文治/国祚/疲惫/军械/极盛）——
  developmentTick(state, rng, note, warStats);

  // —— 纪元检查：统一 / 治世崩析 / 帝国崩解 / 民变 ——
  const flash = checkEpoch(state, rng, note);
  if (flash) rep.flash = flash;

  // —— 岁时推进 ——
  state.season++;
  if (state.season > 3) { state.season = 0; state.year++; state.eraYear++; }
  rep.year = state.year;
  rep.season = state.season;

  // —— 不变量清扫 + 往古归档 ——
  sweepOrphans(state, note);
  pruneAncient(state);

  rep.newChronicle = state.chronicle.slice(entryCount0);
  rep.ended = state.finished;
  return rep;
}

// ————————————————— 序列化 —————————————————

const CHRONICLE_CAP = 640;

export function serializeCampaign(state: CampaignState): string {
  // 万世存档瘦身：编年史末 640 条；名将 = 存活 + 40 位殁世名家；档案末 50 条
  const aliveG = state.generals.filter((g) => g.alive);
  const deadG = state.generals.filter((g) => !g.alive).sort((a, b) => b.renown - a.renown).slice(0, 40);
  const slim: CampaignState = {
    ...state,
    chronicle: state.chronicle.slice(-CHRONICLE_CAP),
    generals: [...aliveG, ...deadG],
    tombstones: state.tombstones.slice(-50),
  };
  return JSON.stringify(slim);
}

export function deserializeCampaign(raw: string): CampaignState | null {
  try {
    return migrateCampaignState(JSON.parse(raw));
  } catch {
    return null;
  }
}

// ————————————————— 查询（UI 用）—————————————————

export function campaignPower(state: CampaignState, fid: string): number {
  let p = 0;
  for (const pr of provincesOf(state, fid)) p += pr.garrison;
  return Math.round(p);
}

export function aliveKingdoms(state: CampaignState): KingdomState[] {
  return state.kingdoms.filter((k) => k.alive);
}

export { stageOf, phaseLabel, populationOf, techLabel } from '@/sim/civilization';
