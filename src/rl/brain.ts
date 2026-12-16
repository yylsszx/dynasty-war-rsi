import { ActorCriticNet, SingleScratch, type HeadSpec } from '@/rl/nn';
import { RunningMeanStd } from '@/rl/normalizer';
import { RolloutBuffer } from '@/rl/buffer';
import { Adam, paramPairsOf, type ParamPair } from '@/rl/optim';
import { defaultPpoHyper, ppoUpdateMacro, ppoUpdateMicro, type PpoHyper, type PpoMetrics } from '@/rl/ppo';
import { maskedSoftmaxInto, catLogProb, catSample, catArgmaxMasked } from '@/rl/dist';
import { buildMicroObs, MICRO_OBS_DIM } from '@/rl/obs-micro';
import { buildMacroObs, MACRO_OBS_DIM } from '@/rl/obs-macro';
import { MICRO_ACTIONS } from '@/sim/microactions';
import { Rng } from '@/core/rng';
import type { AgentHooks, Battle } from '@/sim/battle';
import type { FactionState } from '@/sim/faction';
import type { SimUnit } from '@/sim/unit';
import type { RewardStyle } from '@/sim/ledger';
import { TECH_CATEGORIES, TECH_MAX_TIER } from '@/data/techtree';

/**
 * RSI 大脑 —— 双层自学习核心：
 *   微观网络（120→128→128→[策略12|价值1|进化6]）
 *   宏观网络（150→128→128→[战令9|集结9|繁衍12|研发7|价值1]）
 * 含：观测归一化、轨迹记录（Recorder）、PPO 在线更新、冠军晋级（league 见 rl/league.ts）。
 */

export interface PolicyBundle {
  net: ActorCriticNet;
  norm: RunningMeanStd;
  scratch: SingleScratch;
  obsRaw: Float32Array;
  obsNorm: Float32Array;
  /** 24 字节：微[0..11]策略 [12..17]进化；宏[0..11]繁衍 [12..18]研发 */
  mask16: Uint8Array;
  probs: Float32Array;
  _pS?: Float32Array;
  _pR?: Float32Array;
  _pP?: Float32Array;
  _pT?: Float32Array;
}

export function makeBundle(net: ActorCriticNet, dim: number, _seed: number): PolicyBundle {
  return {
    net,
    norm: new RunningMeanStd(dim),
    scratch: new SingleScratch(),
    obsRaw: new Float32Array(dim),
    obsNorm: new Float32Array(dim),
    mask16: new Uint8Array(24),
    probs: new Float32Array(64),
  };
}

// ————————————————— 微观决策 —————————————————

/** 用指定 bundle 决策一个单兵动作（stochastic=false → argmax） */
export function actMicro(
  bundle: PolicyBundle,
  b: Battle,
  u: SimUnit,
  stochastic: boolean,
  sampleRng: Rng,
): { action: number; logp: number; value: number; probs: Float32Array; obsNorm: Float32Array } {
  buildMicroObs(b, u, bundle.obsRaw);
  bundle.norm.transformInto(bundle.obsRaw, bundle.obsNorm);
  bundle.net.forwardSingle(bundle.obsNorm, bundle.scratch);
  const H = bundle.net.headTotal;
  const pOff = bundle.net.headOffset[0]!;
  const vOff = bundle.net.headOffset[1]!;
  // 动作掩码（风筝仅远程）
  bundle.mask16.fill(0);
  for (const a of MICRO_ACTIONS) bundle.mask16[a.id] = a.mask(u) ? 1 : 0;
  maskedSoftmaxInto(bundle.scratch.head, pOff, 12, bundle.mask16, 0, bundle.probs, 0);
  const action = stochastic ? catSample(bundle.probs, 0, 12, sampleRng) : catArgmaxMasked(bundle.scratch.head, pOff, 12, bundle.mask16, 0);
  const logp = catLogProb(bundle.probs, 0, action);
  const value = bundle.scratch.head[vOff]!;
  void H;
  return { action, logp, value, probs: bundle.probs.subarray(0, 12), obsNorm: bundle.obsNorm };
}

