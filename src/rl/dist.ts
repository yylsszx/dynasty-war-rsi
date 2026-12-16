import type { Rng } from '@/core/rng';

/** 掩码类别分布运算（softmax / logprob / 熵 / 采样 / argmax） */
const NEG = -1e9;

export function maskedSoftmaxInto(
  logits: Float32Array, off: number, size: number,
  mask: Uint8Array | null, maskOff: number,
  out: Float32Array, outOff: number,
  temp = 1,
) {
  // 温度 τ：logits×(1/τ)。τ<1 收敛（更确定），τ>1 发散（更平均）。τ≤0 视作 1。
  const invT = temp > 0 ? 1 / temp : 1;
  let maxv = -Infinity;
  for (let i = 0; i < size; i++) {
    const m = mask ? mask[maskOff + i]! : 1;
    const v = m === 1 ? logits[off + i]! * invT : NEG;
    if (v > maxv) maxv = v;
  }
  let z = 0;
  for (let i = 0; i < size; i++) {
    const m = mask ? mask[maskOff + i]! : 1;
    const v = m === 1 ? logits[off + i]! * invT : NEG;
    const e = Math.exp(v - maxv);
    const p = m === 1 ? e : 0;
    out[outOff + i] = p;
    z += p;
  }
  const inv = 1 / Math.max(1e-12, z);
  for (let i = 0; i < size; i++) out[outOff + i] = out[outOff + i]! * inv;
}

export function catLogProb(probs: Float32Array, off: number, action: number): number {
  const p = Math.max(1e-12, probs[off + action]!);
  return Math.log(p);
}

export function catEntropy(probs: Float32Array, off: number, size: number): number {
  let h = 0;
  for (let i = 0; i < size; i++) {
    const p = probs[off + i]!;
    if (p > 1e-9) h -= p * Math.log(p);
  }
  return h;
}

export function catSample(probs: Float32Array, off: number, size: number, rng: Rng): number {
  const r = rng.next();
  let acc = 0;
  for (let i = 0; i < size; i++) {
    acc += probs[off + i]!;
    if (r <= acc) return i;
  }
  for (let i = size - 1; i >= 0; i--) if (probs[off + i]! > 0) return i;
  return 0;
}

export function catArgmaxMasked(
  logits: Float32Array, off: number, size: number,
  mask: Uint8Array | null, maskOff: number,
): number {
  let best = -Infinity, bi = -1;
  for (let i = 0; i < size; i++) {
    const m = mask ? mask[maskOff + i]! : 1;
    if (m !== 1) continue;
    const v = logits[off + i]!;
    if (v > best) { best = v; bi = i; }
  }
  return bi < 0 ? 0 : bi;
}
