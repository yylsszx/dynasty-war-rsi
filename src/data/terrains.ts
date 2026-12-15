/** 地形表 —— 移植原版 TERRAIN_TYPES（6 类），等距层负责上色 */
export const TERRAIN_TYPES = {
  plain: { name: '平原', speedMul: 1.0, defMul: 1.0 },
  forest: { name: '森林', speedMul: 0.55, defMul: 1.4 },
  hill: { name: '高地', speedMul: 0.7, defMul: 1.25 },
  river: { name: '河流', speedMul: 0.2, defMul: 0.6 },
  building: { name: '建筑', speedMul: 0.45, defMul: 1.6 },
  swamp: { name: '沼泽', speedMul: 0.35, defMul: 0.8 },
} as const;

export type TerrainId = keyof typeof TERRAIN_TYPES;
export const TERRAIN_IDS = Object.keys(TERRAIN_TYPES) as TerrainId[];
