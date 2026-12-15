import type { Battle } from '@/sim/battle';
import type { SimUnit } from '@/sim/unit';
import type { UnitTarget } from '@/sim/unit';
import { clamp } from '@/core/math';
import { nearestEnemy, weakestEnemy, valueTarget, injuredAlly, nearestOwnBuilding, enemyCentroid } from '@/sim/queries';

/**
 * 微动作执行器 —— RSI 网络给出动作 id，这里做“确定性执行”：
 * 选定该类目标 → 移动/攻击/位移结算（数值全部沿用原版：冲锋、地形、分离力、耐力消耗）。
 * 每 tick 调用一次（决策只更新动作 id 与目标引用）。
 */
export function tickAction(b: Battle, u: SimUnit) {
  if (u.hp <= 0 || u.playerControlled) return;
  const action = u.lastActionId < 0 ? 3 : u.lastActionId;
  const tid = b.terrain.at(u.x, u.y);
  const spd = u.effectiveSpeed(b, tid);
  let tx = u.x, ty = u.y;
  let attackTarget: UnitTarget = null;
  let wantAttack = true;
  const noOffense = u.def.damage <= 0 || u.def.speed === 0;

  const stR = u.stamina / u.maxStamina;
  const chargeTypes = u.type === 'knight' || u.type === 'heavyCavalry' || u.type === 'stormCavalry';

  // 目标有效性检查
  let tgt = u.target && u.target.hp > 0 ? u.target : null;
  if (!tgt) tgt = null;
  u.target = tgt;

  switch (action) {
    case 0: case 1: case 2: {
      // 突进类：0 最近 / 1 最弱 / 2 高值
      if (!tgt) {
        tgt = action === 0 ? nearestEnemy(b, u) : action === 1 ? weakestEnemy(b, u) : valueTarget(b, u);
        u.target = tgt;
      }
      if (tgt) {
        const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
        // 自爆单位贴脸引爆
        if (u.def.selfDestruct && d < 15) { detonate(b, u, tgt as SimUnit); return; }
        if (d > u.range) {
          let ms = spd;
          if (chargeTypes && d > 80 && stR > 0.5) ms *= u.def.chargeBonus ?? 1.5;
          const a = Math.atan2(tgt.y - u.y, tgt.x - u.x);
          tx = u.x + Math.cos(a) * ms * 1.2;
          ty = u.y + Math.sin(a) * ms * 1.2;
        } else attackTarget = tgt;
      }
      break;
    }
    case 3: {
      // 阵守：原地，射程内才打；没目标时向己方建筑靠拢
      if (tgt) {
        const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
        if (d <= u.range) attackTarget = tgt;
        else {
          const nb = nearestOwnBuilding(b, u.factionId, u.x, u.y);
          if (nb && Math.hypot(nb.x - u.x, nb.y - u.y) > 30) {
            const a = Math.atan2(nb.y - u.y, nb.x - u.x);
            tx = u.x + Math.cos(a) * spd * 0.6;
            ty = u.y + Math.sin(a) * spd * 0.6;
          }
        }
      } else {
        const nb = nearestOwnBuilding(b, u.factionId, u.x, u.y);
        if (nb && Math.hypot(nb.x - u.x, nb.y - u.y) > 30) {
          const a = Math.atan2(nb.y - u.y, nb.x - u.x);
          tx = u.x + Math.cos(a) * spd * 0.6;
          ty = u.y + Math.sin(a) * spd * 0.6;
        }
      }
      break;
    }
    case 4: {
      // 撤退：回本阵
      const base = b.getFactionBase(u.factionId);
      const d = Math.hypot(base.x - u.x, base.y - u.y);
      if (d > 40) {
        const a = Math.atan2(base.y - u.y, base.x - u.x);
        tx = u.x + Math.cos(a) * spd;
        ty = u.y + Math.sin(a) * spd;
      }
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
          tx = u.x + Math.cos(a) * spd * 0.9;
          ty = u.y + Math.sin(a) * spd * 0.9;
        } else if (d > u.range) {
          const a = Math.atan2(tgt.y - u.y, tgt.x - u.x);
          tx = u.x + Math.cos(a) * spd;
          ty = u.y + Math.sin(a) * spd;
        } else attackTarget = tgt;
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
          else {
            const a = Math.atan2(ward.y - u.y, ward.x - u.x);
            tx = u.x + Math.cos(a) * spd;
            ty = u.y + Math.sin(a) * spd;
          }
        }
      } else if (ward) {
        const d = Math.hypot(ward.x - u.x, ward.y - u.y);
        if (d > 50) {
          const a = Math.atan2(ward.y - u.y, ward.x - u.x);
          tx = u.x + Math.cos(a) * spd;
          ty = u.y + Math.sin(a) * spd;
        }
        if (!tgt) tgt = nearestEnemy(b, u, u.range * 1.5);
        if (tgt && Math.hypot(tgt.x - u.x, tgt.y - u.y) <= u.range) attackTarget = tgt;
      }
      break;
    }
    case 7: {
      // 集结：向集结点/统帅靠拢
      const rp = b.rallyPointOf(u.factionId);
      const d = Math.hypot(rp.x - u.x, rp.y - u.y);
      if (d > 25) {
        const a = Math.atan2(rp.y - u.y, rp.x - u.x);
        tx = u.x + Math.cos(a) * spd * 0.9;
        ty = u.y + Math.sin(a) * spd * 0.9;
      }
      wantAttack = false;
      break;
    }
    case 8: {
      // 推进：压向敌军重心
      const c = enemyCentroid(b, u.factionId);
      if (c) {
        const d = Math.hypot(c.x - u.x, c.y - u.y);
        if (d > 60) {
          const a = Math.atan2(c.y - u.y, c.x - u.x);
          tx = u.x + Math.cos(a) * spd;
          ty = u.y + Math.sin(a) * spd;
        }
      }
      if (tgt && Math.hypot(tgt.x - u.x, tgt.y - u.y) <= u.range) attackTarget = tgt;
      else if (!tgt) { tgt = nearestEnemy(b, u, u.range * 1.2); if (tgt) attackTarget = tgt; }
      break;
    }
    case 9: {
      // 风筝：远兵保持射程带
      if (!tgt) { tgt = nearestEnemy(b, u); u.target = tgt; }
      if (tgt) {
        const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
        if (d < u.range * 0.75) {
          const a = Math.atan2(u.y - tgt.y, u.x - tgt.x);
          tx = u.x + Math.cos(a) * spd;
          ty = u.y + Math.sin(a) * spd;
        } else if (d > u.range * 1.15) {
          const a = Math.atan2(tgt.y - u.y, tgt.x - u.x);
          tx = u.x + Math.cos(a) * spd;
          ty = u.y + Math.sin(a) * spd;
        } else attackTarget = tgt;
      }
      break;
    }
    case 10:
      // 按兵不动
      wantAttack = false;
      break;
    case 11: {
      // 游击：打一下就撤
      if (u.harassTimer > 0 && tgt) {
        const a = Math.atan2(u.y - tgt.y, u.x - tgt.x);
        tx = u.x + Math.cos(a) * spd * 1.1;
        ty = u.y + Math.sin(a) * spd * 1.1;
      } else {
        if (!tgt) { tgt = nearestEnemy(b, u); u.target = tgt; }
        if (tgt) {
          const d = Math.hypot(tgt.x - u.x, tgt.y - u.y);
          if (u.def.selfDestruct && d < 15) { detonate(b, u, tgt as SimUnit); return; }
          if (d > u.range) {
            const a = Math.atan2(tgt.y - u.y, tgt.x - u.x);
            tx = u.x + Math.cos(a) * spd * 1.3;
            ty = u.y + Math.sin(a) * spd * 1.3;
          } else attackTarget = tgt;
        }
      }
      break;
    }
    default:
      break;
  }

  // —— 分离力（原版：仅同阵营）——
  let sx = 0, sy = 0;
  const sepR = u.size * 3.5;
  const list = b.borrowScratchUnits();
  b.spatial.collectUnits(u.x, u.y, sepR, list);
  for (const o of list) {
    if (o === u || o.factionId !== u.factionId || o.hp <= 0) continue;
    const d = Math.hypot(o.x - u.x, o.y - u.y);
    if (d < sepR && d > 0.001) {
      const a = Math.atan2(u.y - o.y, u.x - o.x);
      const force = (sepR - d) / sepR;
      sx += Math.cos(a) * force * 2;
      sy += Math.sin(a) * force * 2;
    }
  }
  tx += sx; ty += sy;

  // —— 位移结算（原版流程）——
  const moved = Math.hypot(tx - u.x, ty - u.y);
  if (moved > 0.1) {
    u.stamina = Math.max(0, u.stamina - u.moveCost * moved);
    u.facing = Math.atan2(ty - u.y, tx - u.x);
    u.x = clamp(tx, u.size, b.WORLD_W - u.size);
    u.y = clamp(ty, u.size, b.WORLD_H - u.size);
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
