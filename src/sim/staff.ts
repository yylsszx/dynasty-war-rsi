import { WORLD_W, WORLD_H } from '@/config/constants';
import { ORDERS, type OrderId } from '@/data/strategies';
import { UNIT_TYPES } from '@/data/units';
import { TECH_CATEGORIES, TECH_MAX_TIER } from '@/data/techtree';
import type { Battle } from '@/sim/battle';
import type { MacroDecision } from '@/sim/battle';
import type { FactionState } from '@/sim/faction';
import type { SimUnit } from '@/sim/unit';
import { MICRO_ACTIONS } from '@/sim/microactions';

/**
 * 军团幕僚 —— 确定性规则大脑（无随机、纯函数，可测试、同种子可复现）。
 *
 * v2.0 定位：RSI 神经网络是"天赋"，幕僚是"兵法"。
 * - 幕僚不再让网络在 12 个动作里裸奔，而是按兵种角色/战场态势给出
 *   "合法且 sensible"的候选动作集，网络只在其中精调（见 rl/hybrid.ts）；
 * - 军团层（staffArmyDecision）评估兵力对比/战线/耐力/经济，给出
 *   作战方略（doctrine）、战令、集结扇区、繁衍对策、研发路线。
 * 这样：网络未训练 → 幕僚兜底（至少不输预设规则）；
 *       网络成熟 → 在兵法框架内自由发挥（超越规则）。
 */

export type Doctrine = 'attack' | 'hold' | 'defend';

export interface StaffAssessment {
  /** 我方战力 / 敌方最强战力（>1 优势） */
  ratio: number;
  avgHp: number;
  avgStamina: number;
  myCount: number;
  enemyCount: number;
  /** 骑兵占比 / 远程占比 / 刺客潜行占比 / 医疗占比 */
  cavFrac: number;
  rangedFrac: number;
  assassinFrac: number;
  healerFrac: number;
  /** 敌军构成（繁衍对策用）：骑/远程/近战占敌比 */
  enemyCavFrac: number;
  enemyRangedFrac: number;
  enemyInfFrac: number;
  /** 敌军重心（无敌人=null） */
  enemyCentroid: { x: number; y: number } | null;
  doctrine: Doctrine;
}

/** 单位战力评估（幂等、确定性） */
export function unitPower(u: SimUnit): number {
  return u.hp * 0.6 + u.damage * 3 + u.shield + u.level * 8;
}

function fracOf(b: Battle, fid: string, pred: (u: SimUnit) => boolean): number {
  const my = b.unitsOf(fid);
  if (my.length === 0) return 0;
  let n = 0;
  for (const u of my) if (pred(u)) n++;
  return n / my.length;
}

/** 军团态势评估（每次宏观拍调用一次） */
export function assess(b: Battle, f: FactionState): StaffAssessment {
  const my = b.unitsOf(f.id);
  let myPower = 0;
  for (const u of my) myPower += unitPower(u);
  // 敌方：最强单一敌对势力（多势力下的合理保守估计）
  let enemyPower = 0, enemyCount = 0;
  let enemyCav = 0, enemyRanged = 0, enemyInf = 0;
  let esx = 0, esy = 0;
  for (const ef of b.factions) {
    if (ef.id === f.id || ef.wild) continue;
    const eu = b.unitsOf(ef.id);
    let p = 0;
    for (const u of eu) p += unitPower(u);
    if (p > enemyPower) {
      enemyPower = p;
      enemyCount = eu.length;
      enemyCav = 0; enemyRanged = 0; enemyInf = 0; esx = 0; esy = 0;
      for (const u of eu) {
        const cat = u.def.category;
        if (cat === 'cavalry') enemyCav++;
        else if (u.def.range >= 100) enemyRanged++;
        else if (cat === 'infantry' || cat === 'elite') enemyInf++;
        esx += u.x; esy += u.y;
      }
    }
  }
  let hp = 0, sta = 0;
  for (const u of my) { hp += u.hp / u.maxHp; sta += u.stamina / u.maxStamina; }
  const ratio = enemyPower > 0 ? myPower / enemyPower : my.length > 0 ? 3 : 1;
  const doctrine: Doctrine = ratio >= 1.12 ? 'attack' : ratio <= 0.82 ? 'defend' : 'hold';
  return {
    ratio,
    avgHp: my.length ? hp / my.length : 1,
    avgStamina: my.length ? sta / my.length : 1,
    myCount: my.length,
    enemyCount,
    cavFrac: fracOf(b, f.id, (u) => u.def.category === 'cavalry'),
    rangedFrac: fracOf(b, f.id, (u) => u.def.range >= 100),
    assassinFrac: fracOf(b, f.id, (u) => !!u.def.stealth || u.type === 'assassin' || u.type === 'sniper'),
    healerFrac: fracOf(b, f.id, (u) => (u.def.healAlly ?? 0) > 0),
    enemyCavFrac: enemyCount ? enemyCav / enemyCount : 0,
    enemyRangedFrac: enemyCount ? enemyRanged / enemyCount : 0,
    enemyInfFrac: enemyCount ? enemyInf / enemyCount : 0,
    enemyCentroid: enemyCount ? { x: esx / enemyCount, y: esy / enemyCount } : null,
    doctrine,
  };
}

