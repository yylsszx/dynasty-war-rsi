import type { Rng } from '@/core/rng';
import { clamp } from '@/core/math';
import {
  PROVINCE_MAP, DYNASTY_POOL, RULER_POOL, ERA_NAMES, TECH_ERAS, TECH_MAX,
  SEASON_NAMES, cnYear,
} from '@/data/campaign';
import type {
  CampaignState, KingdomState, ProvinceState, ChronicleTone, ChronicleEntry,
  CampaignGeneral, Tombstone,
} from '@/sim/campaign';

/**
 * 文明动力学 —— 万世引擎的内脏（纯领域逻辑，campaign.ts 负责编排与落笔）。
 *
 * 七个侧面：
 *  1. economyTick      经济（岁入×国祚系数 − 军费维持；欠饷损国祚）
 *  2. developmentTick  发展（文治/国祚/战争疲惫/军械革新/极盛峰值）
 *  3. applyUnification 统一时刻（大一统青史 + 改元 + 治世开启）
 *  4. checkEpoch       纪元检查（统一 / 治世崩析 / 帝国崩解 / 民变立国）
 *  5. bornKingdom      新生文明（朝代池/君主池抽名，边缘崛起）
 *  6. pruneAncient     往古归档（亡国逾一甲子入文明档案，存档瘦身）
 *  7. migrateCampaignState  旧档迁移（v1/v2 → v3 万世引擎，续笔复活）
 *
 * 确定性：全部随机走编排层注入的 Rng（由 seed+turnCount 派生）。
 */

export type ChronNote = (tone: ChronicleTone, text: string) => void;

/** 一季之内各国的战耗（文治/国祚结算用）：胜仗积累威望，败仗损圠国祚 */
export interface WarStat { fights: number; wins: number; losses: number; provLost: number }
export type WarStats = Map<string, WarStat>;

export type StageKey = 'nascent' | 'rising' | 'zenith' | 'decline' | 'terminal';

/** 战役层战场解算上限：14400 tick（4 分钟模拟）；到点两军罢战，不裁定胜者 */
export const CAMPAIGN_BATTLE_TIMEOUT_TICKS = 14400;

// ————————————————— 小工具 —————————————————

export function stampOf(state: CampaignState): string {
  const y = state.eraYear === 1 ? '元年' : `${cnYear(state.eraYear)}年`;
  return `${state.era}${y}·${SEASON_NAMES[state.season]}`;
}

function provincesOf(state: CampaignState, fid: string): ProvinceState[] {
  return state.provinces.filter((p) => p.owner === fid);
}

function provinceOf(state: CampaignState, pid: string): ProvinceState | undefined {
  return state.provinces.find((p) => p.id === pid);
}

/** 全图 BFS 距离（跳数）：用于寻找离都城最远的边陲州（崩解/民变的策源地） */
export function bfsDistances(fromPid: string): Map<string, number> {
  const dist = new Map<string, number>([[fromPid, 0]]);
  const queue = [fromPid];
  while (queue.length) {
    const cur = queue.shift()!;
    const d = dist.get(cur) ?? 0;
    for (const adj of PROVINCE_MAP[cur]?.adj ?? []) {
      if (!dist.has(adj)) {
        dist.set(adj, d + 1);
        queue.push(adj);
      }
    }
  }
  return dist;
}

// ————————————————— 查询（UI 用，纯函数）—————————————————

export interface StageInfo { key: StageKey; label: string }

/** 兴衰阶段：危殆 > 衰微 > 鼎盛 > 兴起 > 草创（由状态派生，不入档） */
export function stageOf(state: CampaignState, k: KingdomState): StageInfo {
  if (!k.alive) return { key: 'decline', label: '已亡' };
  if (k.stability < 22) return { key: 'terminal', label: '危殆' };
  if (k.stability < 40) return { key: 'decline', label: '衰微' };
  const provs = provincesOf(state, k.id).length;
  if (provs >= 6 && k.stability > 60 && k.culture > 50) return { key: 'zenith', label: '鼎盛' };
  if (provs >= 2) return { key: 'rising', label: '兴起' };
  return { key: 'nascent', label: '草创' };
}