/** 进化方向决策（辅助头） */
export function actEvolution(
  bundle: PolicyBundle,
  b: Battle,
  u: SimUnit,
  mask: number[],
  stochastic: boolean,
  sampleRng: Rng,
): { dir: number; logp: number; value: number } {
  buildMicroObs(b, u, bundle.obsRaw);
  bundle.norm.transformInto(bundle.obsRaw, bundle.obsNorm);
  bundle.net.forwardSingle(bundle.obsNorm, bundle.scratch);
  const eOff = bundle.net.headOffset[2]!;
  const vOff = bundle.net.headOffset[1]!;
  bundle.mask16.fill(0);
  for (let i = 0; i < 6; i++) bundle.mask16[12 + i] = mask[i] === 1 ? 1 : 0;
  const probs = bundle.probs;
  maskedSoftmaxInto(bundle.scratch.head, eOff, 6, bundle.mask16, 12, probs, 0);
  const dir = stochastic ? catSample(probs, 0, 6, sampleRng) : catArgmaxMasked(bundle.scratch.head, eOff, 6, bundle.mask16, 12);
  const logp = catLogProb(probs, 0, dir);
  return { dir, logp, value: bundle.scratch.head[vOff]! };
}

// ————————————————— 宏观决策 —————————————————
/** 幕僚引导微决策：候选集（幕僚合法动作）内做温度 softmax。
 *  返回的 mask 供 PPO 记录（行为策略 = 候选集掩码分布，同种子可复现）。 */
export function actMicroGuided(
  bundle: PolicyBundle,
  b: Battle,
  u: SimUnit,
  candidates: number[],
  temperature: number,
  stochastic: boolean,
  sampleRng: Rng,
): { action: number; logp: number; value: number; probs: Float32Array; obsNorm: Float32Array; mask: Uint8Array } | null {
  // 候选与动作原生掩码求交（去重、越界剔除）
  bundle.mask16.fill(0);
  let any = false;
  for (const a of candidates) {
    if (a < 0 || a > 11) continue;
    if (!MICRO_ACTIONS[a]!.mask(u)) continue;
    if (bundle.mask16[a] === 1) continue;
    bundle.mask16[a] = 1;
    any = true;
  }
  if (!any) return null;
  buildMicroObs(b, u, bundle.obsRaw);
  bundle.norm.transformInto(bundle.obsRaw, bundle.obsNorm);
  bundle.net.forwardSingle(bundle.obsNorm, bundle.scratch);
  const pOff = bundle.net.headOffset[0]!;
  const vOff = bundle.net.headOffset[1]!;
  maskedSoftmaxInto(bundle.scratch.head, pOff, 12, bundle.mask16, 0, bundle.probs, 0, temperature);
  const action = stochastic
    ? catSample(bundle.probs, 0, 12, sampleRng)
    : catArgmaxMasked(bundle.scratch.head, pOff, 12, bundle.mask16, 0);
  const logp = catLogProb(bundle.probs, 0, action);
  return {
    action, logp,
    value: bundle.scratch.head[vOff]!,
    probs: bundle.probs.subarray(0, 12),
    obsNorm: bundle.obsNorm,
    mask: new Uint8Array(bundle.mask16),
  };
}

export interface MacroActResult {
  stance: number; rally: number; repro: number; tech: number;
  logp: number; value: number;
  probsS: Float32Array; probsR: Float32Array; probsP: Float32Array; probsT: Float32Array;
}

