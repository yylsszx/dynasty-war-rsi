import { CONFIG } from '@/config/constants';
import type { SimUnit } from '@/sim/unit';

/**
 * 领地占领 —— 移植原版 occupation：每 tick 为单位落点附近格累加势力值，
 * 脏格衰减；格子归属 = 势力值最大者（>30 视为实际控制，>25 用于前线）。
 */
export class Occupation {
  cells: { total: number; by: Record<string, number> }[] = [];
  private factionIds: string[] = [];
  dirty = new Set<number>();

  constructor(factionIds: string[]) { this.init(factionIds); }

  init(factionIds: string[]) {
    this.factionIds = factionIds;
    this.cells = [];
    for (let i = 0; i < CONFIG.gridRows * CONFIG.gridCols; i++) {
      const by: Record<string, number> = {};
      for (const id of factionIds) by[id] = 0;
      this.cells.push({ total: 0, by });
    }
    this.dirty.clear();
  }

  cellIndex(r: number, c: number) { return r * CONFIG.gridCols + c; }

  markDirty(r: number, c: number) {
    if (r < 0 || r >= CONFIG.gridRows || c < 0 || c >= CONFIG.gridCols) return;
    this.dirty.add(this.cellIndex(r, c));
  }

  /** 衰减脏格（原版 updateOccupation 前半段） */
  decayDirty() {
    for (const idx of this.dirty) {
      const cell = this.cells[idx];
      let total = 0;
      for (const fid of this.factionIds) {
        cell.by[fid] = Math.max(0, cell.by[fid] * (1 - CONFIG.occupationDecay));
        total += cell.by[fid];
      }
      cell.total = total;
    }
    this.dirty.clear();
  }

  /** 单位落点累加（原版后半段：半径 0.55 格） */
  apply(units: SimUnit[]) {
    const cs = CONFIG.worldCellSize;
    const radius = cs * 0.55;
    for (const u of units) {
      if (u.hp <= 0) continue;
      const minCol = Math.max(0, Math.floor((u.x - radius) / cs));
      const maxCol = Math.min(CONFIG.gridCols - 1, Math.floor((u.x + radius) / cs));
      const minRow = Math.max(0, Math.floor((u.y - radius) / cs));
      const maxRow = Math.min(CONFIG.gridRows - 1, Math.floor((u.y + radius) / cs));
      for (let r = minRow; r <= maxRow; r++)
        for (let c = minCol; c <= maxCol; c++) {
          const cx = (c + 0.5) * cs, cy = (r + 0.5) * cs;
          const dx = u.x - cx, dy = u.y - cy;
          if (dx * dx + dy * dy <= radius * radius) {
            const cell = this.cells[this.cellIndex(r, c)];
            cell.by[u.factionId] = Math.min(100, (cell.by[u.factionId] ?? 0) + CONFIG.occupationRate);
            cell.total += CONFIG.occupationRate;
          }
        }
    }
  }

  /** 主要占有者（势力值>minVal），无则 null */
  owner(r: number, c: number, minVal = 25): string | null {
    if (r < 0 || r >= CONFIG.gridRows || c < 0 || c >= CONFIG.gridCols) return null;
    const cell = this.cells[this.cellIndex(r, c)];
    let bestId: string | null = null, bestVal = minVal;
    for (const fid of this.factionIds) {
      if (cell.by[fid] > bestVal) { bestVal = cell.by[fid]; bestId = fid; }
    }
    return bestId;
  }

  value(r: number, c: number, fid: string): number {
    const cell = this.cells[this.cellIndex(r, c)];
    return cell.by[fid] ?? 0;
  }

  /** 某势力控制的格子占比（0..1，分母为有主的格数） */
  share(fid: string): { frac: number; owned: number; totalOwned: number } {
    let owned = 0, totalOwned = 0;
    for (let r = 0; r < CONFIG.gridRows; r++)
      for (let c = 0; c < CONFIG.gridCols; c++) {
        const o = this.owner(r, c, 30);
        if (o) {
          totalOwned++;
          if (o === fid) owned++;
        }
      }
    return { frac: totalOwned ? owned / totalOwned : 0, owned, totalOwned };
  }
}
