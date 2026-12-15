/**
 * 等距投影 —— 模拟层保持平面 2D 坐标（RL 与原版语义不变），
 * 渲染层映射为 2:1 等距（diamond）。世界 2400×1600 → 等距画布 2480×1240。
 */
export const ISO_X = 0.62;
export const ISO_Y = 0.31;
export const ISO_X_OFF = 1600 * ISO_X; // 992：使 ix ≥ 0
export const ISO_W = (2400 + 1600) * ISO_X; // 2480
export const ISO_H = (2400 + 1600) * ISO_Y; // 1240

/** 世界 → 等距画布 */
export function worldToIso(wx: number, wy: number): { ix: number; iy: number } {
  return {
    ix: (wx - wy) * ISO_X + ISO_X_OFF,
    iy: (wx + wy) * ISO_Y,
  };
}

/** 等距画布 → 世界（拾取） */
export function isoToWorld(ix: number, iy: number): { x: number; y: number } {
  const sx = ix - ISO_X_OFF;
  const sy = iy;
  return {
    x: (sx / ISO_X + sy / ISO_Y) / 2,
    y: (sy / ISO_Y - sx / ISO_X) / 2,
  };
}

/** 格子(行,列)中心的等距坐标 */
export function cellCenterIso(row: number, col: number, cellSize: number): { ix: number; iy: number } {
  return worldToIso((col + 0.5) * cellSize, (row + 0.5) * cellSize);
}
