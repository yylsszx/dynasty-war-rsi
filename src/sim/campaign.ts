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
  FLAVOR_EVENTS, cnYear, SEASON_NAMES, ARMY_TIERS,
} from '@/data/campaign';

/**
 * 天下大势 —— 文明级持久战役引擎。
 *
 * 一个纪元 = 若干年 × 四季。每季：经济（民庶产出国库）→ 风物事件 →
 * 各国朝议（兴兵/休养）→ 真实战场解算（用本作 60tps 模拟 + 幕僚 AI 打完整一场）
 * → 舆图易主 / 灭国 / 名将叙事 → 编年史落笔。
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
}

export interface CampaignState {
  format: 'dw-campaign';
  seed: number;
  era: string;
  year: number;
  season: number;
  turnCount: number;
  kingdoms: KingdomState[];
  provinces: ProvinceState[];
  generals: CampaignGeneral[];
  chronicle: ChronicleEntry[];
  playerFid: string | null;
  finished: boolean;
  winnerId: string | null;
  endText: string | null;
  nextEntryId: number;
  nextGeneralId: number;
  nameCursor: { s: number; g: number; era: number[] };
  stats: { wars: number; battles: number; provincesFlipped: number };
}

const FORCE_PER_UNIT = 8;
const ATTACK_COST = 22;
const MAX_BATTLE_UNITS = 120;
const BATTLE_TIMEOUT_TICKS = 3600;
const MAX_YEARS = 36;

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
    seed,
    era: ERA_NAMES[eraIdx]!,
    year: 1,
    season: 0,
    turnCount: 0,
    kingdoms: [],
    provinces: [],
    generals: [],
    chronicle: [],
    playerFid,
    finished: false,
    winnerId: null,
    endText: null,
    nextEntryId: 1,
    nextGeneralId: 1,
    nameCursor: { s: 0, g: 0, era: usedEras },
    stats: { wars: 0, battles: 0, provincesFlipped: 0 },
  };
  for (const k of KINGDOMS) {
    state.kingdoms.push({
      id: k.id, name: k.name, color: k.color, colorLight: k.colorLight, ruler: k.ruler,
      alive: true, capital: k.provinces[0]!, treasury: 60, tech: k.tech,
      aggression: k.aggression, policy: 'none',
    });
  }
  for (const p of PROVINCES) {
    const owner = KINGDOMS.find((k) => k.provinces.includes(p.id))!;
    const cap = 40 + p.prosperity * 0.6;
    state.provinces.push({ id: p.id, owner: owner.id, prosperity: p.prosperity, garrison: Math.round(cap * 0.7) });
  }
  chronicle(state, 'rise', `${state.era}元年启祚，四国并立：${KINGDOMS.map((k) => k.name).join('、')} 各据州郡，天下扰攘。`);
  return state;
}

// ————————————————— 工具 —————————————————

function rngOf(state: CampaignState): Rng {
  return new Rng((state.seed ^ Math.imul(state.turnCount + 1, 0x9E3779B1)) >>> 0);
}

function chronicle(state: CampaignState, tone: ChronicleTone, text: string): ChronicleEntry {
  const e: ChronicleEntry = { id: state.nextEntryId++, year: state.year, season: state.season, tone, text };
  state.chronicle.push(e);
  return e;
}

function stamp(state: CampaignState): string {
  const y = state.year === 1 ? '元年' : `${cnYear(state.year)}年`;
  return `${state.era}${y}·${SEASON_NAMES[state.season]}`;
}

function kingdom(state: CampaignState, fid: string): KingdomState {
  return state.kingdoms.find((k) => k.id === fid)!;
}

function province(state: CampaignState, pid: string): ProvinceState {
  return state.provinces.find((p) => p.id === pid)!;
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
      const ap = state.provinces.find((x) => x.id === adjId)!;
      if (ap.owner !== fid) {
        let from = targets.get(adjId);
        if (!from) { from = new Map(); targets.set(adjId, from); }
        const contribute = Math.min(p.garrison * 0.5, p.garrison - 8);
        if (contribute > 4) from.set(p.id, contribute);
      }
    }
  }
  return [...targets.entries()].map(([pid, from]) => ({ pid, from }));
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

/** 打一场真实的战役（幕僚 AI 对幕僚 AI），返回战报与双方存率 */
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
    maxTicks: BATTLE_TIMEOUT_TICKS,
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
  const kills = 0; // 名义值在调用处补充
  void kills;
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

  // 春：新年国策清零
  if (state.season === 0) for (const k of state.kingdoms) k.policy = 'none';

  // —— 经济 ——
  for (const k of state.kingdoms) {
    if (!k.alive) continue;
    let income = 0;
    for (const p of provincesOf(state, k.id)) {
      income += p.prosperity * 0.32 * (p.id === k.capital ? 1.25 : 1);
    }
    if (k.policy === 'agri') income *= 1.35;
    k.treasury = Math.round(k.treasury + income);
  }
  // —— 民庶恢复 / 驻军补充 ——
  for (const p of state.provinces) {
    const cap = garrisonCap(p.prosperity);
    p.garrison = Math.min(cap, p.garrison + (cap - p.garrison) * 0.14 + 2.5);
    p.prosperity = Math.min(100, p.prosperity + 0.6);
  }
  // —— 风物事件 ——
  if (rng.chance(0.32)) {
    const kind = rng.int(0, 3);
    const p = rng.pick(state.provinces);
    const owner = kingdom(state, p.owner);
    if (kind === 0) {
      p.prosperity = Math.min(100, p.prosperity + 8);
      chronicle(state, 'flavor', `${stamp(state)} ${rng.pick([...FLAVOR_EVENTS.harvest]).replaceAll('{p}', p.id ? PROVINCE_MAP[p.id]!.name : '')}。`);
    } else if (kind === 1) {
      p.prosperity = Math.max(12, p.prosperity - 10);
      p.garrison = Math.max(8, p.garrison - 8);
      chronicle(state, 'flavor', `${stamp(state)} ${rng.pick([...FLAVOR_EVENTS.plague]).replaceAll('{p}', PROVINCE_MAP[p.id]!.name)}。`);
    } else if (kind === 2) {
      owner.treasury += 26;
      chronicle(state, 'rise', `${stamp(state)} ${rng.pick([...FLAVOR_EVENTS.sage]).replaceAll('{f}', owner.name)}。`);
    } else {
      p.prosperity = Math.max(10, p.prosperity - 6);
      p.garrison = Math.max(8, p.garrison - 12);
      chronicle(state, 'flavor', `${stamp(state)} ${rng.pick([...FLAVOR_EVENTS.unrest]).replaceAll('{p}', PROVINCE_MAP[p.id]!.name)}。`);
    }
  }

  // —— 朝议与攻伐（每国每季一动）——
  const acted = new Set<string>();
  for (const k of state.kingdoms) {
    if (!k.alive || acted.has(k.id)) continue;
    const myProvinces = provincesOf(state, k.id);
    if (myProvinces.length === 0) continue;
    const aggression = k.aggression + (myProvinces.length === 1 ? 0.15 : 0);
    const targets = attackTargets(state, k.id);
    if (targets.length === 0) continue;
    const wantWar = k.treasury >= ATTACK_COST + 4 && rng.chance(aggression * 0.62);
    if (!wantWar) continue;
    // 目标评估：富庶 + 驻军薄弱 + 都城加分
    let best: { pid: string; from: Map<string, number>; score: number } | null = null;
    for (const t of targets) {
      const tp = province(state, t.pid);
      const defK = kingdom(state, tp.owner);
      const atkForce = [...t.from.values()].reduce((s, v) => s + v, 0) * (k.policy === 'drill' ? 1.25 : 1);
      const defForce = tp.garrison + 24;
      if (atkForce < 46 || atkForce / defForce < 0.78) continue;
      const score = tp.prosperity * 0.55 - tp.garrison * 0.5 + (tp.id === defK.capital ? 26 : 0) + rng.float(-8, 8);
      if (!best || score > best.score) best = { ...t, score };
    }
    if (!best) continue;
    const tp = province(state, best.pid);
    const defK = kingdom(state, tp.owner);
    // 集结
    let atkForce = 0;
    for (const [srcId, contribute] of best.from) {
      const real = Math.min(contribute, province(state, srcId).garrison - 8);
      atkForce += real;
      province(state, srcId).garrison -= real * 0.92;
    }
    atkForce *= k.policy === 'drill' ? 1.22 : 1;
    atkForce = Math.min(atkForce, 96);
    const atkN = Math.max(12, Math.min(44, Math.round(atkForce / FORCE_PER_UNIT)));
    const defForce = tp.garrison * 1.15 + 16;
    const defN = Math.max(10, Math.min(44, Math.round(defForce / FORCE_PER_UNIT)));
    k.treasury -= ATTACK_COST;
    state.stats.wars++;
    acted.add(k.id);
    chronicle(state, 'war', `${stamp(state)} ${k.name}兴兵伐${defK.name}，兵锋直指${PROVINCE_MAP[tp.id]!.name}。`);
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
      rep.captured.push({ provId: tp.id, byFid: k.id });
      chronicle(state, 'fall', `${stamp(state)} ${provName}易主！${atkName}破城而入，${defName}守军溃散${heroName ? `，前锋${heroName}威名大振` : ''}。`);
      // 灭国检查
      if (provincesOf(state, prevOwner).length === 0) {
        const fallen = kingdom(state, prevOwner);
        fallen.alive = false;
        for (const g of state.generals) if (g.fid === prevOwner) g.alive = false;
        rep.fallen.push(prevOwner);
        chronicle(state, 'fall', `${stamp(state)} ${fallen.name}社稷倾覆，${fallen.ruler}出降，国祚遂绝。`);
      }
      // 攻心：不战而屈人之兵
      if (k.policy === 'ally' && rng.chance(0.35)) {
        const neigh = PROVINCE_MAP[tp.id]!.adj
          .map((id) => province(state, id))
          .filter((p) => p.owner !== k.id && kingdom(state, p.owner).alive)
          .sort((a, b2) => a.garrison - b2.garrison)[0];
        if (neigh) {
          const oldOwner = neigh.owner;
          neigh.owner = k.id;
          state.stats.provincesFlipped++;
          rep.defected.push({ provId: neigh.id, byFid: k.id });
          chronicle(state, 'diplomacy', `${stamp(state)} ${PROVINCE_MAP[neigh.id]!.name}士民箪食壶浆，举州归附${k.name}。`);
          if (provincesOf(state, oldOwner).length === 0) {
            const fallen = kingdom(state, oldOwner);
            fallen.alive = false;
            for (const g of state.generals) if (g.fid === oldOwner) g.alive = false;
            rep.fallen.push(oldOwner);
            chronicle(state, 'fall', `${stamp(state)} ${fallen.name}失其州郡，宗庙倾颓。`);
          }
        }
      }
    } else {
      // 攻势受挫
      tp.garrison = Math.max(8, defForce * defSurvRatio * 0.8);
      if (heroName && report.heroDied) {
        const gen = state.generals.find((g) => g.name === heroName);
        if (gen) gen.alive = false;
        chronicle(state, 'war', `${stamp(state)} ${atkName}攻势受挫，折兵而返；名将${heroName}殁于阵，天下惜之。`);
      } else {
        chronicle(state, 'war', `${stamp(state)} ${atkName}攻势受挫，${defName}据${provName}自守${heroName && report.heroFid === defK.id ? `，${heroName}力却强敌` : ''}。`);
      }
    }
    // 胜方名将阵亡（罕见：胜方英雄战死）
    if (report.heroDied && report.winnerFid && heroName && report.heroFid === report.winnerFid) {
      const gen = state.generals.find((g) => g.name === heroName);
      if (gen) gen.alive = false;
      chronicle(state, 'fall', `${stamp(state)} 名将${heroName}虽胜而殁，马革裹尸。`);
    }
  }

  // —— 季节推进 ——
  state.season++;
  if (state.season > 3) { state.season = 0; state.year++; }
  rep.year = state.year;
  rep.season = state.season;

  // —— 终局判定 ——
  const alive = state.kingdoms.filter((k) => k.alive);
  if (alive.length === 1) {
    finishCampaign(state, alive[0]!.id, 'unification');
  } else if (state.year > MAX_YEARS) {
    const top = [...alive].sort((a, b) => provincesOf(state, b.id).length - provincesOf(state, a.id).length)[0]!;
    finishCampaign(state, top.id, 'schism');
  }
  rep.newChronicle = state.chronicle.slice(entryCount0);
  rep.ended = state.finished;
  return rep;
}

