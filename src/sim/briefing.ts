import type { Battle } from '@/sim/battle';
import type { SimBuilding } from '@/sim/building';
import { UNIT_TYPES } from '@/data/units';
import { factionPower } from '@/sim/queries';
import type { SimEvent } from '@/sim/events';

/**
 * 战争简报 —— 周期性战场态势提炼（30 模拟秒一刊）。
 * 纯 sim 层模块：从 Battle/Ledger/Occupation 采样，差分出趋势与要闻，
 * 生成结构化 Briefing 供 UI 呈现（标题党适度，兵法有云：知己知彼）。
 */

export interface FactionBrief {
  fid: string; name: string; color: string; ruler: string;
  power: number; powerDelta: number;
  units: number; unitDelta: number;
  territory: number; territoryDelta: number; // 0..1
  kills: number; losses: number; dmg: number; heal: number;
  techTier: number; biomass: number; buildings: number;
  trend: 'up' | 'down' | 'flat';
}

export interface BriefingEvent {
  t: number; // 模拟秒
  text: string;
  tag: 'hero' | 'battle' | 'capture' | 'order' | 'tide';
}

export interface Briefing {
  id: number;
  timeSec: number;
  headline: string;
  digest: string;
  factions: FactionBrief[];
  wildSummary: string;
  events: BriefingEvent[];
  mvp: { unitName: string; typeName: string; kills: number; level: number; faction: string; color: string } | null;
  powerHistory: Record<string, number[]>;
  balance: { leader: string; runnerUp: string; gapPct: number; trend: 'expanding' | 'stable' | 'closing' };
}

const ELITE_CATS = new Set(['elite']);

export class BriefingTracker {
  readonly intervalTicks: number;
  private lastSampleTick = 0;
  private id = 0;
  private prev: Map<string, { power: number; units: number; territory: number }> = new Map();
  private prevBuildings: Map<SimBuilding, string> = new Map();
  private pendingEvents: BriefingEvent[] = [];
  private killCountSince = 0;
  private powerHistory: Record<string, number[]> = {};
  private lastLeader: string | null = null;
  private lastGapPct = 0;
  lastBriefing: Briefing | null = null;

  constructor(intervalTicks = 1800) {
    this.intervalTicks = intervalTicks;
  }

  reset() {
    this.lastSampleTick = 0;
    this.prev.clear();
    this.prevBuildings.clear();
    this.pendingEvents.length = 0;
    this.killCountSince = 0;
    this.powerHistory = {};
    this.lastLeader = null;
    this.lastGapPct = 0;
    this.lastBriefing = null;
  }

  /** 从 App.onSimEvent 转发的要闻采集 */
  note(b: Battle, e: SimEvent) {
    if (e.t === 'kill') {
      this.killCountSince++;
      const victim = e.victimType ? UNIT_TYPES[e.victimType] : null;
      if (victim && (ELITE_CATS.has(victim.category) || (e.victimType && ['commander', 'archon', 'warBringer', 'paladin'].includes(e.victimType)))) {
        const fname = b.factionName(e.factionId);
        this.push(b, `「${fname}」的精锐 ${victim.name} 战死沙场`, 'hero');
      }
    } else if (e.t === 'order') {
      if (e.order === 'totalwar') {
        this.push(b, `「${b.factionName(e.factionId)}」下达总攻令，全军压上`, 'order');
      }
    } else if (e.t === 'log') {
      if (e.msg.includes('神谕者召唤')) this.push(b, e.msg, 'tide');
    }
  }

  private push(b: Battle, text: string, tag: BriefingEvent['tag']) {
    if (this.pendingEvents.length < 48) {
      this.pendingEvents.push({ t: b.time, text, tag });
    }
  }

  /** 每帧调用；到采样间隔时产出 Briefing（否则 null） */
  sample(b: Battle): Briefing | null {
    if (b.tickIndex - this.lastSampleTick < this.intervalTicks) return null;
    this.lastSampleTick = b.tickIndex;
    return this.compose(b);
  }

