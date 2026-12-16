import type { App } from '@/app';
import { saveSettings } from '@/persistence/store';
import { showScreen } from '@/ui/hud';
import { rankOf } from '@/rl/ranks';

/** 设置页 */
export function initSettings(app: App) {
  const $ = (id: string) => document.getElementById(id)!;
  const st = app.settings;

  const bindCheck = (id: string, key: 'stableMode' | 'onlineLearning' | 'showIntent' | 'showBars') => {
    const el = $(id) as HTMLInputElement;
    el.checked = st[key];
    el.addEventListener('change', () => {
      st[key] = el.checked;
      if (key === 'stableMode') app.brain.stableMode = el.checked;
      saveSettings(st);
    });
  };
  bindCheck('st-stable', 'stableMode');
  bindCheck('st-online', 'onlineLearning');
  bindCheck('st-intent', 'showIntent');
  bindCheck('st-hpbar', 'showBars');

  const particles = $('st-particles') as HTMLSelectElement;
  particles.value = String(st.particles);
  particles.addEventListener('change', () => {
    st.particles = parseInt(particles.value, 10);
    saveSettings(st);
  });

  const speed = $('st-speed') as HTMLSelectElement;
  speed.value = String(st.speed);
  speed.addEventListener('change', () => {
    st.speed = parseInt(speed.value, 10);
    app.speed = st.speed;
    saveSettings(st);
  });

  const aimode = $('st-aimode') as HTMLSelectElement;
  aimode.value = st.aiMode;
  aimode.addEventListener('change', () => {
    st.aiMode = aimode.value as typeof st.aiMode;
    saveSettings(st);
  });

  $('settings-save').addEventListener('click', () => {
    saveSettings(st);
    showScreen('menu');
  });
  $('settings-back').addEventListener('click', () => showScreen('menu'));

  // 开源素材署名
  const credit = document.createElement('div');
  credit.style.cssText = 'font-size:10px;color:#9a9689;line-height:1.8;margin-top:10px';
  credit.innerHTML = '画面纹样全部由 Canvas 程序化绘制（水墨舆图风 · 零外部美术资产）· 引擎 <a href="https://phaser.io" target="_blank" rel="noopener" style="color:#c8a96e">Phaser 3</a>（MIT）';
  $('settings-back').parentElement!.appendChild(credit);

  const refresh = () => {
    const m = app.brain.metrics;
    const rk = rankOf(m);
    $('settings-brain-meta').innerHTML =
      `RSI 大脑：微观 ${m.microUpdates} 次更新 / ${m.microSteps.toLocaleString()} 决策步 · 宏观 ${m.macroUpdates} 次更新 · 冠军策略 v${m.championVersion}` +
      ` · 段位 ${rk.tier.name}${'★'.repeat(Math.min(3, rk.star))}（综合分 ${rk.score.toFixed(1)}）` +
      ` · 微网络参数 ${app.brain.microNet.paramCount.toLocaleString()} · 宏网络参数 ${app.brain.macroNet.paramCount.toLocaleString()}`;
    const menuInfo = document.getElementById('menu-brain-info');
    if (menuInfo) {
      menuInfo.innerHTML = m.microSteps > 0
        ? `RSI 策略 v${m.championVersion} · <b style="color:${rk.tier.color}">${rk.tier.name} ${'★'.repeat(Math.min(3, rk.star))}</b> · ${m.microSteps.toLocaleString()} 决策步`
        : 'RSI 策略：全新初始化（训练中心可训练）';
    }
  };
  app.ui.onBrainInfo = refresh;
  refresh();
}
