import type { App } from '@/app';
import type { TrainerEvent } from '@/rl/trainer';
import { Series } from '@/rl/metrics';
import { rankOf } from '@/rl/ranks';
import { drawLineChart } from '@/ui/charts';
import { showScreen } from '@/ui/hud';
import { downloadJson, readJsonFile } from '@/persistence/store';

/** 训练中心 —— 后台自博弈预训练/续训 + 资格赛图表 + RSI 段位体系 + 权重管理 */
export function initTraining(app: App) {
  const $ = (id: string) => document.getElementById(id)!;
  const stepsEl = $('train-steps'), updatesEl = $('train-updates'), champEl = $('train-champion'), spsEl = $('train-sps');
  const startBtn = $('train-start') as HTMLButtonElement;
  const envsSel = $('train-envs') as HTMLSelectElement;
  const budgetSel = $('train-budget') as HTMLSelectElement;
  const exportBtn = $('train-export'), importBtn = $('train-import'), importFile = $('train-import-file') as HTMLInputElement;
  const resetBtn = $('train-reset');
  const promotesEl = $('train-promotes');
  const rankBadgeEl = $('train-rank-badge'), rankFillEl = $('train-rank-fill'), rankSubEl = $('train-rank-sub');
  const leagueLastEl = $('train-league-last');
  const canv = (id: string) => $(id) as HTMLCanvasElement;

  const series = {
    winRate: new Series(), piLoss: new Series(), vLoss: new Series(),
    entropy: new Series(), reward: new Series(), sps: new Series(),
  };
  let running = false;
  let raf = 0;
  let last = performance.now();
  let uiAcc = 0;

  function onEvent(e: TrainerEvent) {
    if (e.type === 'update') {
      series.piLoss.push(e.piLoss);
      series.vLoss.push(e.vLoss);
      series.entropy.push(e.entropy);
    } else if (e.type === 'league') {
      series.winRate.push(e.winRate);
      const pct = Math.round(e.winRate * 100);
      const cls = e.winRate >= 0.6 ? 'win' : e.winRate >= 0.4 ? 'even' : 'lose';
      leagueLastEl.innerHTML = `<b class="lg-${cls}">${pct}%</b> 胜率（${e.wins}/${e.battles}）<div class="lg-log">${e.log.slice(0, 3).join(' · ')}</div>`;
    } else if (e.type === 'promote') {
      const li = document.createElement('li');
      li.innerHTML = `<b>v${e.version}</b> · ${e.note} <span style="color:#5a564d">(${new Date().toLocaleTimeString()})</span>`;
      promotesEl.insertBefore(li, promotesEl.firstChild);
      refreshChips();
    }
  }

  function refreshChips() {
    const m = app.brain.metrics;
    stepsEl.textContent = m.microSteps.toLocaleString();
    updatesEl.textContent = String(m.microUpdates);
    champEl.textContent = `v${m.championVersion}`;
    const tr = app.trainer;
    spsEl.textContent = tr ? tr.stats.sps.toFixed(0) : '0';
    // RSI 段位徽章
    const rk = rankOf(m);
    rankBadgeEl.innerHTML = rk.badgeHTML();
    rankFillEl.style.width = `${Math.round(rk.progress * 100)}%`;
    rankFillEl.style.background = `linear-gradient(90deg, ${rk.tier.color}, ${rk.next?.color ?? '#fff'})`;
    const nextName = rk.next ? `${rk.next.name}（${Math.round((rk.next.minScore - rk.tier.minScore) * rk.progress + rk.tier.minScore)}/${rk.next.minScore}）` : '已臻化境';
    rankSubEl.innerHTML = `综合分 ${rk.score.toFixed(1)} · ${rk.tier.name} ${'★'.repeat(Math.min(3, rk.star))} → ${nextName}<span class="tr-hint">段位 = 冠军版本×3 + 历练（步数对数）×5 + 修行（更新÷20），上限 100</span>`;
  }

  function drawCharts() {
    drawLineChart(canv('chart-winrate'), series.winRate.data, { color: '#6ab87a', fill: 'rgba(106,184,122,0.10)', yMin: 0, yMax: 1 });
    drawLineChart(canv('chart-piloss'), series.piLoss.data, { color: '#c8a96e' });
    drawLineChart(canv('chart-vloss'), series.vLoss.data, { color: '#d47878' });
    drawLineChart(canv('chart-entropy'), series.entropy.data, { color: '#7ea8d8' });
    drawLineChart(canv('chart-reward'), series.reward.data, { color: '#e8cf9a' });
    drawLineChart(canv('chart-speed'), series.sps.data, { color: '#9b8ec4' });
  }

  function loop() {
    if (!running) return;
    const now = performance.now();
    const dt = Math.min(50, now - last);
    last = now;
    const trainer = app.trainer!;
    const budget = parseInt(budgetSel.value, 10);
    trainer.run(Math.min(budget * 2, dt)); // rAF 切片
    series.sps.push(trainer.stats.sps);
    uiAcc += dt;
    if (uiAcc > 500) {
      uiAcc = 0;
      refreshChips();
      drawCharts();
    }
    raf = requestAnimationFrame(loop);
  }

  startBtn.addEventListener('click', () => {
    running = !running;
    startBtn.textContent = running ? '暂停训练' : '继续训练';
    if (running) {
      if (!app.trainer) {
        const trainer = app.ensureTrainer();
        trainer.onEvent = onEvent;
      }
      // 依选择重建环境数
      const n = parseInt(envsSel.value, 10);
      if (app.trainer && app.trainer.opts.envs !== n) {
        app.trainer = null;
        const t = app.ensureTrainer(n);
        t.onEvent = onEvent;
      }
      last = performance.now();
      raf = requestAnimationFrame(loop);
    } else {
      cancelAnimationFrame(raf);
    }
  });

  envsSel.addEventListener('change', () => {
    if (app.trainer) {
      app.trainer = null;
      const t = app.ensureTrainer(parseInt(envsSel.value, 10));
      t.onEvent = onEvent;
      refreshChips();
    }
  });

  exportBtn.addEventListener('click', () => {
    const w = app.exportWeights();
    downloadJson(w, `dynasty-war-rsi-brain-v${app.brain.metrics.championVersion}.json`);
  });
  importBtn.addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', async () => {
    const file = importFile.files?.[0];
    if (!file) return;
    try {
      const parsed = (await readJsonFile(file)) as { micro: Parameters<typeof app.loadBrainFiles>[0]; macro: Parameters<typeof app.loadBrainFiles>[1] };
      if (app.loadBrainFiles(parsed.micro, parsed.macro)) {
        app.brain.promote('导入的权重');
        app.saveLocal();
        app.ui.onBrainInfo();
        refreshChips();
        alert('导入成功');
      } else alert('权重文件不兼容');
    } catch {
      alert('导入失败：文件解析错误');
    }
    importFile.value = '';
  });
  resetBtn.addEventListener('click', () => {
    if (!confirm('恢复出厂策略将清除本地学习成果，确定？')) return;
    app.resetBrain();
    promotesEl.innerHTML = '';
    series.winRate.data.length = 0;
    series.piLoss.data.length = 0;
    series.vLoss.data.length = 0;
    series.entropy.data.length = 0;
    refreshChips();
    drawCharts();
  });

  $('train-back').addEventListener('click', () => {
    running = false;
    cancelAnimationFrame(raf);
    startBtn.textContent = '继续训练';
    showScreen('menu');
  });

  refreshChips();
  drawCharts();
  $('train-rank-badge')?.addEventListener('click', () => {
    // 点击徽章：查看段位阶梯
    const rows = app.brain.metrics;
    alert(`RSI 段位阶梯（综合分 = 冠军版本×3 + 历练 + 修行，上限100）\n\n${
      [8, 18, 32, 50, 72, 100].map((_, i) => `${'★'.repeat(3)} ${['锐士','百夫长','校尉','裨将','上将','战神'][i]}`).join('\n')
    }\n\n当前：${rankOf(rows).tier.name} · 综合分 ${rankOf(rows).score.toFixed(1)}`);
  });
}
