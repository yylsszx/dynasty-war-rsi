import type { Battle } from '@/sim/battle';
import type { SimUnit } from '@/sim/unit';
import { nearestEnemy, weakestEnemy, valueTarget, injuredAlly, factionPower } from '@/sim/queries';
import { CONFIG } from '@/config/constants';

/**
 * 单兵观测（120 维）—— RSI 微观网络的眼睛。
 * 布局见 docs/rl-design.md；所有量归一到约 [-1,1]。
 */
export const MICRO_OBS_DIM = 120;

const CAT_INDEX: Record<string, number> = {
  infantry: 0, cavalry: 1, archery: 2, magic: 3, special: 4,
  elite: 5, nature: 6, abyss: 7, magma: 8, void: 9, player: 10,
};

export function buildMicroObs(b: Battle, u: SimUnit, out: Float32Array): void {
  out.fill(0);
  const def = u.def;
  const hpFrac = u.hp / u.maxHp;
  const staFrac = u.stamina / u.maxStamina;

  // A 自身 (0-11)
  out[0] = hpFrac * 2 - 1;
  out[1] = staFrac * 2 - 1;
  out[2] = u.damage / 60;
  out[3] = u.defBonus - 1;
  out[4] = u.baseSpeed / 6;
  out[5] = u.range / 280;
  out[6] = u.level / 10;
  out[7] = u.size / 20;
  out[8] = u.vision / 350;
  out[9] = ((u.evolutions.ATK ?? 0) + (u.evolutions.DEF ?? 0) + (u.evolutions.SPD ?? 0)
    + (u.evolutions.HP ?? 0) + (u.evolutions.STA ?? 0) + (u.evolutions.SPC ?? 0)) / 5 / CONFIG.maxEvoLevel;
  out[10] = u.shield / Math.max(1, u.maxHp) * 2;
  out[11] = u.cooldown <= 1 && u.stamina >= u.attackCost ? 1 : 0;

  // B 角色独热 (12-21)
  out[12 + (CAT_INDEX[def.category] ?? 10)] = 1;

  // C 角色旗标 (22-29)
  out[22] = u.range >= 100 ? 1 : 0;
  out[23] = (def.healAlly ?? 0) > 0 ? 1 : 0;
  out[24] = u.baseSpeed >= 2.5 ? 1 : 0;
  out[25] = u.size >= 12 ? 1 : 0;
  out[26] = def.category === 'cavalry' ? 1 : 0;
  out[27] = def.category === 'elite' || def.category === 'special' ? 1 : 0;
  out[28] = def.selfDestruct ? 1 : 0;
  out[29] = def.damage <= 0 || def.speed === 0 ? 1 : 0;

  // D 战令独热 (30-37)
  if (u.command) {
    const t = u.command.type;
    if (t === 'assault') out[30] = 1;
    else if (t === 'defend') out[31] = 1;
    else if (t === 'fortify') out[32] = 1;
    else if (t === 'totalwar') out[33] = 1;
    else if (t === 'skirmish') out[34] = 1;
    else if (t === 'ambush') out[35] = 1;
  } else out[36] = 1;

  // E 状态 (37-46)
  out[37] = u.burnTimer > 0 ? 1 : 0;
  out[38] = u.freezeTimer > 0 ? 1 : 0;
  out[39] = u.confusedTimer > 0 ? 1 : 0;
  out[40] = u.danceTimer > 0 ? 1 : 0;
  out[41] = u.rootSlowTimer > 0 || u.slowAuraTimer > 0 ? 1 : 0;
  out[42] = def.stealth && u.stealthTimer > 0 ? 1 : 0;
  out[43] = u.markTimer > 0 ? 1 : 0;
  out[44] = u.burrowedTicks > 0 ? 1 : 0;
  out[45] = u.curseTimer > 0 ? 1 : 0;
  out[46] = u.terrorTimer > 0 ? 1 : 0;

  // F 地形独热 (47-52)
  const tid = b.terrain.at(u.x, u.y);
  const tIdx: Record<string, number> = { plain: 0, forest: 1, hill: 2, river: 3, building: 4, swamp: 5 };
  out[47 + (tIdx[tid] ?? 0)] = 1;

  // G 地形/阵地 (53-57)
  const tcfg = { plain: [1, 1], forest: [0.55, 1.4], hill: [0.7, 1.25], river: [0.2, 0.6], building: [0.45, 1.6], swamp: [0.35, 0.8] } as Record<string, [number, number]>;
  const tm = tcfg[tid] ?? [1, 1];
  out[53] = tm[0] - 1;
  out[54] = tm[1] - 1;
  out[55] = b.isFriendlyZone(u) ? 1 : 0;
  out[56] = u.fortifiedTicks > 0 ? 1 : 0;
  out[57] = u._commanderAuraTicks > 0 ? 1 : 0;

  // H 最近敌 (58-65)
  const ne = nearestEnemy(b, u);
  if (ne && ne.hp > 0) {
    const isB = ne._kind === 'building';
    const d = Math.hypot(ne.x - u.x, ne.y - u.y);
    const ang = Math.atan2(ne.y - u.y, ne.x - u.x) - u.facing;
    out[58] = Math.min(1, d / 400);
    out[59] = Math.sin(ang);
    out[60] = Math.cos(ang);
    out[61] = ne.hp / Math.max(1, ne.maxHp) * 2 - 1;
    out[62] = (isB ? 28 : (ne as SimUnit).damage) / 60;
    out[63] = isB ? 1 : 0;
    out[64] = !isB && ((ne as SimUnit).def.category === 'elite' || (ne as SimUnit).type === 'commander') ? 1 : 0;
    out[65] = 0;
  } else out[65] = 1;

  // I 最弱敌 (66-70)
  const we = weakestEnemy(b, u);
  if (we) {
    const d = Math.hypot(we.x - u.x, we.y - u.y);
    out[66] = Math.min(1, d / 400);
    out[67] = we.hp / we.maxHp * 2 - 1;
    out[68] = we.damage / 60;
    out[69] = 0;
    out[70] = 0;
  } else out[70] = 1;

  // J 高价值目标 (71-74)
  const vt = valueTarget(b, u);
  if (vt) {
    const d = Math.hypot(vt.x - u.x, vt.y - u.y);
    out[71] = Math.min(1, d / 400);
    out[72] = vt.hp / Math.max(1, vt.maxHp) * 2 - 1;
    out[73] = 0.5;
    out[74] = 0;
  } else out[74] = 1;

  // K 伤员 (75-78)
  const ward = injuredAlly(b, u);
  if (ward) {
    const d = Math.hypot(ward.x - u.x, ward.y - u.y);
    out[75] = Math.min(1, d / 800);
    out[76] = ward.hp / ward.maxHp * 2 - 1;
    out[77] = 0;
    out[78] = (def.healAlly ?? 0) > 0 && d <= u.range ? 1 : 0;
  } else out[77] = 1;

  // L 统帅 (79-82)
  const cmd = b.commanderUnit(u.factionId);
  if (cmd) {
    out[79] = Math.min(1, Math.hypot(cmd.x - u.x, cmd.y - u.y) / 800);
    out[80] = 1;
    out[81] = cmd.level / 15;
  }
  out[82] = u.fitness / 5;

  // M 扇区 (83-98)：以自身朝向为 0°，逆时针 8 扇区，半径 160
  const list = b.borrowScratchUnits();
  b.spatial.collectUnits(u.x, u.y, 160, list);
  for (const o of list) {
    if (o === u || o.hp <= 0) continue;
    let a = Math.atan2(o.y - u.y, o.x - u.x) - u.facing;
    while (a < 0) a += Math.PI * 2;
    const sector = Math.min(7, Math.floor((a / (Math.PI * 2)) * 8));
    if (o.factionId === u.factionId) out[91 + sector] = out[91 + sector]! + 1;
    else out[83 + sector] = out[83 + sector]! + 1;
  }
  for (let i = 83; i <= 98; i++) out[i] = Math.min(1, out[i]! / 6);

  // N 阵营态势 (99-106)
  const f = b.factionState(u.factionId);
  const myCount = b.unitsOf(u.factionId).length;
  const snap = b.factionSnapshot(u.factionId);
  void snap;
  const myPower = myCount ? b.unitsOf(u.factionId).reduce((s, x) => s + x.hp + x.stamina, 0) : 0;
  const enemyFids = b.factions.filter((x) => x.id !== u.factionId && !x.player).map((x) => x.id);
  let ePower = 0;
  for (const ef of enemyFids) ePower += factionPower(b, ef);
  const ratio = ePower > 0 ? Math.max(-3, Math.min(3, Math.log2((myPower + 1) / (ePower + 1)))) / 3 : 0;
  out[99] = Math.min(1, myCount / 100);
  out[100] = Math.min(1, f.biomass / 300);
  out[101] = ratio;
  out[102] = b.occupation.share(u.factionId).frac;
  out[103] = b.tickIndex / 7200;
  const rp = b.rallyPointOf(u.factionId);
  const rAng = Math.atan2(rp.y - u.y, rp.x - u.x) - u.facing;
  out[104] = Math.sin(rAng);
  out[105] = Math.cos(rAng);
  out[106] = Math.min(1, Math.hypot(rp.x - u.x, rp.y - u.y) / 1200);

  // O 近况 (107-114)
  out[107] = Math.min(1, u.cooldown / 25);
  out[108] = Math.min(1, u.harassTimer / 60);
  out[109] = Math.min(1, u.kills / 5);
  out[110] = Math.min(1, u._consecutiveKills / 3);
  out[111] = Math.min(1, u.evoPoints / 200);
  out[112] = Math.min(1, u.generation / 20);
  out[113] = u.elite ? 1 : 0;
  out[114] = u.mutant ? 1 : 0;

  // P 杂项 (115-119)
  out[115] = out[83]! + out[84]! + out[85]! + out[86]!; // 前方威胁密度
  out[116] = out[91]! + out[92]!;
  out[117] = u.lastActionId >= 0 ? u.lastActionId / 11 : 0;
  out[118] = hpFrac * staFrac;
  out[119] = 0;
}
