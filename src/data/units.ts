/**
 * 兵种总表 —— 数值 100% 移植自原版 Demo（含原版从未接线的“死数据”标志，
 * 本版全部在 sim 层实现，见 docs/mechanics.md）。
 * 新增：beastPet（兽王召唤物）、每兵种图鉴描述 desc、兵种阶 techReq（仅展示）。
 */
export type UnitCategory =
  | 'infantry' | 'cavalry' | 'archery' | 'magic' | 'special'
  | 'elite' | 'nature' | 'abyss' | 'magma' | 'void' | 'player';

export interface UnitDef {
  hp: number; speed: number; range: number; damage: number;
  stamina: number; size: number; attackCost: number; moveCost: number;
  vision: number; letter: string; name: string; category: UnitCategory;
  techReq: number; desc: string;
  // —— 战斗修正（原版字段，全部接线）——
  defBonus?: number; antiCharge?: number; chargeBonus?: number; flankBonus?: number;
  formationBonus?: number; shieldAura?: number; rageBonus?: number; rangedCharge?: boolean;
  scoutBonus?: number; chainLightning?: boolean; aoeCharge?: number; precision?: number;
  gunpowder?: boolean; multiShot?: number; curseDebuff?: number; elementalAoe?: number;
  stealth?: boolean; holyShield?: number; healAura?: number; healAlly?: number;
  siegeBonus?: number; terrorAura?: number; breath?: boolean; turret?: boolean;
  summon?: boolean; splash?: number; ethereal?: boolean; divine?: boolean;
  auraRange?: number; auraAtk?: number; auraDef?: number; armorPierce?: number;
  critChance?: number; burnChance?: number; freezeChance?: number; confusionChance?: number;
  selfDestruct?: boolean; rootSlow?: boolean; vortexSlow?: number; lobAttack?: boolean;
  burrow?: boolean; phaseShift?: boolean; massGrow?: boolean; splitBlades?: boolean;
  frontalShield?: boolean; coralArmor?: boolean; splitOnDeath?: boolean; regenAmount?: number;
  waterAffinity?: boolean; markTarget?: boolean; blackHole?: boolean;
  spawnTimer?: number; spawnInterval?: number; mirrorTimer?: number; mirrorInterval?: number;
  splitTimer?: number; splitInterval?: number;
  shieldCap?: number; shieldRegen?: number; rubberChicken?: boolean;
  lifetime?: number;              // 限时存在（召唤物/克隆）
}

