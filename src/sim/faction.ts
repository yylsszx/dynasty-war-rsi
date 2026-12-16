import type { FactionSeed } from '@/data/factions';
import { TECH_CATEGORIES } from '@/data/techtree';
import type { Doctrine } from '@/sim/staff';

/** 阵营运行时状态 */
export class FactionState {
  id: string;
  name: string;
  color: string;
  colorLight: string;
  ruler: string;
  wild: boolean;
  player: boolean;
  biomass = 0;
  /** AI 托管（默认开；关闭=玩家手动统辖） */
  managed = true;
  /** 军团作战方略（幕僚每宏观拍评估：attack 进攻 / hold 相持 / defend 固守） */
  doctrine: Doctrine = 'attack';
  /** 集结点（宏策略输出，单位 obs 可见） */
  rally: { x: number; y: number } | null = null;
  /** 最近一次下达的战令（供宏观 obs） */
  lastOrder: string | null = null;
  /** 上一次繁衍菜单（供 obs/宏策略） */
  lastMenu: string[] | null = null;
  /** 兵种科技：六系各阶（0..4）+ 研发方向（null=暂停，由宏观网络/玩家指定）。
   * holdTicks>0 = 玩家手动接管研发方向（AI 宏决策不覆盖），逐 tick 递减。 */
  tech: { tiers: Record<string, number>; focus: string | null; holdTicks: number } = {
    tiers: Object.fromEntries(TECH_CATEGORIES.map((c) => [c, 0])),
    focus: null,
    holdTicks: 0,
  };

  constructor(seed: FactionSeed) {
    this.id = seed.id;
    this.name = seed.name;
    this.color = seed.color;
    this.colorLight = seed.colorLight;
    this.ruler = seed.ruler;
    this.wild = !!seed.wild;
    this.player = !!seed.player;
  }
}
