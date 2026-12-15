/**
 * 预训练 CLI —— 沙箱内深度强化学习：
 *   npx tsx scripts/train.ts --minutes 30 --envs 8 [--resume] [--note "..."]
 * 产物：src/data/pretrained/{micro.json, macro.json, report.json}
 */
import fs from 'node:fs';
/* eslint-disable no-console */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Brain } from '../src/rl/brain';
import { Trainer, type TrainerEvent } from '../src/rl/trainer';
import { serializeNet, rebuildNet, normFrom, f32ToB64, type BrainFile } from '../src/rl/serialize';
import { Series } from '../src/rl/metrics';
import { Rng } from '../src/core/rng';
import { MICRO_OBS_DIM } from '../src/rl/obs-micro';
import { MACRO_OBS_DIM } from '../src/rl/obs-macro';

const args = process.argv.slice(2);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argNum = (name: string, def: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1] ?? def) : def;
};
const argFlag = (name: string) => args.includes(`--${name}`);
const argStr = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? String(args[i + 1] ?? def) : def;
};

const minutes = argNum('minutes', 30);
const envs = argNum('envs', 8);
const resume = argFlag('resume');
const note = argStr('note', 'sandbox pretrain');
const entCoef = argNum('ent', 0.04); // 熵系数：防策略塌缩（进攻型默认 0.04，较守成型 0.025 更激进）
const style = argStr('style', 'aggressive'); // aggressive=进攻型奖励整形 / balanced=原版
const outDir = path.resolve(__dirname, '../src/data/pretrained');
const runDir = path.resolve(__dirname, '../training-runs');

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(runDir, { recursive: true });

console.log(`[train] budget=${minutes}min envs=${envs} resume=${resume} ent=${entCoef} style=${style}`);

const brain = new Brain(0xD7A9_01);
brain.hyperMicro.entCoef = entCoef;
brain.hyperMacro.entCoef = entCoef;
// 进攻型奖励整形：更高杀伤奖励、更轻阵亡惩罚、更重胜局激励
if (style === 'aggressive') {
  brain.rewardStyle = 'aggressive';
}

function loadInto(brain: Brain, file: BrainFile, kind: 'micro' | 'macro'): boolean {
  const net = rebuildNet(file.net);
  const norm = normFrom(file.net.norm, file.net.inDim);
  if (!net || !norm) return false;
  const target = kind === 'micro' ? brain.microNet : brain.macroNet;
  const tLayers = target.allLayers();
  const sLayers = net.allLayers();
  if (tLayers.length !== sLayers.length) return false;
  // 维度守卫：结构不一致（如观测维度/动作头变更后的旧权重）直接拒绝，杜绝静默错乱
  for (let i = 0; i < tLayers.length; i++) {
    if (tLayers[i]!.W.length !== sLayers[i]!.W.length || tLayers[i]!.b.length !== sLayers[i]!.b.length) return false;
  }
  for (let i = 0; i < tLayers.length; i++) {
    tLayers[i]!.W.set(sLayers[i]!.W);
    tLayers[i]!.b.set(sLayers[i]!.b);
  }
  if (kind === 'micro') {
    brain.microNorm.restore(norm.mean, norm.var, norm.count);
    brain.metrics.microSteps = file.meta.steps;
    brain.metrics.microUpdates = file.meta.updates;
  } else {
    brain.macroNorm.restore(norm.mean, norm.var, norm.count);
    brain.metrics.macroSteps = file.meta.steps;
    brain.metrics.macroUpdates = file.meta.updates;
  }
  brain.metrics.championVersion = file.meta.championVersion;
  return true;
}

if (resume) {
  const mPath = path.join(outDir, 'micro.json');
  const aPath = path.join(outDir, 'macro.json');
  if (fs.existsSync(mPath) && fs.existsSync(aPath)) {
    const ok1 = loadInto(brain, JSON.parse(fs.readFileSync(mPath, 'utf8')) as BrainFile, 'micro');
    const ok2 = loadInto(brain, JSON.parse(fs.readFileSync(aPath, 'utf8')) as BrainFile, 'macro');
    console.log(`[train] resume: micro=${ok1} macro=${ok2} (steps=${brain.metrics.microSteps})`);
  } else {
    console.log('[train] resume: 未找到预训练文件，从零开始');
  }
}

const series = {
  piLoss: new Series(),
  vLoss: new Series(),
  entropy: new Series(),
  winRate: new Series(),
  sps: new Series(),
};
const promoteHistory: { version: number; note: string; at: number }[] = [];

const trainer = new Trainer(brain, { envs, leagueEvery: 20 });
const t0 = Date.now();
const budgetMs = minutes * 60 * 1000;
let lastReport = 0;
let lastSave = 0;

trainer.onEvent = (e: TrainerEvent) => {
  if (e.type === 'update') {
    series.piLoss.push(e.piLoss);
    series.vLoss.push(e.vLoss);
    series.entropy.push(e.entropy);
  } else if (e.type === 'league') {
    series.winRate.push(e.winRate);
    console.log(`[league] 胜率 ${(e.winRate * 100).toFixed(0)}% (${e.wins.toFixed(1)}/${e.battles}) | ${e.log.join(' / ')}`);
  } else if (e.type === 'promote') {
    promoteHistory.push({ version: e.version, note: e.note, at: Date.now() - t0 });
    console.log(`[promote] 冠军 v${e.version} — ${e.note}`);
  } else if (e.type === 'episode') {
    // 静默（量大）
  }
};

