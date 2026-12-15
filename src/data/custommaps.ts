import { CONFIG } from '@/config/constants';
import { TERRAIN_IDS, type TerrainId } from '@/data/terrains';
import { UNIT_TYPES } from '@/data/units';
import { BUILDING_TYPES, type BuildingType } from '@/data/buildings';

/**
 * 自定义地图 —— 地图工坊的可玩产物。
 * 编辑器产出纯数据（地形 24×16 + 初始兵力 + 工事），
 * Battle 以 customMap 选项应用之（确定性：无随机）。
 */
export const CUSTOM_MAP_FORMAT = 'dw-custommap' as const;
export const CUSTOM_MAP_CELLS = CONFIG.gridCols * CONFIG.gridRows;

export interface CustomMapUnit { fid: string; type: string; x: number; y: number }
export interface CustomMapBuilding { fid: string; type: string; x: number; y: number }

export interface CustomMapData {
  format: typeof CUSTOM_MAP_FORMAT;
  name: string;
  /** 行优先 24×16 地形（与 Terrain.grid 同构） */
  terrains: TerrainId[];
  units: CustomMapUnit[];
  buildings: CustomMapBuilding[];
  createdAt: number;
}

export function blankCustomMap(name = '未名战场'): CustomMapData {
  return {
    format: CUSTOM_MAP_FORMAT,
    name,
    terrains: new Array<TerrainId>(CUSTOM_MAP_CELLS).fill('plain'),
    units: [],
    buildings: [],
    createdAt: Date.now(),
  };
}

/** 导入校验：结构/长度/枚举全查，坏数据直接拒绝 */
export function validateCustomMap(v: unknown): CustomMapData | null {
  if (!v || typeof v !== 'object') return null;
  const m = v as Partial<CustomMapData>;
  if (m.format !== CUSTOM_MAP_FORMAT) return null;
  if (typeof m.name !== 'string' || !m.name.length || m.name.length > 12) return null;
  if (!Array.isArray(m.terrains) || m.terrains.length !== CUSTOM_MAP_CELLS) return null;
  for (const t of m.terrains) if (!TERRAIN_IDS.includes(t)) return null;
  const units: CustomMapUnit[] = [];
  if (Array.isArray(m.units)) {
    for (const u of m.units) {
      if (!u || typeof u !== 'object') continue;
      const { fid, type, x, y } = u as CustomMapUnit;
      if (typeof fid !== 'string' || typeof type !== 'string') continue;
      if (!UNIT_TYPES[type]) continue;
      if (typeof x !== 'number' || typeof y !== 'number') continue;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      units.push({ fid, type, x: Math.max(12, Math.min(CONFIG.gridCols * CONFIG.worldCellSize - 12, x)), y: Math.max(12, Math.min(CONFIG.gridRows * CONFIG.worldCellSize - 12, y)) });
    }
  }
  const buildings: CustomMapBuilding[] = [];
  if (Array.isArray(m.buildings)) {
    for (const b of m.buildings) {
      if (!b || typeof b !== 'object') continue;
      const { fid, type, x, y } = b as CustomMapBuilding;
      if (typeof fid !== 'string' || typeof type !== 'string') continue;
      if (!(type in BUILDING_TYPES)) continue;
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      buildings.push({ fid, type: type as BuildingType, x, y });
    }
  }
  // 至少一支正规军，否则开局即判负
  if (!units.some((u) => u.fid === 'red' || u.fid === 'blue')) return null;
  return {
    format: CUSTOM_MAP_FORMAT,
    name: m.name,
    terrains: m.terrains.slice() as TerrainId[],
    units,
    buildings,
    createdAt: typeof m.createdAt === 'number' ? m.createdAt : Date.now(),
  };
}

/** 编辑器可放置的阵营（含野系，供「怪物地图」创作） */
export const PLACEABLE_FACTIONS = [
  { id: 'red', name: '赤霄军', color: '#c0392b' },
  { id: 'blue', name: '苍澜军', color: '#2e7d9c' },
  { id: 'nature', name: '灵脉', color: '#5cb85c' },
  { id: 'abyss', name: '深海', color: '#4a90d9' },
  { id: 'magma', name: '熔火', color: '#e85d3a' },
  { id: 'void', name: '虚空', color: '#8b4dc4' },
] as const;
