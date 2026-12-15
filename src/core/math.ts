export const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);
export const dist2 = (ax: number, ay: number, bx: number, by: number) => {
  const dx = ax - bx, dy = ay - by;
  return dx * dx + dy * dy;
};
export const dist = (ax: number, ay: number, bx: number, by: number) => Math.sqrt(dist2(ax, ay, bx, by));
export const angleTo = (ax: number, ay: number, bx: number, by: number) => Math.atan2(by - ay, bx - ax);
export const normAngle = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
/** 两个朝向的夹角（0..π），用于背刺/正面减伤判定 */
export const facingDiff = (a: number, b: number) => Math.abs(normAngle(a - b));

export function hashF32(arr: Float32Array, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < arr.length; i++) {
    h ^= Math.imul(arr[i] | 0, 0x01000193) + i;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
  }
  return h >>> 0;
}
