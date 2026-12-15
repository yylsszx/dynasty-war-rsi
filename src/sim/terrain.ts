import { CONFIG } from '@/config/constants';
import { TERRAIN_IDS, TERRAIN_TYPES, type TerrainId } from '@/data/terrains';

/** 地形网格（24×16），语义与原版一致 */
export class Terrain {
  grid: TerrainId[][] = [];

  constructor() { this.init(); }

  init() {
    this.grid = [];
    for (let r = 0; r < CONFIG.gridRows; r++) {
      this.grid.push(new Array<TerrainId>(CONFIG.gridCols).fill('plain'));
    }
  }

  get(r: number, c: number): TerrainId {
    const row = this.grid[r];
    return row ? row[c] ?? 'plain' : 'plain';
  }

  set(r: number, c: number, id: TerrainId) {
    if (r < 0 || r >= CONFIG.gridRows || c < 0 || c >= CONFIG.gridCols) return;
    this.grid[r][c] = TERRAIN_IDS.includes(id) ? id : 'plain';
  }

  at(x: number, y: number): TerrainId {
    const c = Math.max(0, Math.min(CONFIG.gridCols - 1, Math.floor(x / CONFIG.worldCellSize)));
    const r = Math.max(0, Math.min(CONFIG.gridRows - 1, Math.floor(y / CONFIG.worldCellSize)));
    return this.get(r, c);
  }

  speedMul(id: TerrainId) { return TERRAIN_TYPES[id].speedMul; }
  defMul(id: TerrainId) { return TERRAIN_TYPES[id].defMul; }
  name(id: TerrainId) { return TERRAIN_TYPES[id].name; }
}
