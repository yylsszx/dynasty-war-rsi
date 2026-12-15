import { Battle } from '@/sim/battle';
import { NullSink } from '@/sim/events';
import { INITIAL_FACTIONS } from '@/data/factions';
import { ENGINE } from '@/config/constants';
import { Brain, type RecorderHooks } from '@/rl/brain';
import { runLeague } from '@/rl/league';
import { Rng } from '@/core/rng';

/**
 * 训练器 —— 多环境自博弈 + 水平线 PPO 更新 + 定期资格赛。
 * Node 预训练（scripts/train.ts）与浏览器训练中心（ui/training.ts）共用。
 */
export interface TrainerOpts {
  envs: number;
  mapCycle: string[];
  seedBase: number;
  leagueEvery: number;
  microHorizon: number;   // 微观步触发线
  macroHorizon: number;
  maxUnits: number;
}

export type TrainerEvent =
  | { type: 'episode'; index: number; winner: string | null; ticks: number }
  | { type: 'update'; kind: 'micro' | 'macro'; piLoss: number; vLoss: number; entropy: number; kl: number; early: boolean }
  | { type: 'league'; winRate: number; wins: number; battles: number; log: string[] }
  | { type: 'promote'; version: number; note: string };

export interface TrainerStats {
  episodes: number;
  updatesMicro: number;
  updatesMacro: number;
  stepsMicro: number;
  stepsMacro: number;
  sps: number;              // 微观步/秒（EMA）
  evalWinRate: number | null;
  championVersion: number;
}

export class Trainer {
  brain: Brain;
  opts: TrainerOpts;
  private envList: { b: Battle; hooks: RecorderHooks }[] = [];
  private episodeCounter = 0;
  private updateRng: Rng;
  private lastLeagueAt = 0;
  private stepWindowStart = 0;
  private stepWindowCount = 0;
  onEvent?: (e: TrainerEvent) => void;

  stats: TrainerStats = {
    episodes: 0, updatesMicro: 0, updatesMacro: 0, stepsMicro: 0, stepsMacro: 0,
    sps: 0, evalWinRate: null, championVersion: 0,
  };

  constructor(brain: Brain, opts?: Partial<TrainerOpts>) {
    this.brain = brain;
    this.opts = {
      envs: 8,
      mapCycle: ['confrontation', 'random', 'canyon', 'urban', 'crossroad', 'islands'],
      seedBase: 1000,
      leagueEvery: ENGINE.leagueEveryUpdates,
      microHorizon: 3800,
      macroHorizon: 900,
      maxUnits: 260,
      ...opts,
    };
    this.updateRng = new Rng(0x5eed42);
    for (let i = 0; i < this.opts.envs; i++) this.envList.push(this.newEnv(i));
  }

  private newEnv(slot: number): { b: Battle; hooks: RecorderHooks } {
    const seed = this.opts.seedBase + this.episodeCounter * 97 + slot * 7919;
    const mapId = this.opts.mapCycle[this.episodeCounter % this.opts.mapCycle.length]!;
    const b = new Battle({
      seed,
      mapId,
      factionSeeds: INITIAL_FACTIONS,
      events: new NullSink(),
      maxUnits: this.opts.maxUnits,
      rewardStyle: this.brain.rewardStyle,
    });
    const hooks = this.brain.battleHooksFor(b, 'train', (slot + 1) * 1_000_000);
    this.episodeCounter++;
    return { b, hooks };
  }

  /** 推进一段时间（毫秒预算） */
  run(budgetMs: number) {
    const t0 = Date.now();
    this.stepWindowStart = t0;
    this.stepWindowCount = 0;
    while (Date.now() - t0 < budgetMs) {
      // 每个 env 一 tick（公平交错）
      let anyAlive = false;
      for (const env of this.envList) {
        if (!env.b.finished) { env.b.step(); anyAlive = true; }
        this.stepWindowCount++;
      }
      // 终局处理
      for (let i = 0; i < this.envList.length; i++) {
        const env = this.envList[i]!;
        if (env.b.finished) {
          env.hooks.closeBattle(env.b);
          const r = env.b.result;
          this.stats.episodes++;
          this.onEvent?.({ type: 'episode', index: this.episodeCounter, winner: r?.winner ?? null, ticks: r?.ticks ?? 0 });
          this.envList[i] = this.newEnv(i);
        }
      }
      if (!anyAlive) continue;
      // 水平线更新
      if (this.brain.microBuf.count >= this.opts.microHorizon) {
        const m = this.brain.updateMicroIfReady(this.updateRng, this.opts.microHorizon);
        if (m) {
          this.stats.updatesMicro = this.brain.metrics.microUpdates;
          this.stats.stepsMicro = this.brain.metrics.microSteps;
          this.onEvent?.({ type: 'update', kind: 'micro', piLoss: m.piLoss, vLoss: m.vLoss, entropy: m.entropy, kl: m.approxKl, early: m.stoppedEarly });
        }
        // 更新耗时计入窗口
        this.maybeLeague();
      }
      if (this.brain.macroBuf.count >= this.opts.macroHorizon) {
        const m = this.brain.updateMacroIfReady(this.updateRng, this.opts.macroHorizon);
        if (m) {
          this.stats.updatesMacro = this.brain.metrics.macroUpdates;
          this.stats.stepsMacro = this.brain.metrics.macroSteps;
          this.onEvent?.({ type: 'update', kind: 'macro', piLoss: m.piLoss, vLoss: m.vLoss, entropy: m.entropy, kl: m.approxKl, early: m.stoppedEarly });
        }
      }
    }
    // SPS 统计
    const dt = (Date.now() - this.stepWindowStart) / 1000;
    if (dt > 0.2 && this.stepWindowCount > 0) {
      const ticksPerSec = this.stepWindowCount / dt;
      // 每 tick 平均产生约 maxUnits/30 个微观决策步
      const est = ticksPerSec * (this.opts.maxUnits / 30);
      this.stats.sps = this.stats.sps === 0 ? est : this.stats.sps * 0.8 + est * 0.2;
    }
  }

  private maybeLeague() {
    const since = this.brain.metrics.microUpdates - this.lastLeagueAt;
    if (since < this.opts.leagueEvery) return;
    this.lastLeagueAt = this.brain.metrics.microUpdates;
    if (!this.brain.champion) {
      // 首次：直接确立冠军
      const p = this.brain.promote('首次冠军确立');
      this.stats.championVersion = this.brain.metrics.championVersion;
      this.onEvent?.({ type: 'promote', version: p.version, note: p.note });
      return;
    }
    const out = runLeague(this.brain, this.brain.champion, { battles: ENGINE.leagueBattles });
    this.stats.evalWinRate = out.winRate;
    this.onEvent?.({ type: 'league', winRate: out.winRate, wins: out.challengerWins, battles: out.battles, log: out.log });
    if (out.winRate >= ENGINE.promoteWinRate) {
      const p = this.brain.promote(`资格赛胜率 ${(out.winRate * 100).toFixed(0)}%`);
      this.stats.championVersion = this.brain.metrics.championVersion;
      this.onEvent?.({ type: 'promote', version: p.version, note: p.note });
    }
  }

  /** 强制结算当前缓冲（收尾用） */
  flush() {
    if (this.brain.microBuf.count > 0) this.brain.updateMicroIfReady(this.updateRng, 1);
    if (this.brain.macroBuf.count > 0) this.brain.updateMacroIfReady(this.updateRng, 1);
    this.lastLeagueAt = -Infinity; // 强制触发一次资格赛评估
    this.maybeLeague();
  }
}