export const UNIT_TYPES: Record<string, UnitDef> = {
  // ————— 步兵 —————
  swordsman: { hp: 100, speed: 1.6, range: 28, damage: 14, stamina: 100, size: 7, attackCost: 3, moveCost: 0.08, vision: 120, letter: 'S', name: '剑士', category: 'infantry', techReq: 0, desc: '中坚剑卒，攻守兼备，各国立军之本。' },
  pikeman: { hp: 110, speed: 1.4, range: 34, damage: 13, stamina: 95, size: 7, attackCost: 3, moveCost: 0.07, antiCharge: 1.4, vision: 115, letter: 'P', name: '枪兵', category: 'infantry', techReq: 0, desc: '长枪结阵，骑兵冲锋之克星。' },
  heavyInfantry: { hp: 160, speed: 1.1, range: 30, damage: 18, stamina: 120, size: 9, attackCost: 4, moveCost: 0.1, defBonus: 1.35, vision: 100, letter: 'HI', name: '重步', category: 'infantry', techReq: 1, desc: '重甲坚盾，硬撼战线的中坚。' },
  shieldGuard: { hp: 180, speed: 0.9, range: 26, damage: 10, stamina: 140, size: 10, attackCost: 2, moveCost: 0.09, shieldAura: 8, vision: 95, letter: 'SG', name: '盾卫', category: 'infantry', techReq: 2, desc: '巨盾分光，为周围友军添护盾。' },
  berserker: { hp: 130, speed: 2.0, range: 30, damage: 24, stamina: 90, size: 8, attackCost: 5, moveCost: 0.11, rageBonus: 1.4, vision: 110, letter: 'BZ', name: '狂战', category: 'infantry', techReq: 2, desc: '血越少战越狂，怒意层层叠加。' },
  legionary: { hp: 145, speed: 1.3, range: 32, damage: 16, stamina: 110, size: 8, attackCost: 3, moveCost: 0.08, formationBonus: 1.15, vision: 115, letter: 'LG', name: '军团', category: 'infantry', techReq: 3, desc: '结阵而战，同伴越多输出越高。' },
  // ————— 骑兵 —————
  lightCavalry: { hp: 90, speed: 3.2, range: 30, damage: 13, stamina: 100, size: 7, attackCost: 3, moveCost: 0.09, flankBonus: 1.35, vision: 140, letter: 'LC', name: '轻骑', category: 'cavalry', techReq: 1, desc: '侧背袭敌，斩获额外杀伤。' },
  heavyCavalry: { hp: 160, speed: 2.0, range: 34, damage: 24, stamina: 130, size: 10, attackCost: 5, moveCost: 0.14, chargeBonus: 1.6, vision: 100, letter: 'HC', name: '重骑', category: 'cavalry', techReq: 2, desc: '远距冲锋，一击破军。' },
  musketeerCavalry: { hp: 100, speed: 2.4, range: 120, damage: 17, stamina: 95, size: 8, attackCost: 4, moveCost: 0.1, rangedCharge: true, vision: 150, letter: 'MC', name: '龙骑', category: 'cavalry', techReq: 3, desc: '马上火铳，远距狙射越远越痛。' },
  swiftCavalry: { hp: 75, speed: 4.5, range: 28, damage: 11, stamina: 80, size: 6, attackCost: 2, moveCost: 0.05, scoutBonus: 1.5, vision: 200, letter: 'SC', name: '斥候', category: 'cavalry', techReq: 1, desc: '轻身疾行，奔袭倍速。' },
  lightningCavalry: { hp: 85, speed: 5.2, range: 30, damage: 16, stamina: 75, size: 6, attackCost: 3, moveCost: 0.04, chainLightning: true, vision: 170, letter: 'LNC', name: '雷骑', category: 'cavalry', techReq: 4, desc: '雷光链跃，杀伤波及邻敌。' },
  stormCavalry: { hp: 140, speed: 3.5, range: 35, damage: 22, stamina: 115, size: 9, attackCost: 4, moveCost: 0.08, aoeCharge: 0.45, chargeBonus: 1.5, vision: 130, letter: 'STC', name: '风暴骑', category: 'cavalry', techReq: 4, desc: '冲锋踏阵，溅射周遭之敌。' },
  knight: { hp: 140, speed: 2.6, range: 32, damage: 22, stamina: 120, size: 9, attackCost: 4, moveCost: 0.12, chargeBonus: 1.5, vision: 100, letter: 'K', name: '骑士', category: 'cavalry', techReq: 5, desc: '古典重装骑士，冲锋陷阵。' },
  // ————— 弓兵 —————
  archer: { hp: 55, speed: 1.3, range: 140, damage: 10, stamina: 80, size: 6, attackCost: 2, moveCost: 0.06, vision: 180, letter: 'R', name: '弓箭手', category: 'archery', techReq: 0, desc: '曲射抛箭，覆盖百步之外。' },
  crossbow: { hp: 62, speed: 1.1, range: 150, damage: 15, stamina: 75, size: 6, attackCost: 3, moveCost: 0.07, armorPierce: 1.2, vision: 170, letter: 'X', name: '弩手', category: 'archery', techReq: 1, desc: '弳矢破甲，重甲亦难挡。' },
  longbow: { hp: 58, speed: 1.0, range: 200, damage: 13, stamina: 70, size: 6, attackCost: 3, moveCost: 0.06, precision: 1.25, vision: 220, letter: 'LB', name: '长弓手', category: 'archery', techReq: 2, desc: '长弓精准，远矢必中要害。' },
  musketeer: { hp: 68, speed: 1.0, range: 160, damage: 20, stamina: 65, size: 6, attackCost: 5, moveCost: 0.08, gunpowder: true, vision: 160, letter: 'MS', name: '火枪手', category: 'archery', techReq: 3, desc: '火药铳击，硝烟中取人性命。' },
  sniper: { hp: 48, speed: 0.8, range: 250, damage: 28, stamina: 60, size: 5, attackCost: 6, moveCost: 0.07, critChance: 0.45, vision: 280, letter: 'SN', name: '狙击手', category: 'archery', techReq: 4, desc: '千里之外，一枪夺命。' },
  barrageArcher: { hp: 60, speed: 1.1, range: 120, damage: 9, stamina: 85, size: 7, attackCost: 3, moveCost: 0.07, multiShot: 3, vision: 160, letter: 'BA', name: '连弩手', category: 'archery', techReq: 4, desc: '一轮连射，三矢齐发。' },
  // ————— 法师 —————
  mage: { hp: 45, speed: 1.1, range: 110, damage: 18, stamina: 70, size: 6, attackCost: 5, moveCost: 0.05, elementalAoe: 0.55, burnChance: 0.15, freezeChance: 0.1, vision: 150, letter: 'M', name: '法师', category: 'magic', techReq: 1, desc: '秘法飞弹，溅射并灼烧冻结。' },
  druid: { hp: 70, speed: 1.2, range: 85, damage: 9, stamina: 95, size: 6, attackCost: 2, moveCost: 0.05, healAlly: 12, vision: 140, letter: 'D', name: '德鲁伊', category: 'magic', techReq: 2, desc: '自然之友，抚愈伤者。' },
  priest: { hp: 52, speed: 1.0, range: 90, damage: 7, stamina: 90, size: 6, attackCost: 2, moveCost: 0.05, healAlly: 18, vision: 150, letter: 'T', name: '牧师', category: 'magic', techReq: 2, desc: '圣光在世，救死扶伤。' },
  warlock: { hp: 55, speed: 1.0, range: 130, damage: 22, stamina: 65, size: 6, attackCost: 6, moveCost: 0.06, curseDebuff: 0.8, vision: 140, letter: 'WK', name: '术士', category: 'magic', techReq: 3, desc: '恶咒缠身，削弱敌之战力。' },
  elementalist: { hp: 60, speed: 1.1, range: 100, damage: 16, stamina: 75, size: 7, attackCost: 4, moveCost: 0.06, elementalAoe: 0.6, burnChance: 0.25, freezeChance: 0.2, vision: 145, letter: 'EL', name: '元素使', category: 'magic', techReq: 4, desc: '冰火两仪，大范围元素风暴。' },
  shadowMage: { hp: 42, speed: 1.6, range: 105, damage: 17, stamina: 68, size: 5, attackCost: 4, moveCost: 0.04, stealth: true, vision: 155, letter: 'SM', name: '暗影', category: 'magic', techReq: 5, desc: '潜行暗影，出无形之矢。' },
  // ————— 特种 —————
  assassin: { hp: 65, speed: 2.3, range: 28, damage: 28, stamina: 85, size: 5, attackCost: 3, moveCost: 0.09, critChance: 0.35, vision: 130, letter: 'A', name: '刺客', category: 'special', techReq: 2, desc: '影中利刃，暴击致命。' },
  dragonKnight: { hp: 180, speed: 2.0, range: 40, damage: 25, stamina: 140, size: 11, attackCost: 5, moveCost: 0.13, breath: true, burnChance: 0.6, vision: 135, letter: 'DK', name: '龙骑', category: 'special', techReq: 4, desc: '龙炎吐息，灼烧成片之敌。' },
  engineer: { hp: 80, speed: 1.1, range: 60, damage: 9, stamina: 100, size: 7, attackCost: 2, moveCost: 0.06, turret: true, rubberChicken: true, vision: 120, letter: 'E', name: '工程师', category: 'special', techReq: 3, desc: '营造工事，自动炮台御敌；偶掷橡胶鸡乱敌。' },
  beastmaster: { hp: 95, speed: 1.5, range: 45, damage: 16, stamina: 105, size: 8, attackCost: 3, moveCost: 0.07, summon: true, vision: 140, letter: 'B', name: '兽王', category: 'special', techReq: 4, desc: '驱使战兽，源源不断召兽助战。' },
  beastPet: { hp: 90, speed: 2.2, range: 30, damage: 16, stamina: 90, size: 6, attackCost: 3, moveCost: 0.08, vision: 130, letter: '兽', name: '战兽', category: 'special', techReq: 0, lifetime: 1800, desc: '兽王唤出的猛兽，限时助战。' },
  colossus: { hp: 240, speed: 0.9, range: 45, damage: 32, stamina: 130, size: 16, attackCost: 6, moveCost: 0.18, splash: 0.5, vision: 120, letter: 'C', name: '巨像', category: 'special', techReq: 5, desc: '青铜巨像，践踏溅射伤害。' },
  specter: { hp: 48, speed: 1.9, range: 65, damage: 14, stamina: 70, size: 6, attackCost: 2, moveCost: 0.05, ethereal: true, vision: 160, letter: 'SP', name: '幽灵', category: 'special', techReq: 5, desc: '虚体幽魂，三成攻击穿身而过。' },
  // ————— 精英 —————
  archon: { hp: 320, speed: 3.8, range: 130, damage: 48, stamina: 250, size: 12, attackCost: 6, moveCost: 0.04, divine: true, chainLightning: true, vision: 220, letter: 'AR', name: '神谕者', category: 'elite', techReq: 6, desc: '神威如狱，自愈并召唤守护者。' },
  commander: { hp: 220, speed: 1.9, range: 75, damage: 32, stamina: 180, size: 10, attackCost: 4, moveCost: 0.07, auraRange: 140, auraAtk: 1.18, auraDef: 0.85, vision: 160, letter: 'CM', name: '统帅', category: 'elite', techReq: 5, desc: '三军之首，光环增益全军。' },
  paladin: { hp: 260, speed: 1.7, range: 40, damage: 30, stamina: 200, size: 11, attackCost: 4, moveCost: 0.1, holyShield: 40, healAura: 8, vision: 130, letter: 'PL', name: '圣骑士', category: 'elite', techReq: 6, desc: '圣盾护体，圣光抚愈全军。' },
  warBringer: { hp: 380, speed: 1.6, range: 50, damage: 42, stamina: 220, size: 14, attackCost: 7, moveCost: 0.16, siegeBonus: 1.5, terrorAura: 0.7, burnChance: 0.4, vision: 110, letter: 'WB', name: '战争使者', category: 'elite', techReq: 7, desc: '煞气震慑敌胆，攻坚摧城。' },
  // ————— 灵脉 —————
  vineSpawner: { hp: 200, speed: 0.6, range: 90, damage: 12, stamina: 150, size: 13, attackCost: 4, moveCost: 0.08, vision: 110, letter: '蔓', name: '蔓生者', category: 'nature', techReq: 0, spawnTimer: 0, spawnInterval: 300, rootSlow: true, desc: '藤蔓母株，不断散播孢子，缠绕减速敌人。' },
  spore: { hp: 35, speed: 3.0, range: 10, damage: 22, stamina: 60, size: 4, attackCost: 8, moveCost: 0.04, vision: 90, letter: '孢', name: '孢子', category: 'nature', techReq: 0, selfDestruct: true, desc: '爆裂孢子，近身自爆。' },
  phantomMoth: { hp: 90, speed: 2.4, range: 70, damage: 18, stamina: 110, size: 9, attackCost: 4, moveCost: 0.06, vision: 140, letter: '幻', name: '幻影蛾', category: 'nature', techReq: 0, confusionChance: 0.2, mirrorTimer: 0, mirrorInterval: 600, desc: '鳞粉乱神，镜影分身，闪烁移形。' },
  rootGolem: { hp: 380, speed: 0.7, range: 55, damage: 30, stamina: 200, size: 18, attackCost: 6, moveCost: 0.14, vision: 100, letter: '根', name: '根须巨像', category: 'nature', techReq: 0, splitOnDeath: true, regenAmount: 3, desc: '古老树心，死后裂生根须战士。' },
  rootling: { hp: 55, speed: 1.3, range: 28, damage: 14, stamina: 80, size: 6, attackCost: 2, moveCost: 0.06, vision: 90, letter: '须', name: '根须战士', category: 'nature', techReq: 0, desc: '根须所化的小小卫士。' },
  // ————— 深海 —————
  abyssalJelly: { hp: 150, speed: 0.8, range: 100, damage: 14, stamina: 120, size: 12, attackCost: 5, moveCost: 0.07, vision: 130, letter: '母', name: '深渊水母', category: 'abyss', techReq: 0, chainLightning: true, desc: '触须放电，链电跃敌。' },
  tideCaller: { hp: 170, speed: 0.9, range: 160, damage: 19, stamina: 110, size: 13, attackCost: 6, moveCost: 0.09, vision: 150, letter: '潮', name: '潮汐召唤者', category: 'abyss', techReq: 0, vortexSlow: 0.3, freezeChance: 0.15, desc: '漩涡环绕，迟滞近身之敌。' },
  coralGolem: { hp: 500, speed: 0.6, range: 45, damage: 32, stamina: 180, size: 20, attackCost: 7, moveCost: 0.15, vision: 90, letter: '珊', name: '珊瑚巨像', category: 'abyss', techReq: 0, coralArmor: true, desc: '珊瑚重甲，减伤两成。' },
  deepAngler: { hp: 90, speed: 1.4, range: 40, damage: 42, stamina: 100, size: 9, attackCost: 4, moveCost: 0.08, vision: 160, letter: '鮟', name: '深海鮟鱇', category: 'abyss', techReq: 0, stealth: true, desc: '提灯潜行，暗口獠牙。' },
  currentRider: { hp: 120, speed: 3.8, range: 32, damage: 24, stamina: 90, size: 8, attackCost: 3, moveCost: 0.06, vision: 140, letter: '流', name: '洋流骑手', category: 'abyss', techReq: 0, waterAffinity: true, desc: '乘流而行，水泽之地如履平地。' },
  // ————— 熔火 —————
  magmaCore: { hp: 300, speed: 0.5, range: 50, damage: 10, stamina: 200, size: 16, attackCost: 3, moveCost: 0.18, vision: 100, letter: '核', name: '熔核之心', category: 'magma', techReq: 0, splitTimer: 0, splitInterval: 480, burnChance: 0.9, desc: '地心之火，不断迸出熔火子嗣。' },
  emberSpawn: { hp: 40, speed: 2.2, range: 12, damage: 28, stamina: 50, size: 5, attackCost: 10, moveCost: 0.05, vision: 80, letter: '子', name: '熔火子嗣', category: 'magma', techReq: 0, selfDestruct: true, burnChance: 1.0, desc: '熔火余烬，扑敌自焚。' },
  obsidianGuard: { hp: 280, speed: 0.9, range: 28, damage: 18, stamina: 160, size: 14, attackCost: 4, moveCost: 0.11, vision: 90, letter: '曜', name: '黑曜守卫', category: 'magma', techReq: 0, frontalShield: true, desc: '黑曜之躯，正面伤害减半。' },
  pyroclast: { hp: 100, speed: 1.2, range: 180, damage: 30, stamina: 85, size: 10, attackCost: 7, moveCost: 0.1, vision: 180, letter: '弹', name: '火山弹', category: 'magma', techReq: 0, lobAttack: true, burnChance: 0.8, desc: '抛射岩弹，落点成片燃烧。' },
  lavaWorm: { hp: 160, speed: 1.6, range: 35, damage: 22, stamina: 130, size: 11, attackCost: 4, moveCost: 0.09, vision: 120, letter: '蠕', name: '熔岩蠕虫', category: 'magma', techReq: 0, burrow: true, burnChance: 0.5, desc: '钻地潜行，伤重遁地养伤。' },
  // ————— 虚空 —————
  voidEye: { hp: 100, speed: 0, range: 350, damage: 0, stamina: 200, size: 8, attackCost: 0, moveCost: 0, vision: 350, letter: '眼', name: '虚空之眼', category: 'void', techReq: 0, markTarget: true, desc: '凝视烙印，重创目标防御。' },
  gravityWell: { hp: 180, speed: 0.7, range: 120, damage: 8, stamina: 120, size: 14, attackCost: 3, moveCost: 0.1, vision: 150, letter: '阱', name: '重力井', category: 'void', techReq: 0, blackHole: true, desc: '引力塌缩，吸扯周遭之敌。' },
  phaseShifter: { hp: 80, speed: 2.8, range: 50, damage: 22, stamina: 90, size: 7, attackCost: 3, moveCost: 0.05, vision: 160, letter: '相', name: '相位行者', category: 'void', techReq: 0, phaseShift: true, desc: '相位漂移，攻击常落空处。' },
  darkMatter: { hp: 200, speed: 0.6, range: 55, damage: 28, stamina: 150, size: 15, attackCost: 6, moveCost: 0.16, vision: 100, letter: '质', name: '暗物质团', category: 'void', techReq: 0, massGrow: true, desc: '吞噬成长，愈战愈巨。' },
  starShard: { hp: 60, speed: 2.5, range: 80, damage: 16, stamina: 80, size: 6, attackCost: 2, moveCost: 0.06, vision: 140, letter: '星', name: '星核碎片', category: 'void', techReq: 0, splitBlades: true, desc: '星刃分光，斩获波及邻敌。' },
  // ————— 开发者 —————
  devMech: { hp: 850, speed: 4.5, range: 200, damage: 55, stamina: 500, size: 16, attackCost: 3, moveCost: 0.02, vision: 300, letter: '开', name: '开发者', category: 'player', techReq: 0, shieldCap: 200, shieldRegen: 5, desc: '开发者化身，遥控机甲，光束洗地。' },
  miniMech: { hp: 150, speed: 2.8, range: 90, damage: 18, stamina: 120, size: 7, attackCost: 2, moveCost: 0.04, vision: 160, letter: '从', name: '从属机', category: 'player', techReq: 0, desc: '机甲随从，自主作战。' },
};

