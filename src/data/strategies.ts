/**
 * 统帅令 —— 移植原版 8 道战令（效果数值在 sim/commander.ts 实现）。
 * 原版 id 映射：锋矢突击 assault / 铁壁固守 defend / 火攻奇袭 bombard /
 * 粮草辎重 supply / 伏击诱敌 ambush / 游击袭扰 skirmish / 全军总攻 totalwar / 深沟高垒 fortify
 */
export type OrderId = 'normal' | 'assault' | 'defend' | 'bombard' | 'supply' | 'ambush' | 'skirmish' | 'totalwar' | 'fortify';

export interface OrderDef {
  id: OrderId; key: string; name: string; letter: string; cd: number;
  mainCd?: number; desc: string;
}

export const ORDERS: OrderDef[] = [
  { id: 'normal', key: 'normal', name: '常规作战', letter: 'N', cd: 0, desc: '不发动战令，由网络自行决断。' },
  { id: 'assault', key: 'assault', name: '锋矢突击', letter: 'A', cd: 180, desc: '全军提速 20% 冲阵 3 秒。' },
  { id: 'defend', key: 'defend', name: '铁壁固守', letter: 'D', cd: 180, desc: '全军立盾（+35 护盾）坚守。' },
  { id: 'bombard', key: 'bombard', name: '火攻奇袭', letter: 'B', cd: 180, desc: '三发秘法轰击随机敌群，随后全军压上。' },
  { id: 'supply', key: 'supply', name: '粮草辎重', letter: 'S', cd: 180, desc: '辎重抵达，全军回复 50 耐力。' },
  { id: 'ambush', key: 'ambush', name: '伏击诱敌', letter: 'AM', cd: 200, desc: '刺客/幽灵/暗影/狙击手获提速增伤。' },
  { id: 'skirmish', key: 'skirmish', name: '游击袭扰', letter: 'SK', cd: 190, desc: '骑兵与高速单位提速 50% 游击。' },
  { id: 'totalwar', key: 'totalwar', name: '全军总攻', letter: 'TW', cd: 200, mainCd: 350, desc: '全军增伤 35% 提速 20%（独立冷却）。' },
  { id: 'fortify', key: 'fortify', name: '深沟高垒', letter: 'FT', cd: 220, desc: '全军加固（+60 盾 +80 耐力），建筑维修。' },
];

export const ORDER_MAP: Record<string, OrderDef> = Object.fromEntries(ORDERS.map((o) => [o.id, o]));
