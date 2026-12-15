import type { BrainMetrics } from '@/rl/brain';

/**
 * RSI 段位体系 —— 把训练体系的「等级成长」游戏化呈现。
 * 综合指标：冠军版本（晋级次数）· 微观决策步数（历练）· PPO 更新数（修行）。
 * 七段位 × 各含星级，量化策略智能的成长曲线。
 */

export interface RankTier {
  id: number;
  name: string;
  glyph: string;
  color: string;
  /** 综合分数门槛（见 scoreOf） */
  minScore: number;
}

export const RANK_TIERS: RankTier[] = [
  { id: 0, name: '初萌', glyph: '萌', color: '#8d99a6', minScore: 0 },
  { id: 1, name: '锐士', glyph: '锐', color: '#7ec8e0', minScore: 8 },
  { id: 2, name: '百夫长', glyph: '百', color: '#8bc34a', minScore: 18 },
  { id: 3, name: '校尉', glyph: '尉', color: '#c8a96e', minScore: 32 },
  { id: 4, name: '裨将', glyph: '裨', color: '#e67e22', minScore: 50 },
  { id: 5, name: '上将', glyph: '将', color: '#d4576b', minScore: 72 },
  { id: 6, name: '战神', glyph: '神', color: '#c9a0ff', minScore: 100 },
];

/** 每段位 3 星（战神为无尽星） */
export const STARS_PER_TIER = 3;

/** 综合分数：冠军版本为主干，步数/更新为修行分（上限封顶防单一指标刷分） */
export function scoreOf(m: BrainMetrics): number {
  const versionScore = Math.min(60, m.championVersion * 3);
  const stepScore = Math.min(25, Math.log10(Math.max(1, m.microSteps)) * 5);
  const updateScore = Math.min(15, m.microUpdates / 20);
  return versionScore + stepScore + updateScore;
}

export interface RankInfo {
  tier: RankTier;
  star: number;          // 1..3（战神可继续累积）
  progress: number;       // 0..1 至下一星
  next: RankTier | null;  // 下一大段位（战神为 null）
  score: number;
  /** 徽章 HTML（供各处复用） */
  badgeHTML(): string;
}

export function rankOf(m: BrainMetrics): RankInfo {
  const score = scoreOf(m);
  let tier = RANK_TIERS[0]!;
  for (const t of RANK_TIERS) if (score >= t.minScore) tier = t;
  const idx = tier.id;
  const next = RANK_TIERS[idx + 1] ?? null;
  // 星级：段位内三等分
  let star = 1, progress = 0;
  if (next) {
    const span = next.minScore - tier.minScore;
    const rel = Math.max(0, score - tier.minScore);
    star = Math.min(STARS_PER_TIER, 1 + Math.floor((rel / span) * STARS_PER_TIER));
    const seg = span / STARS_PER_TIER;
    progress = Math.max(0, Math.min(1, (rel - (star - 1) * seg) / seg));
  } else {
    // 战神：星级随分数继续累积（每 10 分一星，封顶 9 星呈现）
    star = Math.min(9, 3 + Math.floor((score - tier.minScore) / 10));
    progress = Math.max(0, Math.min(1, ((score - tier.minScore) % 10) / 10));
  }
  const t = tier, s = star;
  return {
    tier, star, progress, next, score,
    badgeHTML: () => {
      const stars = '★'.repeat(Math.min(3, s)) + (s > 3 ? `<sup>+${s - 3}</sup>` : '');
      return `<span class="rsi-badge" style="--rank-color:${t.color}"><i class="rb-glyph">${t.glyph}</i><span class="rb-body"><b>${t.name}</b><em>${stars}</em></span></span>`;
    },
  };
}