export function actMacro(
  bundle: PolicyBundle,
  b: Battle,
  f: FactionState,
  menu: string[],
  stochastic: boolean,
  sampleRng: Rng,
): MacroActResult {
  const parents: (string | null)[] = [menu[0] ?? null, menu[1] ?? null];
  buildMacroObs(b, f, menu, bundle.obsRaw, parents);
  bundle.norm.transformInto(bundle.obsRaw, bundle.obsNorm);
  bundle.net.forwardSingle(bundle.obsNorm, bundle.scratch);
  const sOff = bundle.net.headOffset[0]!;
  const rOff = bundle.net.headOffset[1]!;
  const pOff = bundle.net.headOffset[2]!;
  const tOff = bundle.net.headOffset[3]!;
  const vOff = bundle.net.headOffset[4]!;
  // 掩码：[0..11] 繁衍菜单；[12..18] 研发（0=暂停，1..6=六系，满阶掩除）
  bundle.mask16.fill(0);
  const menuLen = Math.min(12, menu.length);
  for (let i = 0; i < menuLen; i++) bundle.mask16[i] = 1;
  bundle.mask16[12] = 1;
  for (let i = 0; i < 6; i++) {
    const cat = TECH_CATEGORIES[i]!;
    bundle.mask16[13 + i] = (f.tech.tiers[cat] ?? 0) < TECH_MAX_TIER ? 1 : 0;
  }
  const bufS = bundle._pS ?? (bundle._pS = new Float32Array(9));
  const bufR = bundle._pR ?? (bundle._pR = new Float32Array(9));
  const bufP = bundle._pP ?? (bundle._pP = new Float32Array(12));
  const bufT = bundle._pT ?? (bundle._pT = new Float32Array(7));
  maskedSoftmaxInto(bundle.scratch.head, sOff, 9, null, 0, bufS, 0);
  maskedSoftmaxInto(bundle.scratch.head, rOff, 9, null, 0, bufR, 0);
  maskedSoftmaxInto(bundle.scratch.head, pOff, 12, bundle.mask16, 0, bufP, 0);
  maskedSoftmaxInto(bundle.scratch.head, tOff, 7, bundle.mask16, 12, bufT, 0);
  const stance = stochastic ? catSample(bufS, 0, 9, sampleRng) : catArgmaxMasked(bundle.scratch.head, sOff, 9, null, 0);
  const rally = stochastic ? catSample(bufR, 0, 9, sampleRng) : catArgmaxMasked(bundle.scratch.head, rOff, 9, null, 0);
  const repro = menuLen > 0
    ? (stochastic ? catSample(bufP, 0, 12, sampleRng) : catArgmaxMasked(bundle.scratch.head, pOff, 12, bundle.mask16, 0))
    : 0;
  const tech = stochastic ? catSample(bufT, 0, 7, sampleRng) : catArgmaxMasked(bundle.scratch.head, tOff, 7, bundle.mask16, 12);
  const logp = catLogProb(bufS, 0, stance) + catLogProb(bufR, 0, rally)
    + (menuLen > 0 ? catLogProb(bufP, 0, repro) : 0) + catLogProb(bufT, 0, tech);
  return {
    stance, rally, repro: Math.min(repro, Math.max(0, menuLen - 1)), tech,
    logp, value: bundle.scratch.head[vOff]!,
    probsS: bufS, probsR: bufR, probsP: bufP, probsT: bufT,
  };
}

// ————————————————— Brain —————————————————

/** 幕僚引导宏观决策：各动作头在幕僚候选集内温度 softmax。
 *  guide：stances/rallies/techs 为候选索引数组（repro 始终用繁衍菜单全集）。 */
