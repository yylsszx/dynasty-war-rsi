import { Battle, type AgentHooks } from '@/sim/battle';
import { NullSink } from '@/sim/events';
import { INITIAL_FACTIONS } from '@/data/factions';
import { ENGINE } from '@/config/constants';
import { Brain, actMicro, actEvolution, actMacro, makeBundle, type PolicyBundle, type WeightsSnapshot } from '@/rl/brain';
import { ActorCriticNet } from '@/rl/nn';
import { Rng } from '@/core/rng';
import { MICRO_OBS_DIM } from '@/rl/obs-micro';
import { MACRO_OBS_DIM } from '@/rl/obs-macro';

/**
 * 资格赛（RSI 晋级机制）—— 挑战者（当前训练网）vs 冠军（冻结快照），
 * 双边轮换、固定种子、argmax 确定性对局；胜率达标即晋级。
 */
export interface EvalOutcome {
  challengerWins: number;
  battles: number;
  winRate: number;
  log: string[];
}

function bundleOf(brain: Brain): { micro: PolicyBundle; macro: PolicyBundle } {
  const m = makeBundle(brain.microNet, MICRO_OBS_DIM, 11);
  m.norm = brain.microNorm;
  const ma = makeBundle(brain.macroNet, MACRO_OBS_DIM, 12);
  ma.norm = brain.macroNorm;
  return { micro: m, macro: ma };
}

function bundleFromSnapshot(snap: WeightsSnapshot): { micro: PolicyBundle; macro: PolicyBundle } | null {
  const mNet = newNet(MICRO_OBS_DIM, snap.micro.layers);
  const maNet = newNet(MACRO_OBS_DIM, snap.macro.layers);
  if (!mNet || !maNet) return null;
  const m = makeBundle(mNet, MICRO_OBS_DIM, 13);
  m.norm.restore(snap.microNorm.mean, snap.microNorm.var, snap.microNorm.count);
  const ma = makeBundle(maNet, MACRO_OBS_DIM, 14);
  ma.norm.restore(snap.macroNorm.mean, snap.macroNorm.var, snap.macroNorm.count);
  return { micro: m, macro: ma };
}

function newNet(dim: number, layers: Float32Array[]): ActorCriticNet | null {
  const rng = new Rng(7);
  const heads = dim === MICRO_OBS_DIM
    ? [
        { name: 'policy', size: 12, gain: 0.01, bias: 0 },
        { name: 'value', size: 1, gain: 1.0, bias: 0 },
        { name: 'evo', size: 6, gain: 0.01, bias: 0 },
      ]
    : [
        { name: 'stance', size: 9, gain: 0.01, bias: 0 },
        { name: 'rally', size: 9, gain: 0.01, bias: 0 },
        { name: 'repro', size: 12, gain: 0.01, bias: 0 },
        { name: 'tech', size: 7, gain: 0.01, bias: 0 },
        { name: 'value', size: 1, gain: 1.0, bias: 0 },
      ];
  const net = new ActorCriticNet(dim, [128, 128], heads, rng);
  const target = net.allLayers();
  if (target.length * 2 !== layers.length) return null;
  for (let i = 0; i < target.length; i++) {
    if (target[i]!.W.length !== layers[i * 2]!.length) return null;
    target[i]!.W.set(layers[i * 2]!);
    target[i]!.b.set(layers[i * 2 + 1]!);
  }
  return net;
}

export function runLeague(
  challenger: Brain,
  champion: WeightsSnapshot | null,
  opts?: { battles?: number; seedBase?: number; mapId?: string },
): EvalOutcome {
  const battles = opts?.battles ?? ENGINE.leagueBattles;
  const seedBase = opts?.seedBase ?? ENGINE.evalSeedBase;
  const mapId = opts?.mapId ?? 'confrontation';
  const log: string[] = [];
  if (!champion) return { challengerWins: 0, battles: 0, winRate: 0, log: ['无冠军，直接晋级'] };

  const chal = bundleOf(challenger);
  const champ = bundleFromSnapshot(champion);
  if (!champ) return { challengerWins: 0, battles: 0, winRate: 0, log: ['冠军快照损坏'] };

  let wins = 0;
  const evalRng = new Rng(0xE7A1);
  for (let k = 0; k < battles; k++) {
    const challengerIsRed = k % 2 === 0;
    const challengerFid = challengerIsRed ? 'red' : 'blue';
    const battle = new Battle({
      seed: seedBase + k,
      mapId,
      factionSeeds: INITIAL_FACTIONS.filter((f) => f.id === 'red' || f.id === 'blue'),
      events: new NullSink(),
      hooks: makeEvalHooks(challengerFid, chal, champ, evalRng),
    });
    let guard = 0;
    while (!battle.finished && guard++ < ENGINE.battleTimeoutTicks + 10) battle.step();
    const winner = battle.result?.winner ?? null;
    const won = winner === challengerFid ? 1 : winner === null ? 0.5 : 0;
    wins += won;
    log.push(`第${k + 1}局 ${won === 1 ? '胜' : won === 0.5 ? '平' : '负'}（${battle.result?.reason ?? 'unknown'}, ${Math.round(battle.tickIndex / 60)}s）`);
  }
  return { challengerWins: wins, battles, winRate: wins / battles, log };
}

function makeEvalHooks(
  challengerFid: string,
  chal: { micro: PolicyBundle; macro: PolicyBundle },
  champ: { micro: PolicyBundle; macro: PolicyBundle },
  rng: Rng,
): AgentHooks {
  return {
    micro: (b, u) => {
      const bundle = u.factionId === challengerFid ? chal.micro : champ.micro;
      return actMicro(bundle, b, u, false, rng).action;
    },
    evolution: (b, u, mask) => {
      const bundle = u.factionId === challengerFid ? chal.micro : champ.micro;
      return actEvolution(bundle, b, u, mask, false, rng).dir;
    },
    macro: (b, f, menu) => {
      const bundle = f.id === challengerFid ? chal.macro : champ.macro;
      const r = actMacro(bundle, b, f, menu, false, rng);
      return { stance: r.stance, rally: r.rally, repro: r.repro, tech: r.tech };
    },
  };
}