export function phaseLabel(state: CampaignState): string {
  return state.phase === 'unified' ? '一统之世' : '群雄逐鹿';
}

/** 民口（万）：治下州郡民庶之和 */
export function populationOf(state: CampaignState, fid: string): number {
  return Math.round(provincesOf(state, fid).reduce((s, p) => s + p.prosperity, 0));
}

export function techLabel(tech: number): string {
  return TECH_ERAS[clamp(Math.floor(tech), 0, TECH_MAX)] ?? TECH_ERAS[0]!;
}

// ————————————————— 1. 经济 —————————————————

export function economyTick(state: CampaignState, note: ChronNote): void {
  for (const k of state.kingdoms) {
    if (!k.alive) continue;
    const mine = provincesOf(state, k.id);
    let income = 0;
    for (const p of mine) income += p.prosperity * 0.32 * (p.id === k.capital ? 1.25 : 1);
    if (k.policy === 'agri') income *= 1.35;
    // 国祚影响税基：0.7x（人心离散）..1.3x（政通人和）
    income *= 0.7 + (k.stability / 100) * 0.6;
    // 军费维持：驻军供养
    const upkeep = mine.reduce((s, p) => s + p.garrison, 0) * 0.05;
    k.treasury = Math.max(-60, Math.round(k.treasury + income - upkeep));
    if (k.treasury < 0 && state.season === 0) {
      note('fall', `${stampOf(state)} ${k.name}府库空虚，军心浮动。`);
    }
  }
}

// ————————————————— 2. 发展 —————————————————

export function developmentTick(
  state: CampaignState, _rng: Rng, note: ChronNote, warStats: WarStats,
): void {
  for (const k of state.kingdoms) {
    if (!k.alive) continue;
    const ws = warStats.get(k.id) ?? { fights: 0, wins: 0, losses: 0, provLost: 0 };
    // 战争疲惫：每战 +1，承平 -0.4（封顶 10 → 攻伐欲望最多打四折）
    k.warExhaustion = clamp(k.warExhaustion + (ws.fights > 0 ? ws.fights : -0.4), 0, 10);
    // 文治：承平养文 +0.35，每战损 1.2（胜败皆损 —— 兵者凶器）；攻心国策略有文气
    k.culture = clamp(k.culture + (ws.fights > 0 ? -1.2 * ws.fights : 0.35) + (k.policy === 'ally' ? 0.15 : 0), 0, 100);
    // 国祚：胜仗建功立威（+0.6/胜），败仗重创（-2.5/败），失州伤筋动骨（-3/州）
    // 一统之世：无外患则骄奢内生 —— 承平之利与富国之益皆不复，唯余腐化
    const isUnifiedEmpire = state.phase === 'unified';
    let dStab = 0;
    if (ws.fights === 0 && !isUnifiedEmpire) dStab += 0.5;
    dStab += ws.wins * 0.6;
    dStab -= ws.losses * 2.5;
    dStab -= ws.provLost * 3;
    if (isUnifiedEmpire) dStab -= 0.35; // 治久生腐：统一王朝的基线腐化
    if (k.treasury < 0) dStab -= 1;
    if (k.treasury > 150 && !isUnifiedEmpire) dStab += 0.15;
    k.stability = clamp(k.stability + dStab, 5, 100);
    // 军械进度：文治为本，国库与国祚为翼（首革新约四五年，全档近二十年 —— 文明的长成）
    if (k.tech < TECH_MAX) {
      k.techProgress += 0.05 + (k.culture / 100) * 0.4 + (k.treasury > 150 ? 0.1 : 0) + (k.stability > 60 ? 0.05 : 0);
      const need = 4 + k.tech * 3.5;
      if (k.techProgress >= need) {
        k.techProgress = 0;
        k.tech++;
        note('rise', `${stampOf(state)} ${k.name}军械革新，${TECH_ERAS[k.tech] ?? '神机'}之利渐成。`);
      }
    }
    // 极盛峰值（文明档案用）
    k.peakProvinces = Math.max(k.peakProvinces, provincesOf(state, k.id).length);
  }
}