export function actMacroGuided(
  bundle: PolicyBundle,
  b: Battle,
  f: FactionState,
  menu: string[],
  guide: { stances: number[]; rallies: number[]; techs: number[] },
  temperature: number,
  stochastic: boolean,
  sampleRng: Rng,
): MacroActResult & { mask: Uint8Array } | null {
  const parents: (string | null)[] = [menu[0] ?? null, menu[1] ?? null];
  buildMacroObs(b, f, menu, bundle.obsRaw, parents);
  bundle.norm.transformInto(bundle.obsRaw, bundle.obsNorm);
  bundle.net.forwardSingle(bundle.obsNorm, bundle.scratch);
  const sOff = bundle.net.headOffset[0]!;
  const rOff = bundle.net.headOffset[1]!;
  const pOff = bundle.net.headOffset[2]!;
  const tOff = bundle.net.headOffset[3]!;
  const vOff = bundle.net.headOffset[4]!;
  // 掩码：繁衍菜单 [0..11]；研发候选 [12..18]（0=暂停 + 幕僚选项）
  bundle.mask16.fill(0);
  const menuLen = Math.min(12, menu.length);
  for (let i = 0; i < menuLen; i++) bundle.mask16[i] = 1;
  const techMask = new Uint8Array(7);
  for (const t of guide.techs) {
    if (t < 0 || t > 6) continue;
    techMask[t] = 1;
    bundle.mask16[12 + t] = 1;
  }
  if (!techMask.some((v) => v === 1)) { techMask[0] = 1; bundle.mask16[12] = 1; }
  // 战令/集结候选掩码（局部小数组）
  const stanceMask = new Uint8Array(9);
  for (const s of guide.stances) if (s >= 0 && s <= 8) stanceMask[s] = 1;
  if (!stanceMask.some((v) => v === 1)) stanceMask[0] = 1;
  const rallyMask = new Uint8Array(9);
  for (const r of guide.rallies) if (r >= 0 && r <= 8) rallyMask[r] = 1;
  if (!rallyMask.some((v) => v === 1)) rallyMask[4] = 1;

  const bufS = bundle._pS ?? (bundle._pS = new Float32Array(9));
  const bufR = bundle._pR ?? (bundle._pR = new Float32Array(9));
  const bufP = bundle._pP ?? (bundle._pP = new Float32Array(12));
  const bufT = bundle._pT ?? (bundle._pT = new Float32Array(7));
  maskedSoftmaxInto(bundle.scratch.head, sOff, 9, stanceMask, 0, bufS, 0, temperature);
  maskedSoftmaxInto(bundle.scratch.head, rOff, 9, rallyMask, 0, bufR, 0, temperature);
  maskedSoftmaxInto(bundle.scratch.head, pOff, 12, bundle.mask16, 0, bufP, 0, temperature);
  maskedSoftmaxInto(bundle.scratch.head, tOff, 7, techMask, 0, bufT, 0, temperature);
  const stance = stochastic ? catSample(bufS, 0, 9, sampleRng) : catArgmaxMasked(bundle.scratch.head, sOff, 9, stanceMask, 0);
  const rally = stochastic ? catSample(bufR, 0, 9, sampleRng) : catArgmaxMasked(bundle.scratch.head, rOff, 9, rallyMask, 0);
  const repro = menuLen > 0
    ? (stochastic ? catSample(bufP, 0, 12, sampleRng) : catArgmaxMasked(bundle.scratch.head, pOff, 12, bundle.mask16, 0))
    : 0;
  const tech = stochastic ? catSample(bufT, 0, 7, sampleRng) : catArgmaxMasked(bundle.scratch.head, tOff, 7, techMask, 0);
  const logp = catLogProb(bufS, 0, stance) + catLogProb(bufR, 0, rally)
    + (menuLen > 0 ? catLogProb(bufP, 0, repro) : 0) + catLogProb(bufT, 0, tech);
  // 汇总 24 位掩码（micro 无用段保持 0；macro 段 = 繁衍+研发候选）
  const mask24 = new Uint8Array(24);
  mask24.set(bundle.mask16.subarray(0, 12), 0);
  mask24.set(techMask, 12);
  return {
    stance, rally,
    repro: Math.min(repro, Math.max(0, menuLen - 1)),
    tech, logp,
    value: bundle.scratch.head[vOff]!,
    probsS: bufS, probsR: bufR, probsP: bufP, probsT: bufT,
    mask: mask24,
  };
}

export interface BrainMetrics {
  microUpdates: number;
  macroUpdates: number;
  microSteps: number;
  macroSteps: number;
  championVersion: number;
  lastMicro: PpoMetrics | null;
  lastMacro: PpoMetrics | null;
}