function finishCampaign(state: CampaignState, winnerId: string, kind: 'unification' | 'schism'): void {
  state.finished = true;
  state.winnerId = winnerId;
  const w = kingdom(state, winnerId);
  const bestGen = [...state.generals].sort((a, b) => b.renown - a.renown)[0] ?? null;
  if (kind === 'unification') {
    state.endText = `${w.name}奋起于${PROVINCE_MAP[w.capital]!.name}，历${cnYear(state.year)}载${state.stats.battles}战，终并八荒、一统天下。` +
      (bestGen ? `名将${bestGen.name}战功最著，威名冠绝当世。` : '') + `史官谨记，以昭来世。`;
    chronicle(state, 'end', `${stamp(state)} 天下一统，${state.era}之世终焉。`);
  } else {
    state.endText = `${state.era}之世历${cnYear(state.year)}载，群雄相持不下，天下终成${w.name}为尊的割据之局。` +
      (bestGen ? `其间名将${bestGen.name}威名最盛。` : '') + `青史留此一段乱世。`;
    chronicle(state, 'end', `${stamp(state)} 群雄止戈，割据之局遂成。`);
  }
  chronicle(state, 'end', state.endText);
}

// ————————————————— 序列化 —————————————————

export function serializeCampaign(state: CampaignState): string {
  // 编年史封顶 400 条（旧条目丢弃，保 localStorage 瘦身）
  const slim: CampaignState = { ...state, chronicle: state.chronicle.slice(-400) };
  return JSON.stringify(slim);
}

export function deserializeCampaign(raw: string): CampaignState | null {
  try {
    const v = JSON.parse(raw) as CampaignState;
    if (!v || v.format !== 'dw-campaign' || !Array.isArray(v.kingdoms) || !Array.isArray(v.provinces)) return null;
    if (typeof v.seed !== 'number' || typeof v.turnCount !== 'number') return null;
    return v;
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
