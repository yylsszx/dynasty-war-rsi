import type { App } from '@/app';
import { showScreen } from '@/ui/hud';
import {
  type CampaignState, type SeasonReport, type KingdomState,
  newCampaign, advanceSeason, setPlayerPolicy, serializeCampaign, deserializeCampaign,
  stageOf, phaseLabel, populationOf, techLabel,
} from '@/sim/campaign';
import { PROVINCES, PROVINCE_MAP, SEASON_NAMES, cnYear } from '@/data/campaign';
import {
  CampaignMap, marchOriginOf, marchPathOf, provinceCenter,
  type MarchActor, type BattleMark, type TerritoryBlend,
} from '@/ui/campaignMap';

const SAVE_KEY = 'dwr.campaign.v1';

/**
 * 天下大势 · 山河舆图（v3.1 呈现层）。
 *
 * 普通战略游戏形式：连续疆域地图为主体，领土连片成国；
 * 军队行军、战场交锋、领土易色皆在图上实时呈现；
 * 势力紧凑排行 + 点击州郡/国家出详情浮层；编年史收为纪事带与史册抽屉。
 * 每季动画时间线：行军(0..0.5) → 交锋(0.5..0.8) → 易色(0.78..1)。
 */

/** 一季动画总时长（秒） */
const SEASON_SECONDS = 1.8;
/** 自动演算季间停顿（秒） */
const AUTO_GAP = 0.55;

interface SeasonAnim {
  rep: SeasonReport;
  t: number;
  fired: boolean[];
  actors: MarchActor[];
  marks: BattleMark[];
  blends: TerritoryBlend[];
  blendsIn: boolean;
}

interface ProvSnap {
  color: string;
}

