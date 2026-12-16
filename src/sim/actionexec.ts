import type { Battle } from '@/sim/battle';
import type { SimUnit } from '@/sim/unit';
import type { UnitTarget } from '@/sim/unit';
import { clamp } from '@/core/math';
import { nearestEnemy, weakestEnemy, valueTarget, injuredAlly, nearestOwnBuilding, enemyCentroid } from '@/sim/queries';

/**
 * 微动作执行器 —— RSI 网络给出动作 id，这里做“确定性执行”：
 * 选定该类目标 → 期望速度 → 惯性积分 → 出手。
 *
 * v1.4 丝滑行动三件套：
 * 1) 速度惯性模型：各动作产出“期望速度向量”，单位速度以加速度上限
 *    逐步逼近期望（起停滑行），彻底消除“全速↔急停”的二值顿挫；
 * 2) 交战阵位漂移：射程内不再原地罚站，而是以低速向理想阵位
 *    （距目标 range×0.8 的环带）持续微调，战线自然舒展、移动连续；
 * 3) 事件闪断决策：目标阵亡时立即标记重决策（受击闪断在 takeDamage），
 *    杜绝“守着尸体罚站 0.5s”的迟钝感。
 * 数值（冲锋/地形/耐力/分离力）沿用原版量级。
 */

