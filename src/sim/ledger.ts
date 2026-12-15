import type { SimUnit } from '@/sim/unit';
import type { Battle } from '@/sim/battle';
import type { OrderId } from '@/data/strategies';

/**
 * 奖励账本 —— sim 与 RL 的接口：一边累计 PPO 奖励信号，一边累计战报统计。
 * 训练环境与实战对局共用同一份账本（在线学习）。
 * style=aggressive（进攻型）：强化杀伤/胜局信号、减轻阵亡惩罚，培育凶悍进攻风格。
 */
export type RewardStyle = 'balanced' | 'aggressive';

export const REWARD_PROFILES: Record<RewardStyle, {
  dmgDealtDiv: number; dmgTakenDiv: number; killBonus: number; deathPenalty: number;
}> = {
  balanced: { dmgDealtDiv: 90, dmgTakenDiv: 80, killBonus: 2, deathPenalty: -3 },
  aggressive: { dmgDealtDiv: 70, dmgTakenDiv: 110, killBonus: 3, deathPenalty: -2.2 },
};

export class RewardLedger {
  style: RewardStyle;
  /** 单兵奖励（key=uid），决策间隔内累积 */
  microRewards = new Map<number, number>();
  /** 宏观奖励（key=factionId），宏观步间隔内累积 */
  macroRewards = new Map<string, number>();
  /** 上次宏观决策时各阵营快照（供 Δ 奖励） */
  macroSnapshot = new Map<string, { units: number; territory: number; biomass: number; power: number }>();

  constructor(style: RewardStyle = 'aggressive') {
    this.style = style;
  }


  stats = {
    killsBy: {} as Record<string, number>,
    deathsBy: {} as Record<string, number>,
    dmgBy: {} as Record<string, number>,
    dmgTakenBy: {} as Record<string, number>,
    healsBy: {} as Record<string, number>,
    attacksBy: {} as Record<string, number>,
    ordersUsed: 0,
    reproductions: 0,
    researches: 0,
    eventsTriggered: 0,
  };

  private addMicro(uid: number, v: number) {
    this.microRewards.set(uid, (this.microRewards.get(uid) ?? 0) + v);
  }

  private addMacro(fid: string, v: number) {
    this.macroRewards.set(fid, (this.macroRewards.get(fid) ?? 0) + v);
  }

  attackCommitted(u: SimUnit, fd: number) {
    const k = u.factionId;
    this.stats.attacksBy[k] = (this.stats.attacksBy[k] ?? 0) + 1;
    void fd;
  }

  damageDealt(attacker: SimUnit, amt: number) {
    // 除以分母软化即时输出奖励，防止“无脑冲锋”梯度压过战术权衡（进攻型分母更小 → 更重进攻）
    this.addMicro(attacker.uid, amt / REWARD_PROFILES[this.style].dmgDealtDiv);
    const k = attacker.factionId;
    this.stats.dmgBy[k] = (this.stats.dmgBy[k] ?? 0) + amt;
  }

  damageTaken(u: SimUnit, amt: number) {
    this.addMicro(u.uid, -amt / REWARD_PROFILES[this.style].dmgTakenDiv);
    const k = u.factionId;
    this.stats.dmgTakenBy[k] = (this.stats.dmgTakenBy[k] ?? 0) + amt;
  }

  healCast(u: SimUnit, amt: number) {
    this.addMicro(u.uid, amt / 50);
    this.stats.healsBy[u.factionId] = (this.stats.healsBy[u.factionId] ?? 0) + amt;
  }

  unitDied(u: SimUnit, killer: SimUnit | null) {
    this.addMicro(u.uid, REWARD_PROFILES[this.style].deathPenalty);
    this.stats.deathsBy[u.factionId] = (this.stats.deathsBy[u.factionId] ?? 0) + 1;
    if (killer) {
      this.addMicro(killer.uid, REWARD_PROFILES[this.style].killBonus);
      this.stats.killsBy[killer.factionId] = (this.stats.killsBy[killer.factionId] ?? 0) + 1;
    }
  }

  orderIssued(fid: string, id: OrderId, fromNetwork: boolean) {
    if (id !== 'normal' && fromNetwork) this.stats.ordersUsed++;
  }

  reproduction(fid: string) {
    this.stats.reproductions++;
    this.addMacro(fid, 0.4);
  }

  /** 科技研发完成（鼓励使用体系的小信号；真正收益来自解锁后的战力提升） */
  research(fid: string) {
    this.stats.researches = (this.stats.researches ?? 0) + 1;
    this.addMacro(fid, 0.3);
  }

  /** 结算宏观 Δ 奖励（在每次宏观决策前调用，结算上一步到这一步的变化） */
  settleMacroDelta(b: Battle, fid: string) {
    const prev = this.macroSnapshot.get(fid);
    const units = b.unitsOf(fid);
    const power = units.reduce((s, u) => s + u.hp + u.stamina, 0);
    const share = b.occupation.share(fid);
    const f = b.factionState(fid);
    const cur = { units: units.length, territory: share.frac, biomass: f.biomass, power };
    if (prev) {
      const dUnits = cur.units - prev.units;
      const dTer = cur.territory - prev.territory;
      const dPow = (cur.power - prev.power) / 500;
      let r = dUnits * 0.5 + dTer * 10 + Math.max(-1, Math.min(1, dPow));
      // 部队规模维持奖励（分母防止爆兵刷分）
      r += Math.min(cur.units, 60) * 0.01;
      this.addMacro(fid, r);
    }
    this.macroSnapshot.set(fid, cur);
  }

  drainMicro(uid: number): number {
    const v = this.microRewards.get(uid) ?? 0;
    this.microRewards.set(uid, 0);
    return v;
  }

  drainMacro(fid: string): number {
    const v = this.macroRewards.get(fid) ?? 0;
    this.macroRewards.set(fid, 0);
    return v;
  }

  /** 回合终局奖励（胜负）——由 trainer/对局层调用 */
  terminalMicro(u: SimUnit, win: boolean) {
    this.addMicro(u.uid, win ? 8 : -4);
  }

  reset() {
    this.microRewards.clear();
    this.macroRewards.clear();
    this.macroSnapshot.clear();
    this.stats = {
      killsBy: {}, deathsBy: {}, dmgBy: {}, dmgTakenBy: {}, healsBy: {}, attacksBy: {},
      ordersUsed: 0, reproductions: 0, researches: 0, eventsTriggered: 0,
    };
  }
}