function saveCheckpoint() {
  const meta = {
    steps: brain.metrics.microSteps,
    updates: brain.metrics.microUpdates,
    championVersion: brain.metrics.championVersion,
    createdAt: Date.now(),
    note,
  };
  const micro = serializeNet(brain.microNet, brain.microNorm, 'micro', meta);
  const macro = serializeNet(brain.macroNet, brain.macroNorm, 'macro', meta);
  fs.writeFileSync(path.join(runDir, 'micro.json'), JSON.stringify(micro));
  fs.writeFileSync(path.join(runDir, 'macro.json'), JSON.stringify(macro));
  console.log(`[save] checkpoint @ updates=${meta.updates} steps=${meta.steps}`);
}

console.log('[train] 开始自博弈训练…');
while (Date.now() - t0 < budgetMs) {
  trainer.run(2000);
  const now = Date.now();
  if (now - lastReport > 15000) {
    lastReport = now;
    const m = brain.metrics;
    const elapsed = ((now - t0) / 60000).toFixed(1);
    console.log(
      `[t+${elapsed}m] updates=${m.microUpdates} steps=${m.microSteps} macro=${m.macroUpdates}/${m.macroSteps} ` +
      `piLoss=${m.lastMicro ? m.lastMicro.piLoss.toFixed(4) : '-'} vLoss=${m.lastMicro ? m.lastMicro.vLoss.toFixed(3) : '-'} ` +
      `ent=${m.lastMicro ? m.lastMicro.entropy.toFixed(3) : '-'} sps=${trainer.stats.sps.toFixed(0)} ` +
      `episodes=${trainer.stats.episodes} champion=v${m.championVersion} eval=${trainer.stats.evalWinRate ?? '-'}`,
    );
  }
  if (now - lastSave > 180000) {
    lastSave = now;
    saveCheckpoint();
  }
}

console.log('[train] 预算耗尽，收尾…');
trainer.flush();

/** 若存在冠军快照（资格赛证明更强），导出冠军而非当前训练网 */
function exportFile(kind: 'micro' | 'macro'): BrainFile {
  const meta = {
    steps: brain.metrics.microSteps,
    updates: brain.metrics.microUpdates,
    championVersion: brain.metrics.championVersion,
    createdAt: Date.now(),
    note,
  };
  const snap = brain.champion;
  if (snap) {
    const layers = (kind === 'micro' ? snap.micro : snap.macro).layers;
    const norm = kind === 'micro' ? snap.microNorm : snap.macroNorm;
    const dim = kind === 'micro' ? MICRO_OBS_DIM : MACRO_OBS_DIM;
    const heads = kind === 'micro'
      ? [{ name: 'policy', size: 12 }, { name: 'value', size: 1 }, { name: 'evo', size: 6 }]
      : [{ name: 'stance', size: 9 }, { name: 'rally', size: 9 }, { name: 'repro', size: 12 }, { name: 'tech', size: 7 }, { name: 'value', size: 1 }];
    return {
      format: 'dw-brain',
      v: 1,
      kind,
      meta,
      net: {
        inDim: dim,
        hidden: [128, 128],
        heads,
        layers: layers.map((l) => f32ToB64(l)),
        norm: { mean: f32ToB64(norm.mean), var: f32ToB64(norm.var), count: norm.count },
      },
    };
  }
  const net = kind === 'micro' ? brain.microNet : brain.macroNet;
  const norm = kind === 'micro' ? brain.microNorm : brain.macroNorm;
  return serializeNet(net, norm, kind, meta);
}

const micro = exportFile('micro');
const macro = exportFile('macro');
fs.writeFileSync(path.join(outDir, 'micro.json'), JSON.stringify(micro));
fs.writeFileSync(path.join(outDir, 'macro.json'), JSON.stringify(macro));
const report = {
  finishedAt: new Date().toISOString(),
  minutes,
  envs,
  note,
  resume,
  style,
  entCoef,
  metrics: brain.metrics,
  trainerStats: trainer.stats,
  series: {
    piLoss: series.piLoss.data,
    vLoss: series.vLoss.data,
    entropy: series.entropy.data,
    winRate: series.winRate.data,
    sps: series.sps.data,
  },
  promoteHistory,
};
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report));
saveCheckpoint();

console.log('══════════ 训练完成 ══════════');
console.log(`微观更新: ${brain.metrics.microUpdates}   决策步: ${brain.metrics.microSteps}`);
console.log(`宏观更新: ${brain.metrics.macroUpdates}   宏观步: ${brain.metrics.macroSteps}`);
console.log(`冠军版本: v${brain.metrics.championVersion}   资格赛胜率: ${trainer.stats.evalWinRate ?? '-'}`);
console.log(`晋级史: ${promoteHistory.map((p) => `v${p.version}(${(p.at / 60000).toFixed(1)}m)`).join(', ')}`);
console.log(`产物: ${outDir}`);
void Rng;
