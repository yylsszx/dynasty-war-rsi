import type { SimBuilding } from '@/sim/building';
import type { SimUnit } from '@/sim/unit';

/**
 * 空间哈希 —— 移植原版 GameEngine 的 spatial grid（cell 200）。
 * 用 Set 存放实体；查询结果写入调用方提供的数组（避免 GC）。
 */
export class SpatialHash {
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;
  private unitCells: Set<SimUnit>[] = [];
  private bldCells: Set<SimBuilding>[] = [];

  constructor(cellSize: number, worldW: number, worldH: number) {
    this.cellSize = cellSize;
    this.cols = Math.max(1, Math.ceil(worldW / cellSize));
    this.rows = Math.max(1, Math.ceil(worldH / cellSize));
    for (let r = 0; r < this.rows; r++)
      for (let c = 0; c < this.cols; c++) {
        this.unitCells.push(new Set());
        this.bldCells.push(new Set());
      }
  }

  private idx(col: number, row: number) { return row * this.cols + col; }

  cellOf(x: number, y: number): { col: number; row: number } {
    return {
      col: Math.max(0, Math.min(this.cols - 1, Math.floor(x / this.cellSize))),
      row: Math.max(0, Math.min(this.rows - 1, Math.floor(y / this.cellSize))),
    };
  }

  addUnit(u: SimUnit) {
    const { col, row } = this.cellOf(u.x, u.y);
    this.unitCells[this.idx(col, row)].add(u);
    u._cellCol = col; u._cellRow = row;
  }

  removeUnitAt(u: SimUnit, col: number, row: number) {
    if (col >= 0 && col < this.cols && row >= 0 && row < this.rows) this.unitCells[this.idx(col, row)].delete(u);
  }

  addBuilding(b: SimBuilding) {
    const { col, row } = this.cellOf(b.x, b.y);
    this.bldCells[this.idx(col, row)].add(b);
  }

  removeBuilding(b: SimBuilding) {
    const { col, row } = this.cellOf(b.x, b.y);
    this.bldCells[this.idx(col, row)].delete(b);
  }

  /** 收集半径内敌方/友方单位（不带阵营过滤的原始收集） */
  collectUnits(x: number, y: number, radius: number, out: SimUnit[]): number {
    out.length = 0;
    const minCol = Math.floor((x - radius) / this.cellSize), maxCol = Math.floor((x + radius) / this.cellSize);
    const minRow = Math.floor((y - radius) / this.cellSize), maxRow = Math.floor((y + radius) / this.cellSize);
    const r2 = radius * radius;
    for (let r = minRow; r <= maxRow; r++) {
      if (r < 0 || r >= this.rows) continue;
      for (let c = minCol; c <= maxCol; c++) {
        if (c < 0 || c >= this.cols) continue;
        const set = this.unitCells[this.idx(c, r)];
        for (const u of set) {
          if (u.hp <= 0) continue;
          const dx = u.x - x, dy = u.y - y;
          if (dx * dx + dy * dy <= r2) out.push(u);
        }
      }
    }
    return out.length;
  }

  collectBuildings(x: number, y: number, radius: number, out: SimBuilding[]): number {
    out.length = 0;
    const minCol = Math.floor((x - radius) / this.cellSize), maxCol = Math.floor((x + radius) / this.cellSize);
    const minRow = Math.floor((y - radius) / this.cellSize), maxRow = Math.floor((y + radius) / this.cellSize);
    const r2 = radius * radius;
    for (let r = minRow; r <= maxRow; r++) {
      if (r < 0 || r >= this.rows) continue;
      for (let c = minCol; c <= maxCol; c++) {
        if (c < 0 || c >= this.cols) continue;
        const set = this.bldCells[this.idx(c, r)];
        for (const b of set) {
          if (b.hp <= 0) continue;
          const dx = b.x - x, dy = b.y - y;
          if (dx * dx + dy * dy <= r2) out.push(b);
        }
      }
    }
    return out.length;
  }

  /** 遍历半径内格子（原版 getCellsInRadius 语义），供逐格扫描 */
  forEachCell(x: number, y: number, radius: number, fn: (units: Set<SimUnit>, buildings: Set<SimBuilding>) => void) {
    const minCol = Math.floor((x - radius) / this.cellSize), maxCol = Math.floor((x + radius) / this.cellSize);
    const minRow = Math.floor((y - radius) / this.cellSize), maxRow = Math.floor((y + radius) / this.cellSize);
    for (let r = minRow; r <= maxRow; r++) {
      if (r < 0 || r >= this.rows) continue;
      for (let c = minCol; c <= maxCol; c++) {
        if (c < 0 || c >= this.cols) continue;
        const i = this.idx(c, r);
        fn(this.unitCells[i], this.bldCells[i]);
      }
    }
  }

  countUnits(): number {
    let n = 0;
    for (const s of this.unitCells) n += s.size;
    return n;
  }

  clearAll() {
    for (const s of this.unitCells) s.clear();
    for (const s of this.bldCells) s.clear();
  }
}
