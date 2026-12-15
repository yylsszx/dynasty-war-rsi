/** Adam 优化器 + 全局梯度范数裁剪（PPO 标配） */
export interface ParamPair { param: Float32Array; grad: Float32Array }

export class Adam {
  lr: number;
  private beta1 = 0.9;
  private beta2 = 0.999;
  private eps = 1e-8;
  private t = 0;
  private m: Float32Array[] = [];
  private v: Float32Array[] = [];

  constructor(lr: number, pairs: ParamPair[]) {
    this.lr = lr;
    for (const p of pairs) {
      this.m.push(new Float32Array(p.param.length));
      this.v.push(new Float32Array(p.param.length));
    }
  }

  step(pairs: ParamPair[]) {
    this.t++;
    const b1t = 1 - Math.pow(this.beta1, this.t);
    const b2t = 1 - Math.pow(this.beta2, this.t);
    for (let pi = 0; pi < pairs.length; pi++) {
      const { param, grad } = pairs[pi];
      const m = this.m[pi]!;
      const v = this.v[pi]!;
      for (let i = 0; i < param.length; i++) {
        const g = grad[i]!;
        m[i] = this.beta1 * m[i]! + (1 - this.beta1) * g;
        v[i] = this.beta2 * v[i]! + (1 - this.beta2) * g * g;
        const mh = m[i]! / b1t;
        const vh = v[i]! / b2t;
        param[i] = param[i]! - (this.lr * mh) / (Math.sqrt(vh) + this.eps);
      }
    }
  }

  setLr(lr: number) { this.lr = lr; }
}

/** 全局梯度范数裁剪 */
export function clipGlobalNorm(pairs: ParamPair[], maxNorm: number): number {
  let s = 0;
  for (const { grad } of pairs) for (let i = 0; i < grad.length; i++) s += grad[i]! * grad[i]!;
  const norm = Math.sqrt(s);
  if (norm > maxNorm && norm > 0) {
    const scale = maxNorm / norm;
    for (const { grad } of pairs) for (let i = 0; i < grad.length; i++) grad[i] = grad[i]! * scale;
  }
  return norm;
}

export function paramPairsOf(net: { allLayers(): { W: Float32Array; b: Float32Array; gW: Float32Array; gb: Float32Array }[] }): ParamPair[] {
  const out: ParamPair[] = [];
  for (const l of net.allLayers()) {
    out.push({ param: l.W, grad: l.gW });
    out.push({ param: l.b, grad: l.gb });
  }
  return out;
}
