import type { App } from '@/app';
import { EXTRA_COLORS } from '@/data/factions';
import { ENGINE } from '@/config/constants';
import { TECH_CATEGORIES } from '@/data/techtree';
import { rankOf } from '@/rl/ranks';

/** 阵营栏（卡片）+ 新建阵营模态 */
export function initRail(app: App) {
  const rail = document.getElementById('faction-rail')!;
  const addBtn = document.getElementById('btn-add-faction')!;
  const modal = document.getElementById('modal-faction')!;
  const nameInput = document.getElementById('new-faction-name') as HTMLInputElement;
  const colorsEl = document.getElementById('color-options')!;
  const cancelBtn = document.getElementById('modal-faction-cancel')!;
  const okBtn = document.getElementById('modal-faction-ok')!;
  let pickedColor = EXTRA_COLORS[0]!;

  addBtn.addEventListener('click', () => {
    const regulars = app.battle?.factions.filter((f) => !f.wild && !f.player) ?? [];
    if (regulars.length >= ENGINE.maxRegularFactions) {
      app.ui.onToast(`至多 ${ENGINE.maxRegularFactions} 个常规阵营`);
      return;
    }
    colorsEl.innerHTML = '';
    EXTRA_COLORS.forEach((c, i) => {
      const div = document.createElement('div');
      div.className = 'color-opt' + (i === 0 ? ' selected' : '');
      div.style.background = c;
      div.dataset.color = c;
      div.addEventListener('click', () => {
        colorsEl.querySelectorAll('.color-opt').forEach((e) => e.classList.remove('selected'));
        div.classList.add('selected');
        pickedColor = c;
      });
      colorsEl.appendChild(div);
    });
    pickedColor = EXTRA_COLORS[0]!;
    nameInput.value = '';
    modal.classList.remove('hidden');
  });
  cancelBtn.addEventListener('click', () => modal.classList.add('hidden'));
  okBtn.addEventListener('click', () => {
    const name = nameInput.value.trim();
    if (!name) return;
    if (app.addFaction(name, pickedColor)) modal.classList.add('hidden');
    else app.ui.onToast('加入失败（名称或数量限制）');
  });

  function render() {
    const b = app.battle;
    if (!b) { rail.innerHTML = ''; return; }
    const factions = b.factions.filter((f) => !f.wild && !f.player);
    rail.innerHTML = '';
    for (const f of factions) {
      const card = document.createElement('div');
      card.className = 'faction-card' + (f.id === app.selectedFactionId ? ' selected' : '');
      const my = b.unitsOf(f.id);
      const hp = my.reduce((s, u) => s + u.hp, 0);
      const hpCap = my.reduce((s, u) => s + u.maxHp, 0);
      const sta = my.reduce((s, u) => s + u.stamina, 0);
      const staCap = my.reduce((s, u) => s + u.maxStamina, 0);
      const cmd = b.commanderOf(f.id);
      const techSum = TECH_CATEGORIES.reduce((s, c) => s + (f.tech.tiers[c] ?? 0), 0);
      const rk = rankOf(app.brain.metrics);
      const dip = factions
        .filter((o) => o.id !== f.id)
        .map((o) => {
          const stance = b.diplomacy.evaluateStance(f.id, o.id);
          return `<span class="dip-${stance}">${o.name.slice(0, 2)}·${stance === 'allied' ? '盟' : stance === 'hostile' ? '敌' : stance === 'friendly' ? '善' : stance === 'cold' ? '冷' : '中'}</span>`;
        })
        .join('');
      card.innerHTML = `
        <div class="fc-head">
          <span class="fc-dot" style="background:${f.color};color:${f.color}"></span>
          <span class="fc-name">${f.name}</span>
          <span class="fc-managed${f.managed ? '' : ' off'}">${f.managed ? 'AI托管' : '手动'}</span>
        </div>
        <div class="fc-stats">
          <span>兵力 <b>${my.length}</b></span>
          <span>补给 <b>${staCap ? Math.round((sta / staCap) * 100) : 0}%</b></span>
          <span>建筑 <b>${b.buildings.filter((x) => x.factionId === f.id).length}</b></span>
          <span>生物质 <b>${Math.floor(f.biomass)}</b></span>
        </div>
        <div class="fc-bar"><div style="width:${hpCap ? Math.round((hp / hpCap) * 100) : 0}%;background:${f.color}"></div></div>
        <div class="fc-cmd">${f.ruler} · ${cmd ? `Lv.${cmd.level} 统率+${Math.round((cmd.getBuff().atk - 1) * 100)}%` : '无统帅'} · 军备<span class="fc-tech">Lv.${techSum}</span>${f.managed ? `<span class="fc-rank" style="color:${rk.tier.color}" title="RSI 策略段位：${rk.tier.name}${'★'.repeat(Math.min(3, rk.star))}（综合分 ${rk.score.toFixed(1)}）">[${rk.tier.glyph}]</span>` : ''}</div>
        ${dip ? `<div class="fc-dip">${dip}</div>` : ''}`;
      card.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target.classList.contains('fc-managed')) {
          app.toggleManaged(f.id);
          return;
        }
        app.selectedFactionId = f.id;
        app.buildType = null;
        render();
      });
      rail.appendChild(card);
    }
  }

  let t = 0;
  function tick(dt: number) {
    t += dt;
    if (t > 0.4) { t = 0; render(); }
  }
  return { tick, render };
}
