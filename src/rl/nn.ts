import type { Rng } from '@/core/rng';

/**
 * 张量引擎 —— 为 PPO 深度强化学习手工实现的迷你框架：
 * 全连接层（正交初始化）+ tanh 主干 + 线性头（策略/价值/辅助）。
 * 单样本推理（实时对局）与批量前反向（训练）共用同一份权重。
 */

/** 正交初始化（修正 Gram-Schmidt，行正交） */
export function orthogonalInit(rows: number, cols: number, gain: number, rng: Rng): Float32Array {
  const W = new Float32Array(rows * cols);
  for (let i = 0; i < W.length; i++) {
    const u = Math.max(1e-7, rng.next());
    const v = rng.next();
    W[i] = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  if (rows <= cols * 4 && rows <= 256) {
    // 仅对小矩阵做正交化（≤256 维，成本可忽略）
    const tmp = new Float32Array(cols);
    for (let r = 0; r < rows; r++) {
      const off = r * cols;
      for (let c = 0; c < cols; c++) tmp[c] = W[off + c]!;
      for (let p = 0; p < r; p++) {
        const po = p * cols;
        let dot = 0;
        for (let c = 0; c < cols; c++) dot += tmp[c]! * W[po + c]!;
        for (let c = 0; c < cols; c++) tmp[c] = tmp[c]! - dot * W[po + c]!;
      }
      let norm = 0;
      for (let c = 0; c < cols; c++) norm += tmp[c]! * tmp[c]!;
      norm = Math.sqrt(Math.max(1e-12, norm));
      for (let c = 0; c < cols; c++) W[off + c] = (tmp[c]! / norm) * gain;
    }
  } else {
    const scale = gain / Math.sqrt(Math.max(1, cols));
    for (let i = 0; i < W.length; i++) W[i] = W[i]! * scale;
  }
  return W;
}

export class FcLayer {
  inDim: number;
  outDim: number;
  W: Float32Array;      // [out, in]
  b: Float32Array;      // [out]
  gW: Float32Array;
  gb: Float32Array;

  constructor(inDim: number, outDim: number, gain: number, biasInit: number, rng: Rng) {
    this.inDim = inDim;
    this.outDim = outDim;
    this.W = orthogonalInit(outDim, inDim, gain, rng);
    this.b = new Float32Array(outDim).fill(biasInit);
    this.gW = new Float32Array(outDim * inDim);
    this.gb = new Float32Array(outDim);
  }

  /** Y[n, yOff + o] = b[o] + Σ_i X[n*inDim+i] * W[o*inDim+i]；yStride 允许多头共享缓冲 */
  forwardBatch(X: Float32Array, N: number, Y: Float32Array, yOff = 0, yStride = -1) {
    const stride = yStride < 0 ? this.outDim : yStride;
    const { inDim, outDim, W, b } = this;
    for (let n = 0; n < N; n++) {
      const xo = n * inDim;
      for (let o = 0; o < outDim; o++) {
        const wo = o * inDim;
        let s = b[o]!;
        for (let i = 0; i < inDim; i++) s += W[wo + i]! * X[xo + i]!;
        Y[n * stride + yOff + o] = s;
      }
    }
  }

  /** 累计梯度；若 dX 非空则 dX[N,in] += dY[N,out] @ W（dY 以 outDim 紧致排布） */
  backwardBatch(dY: Float32Array, N: number, X: Float32Array, dX: Float32Array | null) {
    const { inDim, outDim, W, gW, gb } = this;
    for (let n = 0; n < N; n++) {
      const xo = n * inDim;
      for (let o = 0; o < outDim; o++) {
        const d = dY[n * outDim + o]!;
        if (d === 0) continue;
        gb[o] += d;
        const wo = o * inDim;
        for (let i = 0; i < inDim; i++) {
          gW[wo + i] += d * X[xo + i]!;
          if (dX) dX[xo + i] = dX[xo + i]! + d * W[wo + i]!;
        }
      }
    }
  }

  zeroGrads() { this.gW.fill(0); this.gb.fill(0); }
}

export interface HeadSpec { name: string; size: number; gain: number; bias: number }

export interface BatchForward {
  X: Float32Array;
  N: number;
  acts: Float32Array[];
  headOut: Float32Array;   // [N, headTotal]
  headStride: number;
}

export class ActorCriticNet {
  readonly inDim: number;
  readonly hidden: readonly number[];
  readonly heads: readonly HeadSpec[];
  trunkLayers: FcLayer[] = [];
  headLayers: FcLayer[] = [];
  headOffset: number[] = [];

  constructor(inDim: number, hidden: number[], heads: HeadSpec[], rng: Rng) {
    this.inDim = inDim;
    this.hidden = hidden;
    this.heads = heads;
    let prev = inDim;
    for (const h of hidden) {
      this.trunkLayers.push(new FcLayer(prev, h, Math.SQRT2, 0.0, rng));
      prev = h;
    }
    let off = 0;
    for (const spec of heads) {
      this.headLayers.push(new FcLayer(prev, spec.size, spec.gain, spec.bias, rng));
      this.headOffset.push(off);
      off += spec.size;
    }
  }

  get headTotal(): number {
    return this.heads.reduce((s, h) => s + h.size, 0);
  }

  get paramCount(): number {
    let n = 0;
    for (const l of [...this.trunkLayers, ...this.headLayers]) n += l.W.length + l.b.length;
    return n;
  }

  forwardBatch(X: Float32Array, N: number): BatchForward {
    const acts: Float32Array[] = [];
    let cur = X;
    for (let i = 0; i < this.trunkLayers.length; i++) {
      const layer = this.trunkLayers[i]!;
      const z = new Float32Array(N * layer.outDim);
      layer.forwardBatch(cur, N, z);
      const a = new Float32Array(z.length);
      for (let k = 0; k < z.length; k++) a[k] = Math.tanh(z[k]!);
      acts.push(a);
      cur = a;
    }
    const H = this.headTotal;
    const headOut = new Float32Array(N * H);
    const last = acts.length ? acts[acts.length - 1]! : X;
    for (let hi = 0; hi < this.headLayers.length; hi++) {
      const hl = this.headLayers[hi]!;
      hl.forwardBatch(last, N, headOut, this.headOffset[hi]!, H);
    }
    return { X, N, acts, headOut, headStride: H };
  }

  /**
   * 批量反向：dHeads[N, headTotal]（headStride 排布）→ 累计参数梯度。
   */
  backwardBatch(fwd: BatchForward, dHeads: Float32Array) {
    const { N, headStride } = fwd;
    const trunkDepth = this.trunkLayers.length;
    const lastAct = fwd.acts.length ? fwd.acts[trunkDepth - 1]! : fwd.X;
    // 1) 各头层
    const dTrunk = new Float32Array(lastAct.length);
    for (let hi = 0; hi < this.headLayers.length; hi++) {
      const hl = this.headLayers[hi]!;
      const off = this.headOffset[hi]!;
      const dY = new Float32Array(hl.outDim * N);
      for (let n = 0; n < N; n++) {
        for (let o = 0; o < hl.outDim; o++) dY[n * hl.outDim + o] = dHeads[n * headStride + off + o]!;
      }
      hl.backwardBatch(dY, N, lastAct, dTrunk);
    }
    // 2) 主干反向：dz = dA ⊙ (1 - a²)
    let dA = dTrunk;
    for (let i = trunkDepth - 1; i >= 0; i--) {
      const layer = this.trunkLayers[i]!;
      const a = fwd.acts[i]!;
      const dz = new Float32Array(a.length);
      for (let k = 0; k < a.length; k++) dz[k] = dA[k]! * (1 - a[k]! * a[k]!);
      const Xin = i === 0 ? fwd.X : fwd.acts[i - 1]!;
      const dPrev = i > 0 ? new Float32Array(Xin.length) : null;
      layer.backwardBatch(dz, N, Xin, dPrev);
      if (dPrev) dA = dPrev;
    }
  }

  zeroGrads() {
    for (const l of this.trunkLayers) l.zeroGrads();
    for (const l of this.headLayers) l.zeroGrads();
  }

  /** 单样本前向（复用缓冲） */
  forwardSingle(x: Float32Array, scratch: SingleScratch): SingleScratch {
    let cur = x;
    for (let i = 0; i < this.trunkLayers.length; i++) {
      const layer = this.trunkLayers[i]!;
      while (scratch.z.length <= i) { scratch.z.push(new Float32Array(0)); scratch.a.push(new Float32Array(0)); }
      const z = scratch.z[i]!;
      if (z.length !== layer.outDim) { scratch.z[i] = new Float32Array(layer.outDim); scratch.a[i] = new Float32Array(layer.outDim); }
      layer.forwardBatch(cur, 1, scratch.z[i]!);
      const aa = scratch.a[i]!;
      const zz = scratch.z[i]!;
      for (let k = 0; k < zz.length; k++) aa[k] = Math.tanh(zz[k]!);
      cur = aa;
    }
    const H = this.headTotal;
    if (scratch.head.length !== H) scratch.head = new Float32Array(H);
    const last = scratch.a.length ? scratch.a[scratch.a.length - 1]! : x;
    for (let hi = 0; hi < this.headLayers.length; hi++) {
      const hl = this.headLayers[hi]!;
      hl.forwardBatch(last, 1, scratch.head, this.headOffset[hi]!, H);
    }
    return scratch;
  }

  headView(headOut: Float32Array, headIndex: number, stride: number, n = 0): Float32Array {
    const off = this.headOffset[headIndex]! + n * stride;
    return headOut.subarray(off, off + this.heads[headIndex]!.size);
  }

  allLayers(): FcLayer[] { return [...this.trunkLayers, ...this.headLayers]; }
}

export class SingleScratch {
  z: Float32Array[] = [];
  a: Float32Array[] = [];
  head = new Float32Array(0);
}
