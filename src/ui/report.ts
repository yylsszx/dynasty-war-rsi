import type { App } from '@/app';
import { UNIT_TYPES } from '@/data/units';
import { TECH_CATEGORIES, TECH_CAT_NAMES } from '@/data/techtree';
import { rankOf } from '@/rl/ranks';
import { showScreen } from '@/ui/hud';

/** 战报模态 */
export function initReport(app: App) {
  const modal = document.getElementById('modal-report')!;
  const title = document.getElementById('report-title')!;
  const body = document.getElementById('report-body')!;
  const okBtn = document.getElementById('report-ok')!;
  const exitBtn = document.getElementById('report-exit')!;
  let shownFor = '';

  okBtn.addEventListener('click', () => {
    modal.classList.add('hidden');
    app.newBattle(app.mapId);
  });
  exitBtn.addEventListener('click', () => {
    modal.classList.add('hidden');
    showScreen('menu');
  });

  app.ui.onBattleStateChange = () => {
    const b = app.battle;
    if (!b) return;
    // 新对局（未结束态）→ 确保战报弹窗关闭，杜绝残留遮挡吞掉触控
    if (!b.finished) {
      modal.classList.add('hidden');
      return;
    }
    // 检视器/阵营栏等刷新由各自 tick 负责；这里只在终局弹战报
    if (shownFor === `${app.battleNo}`) return;
    shownFor = `${app.battleNo}`;
    const r = b.result!;
    const winnerName = r.winner ? b.factionName(r.winner) : '无（两败俱伤）';
    title.textContent = '战 报';
    const rows = b.factions
      .filter((f) => !f.wild && !f.player)
      .map((f) => {
        const st = b.ledger.stats;
        const my = b.unitsOf(f.id);
        const techSum = TECH_CATEGORIES.reduce((s, c) => s + (f.tech.tiers[c] ?? 0), 0);
        const techDetail = TECH_CATEGORIES.filter((c) => (f.tech.tiers[c] ?? 0) > 0)
          .map((c) => `${TECH_CAT_NAMES[c]}${f.tech.tiers[c]}`).join('·') || '未研发';
        return `<tr style="${r.winner === f.id ? 'color:#e8cf9a' : ''}">
          <td>${f.name}</td>
          <td>${my.length}</td>
          <td>${st.killsBy[f.id] ?? 0}</td>
          <td>${st.deathsBy[f.id] ?? 0}</td>
          <td>${Math.round(st.dmgBy[f.id] ?? 0)}</td>
          <td>${Math.round(st.healsBy[f.id] ?? 0)}</td>
          <td>${Math.round(f.biomass)}</td>
          <td>${(b.occupation.share(f.id).frac * 100).toFixed(0)}%</td>
          <td title="${techDetail}">Lv.${techSum}</td>
        </tr>`;
      })
      .join('');
    // MVP
    let mvp: { name: string; kills: number; level: number; faction: string } | null = null;
    for (const u of b.units) {
      if (u.playerControlled) continue;
      if (!mvp || u.kills > mvp.kills) {
        const f = b.factionState(u.factionId);
        if (f.wild) continue;
        mvp = { name: UNIT_TYPES[u.type]?.name ?? u.type, kills: u.kills, level: u.level, faction: f.name };
      }
    }
    const dur = Math.round(r.ticks / 60);
    body.innerHTML = `
      <div class="rep-winner">${winnerName} 称雄</div>
      <div style="text-align:center;font-size:11px;color:#9a9689;margin-bottom:8px">
        ${r.reason === 'timeout' ? '依战力与疆域裁定' : '歼灭敌军'} · 历时 ${dur} 秒 · 第 ${app.battleNo} 战
      </div>
      <table>
        <tr><th>阵营</th><th>存活</th><th>击杀</th><th>阵亡</th><th>总输出</th><th>治疗</th><th>生物质</th><th>疆域</th><th>军备</th></tr>
        ${rows}
      </table>
      <div class="mvp">
        ${mvp && mvp.kills > 0 ? `战场之魂：${mvp.faction} 的 ${mvp.name}（Lv.${mvp.level}，${mvp.kills} 斩）` : '无人斩获显赫战功'}
      </div>
      <div style="font-size:10px;color:#9a9689;margin-top:10px;line-height:1.7">
        本役经验已${app.settings.onlineLearning ? '喂给 RSI 网络（对局中学习）' : '按设置跳过学习'}；
        RSI 冠军策略当前版本 <b style="color:#c8a96e">v${app.brain.metrics.championVersion}</b>
        · 段位 <b style="color:${rankOf(app.brain.metrics).tier.color}">${rankOf(app.brain.metrics).tier.name} ${'★'.repeat(Math.min(3, rankOf(app.brain.metrics).star))}</b>。
      </div>`;
    modal.classList.remove('hidden');
  };
}
