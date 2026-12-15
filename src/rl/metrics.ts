/** 轻量指标序列（环形 + 降采样），供训练中心图表与训练报告使用 */
export class Series {
  cap: number;
  data: number[] = [];

  constructor(cap = 600) { this.cap = cap; }

  push(v: number) {
    this.data.push(v);
    if (this.data.length > this.cap) {
      // 降采样：丢掉一半历史
      const half: number[] = [];
      for (let i = 0; i < this.data.length; i += 2) half.push(this.data[i]!);
      this.data = half;
    }
  }

  last(): number { return this.data.length ? this.data[this.data.length - 1]! : 0; }

  mean(): number {
    if (!this.data.length) return 0;
    let s = 0;
    for (const v of this.data) s += v;
    return s / this.data.length;
  }
}

export class Ema {
  alpha: number;
  v: number | null = null;
  constructor(alpha = 0.05) { this.alpha = alpha; }
  push(x: number): number {
    this.v = this.v === null ? x : this.v + this.alpha * (x - this.v);
    return this.v;
  }
  get value(): number { return this.v ?? 0; }
}