export interface WeightsSnapshot {
  micro: { layers: Float32Array[] };
  macro: { layers: Float32Array[] };
  microNorm: { mean: Float32Array; var: Float32Array; count: number };
  macroNorm: { mean: Float32Array; var: Float32Array; count: number };
}

const MICRO_HEADS: HeadSpec[] = [
  { name: 'policy', size: 12, gain: 0.01, bias: 0 },
  { name: 'value', size: 1, gain: 1.0, bias: 0 },
  { name: 'evo', size: 6, gain: 0.01, bias: 0 },
];
const MACRO_HEADS: HeadSpec[] = [
  { name: 'stance', size: 9, gain: 0.01, bias: 0 },
  { name: 'rally', size: 9, gain: 0.01, bias: 0 },
  { name: 'repro', size: 12, gain: 0.01, bias: 0 },
  { name: 'tech', size: 7, gain: 0.01, bias: 0 },
  { name: 'value', size: 1, gain: 1.0, bias: 0 },
];

export class Brain {
  microNet: ActorCriticNet;
  macroNet: ActorCriticNet;
  microNorm: RunningMeanStd;
  macroNorm: RunningMeanStd;
  microBuf: RolloutBuffer;
  macroBuf: RolloutBuffer;
  microAdam: Adam;
  macroAdam: Adam;
  microPairs: ParamPair[];
  macroPairs: ParamPair[];
  hyperMicro: PpoHyper = { ...defaultPpoHyper(), epochs: 4 };
  hyperMacro: PpoHyper = { ...defaultPpoHyper(), epochs: 3 };
  gamma = 0.99;
  lam = 0.95;
  /** 奖励风格（训练/资格赛/在线学习共用）：aggressive=进攻型 */
  rewardStyle: RewardStyle = 'aggressive';

  metrics: BrainMetrics = {
    microUpdates: 0, macroUpdates: 0, microSteps: 0, macroSteps: 0,
    championVersion: 0, lastMicro: null, lastMacro: null,
  };

  /** 冠军快照（部署用） */
  champion: WeightsSnapshot | null = null;
  /** 部署网络（稳定模式下=冠军；否则与训练网同引用） */
  deployMicro: PolicyBundle;
  deployMacro: PolicyBundle;
  stableMode = true;

  sampleRng: Rng;

  constructor(seed = 20250101) {
    const rng = new Rng(seed);
    this.microNet = new ActorCriticNet(MICRO_OBS_DIM, [128, 128], MICRO_HEADS, rng);
    this.macroNet = new ActorCriticNet(MACRO_OBS_DIM, [128, 128], MACRO_HEADS, rng);
    this.microNorm = new RunningMeanStd(MICRO_OBS_DIM);
    this.macroNorm = new RunningMeanStd(MACRO_OBS_DIM);
    this.microBuf = new RolloutBuffer(MICRO_OBS_DIM, 4096);
    this.macroBuf = new RolloutBuffer(MACRO_OBS_DIM, 1024);
    this.microPairs = paramPairsOf(this.microNet);
    this.macroPairs = paramPairsOf(this.macroNet);
    this.microAdam = new Adam(3e-4, this.microPairs);
    this.macroAdam = new Adam(3e-4, this.macroPairs);
    this.sampleRng = new Rng(seed ^ 0x5eed);
    this.deployMicro = makeBundle(this.microNet, MICRO_OBS_DIM, 1);
    this.deployMicro.norm = this.microNorm;
    this.deployMacro = makeBundle(this.macroNet, MACRO_OBS_DIM, 2);
    this.deployMacro.norm = this.macroNorm;
  }

  snapshot(): WeightsSnapshot {
    const clone = (l: Float32Array) => new Float32Array(l);
    return {
      micro: { layers: this.microNet.allLayers().flatMap((ly) => [clone(ly.W), clone(ly.b)]) },
      macro: { layers: this.macroNet.allLayers().flatMap((ly) => [clone(ly.W), clone(ly.b)]) },
      microNorm: { mean: new Float32Array(this.microNorm.mean), var: new Float32Array(this.microNorm.var), count: this.microNorm.count },
      macroNorm: { mean: new Float32Array(this.macroNorm.mean), var: new Float32Array(this.macroNorm.var), count: this.macroNorm.count },
    };
  }

