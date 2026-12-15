import type { ActorCriticNet } from '@/rl/nn';
import type { RolloutBuffer } from '@/rl/buffer';
import { Adam, clipGlobalNorm, paramPairsOf, type ParamPair } from '@/rl/optim';
import { maskedSoftmaxInto, catLogProb, catEntropy } from '@/rl/dist';
import type { Rng } from '@/core/rng';

/**
 * PPO 更新 —— 含动作掩码 / 比值截断 / 价值截断 / 熵正则 / KL 早停 / 梯度范数裁剪。
 * 微网络（策略+价值+进化辅助头）与宏网络（三头联合动作+价值）分别由
 * ppoUpdateMicro / ppoUpdateMacro 处理。
 */
export interface PpoHyper {
  epochs: number;
  minibatch: number;
  clip: number;
  vclip: number;
  entCoef: number;
  klTarget: number;
  gradClip: number;
}

export interface PpoMetrics {
  piLoss: number;
  vLoss: number;
  entropy: number;
  approxKl: number;
  stoppedEarly: boolean;
  updates: number;
}

interface Workspace {
  idx: Int32Array;
  mbObs: Float32Array;
  dHeads: Float32Array;
  probsScratch: Float32Array;
}

function makeWs(net: ActorCriticNet, hyper: PpoHyper): Workspace {
  const mb = hyper.minibatch;
  return {
    idx: new Int32Array(0),
    mbObs: new Float32Array(0),
    dHeads: new Float32Array(mb * net.headTotal),
    probsScratch: new Float32Array(64),
  };
}

/** 共享小工具：从 buffer 抽取一个 minibatch 的观测 */
function gatherObs(buf: RolloutBuffer, idx: Int32Array, out: Float32Array) {
  const d = buf.dim;
  if (out.length !== idx.length * d) return new Float32Array(idx.length * d);
  for (let k = 0; k < idx.length; k++) out.set(buf.obs.subarray(idx[k]! * d, idx[k]! * d + d), k * d);
  return out;
}

/**
 * 微网络更新。
 * 头布局约定：0=策略(12, maskOff 0)，1=价值，2=进化辅助(6, maskOff 12)。
 */
export function ppoUpdateMicro(
  net: ActorCriticNet,
  buf: RolloutBuffer,
  hyper: PpoHyper,
  adam: Adam,
  pairs: ParamPair[],
  rng: Rng,
  wsIn?: Workspace,
): PpoMetrics {
  const N = buf.count;
  const ws = wsIn ?? makeWs(net, hyper);
  const order = new Int32Array(N);
  for (let i = 0; i < N; i++) order[i] = i;
  // 洗牌
  for (let i = N - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const t = order[i]!; order[i] = order[j]!; order[j] = t;
  }
  const mb = Math.min(hyper.minibatch, N);
  const policyHi = 0, valueHi = 1, evoHi = 2;
  const pOff = net.headOffset[policyHi]!;
  const vOff = net.headOffset[valueHi]!;
  const eOff = net.headOffset[evoHi]!;
  const H = net.headTotal;
  let stoppedEarly = false;
  let mPi = 0, mV = 0, mEnt = 0, mKl = 0, seen = 0;

  for (let epoch = 0; epoch < hyper.epochs && !stoppedEarly; epoch++) {
    for (let start = 0; start < N; start += mb) {
      const end = Math.min(N, start + mb);
      const idx = order.subarray(start, end);
      const M = idx.length;
      ws.mbObs = gatherObs(buf, idx, ws.mbObs);
      net.zeroGrads();
      const fwd = net.forwardBatch(ws.mbObs, M);
      ws.dHeads.fill(0);
      const dHeads = ws.dHeads;
      let piLossSum = 0, vLossSum = 0, entSum = 0, klSum = 0;
      for (let k = 0; k < M; k++) {
        const i = idx[k]!;
        const isEvo = buf.space[i] === 1;
        const maskBase = i * 24;
        const headOff = isEvo ? eOff : pOff;
        const headSize = isEvo ? net.heads[evoHi]!.size : net.heads[policyHi]!.size;
        const maskOffIn = isEvo ? 12 : 0;
        // 概率
        const probs = ws.probsScratch;
        maskedSoftmaxInto(fwd.headOut, k * H + headOff, headSize, buf.mask, maskBase + maskOffIn, probs, 0);
        const act = buf.action[i]!;
        const logpNew = catLogProb(probs, 0, act);
        const logpOld = buf.logp[i]!;
        const r = Math.exp(logpNew - logpOld);
        const A = buf.adv[i]!;
        const ent = catEntropy(probs, 0, headSize);
        // 比值截断代理损失
        const rClamped = Math.max(1 - hyper.clip, Math.min(1 + hyper.clip, r));
        const u = r * A;
        const v = rClamped * A;
        const useUnclipped = u <= v;
        const piLossI = -Math.min(u, v);
        piLossSum += piLossI;
        // approx KL（估计量）
        klSum += Math.max(0, logpOld - logpNew);
        // —— 策略头梯度 ——
        // 熵项：d(-entCoef·H)/dz_j = entCoef·p_j·(log p_j + H)（注意 H 的符号）
        const coef = useUnclipped ? -A * r : 0;
        const entC = hyper.entCoef;
        for (let j = 0; j < headSize; j++) {
          const pj = probs[j]!;
          const dPolicy = coef * ((j === act ? 1 : 0) - pj);
          const dEnt = entC * pj * (Math.log(Math.max(1e-12, pj)) + ent);
          dHeads[k * H + headOff + j] = dPolicy + dEnt;
        }
        // —— 价值头 ——
        const vNew = fwd.headOut[k * H + vOff]!;
        const vOld = buf.value[i]!;
        const ret = buf.ret[i]!;
        const vClamped = vOld + Math.max(-hyper.vclip, Math.min(hyper.vclip, vNew - vOld));
        const l1 = (vNew - ret) * (vNew - ret);
        const l2 = (vClamped - ret) * (vClamped - ret);
        let dv: number;
        if (l1 >= l2) {
          vLossSum += l1;
          dv = 2 * (vNew - ret);
        } else {
          vLossSum += l2;
          dv = Math.abs(vNew - vOld) > hyper.vclip ? 0 : 2 * (vClamped - ret);
        }
        dHeads[k * H + vOff] = dv;
        entSum += ent;
      }
      net.backwardBatch(fwd, dHeads);
      clipGlobalNorm(pairs, hyper.gradClip);
      adam.step(pairs);
      mPi += piLossSum / M; mV += vLossSum / M; mEnt += entSum / M; mKl += klSum / M;
      seen++;
      if (mKl / seen > hyper.klTarget * 1.5) { stoppedEarly = true; break; }
    }
  }
  return {
    piLoss: seen ? mPi / seen : 0,
    vLoss: seen ? mV / seen : 0,
    entropy: seen ? mEnt / seen : 0,
    approxKl: seen ? mKl / seen : 0,
    stoppedEarly,
    updates: seen,
  };
}

