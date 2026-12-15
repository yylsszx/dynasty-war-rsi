/* eslint-disable no-console */
/**
 * 阵型散布基准 —— 同一预训练大脑 + 同一种子跑完整对局，
 * 每 600 tick 采样：完全重叠对 / 半重叠对 / 最近邻距离。
 * 用于 A/B 验证分离力与空间哈希修复的效果（v1.3）。
 */
import microJson from '@/data/pretrained/micro.json';
import macroJson from '@/data/pretrained/macro.json';
import { Brain } from '@/rl/brain';
import { Battle } from '@/sim/battle';
import { INITIAL_FACTIONS } from '@/data/factions';
import { EventSink } from '@/sim/events';
import { rebuildNet, normFrom, type BrainFile } from '@/rl/serialize';
import { MICRO_OBS_DIM } from '@/rl/obs-micro';
import { MACRO_OBS_DIM } from '@/rl/obs-macro';
import type { SimUnit } from '@/sim/unit';

const microFile = microJson as unknown as BrainFile;
const macroFile = macroJson as unknown as BrainFile;

const SEED = Number(process.env.SEED ?? 987654);
const MAP = process.env.MAP ?? 'confrontation';

function loadBrain(brain: Brain, micro: BrainFile, macro: BrainFile): boolean {
  if (micro.net.inDim !== MICRO_OBS_DIM || macro.net.inDim !== MACRO_OBS_DIM) return false;
  const mNet = rebuildNet(micro.net);
  const mNorm = normFrom(micro.net.norm, MICRO_OBS_DIM);
  const aNet = rebuildNet(macro.net);
  const aNorm = normFrom(macro.net.norm, MACRO_OBS_DIM);
  if (!mNet || !mNorm || !aNet || !aNorm) return false;
  const copyInto = (src: NonNullable<typeof mNet>, dst: NonNullable<typeof mNet>) => {
    const s = src.allLayers(), d = dst.allLayers();
    for (let i = 0; i < Math.min(s.length, d.length); i++) {
      d[i]!.W.set(s[i]!.W);
      d[i]!.b.set(s[i]!.b);
    }
  };
  copyInto(mNet, brain.microNet);
  copyInto(aNet, brain.macroNet);
  brain.microNorm.restore(mNorm.mean, mNorm.var, mNorm.count);
  brain.macroNorm.restore(aNorm.mean, aNorm.var, aNorm.count);
  brain.metrics.microSteps = micro.meta.steps;
  brain.metrics.microUpdates = micro.meta.updates;
  brain.metrics.macroSteps = macro.meta.steps;
  brain.metrics.macroUpdates = macro.meta.updates;
  brain.metrics.championVersion = micro.meta.championVersion;
  return true;
}

const brain = new Brain(48271);
if (!loadBrain(brain, microFile, macroFile)) {
  console.error('预训练权重加载失败');
  process.exit(1);
}
brain.promote('bench');

const b = new Battle({ seed: SEED, mapId: MAP, factionSeeds: INITIAL_FACTIONS, events: new EventSink() });
brain.battleHooksFor(b, 'deploy', 1_000_000_000);

const exp = (a: SimUnit, c: SimUnit) => (a.size + c.size) * 1.35;
const rows: unknown[] = [];
while (!b.finished && b.tickIndex < 7200) {
  b.step();
  if (b.tickIndex % 600 === 0) {
    const us = b.units;
    let exact = 0, half = 0, pairs = 0, sumNn = 0, n = 0, minNn = 1e9;
    for (let i = 0; i < us.length; i++) {
      let nn = 1e9;
      for (let j = 0; j < us.length; j++) {
        if (i === j) continue;
        const d = Math.hypot(us[i]!.x - us[j]!.x, us[i]!.y - us[j]!.y);
        if (d < nn) nn = d;
      }
      if (nn < 1e8) { sumNn += nn; n++; if (nn < minNn) minNn = nn; }
    }
    for (let i = 0; i < us.length; i++)
      for (let j = i + 1; j < us.length; j++) {
        const d = Math.hypot(us[i]!.x - us[j]!.x, us[i]!.y - us[j]!.y);
        pairs++;
        if (d < 2) exact++;
        if (d < exp(us[i]!, us[j]!) * 0.5) half++;
      }
    rows.push({
      t: b.tickIndex, units: us.length, exact, half, pairs,
      minNn: +minNn.toFixed(1), meanNn: n ? +(sumNn / n).toFixed(1) : 0,
    });
  }
}
console.log(JSON.stringify({ seed: SEED, map: MAP, winner: b.result?.winner, reason: b.result?.reason, rows }));
