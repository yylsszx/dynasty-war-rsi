import type { Battle } from '@/sim/battle';
import type { FactionState } from '@/sim/faction';
import { UNIT_TYPES } from '@/data/units';
import { ORDERS } from '@/data/strategies';
import { CONFIG } from '@/config/constants';
import { TECH_CATEGORIES, TECH_MAX_TIER, TECH_TIER_COST } from '@/data/techtree';

/**
 * 统帅观测（150 维）—— RSI 宏观网络的眼睛：己方构成/经济/建筑/领地/敌方威胁/
 * 战令状态/繁衍菜单特征 + 科技树状态（六系阶数/可研发性/研发方向/敌方科技差）。
 * 菜单候选与亲本旗标让网络“看得见”抽卡池；科技位让网络统筹“爆兵 vs 攀科技”。
 */
export const MACRO_OBS_DIM = 150;

const CATS = ['infantry', 'cavalry', 'archery', 'magic', 'special', 'elite', 'nature', 'abyss', 'magma', 'void', 'player'];

export function buildMacroObs(
  b: Battle,
  f: FactionState,
  menu: string[],
  out: Float32Array,
  parentTypes: (string | null)[],
): void {
  out.fill(0);
  const fid = f.id;
  const my = b.unitsOf(fid);
  const snap = b.factionSnapshot(fid);

  // 己方构成 (0-10)
  for (const u of my) {
    const i = CATS.indexOf(u.def.category);
    if (i >= 0) out[i] = out[i]! + 1;
  }
  for (let i = 0; i <= 10; i++) out[i] = Math.min(1, out[i]! / 40);

  // 状态 (11-16)
  const hpSum = my.reduce((s, u) => s + u.hp, 0);
  const hpCap = my.reduce((s, u) => s + u.maxHp, 0);
  out[11] = hpCap ? (hpSum / hpCap) * 2 - 1 : 0;
  out[12] = Math.min(1, f.biomass / 300);
  const cmd = b.commanderOf(fid);
  out[13] = cmd ? cmd.level / 15 : 0;
  out[14] = cmd ? Math.min(1, cmd.exp / 200) : 0;
  out[15] = cmd ? Math.min(1, cmd.skillCooldown / 220) : 0;
  out[16] = cmd ? Math.min(1, cmd.skillCooldown2 / 350) : 0;

  // 建筑 (17-21)
  const bldCount: Record<string, number> = { tower: 0, barracks: 0, fortress: 0, catapult: 0, hospital: 0 };
  for (const bl of b.buildings) if (bl.factionId === fid) bldCount[bl.type] = (bldCount[bl.type] ?? 0) + 1;
  out[17] = Math.min(1, bldCount.tower! / 5);
  out[18] = Math.min(1, bldCount.barracks! / 5);
  out[19] = Math.min(1, bldCount.fortress! / 5);
  out[20] = Math.min(1, bldCount.catapult! / 5);
  out[21] = Math.min(1, bldCount.hospital! / 5);

  // 态势 (22-25)
  out[22] = b.occupation.share(fid).frac;
  out[23] = Math.min(1, my.length / 100);
  const myPower = my.reduce((s, u) => s + u.hp + u.stamina, 0);
  out[24] = Math.min(1, myPower / 2000);

  // 最强敌 (26-41)
  let strongest: string | null = null, bestP = -1;
  for (const other of b.factions) {
    if (other.id === fid || other.player) continue;
    const p = b.unitsOf(other.id).reduce((s, u) => s + u.hp + u.stamina, 0);
    if (p > bestP) { bestP = p; strongest = other.id; }
  }
  let eTotal = 0;
  if (strongest) {
    const emy = b.unitsOf(strongest);
    for (const u of emy) {
      const i = CATS.indexOf(u.def.category);
      if (i >= 0) out[26 + i] = out[26 + i]! + 1;
    }
    for (let i = 26; i <= 36; i++) out[i] = Math.min(1, out[i]! / 40);
    out[37] = Math.min(1, bestP / 2000);
    // 四象限威胁
    const q = [0, 0, 0, 0];
    for (const u of b.units) {
      if (u.hp <= 0 || u.factionId === fid) continue;
      eTotal += u.hp;
      const ix = u.x < b.WORLD_W / 2 ? 0 : 1, iy = u.y < b.WORLD_H / 2 ? 0 : 1;
      q[iy * 2 + ix]! += u.hp;
    }
    if (eTotal > 0) {
      out[38] = q[0]! / eTotal; out[39] = q[1]! / eTotal;
      out[40] = q[2]! / eTotal; out[41] = q[3]! / eTotal;
    }
  }

  // 时间相位 (42-46)
  const t = b.tickIndex;
  if (t < 1200) out[42] = 1;
  else if (t < 3600) out[43] = 1;
  else if (t < 6000) out[44] = 1;
  else out[45] = 1;
  out[46] = Math.min(1, t / 7200);

  // 当前战令 (47-55)
  const curOrder = f.lastOrder ?? 'normal';
  const oi = ORDERS.findIndex((o) => o.id === curOrder);
  out[47 + (oi >= 0 ? oi : 0)] = 1;

  // 集结 (56-65)
  if (f.rally) {
    const col = Math.min(2, Math.max(0, Math.floor((f.rally.x / b.WORLD_W) * 3)));
    const row = Math.min(2, Math.max(0, Math.floor((f.rally.y / b.WORLD_H) * 3)));
    out[56 + row * 3 + col] = 1;
    out[65] = 1;
  }

  // 繁衍门 (66-68)
  const gateOpen = menu.length > 0;
  out[66] = gateOpen ? 1 : 0;
  out[67] = menu.length / 12;
  out[68] = Math.min(1, (CONFIG.naturalSelection.reproductionCost) / 300); // 参考成本

  // 菜单特征 (69-128)：12×(hp/400, dmg/60, range/280, speed/6) + 亲本旗标
  for (let m = 0; m < 12; m++) {
    const type = menu[m];
    if (!type) continue;
    const d = UNIT_TYPES[type];
    if (!d) continue;
    out[69 + m] = Math.min(1, d.hp / 400);
    out[81 + m] = Math.min(1, d.damage / 60);
    out[93 + m] = Math.min(1, d.range / 280);
    out[105 + m] = Math.min(1, d.speed / 6);
    const isParent = type === parentTypes[0] || type === parentTypes[1];
    out[117 + m] = isParent ? 1 : 0;
  }

  // 备用 (129-135)
  out[129] = snap.atk - 1;
  out[130] = 1 - snap.def;
  out[131] = Math.min(1, b.ledger.stats.reproductions / 50);
  out[132] = Math.min(1, (b.ledger.stats.killsBy[fid] ?? 0) / 50);
  out[133] = Math.min(1, (b.ledger.stats.deathsBy[fid] ?? 0) / 50);

  // 科技树 (136-149)
  // 六系阶数 (136-141)
  for (let i = 0; i < 6; i++) {
    out[136 + i] = (f.tech.tiers[TECH_CATEGORIES[i]!] ?? 0) / TECH_MAX_TIER;
  }
  // 六系下一阶可负担性（满阶为0） (142-147)
  for (let i = 0; i < 6; i++) {
    const tier = f.tech.tiers[TECH_CATEGORIES[i]!] ?? 0;
    out[142 + i] = tier >= TECH_MAX_TIER ? 0 : (f.biomass >= TECH_TIER_COST[tier]! ? 1 : 0);
  }
  // 当前研发方向（0=暂停）(148)
  out[148] = f.tech.focus ? (TECH_CATEGORIES.indexOf(f.tech.focus as (typeof TECH_CATEGORIES)[number]) + 1) / 6 : 0;
  // 敌方科技领先度（最强敌六系总阶差 / 12）(149)
  let enemyTech = -Infinity;
  for (const other of b.factions) {
    if (other.id === fid || other.wild || other.player) continue;
    const s = TECH_CATEGORIES.reduce((acc, c) => acc + (other.tech.tiers[c] ?? 0), 0);
    if (s > enemyTech) enemyTech = s;
  }
  const myTechSum = TECH_CATEGORIES.reduce((acc, c) => acc + (f.tech.tiers[c] ?? 0), 0);
  out[149] = Math.max(-1, Math.min(1, (enemyTech === -Infinity ? 0 : enemyTech - myTechSum) / 12));
}