// ————————————————— 改元 —————————————————

/** 改元：取未用年号（枯竭后清册重抽）；eraYear 归一。叙事由调用方落笔。 */
export function changeEra(state: CampaignState, rng: Rng): void {
  const used = state.nameCursor.era;
  if (used.length >= ERA_NAMES.length) used.length = 0;
  let idx = rng.int(0, ERA_NAMES.length - 1);
  let guard = 0;
  while (used.includes(idx) && guard++ < ERA_NAMES.length) idx = (idx + 1) % ERA_NAMES.length;
  used.push(idx);
  state.era = ERA_NAMES[idx] ?? '建武';
  state.eraYear = 1;
  state.stats.eras++;
}

// ————————————————— 3. 统一时刻 —————————————————

export function applyUnification(state: CampaignState, rng: Rng, note: ChronNote): void {
  const w = state.kingdoms.find((k) => k.alive);
  if (!w) return;
  state.phase = 'unified';
  state.unifiedSinceYear = state.year;
  state.stats.unifications++;
  const reign = Math.max(1, state.year - w.bornYear + 1);
  const bestGen = [...state.generals].filter((g) => g.alive).sort((a, b) => b.renown - a.renown)[0] ?? null;
  note('end', `${stampOf(state)} ${w.name}奋起于${PROVINCE_MAP[w.capital]?.name ?? '草莽'}，历${cnYear(reign)}载${state.stats.battles}战，扫平群雄，天下复归一统。` +
    (bestGen ? `名将${bestGen.name}战功最著，威名冠绝当世。` : '') + `然盛极必衰，国祚自有天数。`);
  w.stability = 85;
  w.culture = Math.min(100, w.culture + 10);
  w.warExhaustion = 0;
  w.techProgress += 0.6;
  changeEra(state, rng);
  note('rise', `${stampOf(state)} 改元${state.era}，大赦天下，海内承平 —— 此乃治世之始，亦是他年纷乱之种。`);
}

// ————————————————— 5. 新生文明 —————————————————

export interface BornOpts {
  provinces: string[];
  parent?: KingdomState | null;
  treasury?: number;
}

/**
 * 新生文明落籍：朝代池取名（避开在朝国名）、君主池取号、
 * 军械降一档（草创）、国祚 68（新兴朝气）、文治承父脉六成。
 * 只做登记与易主，不落笔叙事（由调用方书写各自的诞生故事）。
 */
export function bornKingdom(state: CampaignState, rng: Rng, opts: BornOpts): KingdomState {
  const taken = new Set(state.kingdoms.map((k) => k.name));
  let cursor = state.nameCursor.pool;
  let entry = DYNASTY_POOL[cursor % DYNASTY_POOL.length]!;
  let guard = 0;
  while (taken.has(entry.name) && guard++ < DYNASTY_POOL.length) {
    cursor++;
    entry = DYNASTY_POOL[cursor % DYNASTY_POOL.length]!;
  }
  state.nameCursor.pool = cursor + 1;
  const rulerIdx = state.nameCursor.ruler;
  state.nameCursor.ruler = rulerIdx + 1;
  const ruler = RULER_POOL[rulerIdx % RULER_POOL.length] ?? '新君';
  const id = `dyn${state.nextDynastyId++}`;
  const k: KingdomState = {
    id,
    name: entry.name,
    color: entry.color,
    colorLight: entry.colorLight,
    ruler,
    alive: true,
    capital: opts.provinces[0] ?? opts.parent?.capital ?? '',
    treasury: opts.treasury ?? 50,
    tech: clamp(Math.floor((opts.parent?.tech ?? 1) - 1), 0, TECH_MAX),
    aggression: clamp(entry.baseAggression + rng.float(-0.1, 0.1), 0.25, 0.7),
    policy: 'none',
    stability: 68,
    culture: Math.max(28, (opts.parent?.culture ?? 45) * 0.6),
    warExhaustion: 0,
    techProgress: 0.6,
    bornYear: state.year,
    fellYear: null,
    dynastyNo: 1,
    peakProvinces: opts.provinces.length,
  };
  state.kingdoms.push(k);
  for (const pid of opts.provinces) {
    const p = provinceOf(state, pid);
    if (!p) continue;
    p.owner = id;
    // 义军云集：新政权的州郡驻军提振至近满员（给新生文明立足之本）
    p.garrison = Math.max(p.garrison, (40 + p.prosperity * 0.6) * 0.85);
  }
  return k;
}

