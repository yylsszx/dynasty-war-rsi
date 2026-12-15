import { WORLD_W, WORLD_H } from '@/config/constants';

/**
 * 俯视 2D 投影 —— 回归原版 Demo 的平面视角（形式更纯正，画质更精美）。
 * 模拟层坐标即视图坐标（恒等映射）；本模块只提供视口常量与边界。
 * 世界 2400×1600 → 视图 2400×1600。
 */
export const VIEW_W = WORLD_W;
export const VIEW_H = WORLD_H;

/** 世界 → 视图（恒等；保留函数形式便于阅读与未来切换） */
export function worldToView(wx: number, wy: number): { vx: number; vy: number } {
  return { vx: wx, vy: wy };
}

/** 格子(行,列)中心的世界坐标 */
export function cellCenter(row: number, col: number, cellSize: number): { x: number; y: number } {
  return { x: (col + 0.5) * cellSize, y: (row + 0.5) * cellSize };
}

export const VIEW_BOUNDS = { x: -140, y: -140, w: VIEW_W + 280, h: VIEW_H + 280 };
