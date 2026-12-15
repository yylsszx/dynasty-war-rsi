import type { HeadSpec } from '@/rl/nn';
import { ActorCriticNet } from '@/rl/nn';
import { Rng } from '@/core/rng';

/**
 * 大脑序列化 —— 环境无关的 Base64(Float32) + JSON。
 * 浏览器与 Node 共用同一实现（不依赖 btoa/Buffer）。
 */

const TABLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function f32ToB64(a: Float32Array): string {
  const bytes = new Uint8Array(a.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < a.length; i++) view.setFloat32(i * 4, a[i]!, true);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!, b1 = bytes[i + 1] ?? 0, b2 = bytes[i + 2] ?? 0;
    out += TABLE[b0 >> 2];
    out += TABLE[((b0 & 3) << 4) | (b1 >> 4)];
    out += TABLE[((b1 & 15) << 2) | (b2 >> 6)];
    out += TABLE[b2 & 63];
  }
  const pad = bytes.length % 3;
  if (pad === 1) out = out.slice(0, -2) + '==';
  else if (pad === 2) out = out.slice(0, -1) + '=';
  return out;
}

const REV: Record<string, number> = {};
for (let i = 0; i < TABLE.length; i++) REV[TABLE[i]!] = i;

export function b64ToF32(s: string): Float32Array {
  const clean = s.replace(/=+$/, '');
  const len = Math.floor((clean.length * 3) / 4);
  const bytes = new Uint8Array(len);
  let bi = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = REV[clean[i]!] ?? 0, c1 = REV[clean[i + 1]] ?? 0;
    const c2 = REV[clean[i + 2]] ?? 0, c3 = REV[clean[i + 3]] ?? 0;
    bytes[bi++] = (c0 << 2) | (c1 >> 4);
    if (bi < len) bytes[bi++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (bi < len) bytes[bi++] = ((c2 & 3) << 6) | c3;
  }
  const out = new Float32Array(len / 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

export interface NormFile { mean: string; var: string; count: number }
export interface NetFile {
  inDim: number;
  hidden: number[];
  heads: { name: string; size: number }[];
  layers: string[];   // 依次 [W0, b0, W1, b1, ...]
  norm: NormFile;
}
export interface BrainFile {
  format: 'dw-brain';
  v: 1;
  kind: 'micro' | 'macro';
  meta: { steps: number; updates: number; championVersion: number; createdAt: number; note?: string };
  net: NetFile;
}

export function serializeNet(net: ActorCriticNet, norm: { mean: Float32Array; var: Float32Array; count: number }, kind: 'micro' | 'macro', meta: BrainFile['meta']): BrainFile {
  return {
    format: 'dw-brain',
    v: 1,
    kind,
    meta,
    net: {
      inDim: net.inDim,
      hidden: [...net.hidden],
      heads: net.heads.map((h) => ({ name: h.name, size: h.size })),
      layers: net.allLayers().flatMap((l) => [f32ToB64(l.W), f32ToB64(l.b)]),
      norm: { mean: f32ToB64(norm.mean), var: f32ToB64(norm.var), count: norm.count },
    },
  };
}

export function netSpecFrom(file: NetFile): HeadSpec[] {
  // 增益/偏置只影响初始化；载入时重建同构网络后直接覆盖权重
  return file.heads.map((h) => ({ name: h.name, size: h.size, gain: 1.0, bias: 0 }));
}

export function rebuildNet(file: NetFile): ActorCriticNet | null {
  try {
    const net = new ActorCriticNet(file.inDim, file.hidden, netSpecFrom(file), new Rng(1));
    const layers = net.allLayers();
    if (layers.length * 2 !== file.layers.length) return null;
    for (let i = 0; i < layers.length; i++) {
      const W = b64ToF32(file.layers[i * 2]!);
      const b = b64ToF32(file.layers[i * 2 + 1]!);
      if (W.length !== layers[i]!.W.length || b.length !== layers[i]!.b.length) return null;
      layers[i]!.W.set(W);
      layers[i]!.b.set(b);
    }
    return net;
  } catch {
    return null;
  }
}

export function normFrom(file: NormFile, dim: number): { mean: Float32Array; var: Float32Array; count: number } | null {
  const mean = b64ToF64Safe(file.mean, dim);
  const varr = b64ToF64Safe(file.var, dim);
  if (!mean || !varr) return null;
  return { mean, var: varr, count: file.count };
}

function b64ToF64Safe(s: string, dim: number): Float32Array | null {
  try {
    const a = b64ToF32(s);
    return a.length === dim ? a : null;
  } catch {
    return null;
  }
}