  private compose(b: Battle): Briefing {
    this.id++;
    const regulars: FactionBrief[] = [];
    const wilds: FactionBrief[] = [];
    let buildingsBy = new Map<string, number>();
    const curBuildings = new Map<SimBuilding, string>();
    buildingsBy = new Map();
    for (const bl of b.buildings) {
      curBuildings.set(bl, bl.factionId);
      buildingsBy.set(bl.factionId, (buildingsBy.get(bl.factionId) ?? 0) + 1);
    }
    for (const f of b.factions) {
      const power = factionPower(b, f.id);
      const share = b.occupation.share(f.id);
      const units = b.unitsOf(f.id).length;
      const prev = this.prev.get(f.id);
      const fb: FactionBrief = {
        fid: f.id, name: f.name, color: f.color, ruler: f.ruler,
        power,
        powerDelta: prev ? power - prev.power : 0,
        units,
        unitDelta: prev ? units - prev.units : 0,
        territory: share.frac,
        territoryDelta: prev ? share.frac - prev.territory : 0,
        kills: b.ledger.stats.killsBy[f.id] ?? 0,
        losses: b.ledger.stats.deathsBy[f.id] ?? 0,
        dmg: b.ledger.stats.dmgBy[f.id] ?? 0,
        heal: b.ledger.stats.healsBy[f.id] ?? 0,
        techTier: Math.max(0, ...Object.values(f.tech.tiers).map((v) => v ?? 0)),
        biomass: f.biomass,
        buildings: buildingsBy.get(f.id) ?? 0,
        trend: !prev ? 'flat' : prev.power === power ? 'flat' : power > prev.power ? 'up' : 'down',
      };
      (f.wild ? wilds : regulars).push(fb);
      this.prev.set(f.id, { power, units, territory: share.frac });
      const hist = this.powerHistory[f.id] ?? (this.powerHistory[f.id] = []);
      hist.push(power);
      if (hist.length > 48) hist.shift();
    }
    regulars.sort((x, y) => y.power - x.power);

    // 建筑易主/损毁检测
    const bnames = new Map<string, number>();
    for (const [bid, fid] of curBuildings) {
      const old = this.prevBuildings.get(bid);
      if (old && old !== fid) {
        const key = `${old}>${fid}`;
        bnames.set(key, (bnames.get(key) ?? 0) + 1);
      }
    }
    for (const [key, n] of bnames) {
      const [from, to] = key.split('>');
      this.push(b, `要塞易主：「${b.factionName(to)}」夺取「${b.factionName(from)}」${n > 1 ? `等 ${n} 处` : '一处'}据点`, 'capture');
    }
    this.prevBuildings = curBuildings;

    // MVP（击杀最高在场单位）
    let mvp: Briefing['mvp'] = null;
    let bestKills = 2;
    for (const u of b.units) {
      if (u.kills > bestKills) {
        bestKills = u.kills;
        mvp = {
          unitName: UNIT_TYPES[u.type]?.name ?? u.type,
          typeName: u.type,
          kills: u.kills,
          level: u.level,
          faction: b.factionName(u.factionId),
          color: b.factionColor(u.factionId),
        };
      }
    }

    // 均势分析
    const leader = regulars[0] ?? null;
    const runnerUp = regulars[1] ?? null;
    const gapPct = leader && runnerUp && leader.power + runnerUp.power > 0
      ? ((leader.power - runnerUp.power) / (leader.power + runnerUp.power)) * 100 : 0;
    const dGap = gapPct - this.lastGapPct;
    const trend: 'expanding' | 'stable' | 'closing' = Math.abs(dGap) < 1.5 ? 'stable' : dGap > 0 ? 'expanding' : 'closing';
    const leaderChanged = !!leader && this.lastLeader !== null && this.lastLeader !== leader.fid;

    // 标题
    let headline: string;
    if (leaderChanged && leader && this.lastLeader) {
      headline = `「${leader.name}」跃居主导，「${b.factionName(this.lastLeader)}」让出榜首`;
    } else if (this.killCountSince >= 14 && leader) {
      headline = `烽火连天：${this.killCountSince} 单位折损，「${leader.name}」攻势最盛`;
    } else if (bnames.size > 0 && leader) {
      headline = `攻城略地：「${leader.name}」主导战场要点`;
    } else if (trend === 'expanding' && leader) {
      headline = `「${leader.name}」优势扩大至 ${gapPct.toFixed(0)}%`;
    } else if (trend === 'closing' && leader && runnerUp) {
      headline = `战局扭转：「${runnerUp.name}」急起直追`;
    } else if (leader) {
      headline = `犬牙交错：「${leader.name}」微弱领先，战况胶着`;
    } else {
      headline = '寰宇肃静，各方厉兵秣马';
    }
    this.lastLeader = leader?.fid ?? null;
    this.lastGapPct = gapPct;

    const digestParts: string[] = [];
    if (leader) digestParts.push(`${leader.name} 领军 ${leader.units} 员`);
    if (this.killCountSince > 0) digestParts.push(`本刻度折损 ${this.killCountSince} 员`);
    if (leader && leader.territory > 0.02) digestParts.push(`控制 ${(leader.territory * 100).toFixed(0)}% 疆域`);
    const wildSummary = wilds.length
      ? wilds.map((w) => `${w.name} ${w.units}`).join(' · ')
      : '';

    const events = this.pendingEvents.slice(-9);
    this.pendingEvents.length = 0;
    this.killCountSince = 0;

    const briefing: Briefing = {
      id: this.id,
      timeSec: b.time,
      headline,
      digest: digestParts.join('，') + (digestParts.length ? '。' : ''),
      factions: regulars,
      wildSummary,
      events,
      mvp,
      powerHistory: this.powerHistory,
      balance: { leader: leader?.name ?? '', runnerUp: runnerUp?.name ?? '', gapPct, trend },
    };
    this.lastBriefing = briefing;
    return briefing;
  }
}
