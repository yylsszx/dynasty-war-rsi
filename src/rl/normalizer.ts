/** 观测归一化 —— RunningMeanStd（Welford 批量合并），变换裁剪 ±5 */
export class RunningMeanStd {
  dim: number;
  mean: Float32Array;
  var: Float32Array;
  count = 1e-4;

  constructor(dim: number) {
    this.dim = dim;
    this.mean = new Float32Array(dim);
    this.var = new Float32Array(dim).fill(1);
  }

  updateBatch(X: Float32Array, N: number) {
    const d = this.dim;
    if (N === 0) return;
    // 批均值/方差
    const bMean = new Float32Array(d);
    const bVar = new Float32Array(d);
    for (let n = 0; n < N; n++) {
      const off = n * d;
      for (let i = 0; i < d; i++) bMean[i] = bMean[i]! + X[off + i]!;
    }
    for (let i = 0; i < d; i++) bMean[i] = bMean[i]! / N;
    for (let n = 0; n < N; n++) {
      const off = n * d;
      for (let i = 0; i < d; i++) {
        const dd = X[off + i]! - bMean[i]!;
        bVar[i] = bVar[i]! + dd * dd;
      }
    }
    for (let i = 0; i < d; i++) bVar[i] = bVar[i]! / Math.max(1, N - 1);
    this.merge(bMean, bVar, N);
  }

  private merge(bMean: Float32Array, bVar: Float32Array, n2: number) {
    const d = this.dim;
    const n1 = this.count;
    const nTot = n1 + n2;
    for (let i = 0; i < d; i++) {
      const m1 = this.mean[i]!, m2 = bMean[i]!;
      const v1 = this.var[i]!, v2 = Math.max(1e-6, bVar[i]!);
      const delta = m2 - m1;
      this.mean[i] = (n1 * m1 + n2 * m2) / nTot;
      this.var[i] = (n1 * v1 + n2 * v2 + (n1 * n2 / nTot) * delta * delta) / nTot;
    }
    this.count = nTot;
  }

  transformInto(x: Float32Array, out: Float32Array) {
    for (let i = 0; i < this.dim; i++) {
      const v = (x[i]! - this.mean[i]!) / Math.sqrt(this.var[i]! + 1e-8);
      out[i] = v < -5 ? -5 : v > 5 ? 5 : v;
    }
  }

  /** 直接原地变换（复用输入缓冲） */
  transformInPlace(x: Float32Array) {
    for (let i = 0; i < this.dim; i++) {
      const v = (x[i]! - this.mean[i]!) / Math.sqrt(this.var[i]! + 1e-8);
      x[i] = v < -5 ? -5 : v > 5 ? 5 : v;
    }
  }

  restore(mean: Float32Array, varr: Float32Array, count: number) {
    this.mean.set(mean);
    this.var.set(varr);
    this.count = count;
  }
}