  /** 晋级：冠军=当前训练网 */
  promote(note: string): { version: number; note: string } {
    this.champion = this.snapshot();
    this.metrics.championVersion++;
    // 重建部署 bundle（拷贝权重到独立网络）
    const rng = new Rng(1);
    const dm = new ActorCriticNet(MICRO_OBS_DIM, [128, 128], MICRO_HEADS, rng);
    const dma = new ActorCriticNet(MACRO_OBS_DIM, [128, 128], MACRO_HEADS, rng);
    this.loadInto(dm, this.champion.micro.layers);
    this.loadInto(dma, this.champion.macro.layers);
    this.deployMicro = makeBundle(dm, MICRO_OBS_DIM, 1);
    this.deployMicro.norm.restore(this.champion.microNorm.mean, this.champion.microNorm.var, this.champion.microNorm.count);
    this.deployMacro = makeBundle(dma, MACRO_OBS_DIM, 2);
    this.deployMacro.norm.restore(this.champion.macroNorm.mean, this.champion.macroNorm.var, this.champion.macroNorm.count);
    return { version: this.metrics.championVersion, note };
  }

  private loadInto(net: ActorCriticNet, layers: Float32Array[]) {
    const target = net.allLayers();
    for (let i = 0; i < target.length; i++) {
      target[i]!.W.set(layers[i * 2]!);
      target[i]!.b.set(layers[i * 2 + 1]!);
    }
  }

  /** 触发一次微观更新（若数据够） */
  updateMicroIfReady(rng: Rng, threshold = 512): PpoMetrics | null {
    if (this.microBuf.count < threshold) return null;
    this.microBuf.finalize(this.gamma, this.lam);
    const m = ppoUpdateMicro(this.microNet, this.microBuf, this.hyperMicro, this.microAdam, this.microPairs, rng);
    this.metrics.microSteps += this.microBuf.count;
    this.metrics.microUpdates++;
    this.metrics.lastMicro = m;
    this.microBuf.reset();
    return m;
  }

  updateMacroIfReady(rng: Rng, threshold = 256): PpoMetrics | null {
    if (this.macroBuf.count < threshold) return null;
    this.macroBuf.finalize(this.gamma, this.lam);
    const m = ppoUpdateMacro(this.macroNet, this.macroBuf, this.hyperMacro, this.macroAdam, this.macroPairs, rng);
    this.metrics.macroSteps += this.macroBuf.count;
    this.metrics.macroUpdates++;
    this.metrics.lastMacro = m;
    this.macroBuf.reset();
    return m;
  }

  // ————————————————— 钩子（决策+记录） —————————————————

  /** 训练/在线学习钩子（随机采样 + 轨迹记录） */
  hooksRecording(keyPrefix: number): AgentHooks {
    return this.makeRecorderHooks(keyPrefix, 'train');
  }

  /** 部署钩子（稳定模式=冠军 argmax；否则训练网采样，仍记录用于在线学习） */
  hooksDeploy(keyPrefix: number, onlineLearning: boolean): AgentHooks {
    return this.makeRecorderHooks(keyPrefix, onlineLearning ? 'deploy-record' : 'deploy');
  }

  private makeRecorderHooks(keyPrefix: number, mode: 'train' | 'deploy' | 'deploy-record'): RecorderHooks {
    const recorder = new Recorder(this, keyPrefix, mode);
    return recorder;
  }

  battleHooksFor(b: Battle, mode: 'train' | 'deploy' | 'deploy-record', keyPrefix: number): RecorderHooks {
    const hooks = this.makeRecorderHooks(keyPrefix, mode);
    hooks.currentBattle = b;
    b.hooks = hooks;
    b.onUnitDeath = (u) => hooks.onUnitDeath?.(u);
    return hooks;
  }
}

