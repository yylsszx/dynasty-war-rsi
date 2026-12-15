import type { FactionSeed } from '@/data/factions';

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
  /** 集结点（宏策略输出，单位 obs 可见） */
  rally: { x: number; y: number } | null = null;
  /** 最近一次下达的战令（供宏观 obs） */
  lastOrder: string | null = null;
  /** 上一次繁衍菜单（供 obs/宏策略） */
  lastMenu: string[] | null = null;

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
