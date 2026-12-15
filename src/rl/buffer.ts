/**
 * 轨迹缓冲 —— 以“流（stream）”为单位记录：每个单位一条微策略流（含进化决策步），
 * 每个阵营一条宏策略流。奖励通过 RewardLedger 在两次决策之间累积，
 * 流关闭（阵亡/终局/截断）时打终局奖励，finalize 时逐流算 GAE。
 */
export class RolloutBuffer {
  dim: number;
  capacity: number;
  obs: Float32Array;
  action: Int32Array;
  logp: Float32Array;
  value: Float32Array;
  reward: Float32Array;
  done: Uint8Array;      // 1=终局, 2=截断
  space: Uint8Array;     // 0=主动作空间, 1=辅助(进化)空间
  /** 每 24 字节：微[0..11]策略掩码 [12..17]进化掩码；宏[0..11]繁衍菜单 [12..18]研发 */
  mask: Uint8Array;
  adv: Float32Array;
  ret: Float32Array;
  count = 0;

  /** key → 步索引序列（时间序） */
  streams = new Map<number, number[]>();
  private lastIdx = new Map<number, number>();
  closedKeys = new Set<number>();

  constructor(dim: number, capacity: number) {
    this.dim = dim;
    this.capacity = capacity;
    this.obs = new Float32Array(capacity * dim);
    this.action = new Int32Array(capacity);
    this.logp = new Float32Array(capacity);
    this.value = new Float32Array(capacity);
    this.reward = new Float32Array(capacity);
    this.done = new Uint8Array(capacity);
    this.space = new Uint8Array(capacity);
    this.mask = new Uint8Array(capacity * 24).fill(1);
    this.adv = new Float32Array(capacity);
    this.ret = new Float32Array(capacity);
  }

  get full() { return this.count >= this.capacity; }

  append(
    key: number, obs: Float32Array, action: number, logp: number, value: number, space: number,
    mask16: Uint8Array | null,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    this.obs.set(obs, i * this.dim);
    this.action[i] = action;
    this.logp[i] = logp;
    this.value[i] = value;
    this.reward[i] = 0;
    this.done[i] = 0;
    this.space[i] = space;
    // 先置全 1（兼容短掩码），再拷贝传入掩码
    this.mask.fill(1, i * 24, i * 24 + 24);
    if (mask16) this.mask.set(mask16.subarray(0, 24), i * 24);
    let seq = this.streams.get(key);
    if (!seq) { seq = []; this.streams.set(key, seq); }
    seq.push(i);
    this.lastIdx.set(key, i);
    return i;
  }

  /** 把奖励挂到该流最近一步（决策 i−1 与 i 之间发生的奖励） */
  addReward(key: number, r: number) {
    const i = this.lastIdx.get(key);
    if (i === undefined) return;
    this.reward[i] = this.reward[i]! + r;
  }

  /** 关闭流：终局奖励 + done 标记（不删除索引序列，finalize 仍需） */
  closeStream(key: number, terminalReward: number, mode: 1 | 2) {
    const i = this.lastIdx.get(key);
    if (i !== undefined) {
      this.reward[i] = this.reward[i]! + terminalReward;
      this.done[i] = mode;
    }
    this.lastIdx.delete(key);
    this.closedKeys.add(key);
  }

  isClosed(key: number) { return this.closedKeys.has(key); }
  isOpen(key: number) { return this.lastIdx.has(key); }

  /**
   * finalize：逐流 GAE(γ,λ)；截断流用自身价值近似 bootstrap。
   * 之后 count 个样本即为待训练批次。
   */
  finalize(gamma: number, lam: number, normalizeAdv = true) {
    for (const seq of this.streams.values()) {
      if (seq.length === 0) continue;
      let gaelam = 0;
      let nextV = 0;
      for (let k = seq.length - 1; k >= 0; k--) {
        const i = seq[k]!;
        const d = this.done[i]!;
        if (d === 1) { gaelam = 0; nextV = 0; }
        else if (d === 2) { gaelam = 0; nextV = this.value[i]!; }
        const delta = this.reward[i]! + gamma * nextV - this.value[i]!;
        gaelam = delta + gamma * lam * gaelam;
        this.adv[i] = gaelam;
        this.ret[i] = gaelam + this.value[i]!;
        nextV = this.value[i]!;
      }
    }
    if (!normalizeAdv) return;
    // 优势归一化
    let mu = 0;
    for (let i = 0; i < this.count; i++) mu += this.adv[i]!;
    mu /= Math.max(1, this.count);
    let va = 0;
    for (let i = 0; i < this.count; i++) { const dd = this.adv[i]! - mu; va += dd * dd; }
    va = Math.sqrt(va / Math.max(1, this.count)) + 1e-8;
    for (let i = 0; i < this.count; i++) this.adv[i] = (this.adv[i]! - mu) / va;
  }

  reset(soft = false) {
    this.count = 0;
    this.streams.clear();
    this.lastIdx.clear();
    this.closedKeys.clear();
    if (soft) {
      // 保留已写数组内容（容量复用），仅逻辑清零
    }
  }
}