export const UNIT_NAMES: Record<string, string> = Object.fromEntries(
  Object.entries(UNIT_TYPES).map(([k, v]) => [k, v.name]),
);

export const EVO_DIRECTIONS = ['ATK', 'DEF', 'SPD', 'HP', 'STA', 'SPC'] as const;
export type EvoDirection = (typeof EVO_DIRECTIONS)[number];

export const EVO_NAMES: Record<EvoDirection, string> = {
  ATK: '攻击', DEF: '防御', SPD: '速度', HP: '体魄', STA: '耐力', SPC: '异能',
};

/** 繁殖候选池（原版 randomUnitType：非玩家/非四野系） */
export const REPRO_POOL: string[] = Object.keys(UNIT_TYPES).filter(
  (t) => !['player', 'nature', 'abyss', 'magma', 'void', 'beastPet'].includes(UNIT_TYPES[t].category),
);

/**
 * 汉字兵符（v2.0 水墨舆图风）—— 每兵种一枚单字兵符，令牌棋子上的核心标识。
 * 取名原则：兵种名中最具辨识度的一字，全局唯一。
 */
export const UNIT_GLYPHS: Record<string, string> = {
  swordsman: '剑', pikeman: '枪', heavyInfantry: '重', shieldGuard: '盾', berserker: '狂', legionary: '军',
  lightCavalry: '轻', heavyCavalry: '铁', musketeerCavalry: '铳', swiftCavalry: '斥', lightningCavalry: '雷', stormCavalry: '风', knight: '骑',
  archer: '弓', crossbow: '弩', longbow: '长', musketeer: '火', sniper: '狙', barrageArcher: '连',
  mage: '法', druid: '德', priest: '医', warlock: '术', elementalist: '元', shadowMage: '影',
  assassin: '刺', dragonKnight: '龙', engineer: '工', beastmaster: '兽', beastPet: '爪', colossus: '巨',
  specter: '幽', archon: '谕', commander: '帅', paladin: '圣', warBringer: '战',
  vineSpawner: '蔓', spore: '孢', phantomMoth: '蛾', rootGolem: '根', rootling: '苗',
  abyssalJelly: '渊', tideCaller: '潮', coralGolem: '珊', deepAngler: '灯', currentRider: '洋',
  magmaCore: '熔', emberSpawn: '烬', obsidianGuard: '曜', pyroclast: '岩', lavaWorm: '虫',
  voidEye: '眼', gravityWell: '井', phaseShifter: '相', darkMatter: '暗', starShard: '星',
  devMech: '甲', miniMech: '机',
};

export function unitGlyph(type: string): string {
  return UNIT_GLYPHS[type] ?? UNIT_TYPES[type]?.name?.[0] ?? '兵';
}