// ————————————————— 单兵候选动作（按角色+态势，优先级降序）—————————————————

const isRanged = (u: SimUnit) => u.def.range >= 100;
const isCavalry = (u: SimUnit) => u.def.category === 'cavalry' || !!u.def.chargeBonus || !!u.def.flankBonus;
const isAssassin = (u: SimUnit) => !!u.def.stealth || u.type === 'assassin' || u.type === 'sniper' || u.type === 'shadowMage' || u.type === 'specter';
const isHealer = (u: SimUnit) => (u.def.healAlly ?? 0) > 0;

/**
 * 单兵合法候选集（排序即幕僚偏好）。
 * 全部候选都在该兵种"做得出且不犯傻"的范围内，网络只做精调。
 */
export function staffMicroCandidates(b: Battle, u: SimUnit): number[] {
  const f = b.factionState(u.factionId);
  const doctrine: Doctrine = (f as FactionState & { doctrine?: Doctrine }).doctrine ?? 'attack';
  const hpFrac = u.hp / u.maxHp;
  const out: number[] = [];

  // 统帅本阵：稳居后方，不亲险
  if (u.type === 'commander') return [3, 7, 4];

  // 自爆单位：贴脸引爆（突进/游击两条路）
  if (u.def.selfDestruct) {
    if (hpFrac < 0.3) out.push(11, 0);
    else out.push(0, 11, 8);
    return out;
  }

  // 医疗系：救人优先，险境自保
  if (isHealer(u)) {
    out.push(6);
    if (hpFrac < 0.4) out.push(4);
    if (doctrine === 'attack') out.push(8);
    out.push(3);
    return out;
  }

  // 视野内无敌 → 按方略行军（推进/集结），不空耗
  const enemyNear = b.spatial ? hasEnemyInRange(b, u, u.vision * 1.1) : false;
  if (!enemyNear) {
    if (doctrine === 'defend') out.push(7, 3, 8);
    else out.push(8, 7);
    if (isCavalry(u)) out.push(5);
    return out;
  }

  // 残血：近战撤、远程风筝（保留战斗力，不送死）
  if (hpFrac < 0.26) {
    if (isRanged(u) && MICRO_ACTIONS[9]!.mask(u)) out.push(9, 4, 3);
    else out.push(4, 3);
    return out;
  }

  // 刺客/潜行：游击骚扰为先，侧翼包抄
  if (isAssassin(u)) {
    out.push(11, 5, 0);
    if (hpFrac < 0.5) out.push(4);
    return out;
  }

  // 骑兵：侧翼绕袭 → 冲阵 → 推进
  if (isCavalry(u)) {
    out.push(5, 0, 8);
    if (hpFrac < 0.45) out.push(4);
    if (u.def.range >= 100) out.push(9);
    return out;
  }

  // 远程：保持射程带输出，方略守势时依托阵线
  if (isRanged(u)) {
    out.push(9, 3);
    if (doctrine === 'attack') out.push(8, 0);
    else out.push(0, 8);
    return out;
  }

  // 近战步兵：方略进攻 → 突进/推进；守势 → 阵守/推进；血量不佳靠后
  if (doctrine === 'attack') out.push(0, 8, 2, 3);
  else if (doctrine === 'defend') out.push(3, 8, 0, 2);
  else out.push(8, 0, 3, 2);
  if (hpFrac < 0.45) out.push(4, 3);
  return out;
}

function hasEnemyInRange(b: Battle, u: SimUnit, radius: number): boolean {
  const list = b.borrowScratchUnits();
  b.spatial.collectUnits(u.x, u.y, radius, list);
  try {
    for (const e of list) {
      if (e.factionId === u.factionId || e.hp <= 0) continue;
      if (e.def.stealth && e.stealthTimer > 0) continue;
      return true;
    }
    return false;
  } finally {
    list.length = 0;
  }
}

// ————————————————— 军团决策 ——————————————————

export interface StaffArmyPlan {
  /** ORDERS 索引（宏观 stance 头的语义） */
  order: number;
  /** 集结扇区 0..8 */
  rally: number;
  /** 繁衍菜单索引 */
  repro: number;
  /** 研发：0=暂停，1..6=六系 */
  tech: number;
  doctrine: Doctrine;
  /** 幂等说明（UI/叙事用） */
  note: string;
}

const ORDER_INDEX: Record<string, number> = Object.fromEntries(ORDERS.map((o, i) => [o.id, i]));

function sectorOf(x: number, y: number): number {
  const c = Math.max(0, Math.min(2, Math.floor((x / WORLD_W) * 3)));
  const r = Math.max(0, Math.min(2, Math.floor((y / WORLD_H) * 3)));
  return r * 3 + c;
}

