import type { App } from '@/app';
import { showScreen } from '@/ui/hud';
import {
  type CampaignState, type SeasonReport, type KingdomState,
  newCampaign, advanceSeason, setPlayerPolicy, serializeCampaign, deserializeCampaign,
  campaignPower,
} from '@/sim/campaign';
import { PROVINCES, PROVINCE_MAP, SEASON_NAMES, cnYear } from '@/data/campaign';

const SAVE_KEY = 'dwr.campaign.v1';

/** 天下大势 —— 战役沙盘界面（舆图 / 编年史 / 国策 / 自动演算） */
export function initCampaign(_app: App) {
  const $ = (id: string) => document.getElementById(id)!;
  const canvas = $('campaign-map') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d')!;
  const chronEl = $('cp-chronicle');
  const kingdomsEl = $('cp-kingdoms');
  const policyEl = $('cp-policy');
  const flashEl = $('cp-flash');

  let state: CampaignState | null = null;
  let lastReport: SeasonReport | null = null;
  let auto = false;
  let autoTimer = 0;
  let pulse = 0;
  let flashTimer = 0;

  // ————— 载入 / 新开 —————
  /** 己方州郡 */
  function provincesOf(st: CampaignState, fid: string) {
    return st.provinces.filter((p) => p.owner === fid);
  }

  function load(): CampaignState {
    if (state) return state;
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) state = deserializeCampaign(raw);
    } catch { /* ignore */ }
    if (!state) state = newCampaign((Date.now() % 87654321) | 1, 'chi');
    return state;
  }
  function save() {
    if (!state) return;
    try { localStorage.setItem(SAVE_KEY, serializeCampaign(state)); } catch { /* 配额溢出静默 */ }
  }

  // ————— 舆图绘制 —————
  function hexToRgba(hex: string, a: number): string {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function drawMap() {
    const st = state!;
    const W = canvas.width, H = canvas.height;
    // 宣纸底
    ctx.fillStyle = '#ece2c8';
    ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 120; i++) {
      const x = (i * 137.5) % W, y = (i * 91.7) % H;
      ctx.strokeStyle = i % 3 ? 'rgba(118,102,74,0.05)' : 'rgba(255,250,232,0.5)';
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 4 + (i % 7), y + 2);
      ctx.stroke();
    }
    const pad = 14;
    const mx = (nx: number) => pad + nx * (W - pad * 2);
    const my = (ny: number) => pad + ny * (H - pad * 2);

    // 邻接线（淡墨 · 贝塞尔微弯，避免直线交叉的僵硬感）
    ctx.strokeStyle = 'rgba(90,76,54,0.19)';
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    for (const p of PROVINCES) {
      for (const adj of p.adj) {
        const q = PROVINCE_MAP[adj]!;
        if (q.id <= p.id) continue;
        const x0 = mx(p.x + p.w / 2), y0 = my(p.y + p.h / 2);
        const x1 = mx(q.x + q.w / 2), y1 = my(q.y + q.h / 2);
        // 垂直偏移的中点 → 轻微弧线（像笔锋提捺）
        const mxp = (x0 + x1) / 2, myp = (y0 + y1) / 2;
        const dx = x1 - x0, dy = y1 - y0;
        const bend = Math.min(16, Math.hypot(dx, dy) * 0.09);
        const nx = -dy / (Math.hypot(dx, dy) || 1), ny = dx / (Math.hypot(dx, dy) || 1);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(mxp + nx * bend, myp + ny * bend, x1, y1);
        ctx.stroke();
      }
    }

    // 州郡
    for (const pd of PROVINCES) {
      const ps = st.provinces.find((p) => p.id === pd.id)!;
      const owner = st.kingdoms.find((k) => k.id === ps.owner)!;
      const x = mx(pd.x), y = my(pd.y), w = pd.w * (W - pad * 2), h = pd.h * (H - pad * 2);
      // 领土填充（阵营色洗染）
      ctx.fillStyle = owner.alive ? hexToRgba(owner.color, 0.26) : 'rgba(58,51,42,0.08)';
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 7);
      ctx.fill();
      ctx.strokeStyle = owner.alive ? hexToRgba(owner.color, 0.85) : 'rgba(58,51,42,0.3)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      // 都城印
      if (owner.alive && ps.id === owner.capital) {
        ctx.fillStyle = hexToRgba(owner.color, 0.95);
        ctx.beginPath();
        ctx.roundRect(x + w - 13, y + 4, 10, 10, 2);
        ctx.fill();
        ctx.fillStyle = '#f6f0dc';
        ctx.font = 'bold 8px "Noto Serif SC","Songti SC","SimSun",serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('都', x + w - 8, y + 9.5);
      }
      // 州名
      ctx.fillStyle = '#38322a';
      ctx.font = `bold ${Math.max(13, Math.min(16, w * 0.16))}px "Noto Serif SC","Songti SC","SimSun",serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(pd.name, x + w / 2, y + h / 2 - 12);
      // 驻军
      ctx.fillStyle = 'rgba(56,50,42,0.75)';
      ctx.font = '10px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText(`兵 ${Math.round(ps.garrison)}`, x + w / 2, y + h / 2 + 5);
      // 兵力条
      const cap = 40 + ps.prosperity * 0.6;
      const bw = Math.min(w - 14, 46);
      ctx.fillStyle = 'rgba(58,51,42,0.14)';
      ctx.fillRect(x + (w - bw) / 2, y + h - 9, bw, 3);
      ctx.fillStyle = hexToRgba(owner.color, 0.9);
      ctx.fillRect(x + (w - bw) / 2, y + h - 9, (bw * Math.min(1, ps.garrison / cap)), 3);
      // 玩家王朝描金
      if (st.playerFid === ps.owner) {
        ctx.strokeStyle = 'rgba(200,150,60,0.95)';
        ctx.lineWidth = 2.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.roundRect(x - 2.5, y - 2.5, w + 5, h + 5, 9);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 战事箭头（上一季战报）
    if (lastReport && lastReport.battles.length) {
      const a = 0.55 + Math.sin(pulse * 3.4) * 0.35;
      for (const bt of lastReport.battles) {
        const atk = state!.kingdoms.find((k) => k.id === bt.atkFid)!;
        const tp = PROVINCE_MAP[bt.provId]!;
        const x0 = mx(PROVINCE_MAP[atk.capital]!.x + PROVINCE_MAP[atk.capital]!.w / 2);
        const y0 = my(PROVINCE_MAP[atk.capital]!.y + PROVINCE_MAP[atk.capital]!.h / 2);
        const x1 = mx(tp.x + tp.w / 2), y1 = my(tp.y + tp.h / 2);
        ctx.strokeStyle = `rgba(181,58,58,${a})`;
        ctx.lineWidth = 2.2;
        ctx.setLineDash([8, 5]);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        ctx.setLineDash([]);
        // 箭头
        const ang = Math.atan2(y1 - y0, x1 - x0);
        ctx.fillStyle = `rgba(181,58,58,${a})`;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 - Math.cos(ang - 0.42) * 11, y1 - Math.sin(ang - 0.42) * 11);
        ctx.lineTo(x1 - Math.cos(ang + 0.42) * 11, y1 - Math.sin(ang + 0.42) * 11);
        ctx.closePath();
        ctx.fill();
        // 胜负印
        const won = bt.winnerFid === bt.atkFid;
        ctx.fillStyle = won ? 'rgba(181,58,58,0.95)' : 'rgba(58,51,42,0.8)';
        ctx.font = 'bold 11px "Noto Serif SC","SimSun",serif';
        ctx.textAlign = 'center';
        ctx.fillText(won ? '克' : '拒', (x0 + x1 * 3) / 4, (y0 + y1 * 3) / 4 - 4);
      }
    }

    // 终局幕
    if (st.finished) {
      ctx.fillStyle = 'rgba(236,226,200,0.82)';
      ctx.fillRect(0, H / 2 - 52, W, 104);
      ctx.strokeStyle = 'rgba(138,106,52,0.6)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(W * 0.08, H / 2 - 44, W * 0.84, 88);
      ctx.fillStyle = '#6b5226';
      ctx.font = 'bold 26px "Noto Serif SC","Songti SC","SimSun",serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const winner = st.kingdoms.find((k) => k.id === st.winnerId);
      ctx.fillText(st.winnerId ? `${winner?.name ?? ''} · 天下既定` : '两败俱伤', W / 2, H / 2 - 12);
      ctx.font = '12px "Noto Serif SC","SimSun",serif';
      ctx.fillStyle = 'rgba(56,50,42,0.85)';
      const lines = wrapText(st.endText ?? '', W * 0.72);
      lines.slice(0, 2).forEach((ln, i) => ctx.fillText(ln, W / 2, H / 2 + 12 + i * 16));
    }
  }

  function wrapText(text: string, maxW: number): string[] {
    const lines: string[] = [];
    let cur = '';
    for (const ch of text) {
      if (ctx.measureText(cur + ch).width > maxW) { lines.push(cur); cur = ch; }
      else cur += ch;
    }
    if (cur) lines.push(cur);
    return lines;
  }

  // ————— 侧栏渲染 —————
  function renderKingdoms() {
    const st = state!;
    kingdomsEl.innerHTML = '';
    const alive = st.kingdoms.filter((k) => k.alive).sort(
      (a, b) => provincesOf(st, b.id).length - provincesOf(st, a.id).length,
    );
    for (const k of alive as KingdomState[]) {
      const provs = provincesOf(st, k.id);
      const gens = st.generals.filter((g) => g.fid === k.id && g.alive).sort((a, b) => b.renown - a.renown);
      const card = document.createElement('div');
      card.className = 'ck-card' + (st.playerFid === k.id ? ' me' : '');
      card.innerHTML = `
        <div class="ck-head">
          <span class="ck-dot" style="background:${k.color}"></span>
          <span class="ck-name">${k.name}</span>
          ${st.playerFid === k.id ? '<span class="ck-me-tag">吾国</span>' : ''}
          <span class="ck-provs">${provs.length} 州</span>
        </div>
        <div class="ck-stats">
          <span>粮草 <b>${Math.round(k.treasury)}</b></span>
          <span>军力 <b>${campaignPower(st, k.id)}</b></span>
          <span>国策 <b>${policyName(k.policy)}</b></span>
        </div>
        ${gens.length ? `<div class="ck-gens">将：${gens.slice(0, 3).map((g) => `${g.name}${g.renown > 12 ? '★' : ''}`).join('、')}</div>` : ''}`;
      kingdomsEl.appendChild(card);
    }
    // 亡国志
    const dead = st.kingdoms.filter((k) => !k.alive);
    if (dead.length) {
      const d = document.createElement('div');
      d.className = 'ck-dead';
      d.textContent = `已灭：${dead.map((k) => k.name).join('、')}`;
      kingdomsEl.appendChild(d);
    }
  }

  function policyName(p: KingdomState['policy']): string {
    return p === 'agri' ? '兴农' : p === 'drill' ? '练兵' : p === 'ally' ? '攻心' : '—';
  }

  function renderChronicle() {
    const st = state!;
    const frag = document.createDocumentFragment();
    const entries = [...st.chronicle].reverse().slice(0, 120);
    let lastYear = -1;
    for (const e of entries) {
      // 年份分组：新年份插入年号分隔（史书卷次感）
      if (e.year !== lastYear) {
        lastYear = e.year;
        const yr = document.createElement('div');
        yr.className = 'ce-year';
        yr.textContent = `〔${st.era}${e.year === 1 ? '元' : cnYear(e.year)}年〕`;
        frag.appendChild(yr);
      }
      const div = document.createElement('div');
      div.className = `ce-item ce-${e.tone}`;
      div.innerHTML = `<i>${e.tone === 'end' ? '◎' : e.tone === 'war' ? '⚔' : e.tone === 'fall' ? '▼' : e.tone === 'rise' ? '▲' : e.tone === 'diplomacy' ? '✦' : '·'}</i><span>${e.text}</span>`;
      frag.appendChild(div);
    }
    chronEl.replaceChildren(frag);
    chronEl.scrollTop = 0;
  }

  function renderMeta() {
    const st = state!;
    $('cp-era').textContent = `${st.era}${st.year === 1 ? '元' : cnYear(st.year)}年`;
    $('cp-turn').textContent = SEASON_NAMES[st.season];
    $('cp-wars').textContent = String(st.stats.battles);
    const adv = $('cp-advance') as HTMLButtonElement;
    adv.disabled = st.finished;
    adv.textContent = st.finished ? '纪元终焉' : '推进一季';
    const autoBtn = $('cp-auto') as HTMLButtonElement;
    autoBtn.classList.toggle('active-btn', auto);
    // 国策面板：春 + 玩家国存活 + 未颁策 + 未终局
    const my = st.playerFid ? st.kingdoms.find((k) => k.id === st.playerFid) : null;
    const showPolicy = !st.finished && st.season === 0 && !!my && my.alive && my.policy === 'none';
    policyEl.classList.toggle('hidden', !showPolicy);
    if (showPolicy && my) {
      policyEl.querySelector<HTMLDivElement>('.cp-policy-title')!.textContent = `春耕已毕，颁本年国策（${my.name}）`;
    }
    // 终局战报全文
    if (st.finished && st.endText && !flashEl.textContent) {
      showFlash(`【天下既定】${st.endText}`);
    }
  }

  function renderAll() {
    drawMap();
    renderKingdoms();
    renderChronicle();
    renderMeta();
  }

  // ————— 战报速递 —————
  function showFlash(text: string) {
    flashEl.textContent = text;
    flashEl.classList.remove('hidden');
    flashTimer = 4600;
  }

  function battleFlash(rep: SeasonReport) {
    if (!rep.battles.length) return;
    const st = state!;
    const lines = rep.battles.map((bt) => {
      const atk = st.kingdoms.find((k) => k.id === bt.atkFid)!;
      const def = st.kingdoms.find((k) => k.id === bt.defFid)!;
      const won = bt.winnerFid === bt.atkFid;
      return `${atk.name}伐${def.name}·${PROVINCE_MAP[bt.provId]!.name} —— ${won ? '城破' : '守住'}（折兵 ${bt.atkDead + bt.defDead}）${bt.heroName ? `· ${bt.heroName}扬威` : ''}`;
    });
    if (rep.fallen.length) {
      lines.push(`☠ ${rep.fallen.map((f) => st.kingdoms.find((k) => k.id === f)!.name).join('、')}国灭`);
    }
    showFlash(lines.join('　'));
  }

  // ————— 推进 —————
  function doAdvance(policy?: 'agri' | 'drill' | 'ally') {
    const st = state!;
    if (st.finished) return;
    if (policy) setPlayerPolicy(st, policy);
    const rep = advanceSeason(st);
    lastReport = rep;
    save();
    renderAll();
    battleFlash(rep);
  }

  // ————— 事件绑定 —————
  $('cp-advance').addEventListener('click', () => {
    const st = state!;
    const my = st.playerFid ? st.kingdoms.find((k) => k.id === st.playerFid) : null;
    if (st.season === 0 && my?.alive && my.policy === 'none') {
      // 春季需先颁国策：点亮面板提示
      policyEl.classList.add('cp-attention');
      setTimeout(() => policyEl.classList.remove('cp-attention'), 900);
      return;
    }
    doAdvance();
  });
  policyEl.querySelectorAll<HTMLButtonElement>('.cp-policy-row button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.p as 'agri' | 'drill' | 'ally' | 'skip';
      if (p === 'skip') {
        const st = state!;
        const my = st.playerFid ? st.kingdoms.find((k) => k.id === st.playerFid) : null;
        if (my) my.policy = 'none'; // 无为也视为已决（本年不再提示）
        // 用哨兵：直接把 season 推进交给 doAdvance，但 policy 为 none 会被再次提示 → 用临时标记
        doAdvanceSkipPolicy();
        return;
      }
      doAdvance(p);
    });
  });
  function doAdvanceSkipPolicy() {
    const st = state!;
    if (st.finished) return;
    // 无为：临时设为 agri 再撤回（避免循环提示）—— 直接本地推进
    const rep = advanceSeason(st);
    lastReport = rep;
    save();
    renderAll();
    battleFlash(rep);
  }

  $('cp-auto').addEventListener('click', () => {
    auto = !auto;
    autoTimer = 0;
    renderMeta();
  });
  $('cp-new').addEventListener('click', () => {
    state = newCampaign((Date.now() % 87654321) | 1, 'chi');
    lastReport = null;
    save();
    renderAll();
    showFlash('新纪元开启：四国并立，逐鹿天下。');
  });
  $('campaign-back').addEventListener('click', () => {
    auto = false;
    showScreen('menu');
  });

  function tick(dt: number) {
    pulse += dt;
    if (auto && state && !state.finished) {
      autoTimer += dt;
      const st = state;
      const my = st.playerFid ? st.kingdoms.find((k) => k.id === st.playerFid) : null;
      const needPolicy = st.season === 0 && my?.alive && my.policy === 'none';
      const interval = needPolicy ? 1600 : 1250;
      if (autoTimer >= interval) {
        autoTimer = 0;
        if (needPolicy) {
          // 自动演算下国策轮换（兴农→练兵→攻心）
          const cycle = (['agri', 'drill', 'ally'] as const)[st.turnCount % 3]!;
          doAdvance(cycle);
        } else {
          doAdvance();
        }
      }
    }
    if (flashTimer > 0) {
      flashTimer -= dt;
      if (flashTimer <= 0) flashEl.classList.add('hidden');
    }
    // 战事箭头脉动重绘（低频）
    if (state && (lastReport?.battles.length || state.finished)) drawMap();
  }

  load();
  renderAll();
  return { tick, onShow: renderAll };
}
