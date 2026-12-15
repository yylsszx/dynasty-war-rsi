import { CONFIG } from '@/config/constants';
import { ORDERS, type OrderId } from '@/data/strategies';
import type { Battle } from '@/sim/battle';

/**
 * 统帅 —— 移植原版经验/等级/全军增益 getBuff 与八道战令。
 * 原版 Commander.update() 的战术判定/敌群聚类/阵型槽位被 RSI 宏观网络取代；
 * 自然选择的“淘汰/繁衍”机制保留在 Battle 中（类型选择同样交给网络）。
 */
export class Commander {
  factionId: string;
  level = 1;
  exp = 0;
  totalKills = 0;
  skillCooldown = 0;
  skillCooldown2 = 0;
  tactic = 'normal';

  constructor(factionId: string) {
    this.factionId = factionId;
  }

  addExp(amt: number, b: Battle) {
    this.exp += amt;
    this.totalKills++;
    const need = CONFIG.commanderExpBase + this.level * CONFIG.commanderExpGrowth;
    if (this.exp >= need && this.level < CONFIG.commanderMaxLevel) {
      this.level++;
      this.exp -= need;
      b.events.emit({ t: 'log', msg: `${b.factionName(this.factionId)}统帅晋升至 Lv.${this.level}！全军士气大振` });
    }
  }

  getBuff(): { atk: number; def: number; regen: number; spd: number } {
    const bonus = (this.level - 1) * CONFIG.leadershipPerLevel;
    let atk = CONFIG.leadershipAtkBonusBase + bonus;
    let def = CONFIG.leadershipDefBonusBase - bonus * 0.5;
    let regen = CONFIG.leadershipRegenBonusBase + bonus * 0.1;
    let spd = 1 + bonus * 0.03;
    if (this.level >= 5) { atk += 0.03; def -= 0.02; }
    if (this.level >= 10) { atk += 0.04; regen += 0.1; spd += 0.04; }
    if (this.level >= 15) { atk += 0.05; def -= 0.03; regen += 0.15; spd += 0.05; }
    return {
      atk: Math.min(1.7, atk),
      def: Math.max(0.65, def),
      regen: Math.min(0.7, regen),
      spd: Math.min(1.35, spd),
    };
  }

  orderDef(id: OrderId) {
    return ORDERS.find((o) => o.id === id)!;
  }

  canUse(id: OrderId): boolean {
    if (id === 'totalwar') return this.skillCooldown2 <= 0;
    return this.skillCooldown <= 0;
  }

  /** 发动战令（效果数值 100% 移植原版 useStrategicOrder） */
  useStrategicOrder(id: OrderId, b: Battle, fromNetwork: boolean): boolean {
    if (id === 'normal') return true;
    if (!this.canUse(id)) return false;
    const f = b.factionState(this.factionId);
    const my = b.unitsOf(this.factionId);
    const cd = 300;
    switch (id) {
      case 'assault':
        for (const u of my) { u.command = { type: 'assault', duration: cd }; u.applyBuff('speed', 1.2, 3); }
        b.events.emit({ t: 'log', msg: `${f.name}发动锋矢突击！` });
        this.skillCooldown = 180;
        break;
      case 'defend':
        for (const u of my) { u.command = { type: 'defend', duration: cd }; u.shield += 35; }
        b.events.emit({ t: 'log', msg: `${f.name}布下铁壁固守！` });
        this.skillCooldown = 180;
        break;
      case 'bombard': {
        const enemies = b.units.filter((u) => u.factionId !== this.factionId && u.hp > 0);
        if (enemies.length) {
          const target = b.rng.pick(enemies);
          for (let i = 0; i < 3; i++) {
            b.projectiles.spawn(
              {
                x: target.x - 20 + b.rng.float(0, 40), y: target.y - 20 + b.rng.float(0, 40),
                target, damage: 55, factionId: this.factionId, kind: 'magic', color: '#c8a96e',
              },
              b,
            );
          }
        }
        for (const u of my) u.command = { type: 'assault', duration: 200 };
        b.events.emit({ t: 'log', msg: `${f.name}发动火攻奇袭！` });
        this.skillCooldown = 180;
        break;
      }
      case 'supply': {
        let count = 0;
        for (const u of my) { u.stamina = Math.min(u.maxStamina, u.stamina + 50); count++; }
        b.events.emit({ t: 'log', msg: `${f.name}粮草辎重抵达，恢复 ${count} 个单位的耐力` });
        this.skillCooldown = 180;
        break;
      }
      case 'ambush':
        for (const u of my) {
          if (u.type === 'assassin' || u.type === 'specter' || u.type === 'shadowMage' || u.type === 'sniper') {
            u.command = { type: 'ambush', duration: cd };
            u.applyBuff('speed', 1.3, 4);
            u.applyBuff('damage', 1.3, 4);
          }
        }
        b.events.emit({ t: 'log', msg: `${f.name}布置伏击诱敌！` });
        this.skillCooldown = 200;
        break;
      case 'skirmish':
        for (const u of my) {
          if (u.def.category === 'cavalry' || u.baseSpeed >= 2.5) {
            u.command = { type: 'skirmish', duration: cd };
            u.applyBuff('speed', 1.5, 3.5);
            u.stamina = Math.min(u.maxStamina, u.stamina + 40);
          }
        }
        b.events.emit({ t: 'log', msg: `${f.name}发动游击袭扰！` });
        this.skillCooldown = 190;
        break;
      case 'totalwar':
        for (const u of my) {
          u.command = { type: 'totalwar', duration: 500 };
          u.applyBuff('damage', 1.35, 5);
          u.applyBuff('speed', 1.2, 5);
          u.shield += 50;
        }
        b.events.emit({ t: 'log', msg: `${f.name}发动全军总攻！` });
        this.skillCooldown2 = 350;
        this.skillCooldown = 200;
        break;
      case 'fortify':
        for (const u of my) {
          u.command = { type: 'fortify', duration: cd };
          u.applyBuff('defBonus', 1.4, 6);
          u.shield += 60;
          u.stamina = Math.min(u.maxStamina, u.stamina + 80);
        }
        for (const bl of b.buildings) {
          if (bl.factionId === this.factionId && bl.hp > 0) {
            bl.hp = Math.min(bl.maxHp, bl.hp + 80);
            bl.repair(40);
          }
        }
        b.events.emit({ t: 'log', msg: `${f.name}深沟高垒！` });
        this.skillCooldown = 220;
        break;
    }
    b.events.emit({ t: 'order', factionId: this.factionId, order: id });
    b.ledger.orderIssued(this.factionId, id, fromNetwork);
    // 玩家手动下达：1-3 tick 内错峰重决策，战令下一拍立即接管（极速响应）；
    // AI 宏观网络（fromNetwork=true）保持原节奏，不改变训练动态。
    if (!fromNetwork) {
      for (const u of my) u.decisionTimer = Math.min(u.decisionTimer, 1 + (u.uid % 3));
    }
    return true;
  }

  tick() {
    if (this.skillCooldown > 0) this.skillCooldown--;
    if (this.skillCooldown2 > 0) this.skillCooldown2--;
  }
}
