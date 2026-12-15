/** 阵营数据 —— 移植原版：赤霄/苍澜 + 四野系 + 玩家，及自定义阵营资源 */
export const NATURE_COLOR = '#5cb85c';
export const ABYSS_COLOR = '#4a90d9';
export const MAGMA_COLOR = '#e85d3a';
export const VOID_COLOR = '#8b4dc4';
export const PLAYER_COLOR = '#ffd700';

export interface FactionSeed {
  id: string; name: string; color: string; colorLight: string; ruler: string;
  wild?: boolean; player?: boolean;
}

export const INITIAL_FACTIONS: FactionSeed[] = [
  { id: 'red', name: '赤霄军', color: '#c0392b', colorLight: '#e8887d', ruler: '赤帝' },
  { id: 'blue', name: '苍澜军', color: '#2e7d9c', colorLight: '#7ec8e0', ruler: '澜王' },
  { id: 'nature', name: '灵脉', color: NATURE_COLOR, colorLight: '#88dd88', ruler: '自然之灵', wild: true },
  { id: 'abyss', name: '深海', color: ABYSS_COLOR, colorLight: '#88ccff', ruler: '潮汐之主', wild: true },
  { id: 'magma', name: '熔火', color: MAGMA_COLOR, colorLight: '#ffaa66', ruler: '地心炎魔', wild: true },
  { id: 'void', name: '虚空', color: VOID_COLOR, colorLight: '#cc99ff', ruler: '虚空领主', wild: true },
  { id: 'player', name: '开发者', color: PLAYER_COLOR, colorLight: '#ffe066', ruler: '玩家', player: true },
];

export const WILD_IDS = ['nature', 'abyss', 'magma', 'void'] as const;
export const PLAYER_ID = 'player';

export const EXTRA_COLORS = ['#9b59b6', '#e67e22', '#1abc9c', '#f1c40f', '#e91e63', '#00bcd4', '#8bc34a', '#ff5722', '#795548', '#607d8b'];
export const RULER_NAMES = ['武帝', '文王', '宣帝', '明皇', '烈侯', '威公', '景王', '昭襄', '孝成', '惠文'];

/**
 * 阵营调色板（封闭集合）—— 所有可能的阵营色都在此列，
 * 渲染层据此预烘焙彩色精灵帧（Canvas 2D 渲染器不支持 tint，烘焙保证双渲染器一致）。
 */
export const FACTION_PALETTE: string[] = [
  '#c0392b', '#2e7d9c',              // 赤霄 / 苍澜
  NATURE_COLOR, ABYSS_COLOR, MAGMA_COLOR, VOID_COLOR, PLAYER_COLOR,
  ...EXTRA_COLORS,
];

export function paletteIndex(hex: string): number {
  const i = FACTION_PALETTE.indexOf(hex.toLowerCase());
  return i >= 0 ? i : 0;
}
