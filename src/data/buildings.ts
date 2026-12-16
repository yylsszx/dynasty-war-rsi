/** 建筑表 —— 移植原版 Building 构造数值，补齐名称/字母/描述 */
/** 宽化类型：供 SimBuilding 构造时跨变体取字段 */
export interface BuildingCfg {
  name: string; letter: string; maxHp: number; size: number; desc: string;
  attackRange?: number; attackDamage?: number; attackCd?: number;
  auraRange?: number; defAura?: number;
  healRange?: number; healAmount?: number; healCd?: number;
  productionBase?: number; perLevel?: number;
  upHp?: number; upAtk?: number;
}

export const BUILDING_TYPES = {
  tower: {
    name: '防御塔', letter: 'T', maxHp: 300, attackRange: 130, attackDamage: 28, attackCd: 35, size: 16,
    buildCd: 100, upHp: 100, upAtk: 10,
    desc: '自动索敌的哨塔，等级越高炮火越猛。',
  },
  barracks: {
    name: '兵营', letter: 'B', maxHp: 400, size: 18, productionBase: 180, perLevel: 20,
    buildCd: 100, upHp: 100,
    desc: '持续练兵：Lv1 剑士 / Lv2 弓箭手 / Lv3+ 骑士。',
  },
  fortress: {
    name: '堡垒', letter: 'F', maxHp: 700, size: 22, auraRange: 75, defAura: 0.85,
    buildCd: 100, upHp: 100,
    desc: '坚壁清野，为周边友军提供护体减免。',
  },
  catapult: {
    name: '投石车', letter: 'C', maxHp: 250, attackRange: 200, attackDamage: 45, attackCd: 70, size: 18, aoe: true,
    buildCd: 100, upHp: 100, upAtk: 10,
    desc: '抛射巨石，落点溅射杀伤。',
  },
  hospital: {
    name: '医帐', letter: 'H', maxHp: 350, healRange: 80, healAmount: 8, healCd: 30, size: 16,
    buildCd: 100, upHp: 100,
    desc: '悬壶济世，周期性治疗周边友军。',
  },
} as const;

export type BuildingType = keyof typeof BUILDING_TYPES;
export const BUILDING_IDS = Object.keys(BUILDING_TYPES) as BuildingType[];
export const BUILDING_NAMES: Record<BuildingType, string> = {
  tower: '防御塔', barracks: '兵营', fortress: '堡垒', catapult: '投石车', hospital: '医帐',
};

/** 汉字兵符（v2.0 水墨舆图风） */
export const BUILDING_GLYPHS: Record<BuildingType, string> = {
  tower: '塔', barracks: '营', fortress: '垒', catapult: '砲', hospital: '帐',
};