// ————————————————— Recorder —————————————————

export interface RecorderHooks extends AgentHooks {
  onUnitDeath?: (u: SimUnit) => void;
  closeBattle(b: Battle): void;
  currentBattle: Battle | null;
}

export class Recorder implements RecorderHooks {
  protected brain: Brain;
  protected prefix: number;
  protected mode: 'train' | 'deploy' | 'deploy-record';
  /** 使用部署网（稳定模式）还是训练网 */
  protected useDeploy: boolean;
  protected stochastic: boolean;
  protected record: boolean;
  protected rng: Rng;
  protected microBundle: PolicyBundle;
  protected macroBundle: PolicyBundle;
  currentBattle: Battle | null = null;

  constructor(brain: Brain, prefix: number, mode: 'train' | 'deploy' | 'deploy-record') {
    this.brain = brain;
    this.prefix = prefix;
    this.mode = mode;
    this.useDeploy = mode !== 'train' && brain.stableMode;
    this.stochastic = mode === 'train' || mode === 'deploy-record' || !brain.stableMode;
    this.record = mode === 'train' || mode === 'deploy-record';
    this.rng = new Rng((prefix * 2654435761) ^ 0x1234);
    this.microBundle = this.useDeploy ? brain.deployMicro : makeBundle(brain.microNet, MICRO_OBS_DIM, 3);
    if (!this.useDeploy) this.microBundle.norm = brain.microNorm;
    this.macroBundle = this.useDeploy ? brain.deployMacro : makeBundle(brain.macroNet, MACRO_OBS_DIM, 4);
    if (!this.useDeploy) this.macroBundle.norm = brain.macroNorm;
  }

  /** 幕僚引导微决策的记录（行为策略 = 候选集掩码分布，logp 与掩码一致 → PPO 严格同策略） */
  protected recordGuidedMicro(
    b: Battle, u: SimUnit,
    res: { action: number; logp: number; value: number; obsNorm: Float32Array; mask: Uint8Array },
  ) {
    if (!this.record) return;
    this.brain.microNorm.updateBatch(res.obsNorm, 1);
    const key = this.prefix + u.uid;
    this.brain.microBuf.addReward(key, b.ledger.drainMicro(u.uid));
    this.brain.microBuf.append(key, res.obsNorm, res.action, res.logp, res.value, 0, res.mask);
  }

  /** 幕僚引导宏观决策的记录 */
  protected recordGuidedMacro(
    b: Battle, f: FactionState,
    res: { stance: number; rally: number; repro: number; tech: number; logp: number; value: number; mask: Uint8Array },
  ) {
    if (!this.record) return;
    this.brain.macroNorm.updateBatch(this.macroBundle.obsNorm, 1);
    const key = this.macroKey(f.id);
    this.brain.macroBuf.addReward(key, b.ledger.drainMacro(f.id));
    const enc = (res.stance * 9 + res.rally) * 12 * 7 + res.repro * 7 + res.tech;
    this.brain.macroBuf.append(key, this.macroBundle.obsNorm, enc, res.logp, res.value, 0, res.mask);
  }