export function initCampaign(_app: App) {
  const $ = (id: string) => document.getElementById(id)!;
  const canvas = $('campaign-map') as HTMLCanvasElement;
  const cmap = new CampaignMap(canvas);
  const chronbarLine = $('cp-chronline');
  const chronToggle = $('cp-chron-toggle');
  const drawerEl = $('cp-drawer');
  const chronEl = $('cp-chronicle');
  const kingdomsEl = $('cp-kingdoms');
  const tombsWrapEl = $('cp-tombs-wrap');
  const tombsEl = $('cp-tombs');
  const policyEl = $('cp-policy');
  const flashEl = $('cp-flash');
  const popoverEl = $('cp-popover');
  const popTitle = $('cp-pop-title');
  const popBody = $('cp-pop-body');
  const popClose = $('cp-pop-close');
  const wrapEl = $('campaign-map-wrap');

  let state: CampaignState | null = null;
  let auto = false;
  let autoTimer = 0;
  let flashTimer = 0;
  let anim: SeasonAnim | null = null;

  // ————— 载入 / 新开 —————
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

  // ————— 快照（领土易色动画依据）—————
  function snapshot(st: CampaignState): Map<string, ProvSnap> {
    const m = new Map<string, ProvSnap>();
    for (const p of st.provinces) {
      const k = st.kingdoms.find((x) => x.id === p.owner);
      m.set(p.id, { color: k?.color ?? '#777777' });
    }
    return m;
  }

  // ————— 详情浮层 —————
  function showPopover(clientX: number, clientY: number, title: string, html: string) {
    popTitle.textContent = title;
    popBody.innerHTML = html;
    popoverEl.classList.remove('hidden');
    // 定位：锚点在 wrap 内并夹取边界
    const wr = wrapEl.getBoundingClientRect();
    const pr = popoverEl.getBoundingClientRect();
    let x = clientX - wr.left + 14;
    let y = clientY - wr.top - 10;
    if (x + pr.width > wr.width - 10) x = Math.max(10, wr.width - pr.width - 10);
    if (y + pr.height > wr.height - 10) y = Math.max(10, wr.height - pr.height - 10);
    popoverEl.style.left = `${x}px`;
    popoverEl.style.top = `${y}px`;
  }
  function hidePopover() {
    popoverEl.classList.add('hidden');
  }
  popClose.addEventListener('click', hidePopover);

  // 点击州郡 → 州详情浮层
  canvas.addEventListener('pointerdown', (e) => {
    if (anim) return; // 动画进行中不响应，防误触
    const st = state!;
    const rect = canvas.getBoundingClientRect();
    const scale = canvas.width / Math.max(1, rect.width);
    const px = (e.clientX - rect.left) * scale;
    const py = (e.clientY - rect.top) * scale;
    const hit = cmap.provinceHit(px, py);
    if (!hit) { hidePopover(); return; }
    const ps = st.provinces.find((p) => p.id === hit.id);
    if (!ps) return;
    const owner = st.kingdoms.find((k) => k.id === ps.owner);
    const stage = owner ? stageOf(st, owner) : null;
    const cap = 40 + ps.prosperity * 0.6;
    const provs = owner ? provincesOf(st, owner.id).length : 0;
    showPopover(e.clientX, e.clientY, `${hit.name} · 州情`, `
      <div class="pop-line"><i>属国</i><b style="color:${owner?.color ?? '#777'}">${owner?.name ?? '—'}${owner && st.playerFid === owner.id ? '（吾国）' : ''}</b></div>
      ${owner ? `<div class="pop-line"><i>国势</i><b>${stage ? stage.label : '—'} · ${provs} 州</b></div>` : ''}
      <div class="pop-line"><i>民庶</i><b>${Math.round(ps.prosperity)} / 100</b></div>
      <div class="pop-line"><i>驻军</i><b>${Math.round(ps.garrison)}（额 ${Math.round(cap)}）</b></div>
      <div class="pop-line"><i>地形</i><b>${hit.terrain === 'plain' ? '平原' : hit.terrain === 'forest' ? '山林' : hit.terrain === 'hill' ? '丘麓' : hit.terrain === 'river' ? '水乡' : '泽薮'}</b></div>
      <div class="pop-gauge"><span>屯戍</span><div class="gauge"><i style="width:${Math.min(100, (ps.garrison / cap) * 100)}%"></i></div></div>
      ${owner?.alive ? `<div class="pop-note">君主 ${owner.ruler} · 立国${cnYear(Math.max(1, st.year - owner.bornYear + 1))}年</div>` : ''}
    `);
  });

  // ————— 排行（紧凑行 · 点击出文明详情）—————
  function gaugeCls(stab: number): string {
    return stab > 55 ? 'g-ok' : stab > 35 ? 'g-warn' : 'g-bad';
  }

  function kingdomPopover(k: KingdomState, anchorX: number, anchorY: number) {
    const st = state!;
    const provs = provincesOf(st, k.id);
    const gens = st.generals.filter((g) => g.fid === k.id && g.alive).sort((a, b) => b.renown - a.renown);
    const stage = stageOf(st, k);
    const reign = st.year - k.bornYear + 1;
    showPopover(anchorX, anchorY, `${k.name} · ${stage.label}`, `
      <div class="pop-line"><i>君主</i><b>${k.ruler}${st.playerFid === k.id ? '（吾国）' : ''}</b></div>
      <div class="pop-line"><i>疆域</i><b>${provs.length} 州 · 都 ${PROVINCE_MAP[k.capital]?.name ?? '—'}</b></div>
      <div class="pop-line"><i>民口</i><b>${populationOf(st, k.id)} 万</b></div>
      <div class="pop-line"><i>文治</i><b>${Math.round(k.culture)}</b></div>
      <div class="pop-line"><i>军械</i><b>${techLabel(k.tech)}</b></div>
      <div class="pop-line"><i>粮草</i><b>${Math.round(k.treasury)}</b></div>
      <div class="pop-line"><i>国祚</i><b>${Math.round(k.stability)} · 立国${reign === 1 ? '元' : cnYear(reign)}年</b></div>
      <div class="pop-gauge"><span>国祚</span><div class="gauge"><i class="${gaugeCls(k.stability)}" style="width:${Math.round(k.stability)}%"></i></div></div>
      ${gens.length ? `<div class="pop-note">名将：${gens.slice(0, 3).map((g) => `${g.name}${g.renown > 12 ? '★' : ''}`).join('、')}</div>` : ''}
      ${k.warExhaustion >= 6 ? '<div class="pop-note">师老民疲，兵戈暂息</div>' : ''}
    `);
  }

  function renderKingdoms() {
    const st = state!;
    kingdomsEl.innerHTML = '';
    const alive = st.kingdoms.filter((k) => k.alive).sort(
      (a, b) => provincesOf(st, b.id).length - provincesOf(st, a.id).length,
    ) as KingdomState[];
    for (const k of alive) {
      const provs = provincesOf(st, k.id);
      const power = provs.reduce((s, p) => s + p.garrison, 0);
      const stage = stageOf(st, k);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'cp-rank-row' + (st.playerFid === k.id ? ' me' : '');
      row.innerHTML = `
        <span class="rk-dot" style="background:${k.color}"></span>
        <span class="rk-name">${k.name}</span>
        <span class="rk-stage st-${stage.key}">${stage.label}</span>
        <span class="rk-power">${provs.length}州·${Math.round(power)}</span>
        <span class="rk-bar"><i class="${gaugeCls(k.stability)}" style="width:${Math.round(k.stability)}%"></i></span>`;
      row.addEventListener('click', (e) => {
        kingdomPopover(k, e.clientX, e.clientY);
      });
      kingdomsEl.appendChild(row);
    }
    // 近世亡国（未归档者）
    const dead = st.kingdoms.filter((k) => !k.alive);
    if (dead.length) {
      const d = document.createElement('div');
      d.className = 'ck-dead';
      d.textContent = `已灭：${dead.map((k) => k.name).join('、')}`;
      kingdomsEl.appendChild(d);
    }
  }

  function renderTombs() {
    const st = state!;
    const has = st.tombstones.length > 0;
    tombsWrapEl.classList.toggle('hidden', !has);
    if (!has) return;
    const frag = document.createDocumentFragment();
    for (const t of [...st.tombstones].reverse()) {
      const div = document.createElement('div');
      div.className = 'ck-tomb';
      div.innerHTML = `<b>${t.name}</b><span>${t.born === 1 ? '元年' : `${cnYear(t.born)}年`} — ${t.fell === 1 ? '元年' : `${cnYear(t.fell)}年`}</span><span class="tk-peak">极盛${t.peak}州</span>`;
      frag.appendChild(div);
    }
    tombsEl.replaceChildren(frag);
  }

  // ————— 纪事带 + 史册抽屉 —————
  function renderChronbar() {
    const st = state!;
    const latest = st.chronicle[st.chronicle.length - 1];
    if (latest) {
      const icon = latest.tone === 'end' ? '◎' : latest.tone === 'war' ? '⚔' : latest.tone === 'fall' ? '▼' : latest.tone === 'rise' ? '▲' : latest.tone === 'diplomacy' ? '✦' : '·';
      chronbarLine.innerHTML = `<i class="cb-${latest.tone}">${icon}</i><span>${latest.text}</span>`;
    } else {
      chronbarLine.textContent = '—';
    }
  }

  function renderChronicle() {
    const st = state!;
    const frag = document.createDocumentFragment();
    const entries = [...st.chronicle].reverse().slice(0, 140);
    let lastKey = '';
    for (const e of entries) {
      const eraName = e.eraName ?? st.era;
      const eraYear = e.eraYear ?? e.year;
      const key = `${eraName}·${eraYear}`;
      if (key !== lastKey) {
        lastKey = key;
        const yr = document.createElement('div');
        yr.className = 'ce-year';
        yr.textContent = `〔${eraName}${eraYear === 1 ? '元' : cnYear(eraYear)}年〕`;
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
    $('cp-era').textContent = `${st.era}${st.eraYear === 1 ? '元' : cnYear(st.eraYear)}年`;
    $('cp-turn').textContent = SEASON_NAMES[st.season];
    const phaseEl = $('cp-phase');
    phaseEl.textContent = phaseLabel(st);
    phaseEl.classList.toggle('phase-unified', st.phase === 'unified');
    $('cp-wars').textContent = String(st.stats.battles);
    const adv = $('cp-advance') as HTMLButtonElement;
    adv.disabled = st.finished || !!anim;
    adv.textContent = st.finished ? '纪元终焉' : anim ? '演算中…' : '推进一季';
    const autoBtn = $('cp-auto') as HTMLButtonElement;
    autoBtn.classList.toggle('active-btn', auto);
    const my = st.playerFid ? st.kingdoms.find((k) => k.id === st.playerFid) : null;
    const showPolicy = !st.finished && st.season === 0 && !!my && my.alive && my.policy === 'none';
    policyEl.classList.toggle('hidden', !showPolicy);
    if (showPolicy && my) {
      policyEl.querySelector<HTMLDivElement>('.cp-policy-title')!.textContent = `春耕已毕，颁本年国策（${my.name}）`;
    }
  }

  function renderAll() {
    cmap.sync(state!);
    renderKingdoms();
    renderTombs();
    renderChronbar();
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
    if (rep.flash) {
      showFlash(`【天下大势】${rep.flash}`);
      return;
    }
    if (!rep.battles.length) return;
    const st = state!;
    const lines = rep.battles.map((bt) => {
      const atk = st.kingdoms.find((k) => k.id === bt.atkFid);
      const def = st.kingdoms.find((k) => k.id === bt.defFid);
      const won = bt.winnerFid === bt.atkFid;
      const drew = bt.winnerFid === null;
      return `${atk?.name ?? '?'}伐${def?.name ?? '?'}·${PROVINCE_MAP[bt.provId]?.name ?? '?'} —— ${won ? '城破' : drew ? '罢战' : '守住'}（折兵 ${bt.atkDead + bt.defDead}）${bt.heroName ? `· ${bt.heroName}扬威` : ''}`;
    });
    if (rep.fallen.length) {
      lines.push(`☠ ${rep.fallen.map((f) => st.kingdoms.find((k) => k.id === f)?.name ?? f).join('、')}国灭`);
    }
    showFlash(lines.join('　'));
  }

  // ————— 推进（演算 + 动画时间线）—————
  function doAdvance(policy?: 'agri' | 'drill' | 'ally') {
    const st = state!;
    if (st.finished || anim) return;
    if (policy) setPlayerPolicy(st, policy);
    const pre = snapshot(st);
    const rep = advanceSeason(st);
    save();
    // 易色对比（含攻城/攻心/过继等一切属主变化）
    const post = snapshot(st);
    const blends: TerritoryBlend[] = [];
    for (const p of st.provinces) {
      const a = pre.get(p.id), b = post.get(p.id);
      if (!a || !b || a.color === b.color) continue;
      const idx = PROVINCES.findIndex((x) => x.id === p.id);
      if (idx >= 0) blends.push({ provIndex: idx, fromColor: a.color, toColor: b.color, t: 0 });
    }
    // 行军与战场印记
    const actors: MarchActor[] = [];
    const marks: BattleMark[] = [];
    for (const bt of rep.battles) {
      const atk = st.kingdoms.find((k) => k.id === bt.atkFid);
      if (!atk?.alive) continue;
      const originId = marchOriginOf(st.provinces, bt.atkFid, bt.provId);
      const fromDef = PROVINCE_MAP[originId];
      const toDef = PROVINCE_MAP[bt.provId];
      if (!fromDef || !toDef) continue;
      const path = marchPathOf(fromDef, toDef, canvas.width, canvas.height);
      const c = provinceCenter(toDef, canvas.width, canvas.height);
      actors.push({ atkFid: atk.id, color: atk.color, path, t: 0, label: atk.name });
      // 战场印记置于目标州中心右侧（避开州名/兵额文字列）
      marks.push({
        x: c.x + 30, y: c.y + 14,
        color: atk.color,
        label: bt.winnerFid === null ? '持' : bt.winnerFid === bt.atkFid ? '克' : '拒',
        t: 0,
      });
    }
    anim = { rep, t: 0, fired: rep.battles.map(() => false), actors, marks, blends, blendsIn: !blends.length };
    cmap.marches = actors;
    cmap.marks = [];
    cmap.sync(st);
    cmap.blends = [];
    renderKingdoms();
    renderTombs();
    renderChronbar();
    renderChronicle();
    renderMeta();
    battleFlash(rep);
  }

  function tickAnim(dt: number): boolean {
    if (!anim) return false;
    anim.t += dt / SEASON_SECONDS;
    for (let i = 0; i < anim.actors.length; i++) {
      if (anim.fired[i]) continue;
      const a = anim.actors[i]!;
      if (anim.t < 0.5) {
        a.t = Math.min(1, anim.t / 0.5);
      } else {
        // 抵达交战：军团入场，战场印记亮起
        anim.fired[i] = true;
        cmap.marches = cmap.marches.filter((m) => m !== a);
        cmap.marks.push(anim.marks[i]!);
      }
    }
    if (!anim.blendsIn && anim.t >= 0.78) {
      anim.blendsIn = true;
      cmap.blends.push(...anim.blends);
    }
    if (anim.t >= 1) {
      cmap.marches = [];
      anim = null;
      return true;
    }
    return false;
  }

  // ————— 事件绑定 —————
  $('cp-advance').addEventListener('click', () => {
    const st = state!;
    if (anim || st.finished) return;
    const my = st.playerFid ? st.kingdoms.find((k) => k.id === st.playerFid) : null;
    if (st.season === 0 && my?.alive && my.policy === 'none') {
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
        doAdvance();
        return;
      }
      doAdvance(p);
    });
  });
  $('cp-auto').addEventListener('click', () => {
    auto = !auto;
    autoTimer = 0;
    renderMeta();
  });
  $('cp-new').addEventListener('click', () => {
    state = newCampaign((Date.now() % 87654321) | 1, 'chi');
    anim = null;
    cmap.marches = [];
    cmap.marks = [];
    cmap.blends = [];
    save();
    renderAll();
    showFlash('新纪元开启：七雄并立，万世之局自此而始。');
  });
  $('campaign-back').addEventListener('click', () => {
    auto = false;
    hidePopover();
    drawerEl.classList.add('hidden');
    showScreen('menu');
  });
  // 史册抽屉
  chronToggle.addEventListener('click', () => {
    drawerEl.classList.toggle('hidden');
  });
  $('cp-drawer-close').addEventListener('click', () => {
    drawerEl.classList.add('hidden');
  });

  function tick(dtMs: number) {
    // 统一秒制：动画时间线（行军/交锋/易色）均按秒推进；dtMs 为毫秒（≤50）
    const dt = dtMs / 1000;
    const done = tickAnim(dt);
    if (state) cmap.draw(dt);
    if (flashTimer > 0) {
      flashTimer -= dtMs;
      if (flashTimer <= 0) flashEl.classList.add('hidden');
    }
    if (auto && state && !state.finished) {
      // 季动画播完 → 停顿 → 下一季；动画中不推进
      if (anim) { autoTimer = 0; }
      else {
        autoTimer += dt;
        const st = state;
        const my = st.playerFid ? st.kingdoms.find((k) => k.id === st.playerFid) : null;
        const needPolicy = st.season === 0 && my?.alive && my.policy === 'none';
        const interval = needPolicy ? 1.6 : AUTO_GAP;
        if (autoTimer >= interval) {
          autoTimer = 0;
          if (needPolicy) {
            const cycle = (['agri', 'drill', 'ally'] as const)[st.turnCount % 3]!;
            doAdvance(cycle);
          } else {
            doAdvance();
          }
        }
      }
    }
    if (done) renderMeta();
    if (anim && (state?.finished ?? false)) anim = null;
  }

  load();
  renderAll();
  return { tick, onShow: renderAll };
}
