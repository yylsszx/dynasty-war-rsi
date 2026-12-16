import type { App } from '@/app';
import type { Briefing, FactionBrief } from '@/sim/briefing';
import { drawLineChart } from '@/ui/charts';

/**
 * 战争简报 UI —— 指挥台「简报」页 + 新刊速递卡片 + 历史存档。
 * 数据全部来自 sim 层 BriefingTracker（30 模拟秒一刊）。
 */
export function initBriefing(app: App) {
  const dock = document.getElementById('command-dock')!;
  const pane = document.createElement('div');
  pane.className = 'dock-pane';
  pane.dataset.pane = 'briefing';
  pane.innerHTML = `
    <div class="briefing-wrap">
      <div class="brief-latest" id="brief-latest"></div>
      <div class="brief-archive">
        <div class="brief-arch-title">往期简报</div>
        <div id="brief-arch-list" class="brief-arch-list"><div class="brief-empty">开战 30 秒后发出第一期前线简报…</div></div>
      </div>
    </div>`;
  dock.querySelector('.dock-body')!.appendChild(pane);

  // 速递卡片（战场右上滑入）
  const card = document.createElement('div');
  card.id = 'brief-card';
  card.innerHTML = `
    <div class="bc-head"><span class="bc-kicker">前线简报</span><span class="bc-time" id="bc-time"></span></div>
    <div class="bc-title" id="bc-title"></div>
    <div class="bc-digest" id="bc-digest"></div>`;
  document.getElementById('screen-battle')!.appendChild(card);

  const archive: Briefing[] = [];
  let cardTimer = 0;

  const fmtDelta = (v: number, digits = 0) => {
    if (Math.abs(v) < 0.01) return '<span class="d-flat">—</span>';
    return v > 0 ? `<span class="d-up">▲${v.toFixed(digits)}</span>` : `<span class="d-down">▼${Math.abs(v).toFixed(digits)}</span>`;
  };
  const pct = (v: number) => `${(v * 100).toFixed(0)}%`;

  function factionRow(f: FactionBrief, maxPower: number) {
    const w = maxPower > 0 ? Math.max(4, (f.power / maxPower) * 100) : 4;
    const trendIcon = f.trend === 'up' ? '<span class="d-up">↗</span>' : f.trend === 'down' ? '<span class="d-down">↘</span>' : '<span class="d-flat">→</span>';
    return `
      <div class="bf-row" data-fid="${f.fid}">
        <span class="bf-dot" style="background:${f.color}"></span>
        <span class="bf-name" title="${f.ruler}">${f.name}</span>
        <span class="bf-trend">${trendIcon}</span>
        <div class="bf-bar"><i style="width:${w}%;background:linear-gradient(90deg,${f.color}99,${f.color})"></i></div>
        <span class="bf-nums">${f.units} 员${f.buildings ? ` · ${f.buildings} 垒` : ''}</span>
        <span class="bf-kd">歼 ${f.kills} / 折 ${f.losses}</span>
        <span class="bf-terr" title="疆域控制">${pct(f.territory)} ${fmtDelta(f.territoryDelta * 100)}</span>
      </div>`;
  }

  function renderLatest(b: Briefing | null) {
    const el = pane.querySelector('#brief-latest') as HTMLElement;
    if (!b) {
      el.innerHTML = '<div class="brief-empty">暂无简报 —— 开战 30 秒后发出第一期前线简报。</div>';
      return;
    }
    const maxPower = Math.max(1, ...b.factions.map((f) => f.power));
    const trendTxt = b.balance.trend === 'expanding' ? '领先优势扩大' : b.balance.trend === 'closing' ? '差距缩小' : '均势相持';
    el.innerHTML = `
      <div class="bl-head">
        <span class="bl-no">第 ${b.id} 刊 · 第 ${Math.floor(b.timeSec / 60)} 分 ${Math.floor(b.timeSec % 60)} 秒</span>
      </div>
      <div class="bl-title">${b.headline}</div>
      <div class="bl-digest">${b.digest}${b.balance.leader ? ` ${b.balance.leader} vs ${b.balance.runnerUp || '群雄'}：${trendTxt}（差 ${b.balance.gapPct.toFixed(0)}%）。` : ''}</div>
      <div class="bf-rows">${b.factions.map((f) => factionRow(f, maxPower)).join('')}</div>
      ${b.mvp ? `<div class="bl-mvp">⭐ 战场之星：${b.mvp.faction}的${b.mvp.unitName}（Lv.${b.mvp.level} · ${b.mvp.kills} 斩）</div>` : ''}
      ${b.wildSummary ? `<div class="bl-wild">四野异动：${b.wildSummary}</div>` : ''}
      ${b.events.length ? `<div class="bl-events">${b.events.map((e) => `<div class="bl-ev" data-tag="${e.tag}"><i>${Math.floor(e.t / 60)}′</i>${e.text}</div>`).join('')}</div>` : ''}
      <canvas id="brief-spark" width="520" height="64"></canvas>`;
    const cv = el.querySelector('#brief-spark') as HTMLCanvasElement | null;
    if (cv && b.factions[0]) {
      const hist = b.powerHistory[b.factions[0]!.fid] ?? [];
      drawLineChart(cv, hist, { color: b.factions[0]!.color, fill: `${b.factions[0]!.color}22` });
    }
    // 点击阵营行 → 切换统辖
    el.querySelectorAll('.bf-row').forEach((row) => {
      row.addEventListener('click', () => {
        const fid = (row as HTMLElement).dataset.fid!;
        const f = app.battle?.factionState(fid);
        if (f && !f.wild && !f.player) {
          app.selectedFactionId = fid;
          app.ui.onToast(`已统辖「${f.name}」`);
        }
      });
    });
  }

  function renderArchive() {
    const list = pane.querySelector('#brief-arch-list') as HTMLElement;
    if (archive.length === 0) return;
    list.innerHTML = archive.slice().reverse().map((b) => `
      <button class="arch-item" data-id="${b.id}">
        <span class="ai-no">第${b.id}刊</span>
        <span class="ai-title">${b.headline}</span>
        <span class="ai-time">${Math.floor(b.timeSec / 60)}′${Math.floor(b.timeSec % 60)}″</span>
      </button>`).join('');
    list.querySelectorAll('.arch-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = archive.find((x) => x.id === Number((btn as HTMLElement).dataset.id));
        if (b) renderLatest(b);
      });
    });
  }

  function showCard(b: Briefing) {
    (card.querySelector('#bc-time') as HTMLElement).textContent = `第 ${Math.floor(b.timeSec / 60)} 分 ${Math.floor(b.timeSec % 60)} 秒`;
    (card.querySelector('#bc-title') as HTMLElement).textContent = b.headline;
    (card.querySelector('#bc-digest') as HTMLElement).textContent = b.digest;
    card.classList.add('show');
    cardTimer = 5200;
  }

  app.ui.onBriefing = (b) => {
    archive.push(b);
    if (archive.length > 12) archive.shift();
    const tab = dock.querySelector('.dock-tabs button[data-tab="briefing"]');
    tab?.classList.add('has-new');
    renderLatest(b);
    renderArchive();
    showCard(b);
  };

  // 打开简报页 → 清除未读
  dock.querySelector('.dock-tabs button[data-tab="briefing"]')!.addEventListener('click', () => {
    dock.querySelector('.dock-tabs button[data-tab="briefing"]')?.classList.remove('has-new');
    if (archive.length) renderLatest(archive[archive.length - 1]!);
  });

  card.addEventListener('click', () => {
    card.classList.remove('show');
    cardTimer = 0;
    // 打开简报页
    dock.querySelector('.dock-tabs button[data-tab="briefing"]')!.dispatchEvent(new Event('click'));
  });

  renderLatest(null);

  return {
    tick(dt: number) {
      if (cardTimer > 0 && (cardTimer -= dt) <= 0) {
        card.classList.remove('show');
      }
    },
  };
}
