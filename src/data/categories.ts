
export interface CategoryDef { name: string; units: string[]; wild?: boolean }

/** 兵种门类 —— 移植原版 UNIT_CATEGORIES；wild 表示四野系（无统帅、无繁衍） */
export const UNIT_CATEGORIES: Record<string, CategoryDef> = {
  infantry: { name: '步兵', units: ['swordsman', 'pikeman', 'heavyInfantry', 'shieldGuard', 'berserker', 'legionary'] },
  cavalry: { name: '骑兵', units: ['lightCavalry', 'heavyCavalry', 'musketeerCavalry', 'swiftCavalry', 'lightningCavalry', 'stormCavalry', 'knight'] },
  archery: { name: '弓兵', units: ['archer', 'crossbow', 'longbow', 'musketeer', 'sniper', 'barrageArcher'] },
  magic: { name: '法师', units: ['mage', 'druid', 'priest', 'warlock', 'elementalist', 'shadowMage'] },
  special: { name: '特种', units: ['assassin', 'dragonKnight', 'engineer', 'beastmaster', 'colossus', 'specter'] },
  elite: { name: '精英', units: ['archon', 'commander', 'paladin', 'warBringer'] },
  nature: { name: '灵脉', units: ['vineSpawner', 'spore', 'phantomMoth', 'rootGolem', 'rootling'], wild: true },
  abyss: { name: '深海', units: ['abyssalJelly', 'tideCaller', 'coralGolem', 'deepAngler', 'currentRider'], wild: true },
  magma: { name: '熔火', units: ['magmaCore', 'emberSpawn', 'obsidianGuard', 'pyroclast', 'lavaWorm'], wild: true },
  void: { name: '虚空', units: ['voidEye', 'gravityWell', 'phaseShifter', 'darkMatter', 'starShard'], wild: true },
};

export const WILD_CATEGORY_IDS = ['nature', 'abyss', 'magma', 'void'];
export const REGULAR_CATEGORY_IDS = ['infantry', 'cavalry', 'archery', 'magic', 'special', 'elite'];
