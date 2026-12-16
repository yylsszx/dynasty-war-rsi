import type { App } from '@/app';
import { MAPS } from '@/data/maps';

/** 顶栏 + 提示/toast + 战场控制按钮 */
export function initHud(app: App) {
  const $ = (id: string) => document.getElementById(id)!;
  const chipTime = $('chip-time'), chipUnits = $('chip-units'), chipBld = $('chip-bld');
  const chipBio = $('chip-bio'), chipFps = $('chip-fps'), chipMap = $('chip-map');
  const btnSpeed = $('btn-speed'), btnPause = $('btn-pause'), btnReset = $('btn-reset');
  const btnExit = $('btn-exit'), btnIntent = $('btn-intent');
  const hint = $('tactic-hint'), toast = $('event-toast');
  let hintTimer = 0, toastTimer = 0;
  let uiTimer = 0;

  // 地图选择（内置简易菜单：点击顶栏地图名循环切换）
  const mapIds = Object.keys(MAPS);
  chipMap.addEventListener('click', () => {
    const i = mapIds.indexOf(app.mapId);
    const next = mapIds[(i + 1) % mapIds.length]!;
    app.newBattle(next);
  });
  chipMap.title = '点击换图';

  btnSpeed.addEventListener('click', () => {
    const speeds = [1, 2, 4, 8];
    const i = speeds.indexOf(app.speed);
    app.setSpeed(speeds[(i + 1) % speeds.length]!);
  });
  btnPause.addEventListener('click', () => app.setPaused(!app.paused));
  btnReset.addEventListener('click', () => app.newBattle(app.mapId));
  btnExit.addEventListener('click', () => {
    app.setPaused(true);
    showScreen('menu');
  });
  btnIntent.addEventListener('click', () => {
    app.settings.showIntent = !app.settings.showIntent;
    btnIntent.classList.toggle('active', app.settings.showIntent);
  });
  btnIntent.classList.toggle('active', app.settings.showIntent);

  app.ui.onToast = (msg) => {
    toast.textContent = msg;
    toast.style.opacity = '1';
    toastTimer = 260;
  };
  app.ui.onTactic = (text) => {
    hint.textContent = text;
    hint.style.opacity = '1';
    hintTimer = 130;
  };

  const lastLogCount = { n: 0 };

  function tick(dt: number) {
    if (toastTimer > 0 && (toastTimer -= dt) <= 0) toast.style.opacity = '0';
    if (hintTimer > 0 && (hintTimer -= dt) <= 0) hint.style.opacity = '0';
    uiTimer += dt;
    if (uiTimer < 0.25) return;
    uiTimer = 0;
    const b = app.battle;
    if (!b) return;
    chipTime.textContent = String(Math.floor(b.time));
    chipUnits.textContent = String(b.units.length);
    chipBld.textContent = String(b.buildings.length);
    let bio = 0;
    for (const f of b.factions) bio += f.biomass;
    chipBio.textContent = String(Math.floor(bio));
    chipFps.textContent = String(app.scene?.fps ?? 60);
    chipMap.textContent = app.customMap ? `工坊·${app.customMap.name}` : MAPS[app.mapId]?.name ?? app.mapId;
    btnSpeed.textContent = `${app.speed}×`;
    btnPause.textContent = app.paused ? '▶' : 'Ⅱ';
    lastLogCount.n = b.tickIndex;
  }
  return { tick };
}

/** 屏幕路由 */
export function showScreen(name: 'menu' | 'battle' | 'training' | 'codex' | 'settings' | 'editor' | 'campaign') {
  for (const s of ['menu', 'battle', 'training', 'codex', 'settings', 'editor', 'campaign']) {
    const el = document.getElementById(`screen-${s}`)!;
    el.classList.toggle('hidden', s !== name);
  }
  document.getElementById('screen-loading')!.classList.add('hidden');
}