  micro(b: Battle, u: SimUnit): number | null {
    if (u.playerControlled) return 3;
    const res = actMicro(this.microBundle, b, u, this.stochastic, this.rng);
    // 观测归一化统计（仅记录模式更新）
    if (this.record) this.brain.microNorm.updateBatch(res.obsNorm, 1);
    if (this.record) {
      const key = this.prefix + u.uid;
      this.brain.microBuf.addReward(key, b.ledger.drainMicro(u.uid));
      this.brain.microBuf.append(key, res.obsNorm, res.action, res.logp, res.value, 0, this.microBundle.mask16);
    }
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

  evolution(b: Battle, u: SimUnit, mask: number[]): number | null {
    const res = actEvolution(this.microBundle, b, u, mask, this.stochastic, this.rng);
    if (this.record) {
      const key = this.prefix + u.uid;
      this.brain.microBuf.addReward(key, b.ledger.drainMicro(u.uid));
      this.brain.microBuf.append(key, this.microBundle.obsNorm, res.dir, res.logp, res.value, 1, this.microBundle.mask16);
      if (u.nnLast) {
        u.nnLast = { ...u.nnLast, evoDir: res.dir, atTick: b.tickIndex };
      }
    }
    return res.dir;
  }

  macro(b: Battle, f: FactionState, menu: string[]): { stance: number; rally: number; repro: number; tech: number } | null {
    if (!f.managed) return null;
    const res = actMacro(this.macroBundle, b, f, menu, this.stochastic, this.rng);
    if (this.record) {
      this.brain.macroNorm.updateBatch(this.macroBundle.obsNorm, 1);
      const key = this.macroKey(f.id);
      this.brain.macroBuf.addReward(key, b.ledger.drainMacro(f.id));
      // 联合动作编码：((stance*9 + rally)*12 + repro)*7 + tech
      const enc = (res.stance * 9 + res.rally) * 12 * 7 + res.repro * 7 + res.tech;
      const mask24 = new Uint8Array(24).fill(0);
      const menuLen = Math.min(12, menu.length);
      for (let i = 0; i < menuLen; i++) mask24[i] = 1;
      mask24[12] = 1;
      for (let i = 0; i < 6; i++) {
        const cat = TECH_CATEGORIES[i]!;
        mask24[13 + i] = (f.tech.tiers[cat] ?? 0) < TECH_MAX_TIER ? 1 : 0;
      }
      this.brain.macroBuf.append(key, this.macroBundle.obsNorm, enc, res.logp, res.value, 0, mask24);
    }
    return { stance: res.stance, rally: res.rally, repro: res.repro, tech: res.tech };
  }

  onUnitDeath(u: SimUnit): void {
    if (!this.record) return;
    const key = this.prefix + u.uid;
    // 冲刷挂账奖励（含 ledger 记下的 -3 阵亡惩罚）后封流
    const b = this.currentBattle;
    if (b) this.brain.microBuf.addReward(key, b.ledger.drainMicro(u.uid));
    this.brain.microBuf.closeStream(key, 0, 1);
  }

  closeBattle(b: Battle): void {
    if (!this.record) return;
    const winner = b.result?.winner ?? null;
    // 单兵流：仍在场的按胜负打终局奖励后封流；野系作为中立力量也封流（奖励 0）
    for (const u of b.units) {
      if (u.playerControlled) continue;
      const f = b.factionState(u.factionId);
      const key = this.prefix + u.uid;
      if (f.wild) {
        this.brain.microBuf.addReward(key, b.ledger.drainMicro(u.uid));
        this.brain.microBuf.closeStream(key, 0, 1);
        continue;
      }
      const win = winner === u.factionId;
      const aggressive = this.brain.rewardStyle === 'aggressive';
      const term = winner === null ? -2 : win ? (aggressive ? 10 : 8) : -4;
      this.brain.microBuf.addReward(key, b.ledger.drainMicro(u.uid));
      this.brain.microBuf.closeStream(key, term, 1);
    }
    // 宏观流
    for (const f of b.factions) {
      if (f.wild || f.player || !f.managed) continue;
      const key = this.macroKey(f.id);
      const win = winner === f.id;
      const aggressive = this.brain.rewardStyle === 'aggressive';
      const term = winner === null ? -3 : win ? (aggressive ? 12 : 10) : -6;
      this.brain.macroBuf.addReward(key, b.ledger.drainMacro(f.id));
      this.brain.macroBuf.closeStream(key, term, 1);
    }
  }

  private macroKey(fid: string): number {
    let h = 0;
    for (let i = 0; i < fid.length; i++) h = (h * 31 + fid.charCodeAt(i)) | 0;
    return this.prefix * 1000 + Math.abs(h) % 100000;
  }
}

