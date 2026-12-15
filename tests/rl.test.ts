import { describe, it, expect } from 'vitest';
import { ActorCriticNet } from '@/rl/nn';
import { RolloutBuffer } from '@/rl/buffer';
import { maskedSoftmaxInto, catSample, catEntropy } from '@/rl/dist';
import { f32ToB64, b64ToF32, serializeNet, rebuildNet } from '@/rl/serialize';
import { ppoUpdateMicro, defaultPpoHyper } from '@/rl/ppo';
import { paramPairsOf, Adam } from '@/rl/optim';
import { Brain } from '@/rl/brain';
import { Trainer } from '@/rl/trainer';
import { Rng } from '@/core/rng';
import { MICRO_OBS_DIM } from '@/rl/obs-micro';
import { MACRO_OBS_DIM } from '@/rl/obs-macro';

function tinyNet() {
  const rng = new Rng(99);
  return new ActorCriticNet(3, [4], [
    { name: 'policy', size: 2, gain: 0.5, bias: 0 },
    { name: 'value', size: 1, gain: 1.0, bias: 0 },
  ], rng);
}

function quadLoss(net: ActorCriticNet, X: Float32Array, N: number): number {
  const fwd = net.forwardBatch(X, N);
  let s = 0;
  for (let i = 0; i < fwd.headOut.length; i++) s += fwd.headOut[i]! * fwd.headOut[i]!;
  return s;
}