// ————————————————— 4. 纪元检查：崩解与民变 —————————————————

/**
 * 帝国崩解：离都最远的州郡率先自立，同主邻州相率景从。
 * clusterCount 个新文明 + 旧朝保留都门骨架；国库按州数分家。
 */
function fragmentEmpire(
  state: CampaignState, rng: Rng, note: ChronNote, empire: KingdomState, clusterCount: number,
): string {
  const provs = provincesOf(state, empire.id);
  const total = provs.length;
  if (total < clusterCount + 2) return '';
  const dist = bfsDistances(empire.capital);
  const sorted = [...provs].sort(
    (a, b) => (dist.get(b.id) ?? 0) - (dist.get(a.id) ?? 0) || b.prosperity - a.prosperity,
  );
  const assigned = new Set<string>([empire.capital]);
  const clusters: string[][] = [];
  const wantEach = Math.max(1, Math.floor((total - clusterCount - 1) / (clusterCount + 1)));
  for (let c = 0; c < clusterCount; c++) {
    const seed = sorted.find((p) => !assigned.has(p.id));
    if (!seed) break;
    const cluster = [seed.id];
    assigned.add(seed.id);
    for (const adj of PROVINCE_MAP[seed.id]?.adj ?? []) {
      if (cluster.length > wantEach) break;
      const ap = provinceOf(state, adj);
      if (ap && ap.owner === empire.id && !assigned.has(adj)) {
        cluster.push(adj);
        assigned.add(adj);
      }
    }
    clusters.push(cluster);
  }
  if (!clusters.length) return '';
  const bornNames: string[] = [];
  let carved = 0;
  for (const cluster of clusters) {
    const cut = Math.max(25, Math.round((empire.treasury * cluster.length) / Math.max(1, total)));
    const nk = bornKingdom(state, rng, { provinces: cluster, parent: empire, treasury: cut });
    empire.treasury -= cut;
    carved += cluster.length;
    bornNames.push(nk.name);
    note('rise', `${stampOf(state)} 群雄并起，${nk.name}据${cluster.map((id) => PROVINCE_MAP[id]?.name ?? id).join('、')}自立，${nk.ruler}建元称制。`);
  }
  empire.treasury = Math.max(20, Math.round(empire.treasury * ((total - carved) / total)));
  empire.stability = 40;
  empire.warExhaustion = Math.min(10, empire.warExhaustion + 3);
  state.phase = 'warring';
  state.unifiedSinceYear = null;
  state.stats.splits++;
  note('war', `${stampOf(state)} 天下大乱，${bornNames.join('、')}并起，${empire.name}号令不出都门。`);
  changeEra(state, rng);
  note('fall', `${stampOf(state)} 改元${state.era}， ${empire.name}国祚中衰，群雄逐鹿之世复启。`);
  return `天下大乱！${bornNames.join('、')}并起。`;
}