/** 繁衍对策：敌骑多→枪兵；敌远程多→骑兵；敌近战多→远程；否则选菜单最强 */
function counterPick(b: Battle, menu: string[], a: StaffAssessment): number {
  if (menu.length === 0) return 0;
  const prefer: string[] = [];
  if (a.enemyCavFrac > 0.3) prefer.push('pikeman', 'spearman', 'legionary');
  if (a.enemyRangedFrac > 0.35) prefer.push('lightCavalry', 'stormCavalry', 'knight', 'heavyCavalry');
  if (a.enemyInfFrac > 0.5) prefer.push('archer', 'crossbowman', 'longbowman', 'sniper', 'mage');
  for (const t of prefer) {
    const i = menu.indexOf(t);
    if (i >= 0) return i;
  }
  // 兜底：菜单里战力评分最高的可用兵种
  let best = 0, bestScore = -1;
  for (let i = 0; i < menu.length; i++) {
    const d = UNIT_TYPES[menu[i]!];
    if (!d) continue;
    const s = d.damage * 2 + d.hp / 8;
    if (s > bestScore) { bestScore = s; best = i; }
  }
  return best;
}

/** 军团幕僚决策（宏观拍：战令/集结/繁衍/研发/方略） */
export function staffArmyDecision(b: Battle, f: FactionState, menu: string[]): StaffArmyPlan {
  const a = assess(b, f);
  const cmd = b.commanderOf(f.id);
  const can = (id: OrderId) => (cmd ? cmd.canUse(id) : false);
  const base = b.getFactionBase(f.id);

  // —— 战令（态势驱动，冷却感知）——
  let order = ORDER_INDEX['normal']!;
  let note = '相机而动';
  if (a.avgStamina < 0.32 && can('supply')) {
    order = ORDER_INDEX['supply']!; note = '全军疲惫，亟待粮草';
  } else if (a.ratio > 1.55 && a.myCount >= 14 && can('totalwar')) {
    order = ORDER_INDEX['totalwar']!; note = '优势在我，全军总攻';
  } else if (a.doctrine === 'attack' && a.ratio > 1.15 && can('assault')) {
    order = ORDER_INDEX['assault']!; note = '兵锋正锐，锋矢突击';
  } else if (a.doctrine === 'defend' && (can('defend') || can('fortify'))) {
    if (a.avgHp < 0.55 && can('fortify')) { order = ORDER_INDEX['fortify']!; note = '深沟高垒，稳住战线'; }
    else { order = ORDER_INDEX['defend']!; note = '敌势汹汹，铁壁固守'; }
  } else if (a.cavFrac > 0.3 && can('skirmish')) {
    order = ORDER_INDEX['skirmish']!; note = '铁骑为主，游击袭扰';
  } else if (a.assassinFrac > 0.22 && can('ambush')) {
    order = ORDER_INDEX['ambush']!; note = '刺客在列，伏击诱敌';
  }

  // —— 集结扇区（方略驱动）——
  let rally: number;
  if (a.doctrine === 'attack' && a.enemyCentroid) {
    rally = sectorOf(a.enemyCentroid.x, a.enemyCentroid.y);
  } else if (a.doctrine === 'defend') {
    rally = sectorOf(base.x, base.y);
  } else {
    // 相持：卡在主基地与敌重心之间（前线推进）
    if (a.enemyCentroid) {
      rally = sectorOf((base.x + a.enemyCentroid.x) / 2, (base.y + a.enemyCentroid.y) / 2);
    } else {
      rally = sectorOf(base.x, base.y);
    }
  }

  // —— 繁衍对策 ——
  const repro = counterPick(b, menu, a);

  // —— 研发：补最短板（均衡发展；守势优先步战/精英防御系）——
  let tech = 0;
  let worst = 99, worstCat = -1;
  for (let i = 0; i < TECH_CATEGORIES.length; i++) {
    const cat = TECH_CATEGORIES[i]!;
    const tier = f.tech.tiers[cat] ?? 0;
    if (tier >= TECH_MAX_TIER) continue;
    let v = tier;
    if (a.doctrine === 'defend' && (cat === 'infantry' || cat === 'elite')) v -= 0.5; // 守势侧重防御系
    if (v < worst) { worst = v; worstCat = i; }
  }
  if (worstCat >= 0) tech = worstCat + 1;

  return { order, rally, repro, tech, doctrine: a.doctrine, note };
}

/** 幕僚决策 → 宏观动作结构（battle.macroTick 消费） */
export function staffMacroDecision(b: Battle, f: FactionState, menu: string[]): MacroDecision & { doctrine: Doctrine; note: string } {
  const plan = staffArmyDecision(b, f, menu);
  return { stance: plan.order, rally: plan.rally, repro: plan.repro, tech: plan.tech, doctrine: plan.doctrine, note: plan.note };
}

export const STAFF_SECTOR_W = WORLD_W / 3;
export const STAFF_SECTOR_H = WORLD_H / 3;