describe('反向传播数值梯度检查（手写 BP 的正确性证明）', () => {
  it('∂L/∂W 与数值梯度一致（相对误差 < 2e-3）', () => {
    const net = tinyNet();
    const rng = new Rng(7);
    const N = 6;
    const X = new Float32Array(N * 3);
    for (let i = 0; i < X.length; i++) X[i] = rng.next() * 2 - 1;

    const fwd = net.forwardBatch(X, N);
    const dHeads = new Float32Array(fwd.headOut.length);
    for (let i = 0; i < dHeads.length; i++) dHeads[i] = 2 * fwd.headOut[i]!; // L = Σ out²
    net.zeroGrads();
    net.backwardBatch(fwd, dHeads);

    const eps = 1e-4;
    let checked = 0;
    let maxRel = 0;
    for (const layer of net.allLayers()) {
      // 每层抽 6 个权重 + 2 个偏置
      const picks: [Float32Array, Float32Array, number][] = [];
      for (let k = 0; k < 6; k++) picks.push([layer.W, layer.gW, Math.floor(rng.next() * layer.W.length)]);
      for (let k = 0; k < 2 && k < layer.b.length; k++) picks.push([layer.b, layer.gb, k]);
      for (const [p, g, idx] of picks) {
        const orig = p[idx]!;
        p[idx] = orig + eps;
        const lp = quadLoss(net, X, N);
        p[idx] = orig - eps;
        const lm = quadLoss(net, X, N);
        p[idx] = orig;
        const num = (lp - lm) / (2 * eps);
        const ana = g[idx]!;
        const rel = Math.abs(num - ana) / Math.max(1e-6, Math.abs(num) + Math.abs(ana));
        expect(rel).toBeLessThan(2e-3);
        maxRel = Math.max(maxRel, rel);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
    void maxRel;
  });
});

describe('分布运算', () => {
  it('掩码 softmax：非法动作概率为 0 且归一', () => {
    const logits = new Float32Array([1, 2, 3, 4, 5, 6]);
    const mask = new Uint8Array([1, 0, 1, 0, 1, 0]);
    const out = new Float32Array(6);
    maskedSoftmaxInto(logits, 0, 6, mask, 0, out, 0);
    expect(out[1]).toBe(0);
    expect(out[3]).toBe(0);
    expect(out[5]).toBe(0);
    const sum = out[0]! + out[2]! + out[4]!;
    expect(sum).toBeCloseTo(1, 6);
    expect(out[4]).toBeGreaterThan(out[0]);
  });

  it('采样落在合法动作上', () => {
    const probs = new Float32Array([0.2, 0, 0.5, 0, 0.3, 0]);
    const rng = new Rng(3);
    for (let i = 0; i < 200; i++) {
      const a = catSample(probs, 0, 6, rng);
      expect([0, 2, 4]).toContain(a);
    }
    const h = catEntropy(probs, 0, 6);
    expect(h).toBeGreaterThan(0.9);
    expect(h).toBeLessThan(2 * Math.log(3));
  });
});

describe('GAE 手算校验', () => {
  it('γ=λ=0.5 三步流与手算一致', () => {
    const buf = new RolloutBuffer(3, 16);
    const obs = new Float32Array(3);
    const key = 1;
    // v = [1,2,3], r = [1,1,1], 末步终局
    buf.append(key, obs, 0, 0, 1, 0, null);
    buf.reward[0] = 1;
    buf.append(key, obs, 0, 0, 2, 0, null);
    buf.reward[1] = 1;
    buf.append(key, obs, 0, 0, 3, 0, null);
    buf.reward[2] = 1;
    buf.done[2] = 1;
    buf.finalize(0.5, 0.5, false);
    // 手算：adv=[1, 0, -2], ret=[2, 2, 1]
    expect(buf.adv[0]).toBeCloseTo(1, 6);
    expect(buf.adv[1]).toBeCloseTo(0, 6);
    expect(buf.adv[2]).toBeCloseTo(-2, 6);
    expect(buf.ret[0]).toBeCloseTo(2, 6);
    expect(buf.ret[1]).toBeCloseTo(2, 6);
    expect(buf.ret[2]).toBeCloseTo(1, 6);
  });
});

describe('PPO 学习方向', () => {
  it('熵正则在零优势下推动策略回归均匀分布（回归测试：熵梯度符号）', () => {
    const brain = new Brain(4242);
    const net = brain.microNet;
    const rng = new Rng(9);
    const OBS = new Float32Array(MICRO_OBS_DIM);
    for (let i = 0; i < OBS.length; i++) OBS[i] = rng.next() * 0.4;
    const MASK = new Uint8Array(16).fill(1);
    const mkBuf = (adv: number) => {
      const buf = new RolloutBuffer(MICRO_OBS_DIM, 512);
      const fwd = net.forwardBatch(OBS, 1);
      const probs = new Float32Array(12);
      maskedSoftmaxInto(fwd.headOut, 0, 12, MASK, 0, probs, 0);
      const logp = Math.log(Math.max(1e-9, probs[3]!));
      const value = fwd.headOut[fwd.headStride - 1]!;
      for (let i = 0; i < 128; i++) buf.append(1, OBS, 3, logp, value, 0, MASK);
      buf.done[127] = 1;
      buf.finalize(0.99, 0.95, false);
      for (let i = 0; i < 128; i++) { buf.adv[i] = adv; buf.ret[i] = value; }
      return buf;
    };
    const entropyOf = () => {
      const fwd = net.forwardBatch(OBS, 1);
      const probs = new Float32Array(12);
      maskedSoftmaxInto(fwd.headOut, 0, 12, MASK, 0, probs, 0);
      return catEntropy(probs, 0, 12);
    };
    const pairs = paramPairsOf(net);
    const adam = new Adam(3e-3, pairs);
    const hyper = (ent: number) => ({ epochs: 2, minibatch: 128, clip: 0.2, vclip: 2, entCoef: ent, klTarget: 10, gradClip: 0.5 });
    // 先压尖
    for (let k = 0; k < 8; k++) ppoUpdateMicro(net, mkBuf(1), hyper(0), adam, pairs, rng);
    const peaked = entropyOf();
    expect(peaked).toBeLessThan(1.0);
    // 零优势 + 熵正则 → 熵回升（用全新 Adam 隔离熵梯度方向属性，
    // 避免上一阶段的动量残留干扰 —— 优化器动力学与梯度符号是两回事）
    const adam2 = new Adam(3e-3, pairs);
    for (let k = 0; k < 8; k++) ppoUpdateMicro(net, mkBuf(0), hyper(0.05), adam2, pairs, rng);
    const recovered = entropyOf();
    expect(recovered).toBeGreaterThan(peaked + 0.5);
  });

  function buildBuf(net: ActorCriticNet, N: number, action: number): RolloutBuffer {
    const buf = new RolloutBuffer(MICRO_OBS_DIM, 512);
    const obs = new Float32Array(MICRO_OBS_DIM);
    const rng = new Rng(5);
    for (let i = 0; i < obs.length; i += 7) obs[i] = rng.next() * 0.5;
    // 记录旧 logp/value
    const scratch = net.forwardSingle(obs, { z: [], a: [], head: new Float32Array(0) } as never) as never;
    void scratch;
    const fwd = net.forwardBatch(obs, 1);
    const probs = new Float32Array(12);
    const maskAll = new Uint8Array(16).fill(1);
    maskedSoftmaxInto(fwd.headOut, 0, 12, maskAll, 0, probs, 0);
    let logp = 0;
    for (let i = 0; i < 12; i++) if (i === action) logp = Math.log(Math.max(1e-9, probs[i]!));
    const value = fwd.headOut[fwd.headStride - 1]!;
    for (let i = 0; i < N; i++) buf.append(1, obs, action, logp, value, 0, maskAll);
    for (let i = 0; i < N; i++) buf.reward[i] = 0;
    buf.done[N - 1] = 1;
    buf.finalize(0.99, 0.95, false);
    // 全部正优势 → 网络应提高该动作概率
    for (let i = 0; i < N; i++) buf.adv[i] = 1;
    for (let i = 0; i < N; i++) buf.ret[i] = 1;
    return buf;
  }

  it('正优势动作的概率被推高', () => {
    const brain = new Brain(123);
    const net = brain.microNet;
    const action = 3;
    const buf = buildBuf(net, 96, action);
    // 更新前概率
    const obs = new Float32Array(MICRO_OBS_DIM);
    const f0 = net.forwardBatch(obs, 1);
    const probs0 = new Float32Array(12);
    const m = new Uint8Array(16).fill(1);
    maskedSoftmaxInto(f0.headOut, 0, 12, m, 0, probs0, 0);
    const before = probs0[action]!;

    const hyper = { ...defaultPpoHyper(), epochs: 3, minibatch: 64, entCoef: 0 };
    const pairs = paramPairsOf(net);
    const adam = new Adam(3e-3, pairs);
    ppoUpdateMicro(net, buf, hyper, adam, pairs, new Rng(1));

    const f1 = net.forwardBatch(obs, 1);
    const probs1 = new Float32Array(12);
    maskedSoftmaxInto(f1.headOut, 0, 12, m, 0, probs1, 0);
    expect(probs1[action]!).toBeGreaterThan(before);
  });

  it('价值回归：vLoss 随更新下降', () => {
    const brain = new Brain(321);
    const net = brain.microNet;
    const runOnce = () => {
      const buf = buildBuf(net, 64, 5);
      for (let i = 0; i < 64; i++) { buf.adv[i] = 0; buf.ret[i] = 2.5; }
      const hyper = { ...defaultPpoHyper(), epochs: 2, minibatch: 64, entCoef: 0 };
      const pairs = paramPairsOf(net);
      const adam = new Adam(5e-3, pairs);
      return ppoUpdateMicro(net, buf, hyper, adam, pairs, new Rng(2)).vLoss;
    };
    const l1 = runOnce();
    const l2 = runOnce();
    expect(l2).toBeLessThan(l1);
  });
});

describe('序列化', () => {
  it('Base64 Float32 往返一致', () => {
    const a = new Float32Array(1000);
    const rng = new Rng(11);
    for (let i = 0; i < a.length; i++) a[i] = (rng.next() - 0.5) * 200;
    const b = b64ToF32(f32ToB64(a));
    expect(b.length).toBe(a.length);
    for (let i = 0; i < a.length; i++) expect(b[i]).toBeCloseTo(a[i]!, 5);
  });

  it('网络序列化往返权重一致', () => {
    const brain = new Brain(777);
    const norm = { mean: brain.microNorm.mean, var: brain.microNorm.var, count: brain.microNorm.count };
    const file = serializeNet(brain.microNet, norm, 'micro', { steps: 1, updates: 2, championVersion: 3, createdAt: 4 });
    const net2 = rebuildNet(file.net);
    expect(net2).toBeTruthy();
    const a = brain.microNet.allLayers();
    const b = net2!.allLayers();
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(b[i]!.W.length).toBe(a[i]!.W.length);
      for (let k = 0; k < a[i]!.W.length; k += 97) expect(b[i]!.W[k]).toBeCloseTo(a[i]!.W[k]!, 6);
    }
  });

  it('冠军晋级建立独立部署网络', () => {
    const brain = new Brain(555);
    brain.stableMode = true;
    expect(brain.champion).toBeNull();
    const p = brain.promote('test');
    expect(brain.champion).toBeTruthy();
    expect(brain.metrics.championVersion).toBe(1);
    expect(p.version).toBe(1);
    // 部署网是独立实例
    expect(brain.deployMicro.net).not.toBe(brain.microNet);
  });
});

describe('训练器冒烟', () => {
  it('多环境自博弈 + 更新可运行', () => {
    const brain = new Brain(2024);
    const trainer = new Trainer(brain, {
      envs: 2,
      microHorizon: 400,
      macroHorizon: 120,
      leagueEvery: 1000,
      mapCycle: ['confrontation'],
    });
    trainer.run(2500);
    expect(brain.metrics.microSteps).toBeGreaterThan(0);
    expect(brain.metrics.microUpdates).toBeGreaterThanOrEqual(1);
    // 首次 league（leagueEvery 大 → 不触发）；强制 flush
    trainer.flush();
    expect(trainer.stats.championVersion).toBeGreaterThanOrEqual(1);
  }, 60000);
});

describe('大脑维度', () => {
  it('观测维度与网络输入一致', () => {
    const brain = new Brain(1);
    expect(brain.microNet.inDim).toBe(MICRO_OBS_DIM);
    expect(brain.macroNet.inDim).toBe(MACRO_OBS_DIM);
    expect(brain.microNet.heads[0]!.size).toBe(12);
    expect(brain.macroNet.heads.length).toBe(5);
    // 参数量级检查（深度网络而非玩具）
    expect(brain.microNet.paramCount).toBeGreaterThan(25000);
    expect(brain.macroNet.paramCount).toBeGreaterThan(28000);
  });
});

describe('RSI 段位体系', () => {
  it('全新大脑 = 初萌段位，分数为零附近', async () => {
    const { rankOf } = await import('@/rl/ranks');
    const brain = new Brain(24680);
    const rk = rankOf(brain.metrics);
    expect(rk.tier.id).toBe(0);
    expect(rk.tier.name).toBe('初萌');
    expect(rk.score).toBeLessThan(8);
    expect(rk.next?.name).toBe('锐士');
  });

  it('综合分单调：冠军版本/步数/更新任一增长不减分', async () => {
    const { rankOf, scoreOf, RANK_TIERS } = await import('@/rl/ranks');
    const m = { microUpdates: 0, macroUpdates: 0, microSteps: 0, macroSteps: 0, championVersion: 0, lastMicro: null, lastMacro: null };
    let prev = scoreOf(m);
    for (let v = 1; v <= 20; v++) {
      const s = scoreOf({ ...m, championVersion: v });
      expect(s).toBeGreaterThan(prev);
      prev = s;
    }
    // 战神可达性：满配分数 ≥ 100
    const full = scoreOf({ ...m, championVersion: 30, microSteps: 50_000_000, microUpdates: 2000 });
    expect(full).toBeGreaterThanOrEqual(100);
    const rkFull = rankOf({ ...m, championVersion: 30, microSteps: 50_000_000, microUpdates: 2000 });
    expect(rkFull.tier.name).toBe('战神');
    expect(rkFull.next).toBeNull();
    // 徽章 HTML 含段位字
    expect(rkFull.badgeHTML()).toContain('战神');
    // 门槛单调
    for (let i = 1; i < RANK_TIERS.length; i++) {
      expect(RANK_TIERS[i]!.minScore).toBeGreaterThan(RANK_TIERS[i - 1]!.minScore);
    }
  });
});