/**
 * 宏网络更新：联合动作 = ((stance*9 + rally)*12 + repro)*7 + tech。
 * 头布局：0=战令(9)，1=集结(9)，2=繁衍(12, maskOff 0)，3=研发(7, maskOff 12)，4=价值。
 */
export function ppoUpdateMacro(
  net: ActorCriticNet,
  buf: RolloutBuffer,
  hyper: PpoHyper,
  adam: Adam,
  pairs: ParamPair[],
  rng: Rng,
  wsIn?: Workspace,
): PpoMetrics {
  const N = buf.count;
  const ws = wsIn ?? makeWs(net, hyper);
  const order = new Int32Array(N);
  for (let i = 0; i < N; i++) order[i] = i;
  for (let i = N - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const t = order[i]!; order[i] = order[j]!; order[j] = t;
  }
  const mb = Math.min(hyper.minibatch, N);
  const sOff = net.headOffset[0]!, rOff = net.headOffset[1]!, pOff = net.headOffset[2]!, tOff = net.headOffset[3]!, vOff = net.headOffset[4]!;
  const H = net.headTotal;
  let stoppedEarly = false;
  let mPi = 0, mV = 0, mEnt = 0, mKl = 0, seen = 0;

  for (let epoch = 0; epoch < hyper.epochs && !stoppedEarly; epoch++) {
    for (let start = 0; start < N; start += mb) {
      const end = Math.min(N, start + mb);
      const idx = order.subarray(start, end);
      const M = idx.length;
      ws.mbObs = gatherObs(buf, idx, ws.mbObs);
      net.zeroGrads();
      const fwd = net.forwardBatch(ws.mbObs, M);
      ws.dHeads.fill(0);
      const dHeads = ws.dHeads;
      let piLossSum = 0, vLossSum = 0, entSum = 0, klSum = 0;
      const probsS = new Float32Array(9), probsR = new Float32Array(9), probsP = new Float32Array(12), probsT = new Float32Array(7);
      for (let k = 0; k < M; k++) {
        const i = idx[k]!;
        const maskBase = i * 24;
        const enc = buf.action[i]!;
        const aT = enc % 7;
        const aP = Math.floor(enc / 7) % 12;
        const aR = Math.floor(enc / 84) % 9;
        const aS = Math.floor(enc / 756);
        maskedSoftmaxInto(fwd.headOut, k * H + sOff, 9, null, 0, probsS, 0);
        maskedSoftmaxInto(fwd.headOut, k * H + rOff, 9, null, 0, probsR, 0);
        maskedSoftmaxInto(fwd.headOut, k * H + pOff, 12, buf.mask, maskBase, probsP, 0);
        maskedSoftmaxInto(fwd.headOut, k * H + tOff, 7, buf.mask, maskBase + 12, probsT, 0);
        const lp = catLogProb(probsS, 0, aS) + catLogProb(probsR, 0, aR) + catLogProb(probsP, 0, aP) + catLogProb(probsT, 0, aT);
        const logpOld = buf.logp[i]!;
        const r = Math.exp(lp - logpOld);
        const A = buf.adv[i]!;
        const rClamped = Math.max(1 - hyper.clip, Math.min(1 + hyper.clip, r));
        const u = r * A, v = rClamped * A;
        const useUnclipped = u <= v;
        piLossSum += -Math.min(u, v);
        klSum += Math.max(0, logpOld - lp);
        const ent = catEntropy(probsS, 0, 9) + catEntropy(probsR, 0, 9) + catEntropy(probsP, 0, 12) + catEntropy(probsT, 0, 7);
        entSum += ent;
        const coef = useUnclipped ? -A * r : 0;
        const entC = hyper.entCoef;
        // 四头梯度（熵项符号：d(-c·H)/dz_j = c·p_j·(log p_j + H)）
        const hS = catEntropy(probsS, 0, 9);
        for (let j = 0; j < 9; j++) {
          const pj = probsS[j]!;
          dHeads[k * H + sOff + j] = coef * ((j === aS ? 1 : 0) - pj) + entC * pj * (Math.log(Math.max(1e-12, pj)) + hS);
        }
        const hR = catEntropy(probsR, 0, 9);
        for (let j = 0; j < 9; j++) {
          const pj = probsR[j]!;
          dHeads[k * H + rOff + j] = coef * ((j === aR ? 1 : 0) - pj) + entC * pj * (Math.log(Math.max(1e-12, pj)) + hR);
        }
        const hP = catEntropy(probsP, 0, 12);
        for (let j = 0; j < 12; j++) {
          const pj = probsP[j]!;
          dHeads[k * H + pOff + j] = coef * ((j === aP ? 1 : 0) - pj) + entC * pj * (Math.log(Math.max(1e-12, pj)) + hP);
        }
        const hT = catEntropy(probsT, 0, 7);
        for (let j = 0; j < 7; j++) {
          const pj = probsT[j]!;
          dHeads[k * H + tOff + j] = coef * ((j === aT ? 1 : 0) - pj) + entC * pj * (Math.log(Math.max(1e-12, pj)) + hT);
        }
        // 价值
        const vNew = fwd.headOut[k * H + vOff]!;
        const vOld = buf.value[i]!;
        const ret = buf.ret[i]!;
        const vClamped = vOld + Math.max(-hyper.vclip, Math.min(hyper.vclip, vNew - vOld));
        const l1 = (vNew - ret) * (vNew - ret);
        const l2 = (vClamped - ret) * (vClamped - ret);
        let dv: number;
        if (l1 >= l2) { vLossSum += l1; dv = 2 * (vNew - ret); }
        else { vLossSum += l2; dv = Math.abs(vNew - vOld) > hyper.vclip ? 0 : 2 * (vClamped - ret); }
        dHeads[k * H + vOff] = dv;
      }
      net.backwardBatch(fwd, dHeads);
      clipGlobalNorm(pairs, hyper.gradClip);
      adam.step(pairs);
      mPi += piLossSum / M; mV += vLossSum / M; mEnt += entSum / M; mKl += klSum / M;
      seen++;
      if (mKl / seen > hyper.klTarget * 1.5) { stoppedEarly = true; break; }
    }
  }
  return {
    piLoss: seen ? mPi / seen : 0,
    vLoss: seen ? mV / seen : 0,
    entropy: seen ? mEnt / seen : 0,
    approxKl: seen ? mKl / seen : 0,
    stoppedEarly,
    updates: seen,
  };
}

export function defaultPpoHyper(): PpoHyper {
  return {
    epochs: 4,
    minibatch: 256,
    clip: 0.2,
    vclip: 2.0,
    entCoef: 0.008,
    klTarget: 0.02,
    gradClip: 0.5,
  };
}

export { paramPairsOf, clipGlobalNorm, Adam };
