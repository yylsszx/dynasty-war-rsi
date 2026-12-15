import type { SimUnit } from '@/sim/unit';
import { UNIT_TYPES } from '@/data/units';

/**
 * 单兵微动作空间（12 维离散）—— 取代原版写死的状态机。
 * RSI 单兵网络在此空间上输出策略；sim 侧只做“确定性执行”。
 */
export interface MicroActionDef { id: number; key: string; name: string; mask: (u: SimUnit) => boolean }

export const MICRO_ACTIONS: MicroActionDef[] = [
  { id: 0, key: 'engage_nearest', name: '突进·近敌', mask: () => true },
  { id: 1, key: 'engage_weakest', name: '突进·弱敌', mask: () => true },
  { id: 2, key: 'engage_value', name: '突进·高值', mask: () => true },
  { id: 3, key: 'hold', name: '阵守', mask: () => true },
  { id: 4, key: 'retreat', name: '撤退', mask: () => true },
  { id: 5, key: 'flank', name: '侧翼', mask: () => true },
  { id: 6, key: 'support', name: '支援', mask: () => true },
  { id: 7, key: 'rally', name: '集结', mask: () => true },
  { id: 8, key: 'push', name: '推进', mask: () => true },
  { id: 9, key: 'kite', name: '风筝', mask: (u) => u.def.range >= 100 },
  { id: 10, key: 'hold_fire', name: '按兵', mask: () => true },
  { id: 11, key: 'harass', name: '游击', mask: () => true },
];

export const MICRO_ACTION_COUNT = MICRO_ACTIONS.length;

export function actionMask(u: SimUnit, out: Uint8Array) {
  for (const a of MICRO_ACTIONS) out[a.id] = a.mask(u) ? 1 : 0;
}

export function microActionName(id: number): string {
  return MICRO_ACTIONS[id]?.name ?? '未知';
}

/** 进化方向 6（在 rl 侧同定义；此处供 sim 引用命名） */
export const EVO_DIR_NAMES: Record<string, string> = {
  ATK: '攻击', DEF: '防御', SPD: '速度', HP: '体魄', STA: '耐力', SPC: '异能',
};

export function unitTypeName(type: string) { return UNIT_TYPES[type]?.name ?? type; }