/** 乱世民变：大国（≥5 州）国祚衰微，边陲州举义旗自立 */
function tryUprising(state: CampaignState, rng: Rng, note: ChronNote): string | null {
  for (const k of state.kingdoms) {
    if (!k.alive) continue;
    const mine = provincesOf(state, k.id);
    if (mine.length < 5 || k.stability >= 30) continue;
    const chance = 0.18 + (k.stability < 20 ? 0.12 : 0);
    if (!rng.chance(chance)) continue;
    const dist = bfsDistances(k.capital);
    const cand = mine
      .filter((p) => p.id !== k.capital)
      .sort((a, b) => (dist.get(b.id) ?? 0) - (dist.get(a.id) ?? 0) || a.prosperity - b.prosperity);
    const seed = cand[0];
    if (!seed) continue;
    const take = [seed.id];
    if (k.stability < 20) {
      const adjFar = (PROVINCE_MAP[seed.id]?.adj ?? [])
        .map((id) => provinceOf(state, id))
        .filter((p): p is ProvinceState => !!p && p.owner === k.id && p.id !== k.capital)
        .sort((a, b) => (dist.get(b.id) ?? 0) - (dist.get(a.id) ?? 0))[0];
      if (adjFar) take.push(adjFar.id);
    }
    const nk = bornKingdom(state, rng, { provinces: take, parent: k, treasury: 40 });
    k.stability = Math.min(60, k.stability + 8); // 压力释放，免于连环崩解
    k.warExhaustion = Math.max(0, k.warExhaustion - 2);
    state.stats.uprisings++;
    note('rise', `${stampOf(state)} ${PROVINCE_MAP[seed.id]?.name ?? seed.id}民变，${nk.name}举义旗自立，${k.name}失其藩屏。`);
    return `${nk.name}起于${PROVINCE_MAP[seed.id]?.name ?? ''}！`;
  }
  return null;
}

/** 纪元检查（每季一查，至多一事）：统一 → 治世崩析 → 帝国崩解 → 民变 */
export function checkEpoch(state: CampaignState, rng: Rng, note: ChronNote): string | null {
  const alive = state.kingdoms.filter((k) => k.alive);
  if (alive.length === 1 && state.phase !== 'unified') {
    applyUnification(state, rng, note);
    return `天下一统！${alive[0]!.name}开创治世 —— 然盛极必衰，国祚自有天数。`;
  }
  if (state.phase === 'unified') {
    if (alive.length !== 1) {
      // 自愈：一统相位却有多国（理论不可达，防御）
      state.phase = 'warring';
      state.unifiedSinceYear = null;
      return null;
    }
    const empire = alive[0]!;
    if (empire.stability < 26 && provincesOf(state, empire.id).length >= 6) {
      return fragmentEmpire(state, rng, note, empire, 3) || null;
    }
    return null;
  }
  // 乱世：大帝国崩解优先（≥8 州且国祚危殆）
  let bigEmpire: KingdomState | null = null;
  for (const k of alive) {
    const n = provincesOf(state, k.id).length;
    if (n >= 8 && k.stability < 26 && (!bigEmpire || n > provincesOf(state, bigEmpire.id).length)) bigEmpire = k;
  }
  if (bigEmpire) return fragmentEmpire(state, rng, note, bigEmpire, 2) || null;
  return tryUprising(state, rng, note);
}

// ————————————————— 6. 往古归档 —————————————————

/** 亡国逾一甲子（60 年）者入文明档案；同季顺带瘦身名将册（存活 + 60 位名家） */
export function pruneAncient(state: CampaignState): void {
  if (state.season !== 0 || state.year % 5 !== 0) return; // 每五年春档整理一次
  const removed: string[] = [];
  state.kingdoms = state.kingdoms.filter((k) => {
    if (k.alive) return true;
    const fell = k.fellYear ?? state.year;
    if (state.year - fell >= 60) {
      state.tombstones.push({
        name: k.name,
        born: k.bornYear,
        fell,
        peak: k.peakProvinces,
      });
      removed.push(k.id);
      return false;
    }
    return true;
  });
  if (removed.length) {
    state.generals = state.generals.filter((g) => !removed.includes(g.fid));
    state.tombstones = state.tombstones.slice(-50);
  }
  if (state.generals.length > 80) {
    const aliveG = state.generals.filter((g) => g.alive);
    const deadG = state.generals.filter((g) => !g.alive).sort((a, b) => b.renown - a.renown);
    state.generals = [...aliveG, ...deadG.slice(0, 60)];
  }
}

// ————————————————— 7. 旧档迁移 —————————————————

