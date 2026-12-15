import type { Battle } from '@/sim/battle';
import type { SimUnit } from '@/sim/unit';
import type { SimBuilding } from '@/sim/building';
import { UNIT_TYPES } from '@/data/units';
/**
 * 战场查询 —— 目标获取的“确定性部分”（策略网络决定打哪一类，查询负责找出具体对象）。
 * 全部走空间哈希；结果引用直接返回（tick 内有效）。
 */
const _scratch: SimUnit[] = [];

export function nearestEnemy(b: Battle, u: SimUnit, radius = u.vision): SimUnit | SimBuilding | null {
  // 原版 findTarget：单位+建筑一起比最近
  let best: SimUnit | SimBuilding | null = null;
  let bd = Infinity;
  b.spatial.forEachCell(u.x, u.y, radius, (units, buildings) => {
    for (const e of units) {
      if (e.factionId === u.factionId || e.hp <= 0) continue;
      if (e.def.stealth && e.stealthTimer > 0) continue; // 潜行者不可见
      const d = Math.hypot(e.x - u.x, e.y - u.y);
      if (d < bd && d <= radius) { bd = d; best = e; }
    }
    for (const bl of buildings) {
      if (bl.factionId === u.factionId || bl.hp <= 0) continue;
      const d = Math.hypot(bl.x - u.x, bl.y - u.y);
      if (d < bd && d <= radius) { bd = d; best = bl; }
    }
  });
  return best as SimUnit | null;
}

export function weakestEnemy(b: Battle, u: SimUnit, radius = u.vision): SimUnit | null {
  let best: SimUnit | null = null, bestHp = Infinity, bd = Infinity;
  b.spatial.collectUnits(u.x, u.y, radius, _scratch);
  for (const e of _scratch) {
    if (e.factionId === u.factionId || e.hp <= 0) continue;
    if (e.def.stealth && e.stealthTimer > 0) continue;
    const hpFrac = e.hp / e.maxHp;
    const d = Math.hypot(e.x - u.x, e.y - u.y);
    if (hpFrac < bestHp - 1e-6 || (Math.abs(hpFrac - bestHp) < 1e-6 && d < bd)) { bestHp = hpFrac; best = e; bd = d; }
  }
  return best;
}

export function valueTarget(b: Battle, u: SimUnit, radius = u.vision): SimUnit | SimBuilding | null {
  // 高价值优先：统帅/精英 > 建筑 > 高威胁输出；同级取最近
  let best: SimUnit | SimBuilding | null = null;
  let bestScore = -Infinity, bd = Infinity;
  const consider = (e: SimUnit | SimBuilding, isB: boolean) => {
    if (e.factionId === u.factionId || e.hp <= 0) return;
    if (!isB && (e as SimUnit).def.stealth && (e as SimUnit).stealthTimer > 0) return;
    const def = UNIT_TYPES[(e as SimUnit).type];
    let s = def ? def.damage * 2 + def.hp / 10 : (e as SimBuilding).attackDamage * 2;
    if (!isB) {
      const cat = def?.category;
      if (cat === 'elite') s += 150;
      if ((e as SimUnit).type === 'commander') s += 120;
    } else s += 80;
    const d = Math.hypot(e.x - u.x, e.y - u.y);
    if (d > radius) return;
    if (s > bestScore + 1e-6 || (Math.abs(s - bestScore) < 1e-6 && d < bd)) { bestScore = s; best = e; bd = d; }
  };
  b.spatial.forEachCell(u.x, u.y, radius, (units, buildings) => {
    for (const e of units) consider(e, false);
    for (const bl of buildings) consider(bl, true);
  });
  return best;
}

export function injuredAlly(b: Battle, u: SimUnit, radius = u.vision * 2): SimUnit | null {
  let best: SimUnit | null = null, bestHp = Infinity, bd = Infinity;
  b.spatial.collectUnits(u.x, u.y, radius, _scratch);
  for (const a of _scratch) {
    if (a.factionId !== u.factionId || a === u || a.hp <= 0) continue;
    if (a.hp >= a.maxHp) continue;
    const hpFrac = a.hp / a.maxHp;
    const d = Math.hypot(a.x - u.x, a.y - u.y);
    if (hpFrac < bestHp - 1e-6 || (Math.abs(hpFrac - bestHp) < 1e-6 && d < bd)) { bestHp = hpFrac; best = a; bd = d; }
  }
  return best;
}

export function nearestOwnBuilding(b: Battle, fid: string, x: number, y: number, maxD = Infinity): SimBuilding | null {
  let best: SimBuilding | null = null, bd = maxD;
  for (const bl of b.buildings) {
    if (bl.factionId !== fid || bl.hp <= 0) continue;
    const d = Math.hypot(bl.x - x, bl.y - y);
    if (d < bd) { bd = d; best = bl; }
  }
  return best;
}

export function enemyCentroid(b: Battle, fid: string): { x: number; y: number } | null {
  let sx = 0, sy = 0, n = 0;
  for (const e of b.units) {
    if (e.hp <= 0 || e.factionId === fid) continue;
    sx += e.x; sy += e.y; n++;
  }
  return n ? { x: sx / n, y: sy / n } : null;
}

export function factionPower(b: Battle, fid: string): number {
  let p = 0;
  for (const u of b.unitsOf(fid)) p += u.hp + u.stamina;
  return p;
}

export function countByCategory(b: Battle, fid: string, out: Record<string, number>) {
  for (const k of ['infantry', 'cavalry', 'archery', 'magic', 'special', 'elite', 'nature', 'abyss', 'magma', 'void', 'player']) out[k] = out[k] ?? 0;
  for (const u of b.unitsOf(fid)) {
    const c = u.def.category;
    out[c] = (out[c] ?? 0) + 1;
  }
  return out;
}

export function threatByQuadrant(b: Battle, fid: string): [number, number, number, number] {
  const q: [number, number, number, number] = [0, 0, 0, 0];
  const mx = b.WORLD_W / 2, my = b.WORLD_H / 2;
  for (const e of b.units) {
    if (e.hp <= 0 || e.factionId === fid) continue;
    const p = e.hp + e.stamina;
    const i = e.x < mx ? 0 : 1, j = e.y < my ? 0 : 1;
    q[j * 2 + i]! += p;
  }
  return q;
}

export function strongestEnemyFaction(b: Battle, fid: string): string | null {
  let best: string | null = null, bp = -1;
  for (const f of b.factions) {
    if (f.id === fid) continue;
    const p = factionPower(b, f.id);
    if (p > bp) { bp = p; best = f.id; }
  }
  return best;
}
