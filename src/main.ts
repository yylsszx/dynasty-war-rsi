import '@/styles/main.css';
import { App } from '@/app';
import { initHud, showScreen } from '@/ui/hud';
import { initRail } from '@/ui/rail';
import { initDock } from '@/ui/dock';
import { initInspector } from '@/ui/inspector';
import { initReport } from '@/ui/report';
import { initTraining } from '@/ui/training';
import { initCodex } from '@/ui/codex';
import { initSettings } from '@/ui/settings';
import { initEditor } from '@/ui/editor';
import { initBriefing } from '@/ui/briefing';
import { initCampaign } from '@/ui/campaign';

async function boot() {
  const loadingText = document.getElementById('loading-text')!;
  const loadingBar = document.querySelector('#loading-bar > div') as HTMLElement;
  const setProgress = (p: number, text: string) => {
    loadingBar.style.width = `${Math.round(p * 100)}%`;
    loadingText.textContent = text;
  };

  setProgress(0.1, '正在锻造 RSI 神经网络…');
  const app = new App();
  await app.init();
  (window as unknown as { __app: App }).__app = app; // E2E / 调试钩子

  setProgress(0.55, '正在点兵布阵…');
  const dock = initDock(app);
  const hud = initHud(app);
  const rail = initRail(app);
  const inspector = initInspector(app);
  initReport(app);
  initTraining(app);
  initCodex();
  initSettings(app);
  initEditor(app);
  const briefing = initBriefing(app);
  const campaign = initCampaign(app);

  // 主菜单
  document.getElementById('menu-battle')!.addEventListener('click', () => {
    showScreen('battle');
    app.newBattle(app.mapId);
  });
  document.getElementById('menu-training')!.addEventListener('click', () => showScreen('training'));
  document.getElementById('menu-editor')!.addEventListener('click', () => showScreen('editor'));
  document.getElementById('menu-codex')!.addEventListener('click', () => showScreen('codex'));
  document.getElementById('menu-settings')!.addEventListener('click', () => showScreen('settings'));
  document.getElementById('menu-campaign')!.addEventListener('click', () => {
    showScreen('campaign');
    campaign.onShow();
  });
  document.getElementById('app-version')!.textContent = 'v3.1.0 · 山河舆图 · 万世文明引擎 · 普通战略形式';

  app.ui.onBrainInfo();

  // UI 心跳（独立于 Phaser）
  let last = performance.now();
  function uiLoop() {
    const now = performance.now();
    const dt = Math.min(50, now - last);
    last = now;
    if (!document.getElementById('screen-battle')!.classList.contains('hidden')) {
      hud.tick(dt);
      dock.tick(dt);
      rail.tick(dt);
      inspector.tick(dt);
      briefing.tick(dt);
      app.mechFrameTick(dt / 1000);
    }
    if (!document.getElementById('screen-campaign')!.classList.contains('hidden')) {
      campaign.tick(dt);
    }
    requestAnimationFrame(uiLoop);
  }
  requestAnimationFrame(uiLoop);

  setProgress(1, '万事俱备');
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* 离线缓存可选 */ });
  }
  setTimeout(() => {
    showScreen('menu');
  }, 350);
}

boot().catch((err) => {
  console.error('boot failed', err);
  const t = document.getElementById('loading-text');
  if (t) t.textContent = `启动失败：${String(err)}`;
});