function num(x: unknown, d: number): number {
  return typeof x === 'number' && Number.isFinite(x) ? x : d;
}

function rec(x: unknown): Record<string, unknown> {
  return x && typeof x === 'object' ? (x as Record<string, unknown>) : {};
}

/**
 * v1/v2 存档 → v3 万世引擎。缺省字段补全默认值；旧档若已"终局"则续笔复活
 * （天下大势，分久必合，合久必分 —— 没有终点，只有新篇）。非法形状返回 null。
 */
export function migrateCampaignState(raw: unknown): CampaignState | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (v.format !== 'dw-campaign') return null;
  if (!Array.isArray(v.kingdoms) || !Array.isArray(v.provinces)) return null;

  const year = Math.max(1, Math.floor(num(v.year, 1)));
  const season = Math.min(3, Math.max(0, Math.floor(num(v.season, 0))));

  const provinces: ProvinceState[] = [];
  for (const p0 of v.provinces as unknown[]) {
    const p = rec(p0);
    if (typeof p.id !== 'string') continue;
    provinces.push({
      id: p.id,
      owner: typeof p.owner === 'string' ? p.owner : '',
      prosperity: clamp(num(p.prosperity, 40), 1, 100),
      garrison: Math.max(0, num(p.garrison, 20)),
    });
  }

  const kingdoms: KingdomState[] = [];
  for (const k0 of v.kingdoms as unknown[]) {
    const k = rec(k0);
    if (typeof k.id !== 'string') continue;
    const provCount = provinces.filter((p) => p.owner === k.id).length;
    kingdoms.push({
      id: k.id,
      name: typeof k.name === 'string' ? k.name : k.id,
      color: typeof k.color === 'string' ? k.color : '#7f8c8d',
      colorLight: typeof k.colorLight === 'string' ? k.colorLight : '#bdc3c7',
      ruler: typeof k.ruler === 'string' ? k.ruler : '无名君',
      alive: k.alive === true,
      capital: typeof k.capital === 'string' ? k.capital : provinces.find((p) => p.owner === k.id)?.id ?? '',
      treasury: Math.max(-60, Math.round(num(k.treasury, 60))),
      tech: clamp(Math.floor(num(k.tech, 1)), 0, TECH_MAX),
      aggression: clamp(num(k.aggression, 0.45), 0.2, 0.75),
      policy: k.policy === 'agri' || k.policy === 'drill' || k.policy === 'ally' ? k.policy : 'none',
      stability: clamp(num(k.stability, 60), 5, 100),
      culture: clamp(num(k.culture, 40), 0, 100),
      warExhaustion: clamp(num(k.warExhaustion, 0), 0, 10),
      techProgress: Math.max(0, num(k.techProgress, 0)),
      bornYear: Math.max(1, Math.floor(num(k.bornYear, Math.max(1, year - 5)))),
      fellYear: k.alive === true ? null : Math.floor(num(k.fellYear, year)),
      dynastyNo: Math.max(1, Math.floor(num(k.dynastyNo, 1))),
      peakProvinces: Math.max(1, Math.floor(num(k.peakProvinces, Math.max(1, provCount)))),
    });
  }

  const generals: CampaignGeneral[] = [];
  for (const g0 of (Array.isArray(v.generals) ? v.generals : []) as unknown[]) {
    const g = rec(g0);
    if (typeof g.name !== 'string' || typeof g.fid !== 'string') continue;
    generals.push({
      id: Math.floor(num(g.id, generals.length + 1)),
      name: g.name,
      fid: g.fid,
      kills: Math.max(0, num(g.kills, 0)),
      battles: Math.max(0, num(g.battles, 0)),
      renown: num(g.renown, 0),
      alive: g.alive !== false,
    });
  }

  const chronicle: ChronicleEntry[] = [];
  for (const e0 of (Array.isArray(v.chronicle) ? v.chronicle : []) as unknown[]) {
    const e = rec(e0);
    if (typeof e.text !== 'string') continue;
    chronicle.push({
      id: Math.floor(num(e.id, chronicle.length + 1)),
      year: Math.max(1, Math.floor(num(e.year, year))),
      season: Math.min(3, Math.max(0, Math.floor(num(e.season, 0)))),
      tone: (e.tone === 'war' || e.tone === 'fall' || e.tone === 'rise' || e.tone === 'diplomacy' || e.tone === 'end')
        ? e.tone
        : 'flavor',
      text: e.text,
      eraName: typeof e.eraName === 'string' ? e.eraName : undefined,
      eraYear: typeof e.eraYear === 'number' && Number.isFinite(e.eraYear) ? e.eraYear : undefined,
    });
  }

  const tombstones: Tombstone[] = [];
  for (const t0 of (Array.isArray(v.tombstones) ? v.tombstones : []) as unknown[]) {
    const t = rec(t0);
    if (typeof t.name !== 'string') continue;
    tombstones.push({
      name: t.name,
      born: Math.max(1, Math.floor(num(t.born, 1))),
      fell: Math.max(1, Math.floor(num(t.fell, year))),
      peak: Math.max(1, Math.floor(num(t.peak, 1))),
    });
  }

  const aliveCount = kingdoms.filter((k) => k.alive).length;
  const wasFinished = v.finished === true;
  const era = typeof v.era === 'string' && v.era ? v.era : '建武';
  const nc = rec(v.nameCursor);
  const sv = rec(v.stats);

  const state: CampaignState = {
    format: 'dw-campaign',
    rev: 3,
    seed: Math.floor(num(v.seed, 1)) | 0,
    era,
    year,
    eraYear: Math.max(1, Math.floor(num(v.eraYear, year))),
    season,
    turnCount: Math.max(0, Math.floor(num(v.turnCount, 0))),
    phase: v.phase === 'unified' ? 'unified' : aliveCount === 1 ? 'unified' : 'warring',
    unifiedSinceYear: v.phase === 'unified' || (v.phase !== 'unified' && aliveCount === 1)
      ? Math.floor(num(v.unifiedSinceYear, year))
      : null,
    kingdoms,
    provinces,
    generals,
    chronicle,
    tombstones: tombstones.slice(-50),
    playerFid: typeof v.playerFid === 'string' ? v.playerFid : null,
    finished: false, // 万世引擎：没有终点
    winnerId: null,
    endText: null,
    nextEntryId: Math.max(chronicle.length + 1, Math.floor(num(v.nextEntryId, chronicle.length + 1))),
    nextGeneralId: Math.max(generals.length + 1, Math.floor(num(v.nextGeneralId, generals.length + 1))),
    nextDynastyId: Math.max(1, Math.floor(num(v.nextDynastyId, 1))),
    nameCursor: {
      s: Math.max(0, Math.floor(num(nc.s, 0))),
      g: Math.max(0, Math.floor(num(nc.g, 0))),
      era: Array.isArray(nc.era) ? (nc.era as unknown[]).filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : [],
      pool: Math.max(0, Math.floor(num(nc.pool, 0))),
      ruler: Math.max(0, Math.floor(num(nc.ruler, 0))),
    },
    stats: {
      wars: Math.max(0, Math.floor(num(sv.wars, 0))),
      battles: Math.max(0, Math.floor(num(sv.battles, 0))),
      provincesFlipped: Math.max(0, Math.floor(num(sv.provincesFlipped, 0))),
      unifications: Math.max(0, Math.floor(num(sv.unifications, 0))),
      uprisings: Math.max(0, Math.floor(num(sv.uprisings, 0))),
      splits: Math.max(0, Math.floor(num(sv.splits, 0))),
      eras: Math.max(0, Math.floor(num(sv.eras, 0))),
    },
  };

  if (wasFinished) {
    // 旧档终局 → 续笔复活：史官再启一卷
    state.chronicle.push({
      id: state.nextEntryId++,
      year: state.year,
      season: state.season,
      tone: 'rise',
      text: '旧史既终，续以新篇：天下大势，分久必合，合久必分。',
      eraName: state.era,
      eraYear: state.eraYear,
    });
  }
  return state;
}