export function tickAction(b: Battle, u: SimUnit) {
  if (u.hp <= 0 || u.playerControlled) return;
  const action = u.lastActionId < 0 ? 3 : u.lastActionId;
  const tid = b.terrain.at(u.x, u.y);
  const spd = u.effectiveSpeed(b, tid);
  const spdAbs = Math.abs(spd);
  const sgn = spd < 0 ? -1 : 1; // 混乱状态：背向目标移动（原版语义）
  let dvx = 0, dvy = 0;
  let attackTarget: UnitTarget = null;
  let wantAttack = true;
  const noOffense = u.def.damage <= 0 || u.def.speed === 0;

  const stR = u.stamina / u.maxStamina;
  const chargeTypes = u.type === 'knight' || u.type === 'heavyCavalry' || u.type === 'stormCavalry';

  // 目标有效性：阵亡 → 闪断重决策（极速反应，不守尸）
  let tgt = u.target && u.target.hp > 0 ? u.target : null;
  if (u.target && !tgt) u._decisionFlash = true;
  u.target = tgt;

  // —— 部曲协同（v2.0 军队整体大脑）：集火焦点 + 阵位锚点 ——
  const squad = b.squads.squadOf(u);
  const focus = squad?.focus ?? null;
  const focusAlive = !!focus && focus.hp > 0 && focus.factionId !== u.factionId;
  const focusDist = focusAlive ? Math.hypot(focus!.x - u.x, focus!.y - u.y) : Infinity;
  const adoptFocus = (): UnitTarget => {
    // 焦点采纳条件：在视野内，且不比当前目标远太多（集火但不盲追）
    if (!focusAlive || focusDist > u.vision * 1.15) return null;
    if (tgt && tgt.hp > 0) {
      const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
      if (focusDist > d * 1.35) return null;
    }
    u.target = focus as SimUnit;
    return u.target;
  };
  const anchor = squad?.leader && squad.leader.hp > 0
    ? { x: squad.leader.x, y: squad.leader.y }
    : squad?.anchor ?? null;

  /** 朝 (x,y) 以 speed 追加期望速度（考虑混乱反向） */
  const seek = (x: number, y: number, speed: number) => {
    const a = Math.atan2(y - u.y, x - u.x);
    dvx += Math.cos(a) * speed * sgn;
    dvy += Math.sin(a) * speed * sgn;
  };
  /** 离开 (x,y)（混乱时语义自动反转，故不走 seek 的负号） */
  const flee = (x: number, y: number, speed: number) => {
    const a = Math.atan2(u.y - y, u.x - x);
    dvx += Math.cos(a) * speed;
    dvy += Math.sin(a) * speed;
  };
  /** 交战阵位漂移（比例控制，无速度悬崖）：
   *  近战 — 距理想阵位（range×0.8）按误差比例缓压逼近，贴近才微退，保持进攻压力；
   *  远程 — 站桩输出为主，向理想环带缓慢游进 + 细微横移（画面保持"活"感，不拉大交战距离）。 */
  const jockey = (t: { x: number; y: number }, factor: number) => {
    const d = Math.hypot(t.x - u.x, t.y - u.y);
    const ideal = Math.max(14, u.range * 0.8);
    if (u.range < 60) {
      const off = (d - ideal) / 24;
      if (off > 0.02) seek(t.x, t.y, spdAbs * factor * Math.min(1, off));
      else if (off < -0.05) flee(t.x, t.y, spdAbs * factor * 0.5 * Math.min(1, -off));
    } else {
      if (d > ideal + 3) seek(t.x, t.y, spdAbs * factor * 0.4 * Math.min(1, (d - ideal) / 50));
      else {
        // 环带内细微横移（每单位固定侧向，不产生抖动）
        const lat = Math.atan2(u.y - t.y, u.x - t.x) + (Math.PI / 2) * u.flankSide;
        dvx += Math.cos(lat) * spdAbs * factor * 0.3;
        dvy += Math.sin(lat) * spdAbs * factor * 0.3;
      }
    }
  };

  switch (action) {
    case 0: case 1: case 2: {
      // 突进类：0 最近 / 1 最弱 / 2 高值（幕僚候选多数落在 0 —— 部曲焦点优先采纳）
      if (!tgt) {
        tgt = action === 0 ? (adoptFocus() ?? nearestEnemy(b, u)) : action === 1 ? weakestEnemy(b, u) : valueTarget(b, u);
        u.target = tgt;
      } else if (action === 0 && focusAlive && tgt !== focus) {
        // 已有目标：焦点更近且值得集火 → 采纳（部曲齐射）
        const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
        if (focusDist <= d * 1.2) { tgt = adoptFocus() ?? tgt; }
      }
      if (tgt) {
        const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
        // 自爆单位贴脸引爆
        if (u.def.selfDestruct && d < 15) { detonate(b, u, tgt as SimUnit); return; }
        if (d > u.range) {
          let ms = spdAbs;
          if (chargeTypes && d > 80 && stR > 0.5) ms *= u.def.chargeBonus ?? 1.5;
          seek(tgt.x, tgt.y, ms * 1.2);
        } else {
          attackTarget = tgt;
          jockey(tgt, 0.42); // 阵位微调：边打边挪，不再罚站
        }
      }
      break;
    }
    case 3: {
      // 阵守：射程内才打；没目标时向己方建筑靠拢；远离部曲锚点时向锚点归队（营阵凝聚）
      if (tgt) {
        const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
        if (d <= u.range) attackTarget = tgt;
        else {
          const nb = nearestOwnBuilding(b, u.factionId, u.x, u.y);
          if (nb && Math.hypot(nb.x - u.x, nb.y - u.y) > 30) seek(nb.x, nb.y, spdAbs * 0.6);
        }
      } else if (focusAlive && focusDist <= u.range) {
        // 无个体目标但部曲焦点在射程内 → 随队集火
        u.target = focus as SimUnit;
        attackTarget = u.target;
      } else {
        const nb = nearestOwnBuilding(b, u.factionId, u.x, u.y);
        if (nb && Math.hypot(nb.x - u.x, nb.y - u.y) > 30) seek(nb.x, nb.y, spdAbs * 0.6);
        else if (anchor && Math.hypot(anchor.x - u.x, anchor.y - u.y) > 85) seek(anchor.x, anchor.y, spdAbs * 0.45);
      }
      break;
    }
    case 4: {
      // 撤退：回本阵（停止距离随规模外扩，避免全员挤在基地一点）
      const base = b.getFactionBase(u.factionId);
      const stop = Math.min(80, 40 + Math.sqrt(b.unitsOf(u.factionId).length + 1) * 5);
      const d = Math.hypot(base.x - u.x, base.y - u.y);
      if (d > stop) seek(base.x, base.y, spdAbs);
      wantAttack = false;
      break;
    }
    case 5: {
      // 侧翼：先绕到侧面，再切入
      if (!tgt) { tgt = valueTarget(b, u) ?? nearestEnemy(b, u); u.target = tgt; }
      if (tgt) {
        const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
        if (d <= u.range * 1.2) u.flankReady = true;
        if (!u.flankReady) {
          const a = Math.atan2(tgt.y - u.y, tgt.x - u.x) + (Math.PI / 2) * u.flankSide;
          dvx += Math.cos(a) * spdAbs * 0.9 * sgn;
          dvy += Math.sin(a) * spdAbs * 0.9 * sgn;
        } else if (d > u.range) {
          seek(tgt.x, tgt.y, spdAbs);
        } else {
          attackTarget = tgt;
          jockey(tgt, 0.4);
        }
      }
      break;
    }
    case 6: {
      // 支援：治疗系奶最伤者；其余护航伤员并就近接敌
      const healer = (u.def.healAlly ?? 0) > 0;
      const ward = injuredAlly(b, u, healer ? u.range * 2 : 240);
      if (healer) {
        if (ward) {
          const d = Math.hypot(ward.x - u.x, ward.y - u.y);
          if (d <= u.range) { u.target = ward; attackTarget = ward; }
          else seek(ward.x, ward.y, spdAbs);
        }
      } else if (ward) {
        const d = Math.hypot(ward.x - u.x, ward.y - u.y);
        if (d > 50) seek(ward.x, ward.y, spdAbs);
        if (!tgt) tgt = nearestEnemy(b, u, u.range * 1.5);
        if (tgt && Math.hypot(tgt.x - u.x, tgt.y - u.y) <= u.range) attackTarget = tgt;
      }
      break;
    }
    case 7: {
      // 集结：向集结点/统帅靠拢（集结区随部队规模外扩，让多人集结自然散开成面而非挤成一点）
      const rp = b.rallyPointOf(u.factionId);
      const stop = Math.min(95, 25 + Math.sqrt(b.unitsOf(u.factionId).length + 1) * 7);
      const d = Math.hypot(rp.x - u.x, rp.y - u.y);
      if (d > stop) seek(rp.x, rp.y, spdAbs * 0.9);
      wantAttack = false;
      break;
    }
    case 8: {
      // 推进：压向敌军重心
      const c = enemyCentroid(b, u.factionId);
      if (c) {
        const d = Math.hypot(c.x - u.x, c.y - u.y);
        if (d > 60) seek(c.x, c.y, spdAbs);
      }
      if (tgt && Math.hypot(tgt.x - u.x, tgt.y - u.y) <= u.range) {
        attackTarget = tgt;
        jockey(tgt, 0.42);
      } else if (!tgt) { tgt = nearestEnemy(b, u, u.range * 1.2); if (tgt) attackTarget = tgt; }
      break;
    }
    case 9: {
      // 风筝：远兵保持射程带
      if (!tgt) { tgt = nearestEnemy(b, u); u.target = tgt; }
      if (tgt) {
        const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
        if (d < u.range * 0.75) flee(tgt.x, tgt.y, spdAbs);
        else if (d > u.range * 1.15) seek(tgt.x, tgt.y, spdAbs);
        else {
          attackTarget = tgt;
          jockey(tgt, 0.3);
        }
      }
      break;
    }
    case 10:
      // 按兵不动（远离锚点时缓慢归队，保持营阵而不散沙）
      if (anchor && Math.hypot(anchor.x - u.x, anchor.y - u.y) > 90) seek(anchor.x, anchor.y, spdAbs * 0.4);
      wantAttack = false;
      break;
    case 11: {
      // 游击：打一下就撤
      if (u.harassTimer > 0 && tgt) {
        flee(tgt.x, tgt.y, spdAbs * 1.1);
      } else {
        if (!tgt) { tgt = nearestEnemy(b, u); u.target = tgt; }
        if (tgt) {
          const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
          if (u.def.selfDestruct && d < 15) { detonate(b, u, tgt as SimUnit); return; }
          if (d > u.range) seek(tgt.x, tgt.y, spdAbs * 1.3);
          else {
            attackTarget = tgt;
            jockey(tgt, 0.45);
          }
        }
      }
      break;
    }
    default:
      break;
  }

  // —— 分离力（阵型空间）：友军硬重叠强排斥 + 环带软间距，留出队列间隙；
  // 敌军硬重叠弱排斥（半径更小，保证近战射程内始终够得着目标），
  // 杜绝“敌我搅成一坨/完全重叠”，交战时自然形成战线。——
  let sx = 0, sy = 0;
  const list = b.borrowScratchUnits();
  b.spatial.collectUnits(u.x, u.y, 40, list);
  for (const o of list) {
    if (o === u || o.hp <= 0) continue;
    const dx = u.x - o.x, dy = u.y - o.y;
    const d = Math.hypot(dx, dy);
    if (d < 0.001) {
      // 完全重叠：黄金角确定性推开（不用 RNG，保持同种子复现）
      const ga = u.uid * 2.39996323;
      sx += Math.cos(ga) * 1.6;
      sy += Math.sin(ga) * 1.6;
      continue;
    }
    const ally = o.factionId === u.factionId;
    const rr = (u.size + o.size) * (ally ? 1.35 : 0.92);
    if (d < rr) {
      const f = 1 - d / rr;            // 重叠越深推力越大（平方软特性，稳态微浮动 < 1px）
      const w = ally ? 3.2 : 2.4;
      sx += (dx / d) * f * f * w;
      sy += (dy / d) * f * f * w;
    } else if (ally && d < rr * 1.5) {
      // 软间距：环带内轻微互斥，队伍松散成阵而非人贴人
      const f = (d - rr) / (rr * 0.5); // 1 → 0 线性衰减
      sx += (dx / d) * f * 0.5;
      sy += (dy / d) * f * 0.5;
    }
  }
  const sepMag = Math.hypot(sx, sy);
  if (sepMag > 3.6) { sx = (sx / sepMag) * 3.6; sy = (sy / sepMag) * 3.6; }
  dvx += sx;
  dvy += sy;

  // —— 惯性积分：期望速度 → 加速度上限内逐步逼近（丝滑起停）——
  // 分离力附加少量加速度额度（拥挤推挤也平滑响应，杜绝单帧颠簸尖峰）
  const accel = Math.max(0.16, spdAbs * 0.34) + Math.min(0.45, sepMag * 0.25);
  u.vx += clamp(dvx - u.vx, -accel, accel);
  u.vy += clamp(dvy - u.vy, -accel, accel);

  // —— 位移结算 ——
  const moved = Math.hypot(u.vx, u.vy);
  if (moved > 0.02) {
    u.stamina = Math.max(0, u.stamina - u.moveCost * moved);
    u.facing = Math.atan2(u.vy, u.vx);
    u.x = clamp(u.x + u.vx, u.size, b.WORLD_W - u.size);
    u.y = clamp(u.y + u.vy, u.size, b.WORLD_H - u.size);
  } else {
    u.vx = 0; u.vy = 0;
  }

  // —— 出手 ——
  if (wantAttack && !noOffense && attackTarget && u.canAttack()) {
    const wasSpore = u.type === 'spore';
    u.attack(b, attackTarget);
    if (action === 11 && !wasSpore) u.harassTimer = 60;
    if (attackTarget && (attackTarget as SimUnit).factionId !== u.factionId) {
      b.diplomacy.handleAttackEvent(u.factionId, (attackTarget as SimUnit).factionId, b);
    }
  }
}

/** 自爆（原版 selfDestruct 分支） */
function detonate(b: Battle, u: SimUnit, tgt: SimUnit) {
  if (tgt.hp > 0) tgt.takeDamage(u.damage * 1.5, b, u);
  const list = b.borrowScratchUnits();
  b.spatial.collectUnits(u.x, u.y, 50, list);
  for (const e of list) {
    if (e.factionId === u.factionId || e.hp <= 0) continue;
    e.takeDamage(u.damage * 0.7, b, u);
  }
  b.events.emit({ t: 'particle', x: u.x, y: u.y, color: '#ff8833', speed: 5, life: 20, size: 6, count: 10 });
  u.processDeath(b, u);
}
