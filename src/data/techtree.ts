import type { UnitCategory } from '@/data/units';

/**
 * 兵种科技树 —— 六系军备 × 四阶。
 * 经济：以生物质投资研发（繁衍/维持共享同一资源池，形成"爆兵 vs 攀科技"权衡）。
 * 解锁：单位可用 ⟺ 该系科技阶 ≥ 单位所需阶（techReq 阈值映射）。
 * 增益：每阶附带全系被动（新造单位生效，确定性）。
 * 决策：AI 托管阵营的研发方向由 RSI 宏观网络的第 4 动作头（7 选 1）自主决断；
 *       玩家托管阵营可在指挥台手动指定。
 */

export const TECH_CATEGORIES = ['infantry', 'cavalry', 'archery', 'magic', 'special', 'elite'] as const;
export type TechCategory = (typeof TECH_CATEGORIES)[number];

export const TECH_CAT_NAMES: Record<TechCategory, string> = {
  infantry: '步战',
  cavalry: '骑术',
  archery: '射艺',
  magic: '秘术',
  special: '谍工',
  elite: '精英',
};

export const TECH_MAX_TIER = 4;

/** 各阶研发费用（生物质） */
export const TECH_TIER_COST = [70, 130, 200, 290] as const;

/** 阶 → 可用单位 techReq 上限（阶 0 = 仅基础兵） */
export const TECH_REQ_THRESHOLD = [0, 1, 3, 5, 7] as const;

/** 单位在某阶是否可用 */
export function techTierUnlocks(tier: number, unitTechReq: number): boolean {
  const th = TECH_REQ_THRESHOLD[Math.max(0, Math.min(TECH_MAX_TIER, tier))]!;
  return unitTechReq <= th;
}

/** 单位所需的最低科技阶（供 UI 展示） */
export function techTierRequired(unitTechReq: number): number {
  for (let t = 0; t <= TECH_MAX_TIER; t++) {
    if (techTierUnlocks(t, unitTechReq)) return t;
  }
  return TECH_MAX_TIER;
}

export interface TechBuff { hpMul: number; spdMul: number; rngMul: number; dmgMul: number }

const PER_TIER: Record<TechCategory, TechBuff> = {
  infantry: { hpMul: 1.04, spdMul: 1, rngMul: 1, dmgMul: 1 },
  cavalry: { hpMul: 1, spdMul: 1.04, rngMul: 1, dmgMul: 1 },
  archery: { hpMul: 1, spdMul: 1, rngMul: 1.04, dmgMul: 1 },
  magic: { hpMul: 1, spdMul: 1, rngMul: 1, dmgMul: 1.05 },
  special: { hpMul: 1, spdMul: 1, rngMul: 1, dmgMul: 1.05 },
  elite: { hpMul: 1, spdMul: 1, rngMul: 1, dmgMul: 1.06 },
};

/** 某系某阶的被动增益（累积） */
export function techBuffOf(category: UnitCategory, tier: number): TechBuff {
  const cat = category as TechCategory;
  const per = PER_TIER[cat];
  if (!per) return { hpMul: 1, spdMul: 1, rngMul: 1, dmgMul: 1 };
  const t = Math.max(0, Math.min(TECH_MAX_TIER, tier));
  return {
    hpMul: Math.pow(per.hpMul, t),
    spdMul: Math.pow(per.spdMul, t),
    rngMul: Math.pow(per.rngMul, t),
    dmgMul: Math.pow(per.dmgMul, t),
  };
}

export function isTechCategory(category: UnitCategory | string): boolean {
  return (TECH_CATEGORIES as readonly string[]).includes(category);
}
