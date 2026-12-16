/** 全局常量 —— 忠实移植原版 CONFIG，并补充重构版所需的引擎/RL常量 */
export const CONFIG = {
  // 世界
  gridCols: 24,
  gridRows: 16,
  worldCellSize: 100,
  maxUnits: 800,
  // 耐力
  staminaRegen: 0.3,
  staminaRegenFriendly: 0.9,
  // 占领
  occupationRate: 0.08,
  occupationDecay: 0.015,
  // 统帅
  commanderInterval: 30,
  leadershipAtkBonusBase: 1.08,
  leadershipDefBonusBase: 0.92,
  leadershipRegenBonusBase: 0.25,
  leadershipPerLevel: 0.03,
  commanderExpPerKill: 3,
  commanderMaxLevel: 15,
  commanderExpBase: 50,
  commanderExpGrowth: 25,
  // 单位成长
  maxUnitLevel: 10,
  killsPerLevel: 3,
  killsPerLevelAfter5: 5,
  // 进化
  evolutionThresholds: [10, 25, 50, 100, 200],
  evoGainOnKill: 3,
  evoGainOnDamageTaken: 0.01,
  evoGainOnSurvive: 0.05,
  evoDecayPerSec: 0.02,
  fitnessDecayPerSec: 0.005,
  fitnessOnKill: 0.8,
  fitnessOnDeath: -0.5,
  maxEvoLevel: 5,
  // 自然选择
  naturalSelection: {
    biomassStart: 50,
    biomassPerDeathFactor: 0.5,
    biomassRegen: 0.3,
    maintainCost: 0.08,
    reproductionCost: 60,
    minPopulationForReproduction: 10,
    cullThreshold: 0.15,
    mutationRate: 0.18,
  },
  // 事件
  eventInterval: 550,
  eventChance: 0.45,
  // 镜头（等距坐标系下的世界约 2496×1248）
  minZoom: 0.14,
  maxZoom: 3.0,
} as const;

/** 引擎常量（重构版新增） */
export const ENGINE = {
  tps: 60,                                     // 模拟 ticks/s
  dt: 1 / 60,
  decisionInterval: 18,                        // 单兵决策间隔（0.3s，v1.4 提速：反应更敏捷）
  decisionCombat: 12,                          // 交战中的决策间隔（0.2s，v2.0：接敌后反应更快）
  macroInterval: 300,                          // 统帅决策间隔（5s）
  battleTimeoutTicks: 7200,                    // 120s 超时
  spatialCellSize: 200,
  maxProjectiles: 250,
  uiRefreshInterval: 0.2,
  maxRegularFactions: 6,
  maxNameLen: 6,
  evalSeedBase: 4242,
  leagueEveryUpdates: 25,
  leagueBattles: 6,
  promoteWinRate: 0.6,
} as const;

export const WORLD_W = CONFIG.gridCols * CONFIG.worldCellSize; // 2400
export const WORLD_H = CONFIG.gridRows * CONFIG.worldCellSize; // 1600
