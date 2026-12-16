import type { Battle, MacroDecision } from '@/sim/battle';
import type { FactionState } from '@/sim/faction';
import type { SimUnit } from '@/sim/unit';
import { Recorder, actMicroGuided, actMacroGuided } from '@/rl/brain';
import type { Brain } from '@/rl/brain';
import { staffMicroCandidates, staffArmyDecision, type Doctrine } from '@/sim/staff';

/**
 * 幕僚混合智能（v2.0 核心修正）—— "网络是天赋，幕僚是兵法"。
 *
 * 病灶：此前网络在 12 个微动作上裸奔（在线学习还随机采样），
 *       表现不如预设规则；且单兵各自为战，军队没有整体大脑。
 *
 * 药方（三档 AI 模式，默认混合）：
 *  - hybrid 混合增强：幕僚按兵种角色/军团态势给出"合法且 sensible"的候选集，
 *    网络只在候选集内精调（τ=0.55 温度 softmax）。
 *    记录时 logp 与掩码同源 → PPO 严格同策略，在线学习不脏数据。
 *    网络未达标（microSteps < NN_READY_STEPS）自动退化为纯幕僚 → 永不比规则差。
 *  - staff 纯幕僚：完全规则驱动（确定性，最稳）。
 *  - network 纯网络：完全交给 RSI 网络（原行为，供对照/研究）。
 */

export type AiMode = 'hybrid' | 'staff' | 'network';

/** 网络出师门槛：微观决策步数不足时不让网络主政（幕僚兜底） */
export const NN_READY_STEPS = 120_000;

/** 引导温度：τ<1 收敛分布（更果断；候选集本身已保证不犯傻） */
const GUIDE_TEMP = 0.55;

export class HybridHooks extends Recorder {
  private aiMode: AiMode;
  private nnReady: boolean;

  constructor(brain: Brain, prefix: number, mode: 'train' | 'deploy' | 'deploy-record', aiMode: AiMode) {
    super(brain, prefix, mode);
    this.aiMode = aiMode;
    this.nnReady = brain.metrics.microSteps >= NN_READY_STEPS;
  }

  override micro(b: Battle, u: SimUnit): number | null {
    if (u.playerControlled) return 3;
    if (this.aiMode === 'network') return super.micro(b, u);
    // 纯幕僚 / 网络未出师：规则兜底，不记录（行为策略 ≠ 网络策略）
    if (this.aiMode === 'staff' || !this.nnReady) {
      return staffMicroCandidates(b, u)[0] ?? 3;
    }
    // 混合增强：幕僚候选集 + 网络精调
    const cands = staffMicroCandidates(b, u);
    const res = actMicroGuided(this.microBundle, b, u, cands, GUIDE_TEMP, this.stochastic, this.rng);
    if (!res) return cands[0] ?? 3;
    this.recordGuidedMicro(b, u, res);
    u.nnLast = {
      obs: new Float32Array(res.obsNorm),
      probs: new Float32Array(res.probs),
      value: res.value,
      action: res.action,
      evoDir: null,
      atTick: b.tickIndex,
    };
    return res.action;
  }

  override macro(b: Battle, f: FactionState, menu: string[]): MacroDecision | null {
    if (!f.managed) return null;
    if (this.aiMode === 'network') return super.macro(b, f, menu);
    const plan = staffArmyDecision(b, f, menu);
    if (this.aiMode === 'staff' || !this.nnReady) {
      return { stance: plan.order, rally: plan.rally, repro: plan.repro, tech: plan.tech };
    }
    // 混合增强：幕僚定框架（方略/集结扇区邻域/研发候选），网络在其中精调
    const rallyNeighbors = new Set<number>([plan.rally]);
    const col = plan.rally % 3, row = Math.floor(plan.rally / 3);
    if (col > 0) rallyNeighbors.add(plan.rally - 1);
    if (col < 2) rallyNeighbors.add(plan.rally + 1);
    if (row > 0) rallyNeighbors.add(plan.rally - 3);
    if (row < 2) rallyNeighbors.add(plan.rally + 3);
    const guide = {
      stances: plan.order === 0 ? [0, 1, 2] : [plan.order, 0],
      rallies: [...rallyNeighbors],
      techs: [plan.tech, 0],
    };
    const res = actMacroGuided(this.macroBundle, b, f, menu, guide, GUIDE_TEMP, this.stochastic, this.rng);
    if (!res) return { stance: plan.order, rally: plan.rally, repro: plan.repro, tech: plan.tech };
    this.recordGuidedMacro(b, f, res);
    return { stance: res.stance, rally: res.rally, repro: res.repro, tech: res.tech };
  }
}

/** 供 UI 展示当前 AI 模式与网络出师状态 */
export function nnReadyOf(brain: Brain): boolean {
  return brain.metrics.microSteps >= NN_READY_STEPS;
}

export type { Doctrine };
