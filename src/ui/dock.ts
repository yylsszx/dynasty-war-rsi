import type { App } from '@/app';
import { UNIT_CATEGORIES, WILD_CATEGORY_IDS } from '@/data/categories';
import { UNIT_TYPES } from '@/data/units';
import { BUILDING_TYPES, BUILDING_IDS, type BuildingType } from '@/data/buildings';
import { ORDERS } from '@/data/strategies';
import { ENGINE } from '@/config/constants';
import {
  TECH_CATEGORIES, TECH_CAT_NAMES, TECH_MAX_TIER, TECH_TIER_COST,
  techTierRequired,
} from '@/data/techtree';

/** 指挥台（底部抽屉）：兵种/工事/战令/科技/机甲/军情 */
export function initDock(app: App) {
  const dock = document.createElement('div');
  dock.id = 'command-dock';
  dock.innerHTML = `
    <div class="dock-tabs">
      <button data-tab="units" class="active">兵种</button>
      <button data-tab="build">工事</button>
      <button data-tab="orders">战令</button>
      <button data-tab="tech">科技</button>
      <button data-tab="mech">机甲</button>
      <button data-tab="briefing">简报<i class="tab-dot"></i></button>
      <button data-tab="intel">军情</button>
    </div>
    <div class="dock-body">
      <div class="dock-pane active" data-pane="units">
        <div class="cat-tabs" id="cat-tabs"></div>
        <div class="unit-grid" id="unit-grid"></div>
      </div>
      <div class="dock-pane" data-pane="build">
        <div class="build-grid" id="build-grid"></div>
        <div style="font-size:10px;color:#9a9689;margin-top:8px;line-height:1.7">
          选中工事后点击战场落点；建造需一名<b style="color:#c8a96e">工程师</b>在落点附近督造。
        </div>
      </div>
      <div class="dock-pane" data-pane="orders">
        <div style="font-size:10px;color:#9a9689;margin-bottom:8px" id="order-target"></div>
        <div class="order-grid" id="order-grid"></div>
        <div style="font-size:10px;color:#9a9689;margin-top:8px">
          手动战令会临时接管该阵营（AI 托管暂停一拍）；AI 托管阵营的战令由 RSI 统帅网络自主决断。
        </div>
      </div>
      <div class="dock-pane" data-pane="tech">
        <div style="font-size:10px;color:#9a9689;margin-bottom:8px;line-height:1.7" id="tech-header"></div>
        <div class="tech-grid" id="tech-grid"></div>
        <div style="font-size:10px;color:#9a9689;margin-top:8px;line-height:1.7">
          点击兵系卡片指定研发方向（手动接管 60 秒，期间 RSI 统帅网络不干预）；研发与繁衍共享生物质，形成「爆兵 vs 攀科技」权衡。
        </div>
      </div>
      <div class="dock-pane" data-pane="mech">
        <div class="mech-pane">
          <div class="row">
            <button class="menu-btn primary" id="mech-summon" style="flex:1;padding:8px;font-size:14px">召唤机甲</button>
            <button class="menu-btn" id="mech-dismiss" style="flex:1;padding:8px;font-size:14px">收回机甲</button>
          </div>
          <div class="row">
            <button class="menu-btn" id="mech-minions" style="flex:1;padding:8px;font-size:14px">召唤从属机</button>
            <span style="font-size:11px;color:#9a9689">数量</span>
            <input type="range" id="mech-count" min="1" max="8" value="3" style="max-width:130px">
            <b id="mech-count-v" style="color:#c8a96e;font-family:var(--font-display)">3</b>
          </div>
          <div style="font-size:10px;color:#9a9689;line-height:1.7">
            桌面：WASD 移动 · 空格蓄能光束 · E 冲刺；移动端：双摇杆（左移动 / 右瞄准蓄能，双击左摇杆冲刺）。
          </div>
        </div>
      </div>
      <div class="dock-pane" data-pane="intel">
        <div class="war-log" id="war-log"></div>
      </div>
    </div>`;
  document.getElementById('screen-battle')!.appendChild(dock);

  const catTabs = dock.querySelector('#cat-tabs') as HTMLElement;
  const unitGrid = dock.querySelector('#unit-grid') as HTMLElement;
  const buildGrid = dock.querySelector('#build-grid') as HTMLElement;
  const orderGrid = dock.querySelector('#order-grid') as HTMLElement;
  const orderTarget = dock.querySelector('#order-target') as HTMLElement;
  const warLog = dock.querySelector('#war-log') as HTMLElement;

  // Tabs
  dock.querySelectorAll('.dock-tabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      dock.querySelectorAll('.dock-tabs button').forEach((b) => b.classList.remove('active'));
      dock.querySelectorAll('.dock-pane').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      const tab = (btn as HTMLElement).dataset.tab!;
      dock.querySelector(`.dock-pane[data-pane="${tab}"]`)!.classList.add('active');
    });
  });

  // 兵种门类
  function renderCats() {
    catTabs.innerHTML = '';
    for (const key of Object.keys(UNIT_CATEGORIES)) {
      const btn = document.createElement('button');
      btn.textContent = UNIT_CATEGORIES[key]!.name;
      if (key === app.selectedCategory) btn.classList.add('active');
      btn.addEventListener('click', () => {
        app.selectedCategory = key;
        const units = UNIT_CATEGORIES[key]!.units;
        app.selectedUnit = units[0]!;
        app.buildType = null;
        renderCats();
      });
      catTabs.appendChild(btn);
    }
    renderUnits();
  }

  function renderUnits() {
    unitGrid.innerHTML = '';
    const units = UNIT_CATEGORIES[app.selectedCategory]?.units ?? [];
    const b = app.battle;
    const fid = WILD_CATEGORY_IDS.includes(app.selectedCategory as (typeof WILD_CATEGORY_IDS)[number])
      ? app.selectedCategory : app.selectedFactionId;
    for (const type of units) {
      const def = UNIT_TYPES[type]!;
      const locked = !!b && !b.techUnlocked(fid, type);
      const reqTier = locked ? techTierRequired(def.techReq) : 0;
      const btn = document.createElement('button');
      const active = type === app.selectedUnit && !app.buildType;
      btn.className = `${active ? 'active' : ''} ${locked ? 'locked' : ''}`;
      btn.innerHTML = `<span class="ug">${def.letter}</span>${def.name}${locked ? `<small class="lock-tag">锁·Lv${reqTier}</small>` : ''}`;
      btn.title = locked
        ? `${def.desc}\n【未解锁：需${TECH_CAT_NAMES[def.category as keyof typeof TECH_CAT_NAMES] ?? def.category}军备 Lv.${reqTier}（在「科技」页研发）】`
        : def.desc;
      btn.addEventListener('click', () => {
        if (locked) { app.ui.onToast('军备未解锁 —— 在指挥台「科技」页研发对应兵系'); return; }
        app.selectedUnit = type;
        app.buildType = null;
        renderUnits();
      });
      unitGrid.appendChild(btn);
    }
  }

  // 工事
  function renderBuilds() {
    buildGrid.innerHTML = '';
    for (const id of BUILDING_IDS) {
      const def = BUILDING_TYPES[id];
      const btn = document.createElement('button');
      btn.className = app.buildType === (id as BuildingType) ? 'active' : '';
      btn.innerHTML = `<b style="font-family:var(--font-display)">${def.letter} ${def.name}</b><small>${def.desc}</small>`;
      btn.addEventListener('click', () => {
        app.buildType = (app.buildType === id ? null : id) as BuildingType | null;
        renderBuilds();
      });
      buildGrid.appendChild(btn);
    }
  }

  // 战令
  function renderOrders() {
    orderTarget.innerHTML = `当前统辖：<b style="color:#c8a96e">${app.battle?.factionState(app.selectedFactionId)?.name ?? '-'}</b>（点左侧阵营卡切换）`;
    orderGrid.innerHTML = '';
    for (const o of ORDERS) {
      if (o.id === 'normal') continue;
      const btn = document.createElement('button');
      const cmd = app.battle?.commanderOf(app.selectedFactionId);
      const cd = o.id === 'totalwar' ? cmd?.skillCooldown2 : cmd?.skillCooldown;
      btn.className = cd && cd > 0 ? 'cd' : '';
      btn.innerHTML = `<b style="font-family:var(--font-display)">${o.letter} ${o.name}</b><small>${o.desc}${cd && cd > 0 ? `（冷却 ${Math.ceil(cd / 60)}s）` : ''}</small>`;
      btn.addEventListener('click', () => app.issueOrder(o.id));
      orderGrid.appendChild(btn);
    }
  }

  // 科技树
  const techGrid = dock.querySelector('#tech-grid') as HTMLElement;
  const techHeader = dock.querySelector('#tech-header') as HTMLElement;

  const CAT_GLYPHS: Record<string, string> = {
    infantry: '刀', cavalry: '马', archery: '弓', magic: '法', special: '影', elite: '冕',
  };
  const CAT_BUFF_TEXT: Record<string, string> = {
    infantry: '每阶全兵系 +4% 生命',
    cavalry: '每阶全兵系 +4% 移速',
    archery: '每阶全兵系 +4% 射程',
    magic: '每阶全兵系 +5% 伤害',
    special: '每阶全兵系 +5% 伤害',
    elite: '每阶全兵系 +6% 伤害',
  };

  function renderTech() {
    const b = app.battle;
    const f = b?.factionState(app.selectedFactionId);
    if (!b || !f || f.wild || f.player) {
      techHeader.innerHTML = '当前统辖阵营不受科技体系约束（野系生物 / 玩家机甲）。';
      techGrid.innerHTML = '';
      return;
    }
    const holdSec = Math.ceil((f.tech.holdTicks * ENGINE.macroInterval) / ENGINE.tps);
    techHeader.innerHTML = `当前统辖：<b style="color:${f.color}">${f.name}</b> · 生物质 <b style="color:#c8a96e">${Math.floor(f.biomass)}</b>`
      + (f.tech.holdTicks > 0
        ? ` · <span style="color:#9fe6ff">玩家接管研发（余 ${holdSec}s）</span>`
        : ' · 研发方向由 RSI 统帅网络自主决断');
    techGrid.innerHTML = '';
    const tierOf = (cat: string) => f.tech.tiers[cat] ?? 0;
    for (const cat of TECH_CATEGORIES) {
      const tier = tierOf(cat);
      const maxed = tier >= TECH_MAX_TIER;
      const cost = maxed ? 0 : TECH_TIER_COST[tier]!;
      const affordable = !maxed && f.biomass >= cost;
      const focused = f.tech.focus === cat;
      const catUnits = Object.entries(UNIT_TYPES).filter(([, d]) => d.category === cat && !('lifetime' in d && d.lifetime && d.name === '战兽'));
      const unlockedCount = catUnits.filter(([t]) => b.techUnlocked(f.id, t)).length;
      const card = document.createElement('button');
      card.className = `tech-card${focused ? ' focused' : ''}${maxed ? ' maxed' : ''}`;
      card.innerHTML = `
        <div class="tc-head">
          <span class="tc-glyph">${CAT_GLYPHS[cat] ?? '?'}</span>
          <span class="tc-name">${TECH_CAT_NAMES[cat]}军备</span>
          <span class="tc-tier">${'●'.repeat(tier)}${'○'.repeat(TECH_MAX_TIER - tier)}</span>
        </div>
        <div class="tc-tiers">${Array.from({ length: TECH_MAX_TIER }, (_, i) => {
          const lit = i < tier;
          const next = i === tier && focused;
          return `<i class="${lit ? 'lit' : ''}${next ? ' next' : ''}"></i>`;
        }).join('')}</div>
        <div class="tc-buff">${CAT_BUFF_TEXT[cat] ?? ''}</div>
        <div class="tc-units">${catUnits.map(([t, d]) => {
          const un = b.techUnlocked(f.id, t);
          return `<span class="tu ${un ? 'on' : 'off'}" title="${d.name}${un ? '' : `（需 Lv.${techTierRequired(d.techReq)}）`}">${d.letter}</span>`;
        }).join('')}<span class="tc-count">${unlockedCount}/${catUnits.length}</span></div>
        <div class="tc-foot">${maxed ? '已臻化境' : focused
          ? `研发中…下一阶 ${cost} 生物质${affordable ? '' : '（积累中）'}`
          : `下一阶 ${cost} 生物质 · 点击设为研发方向`}</div>`;
      card.addEventListener('click', () => {
        app.setTechFocus(focused ? null : cat);
        renderTech();
      });
      techGrid.appendChild(card);
    }
  }

  // 机甲
  (dock.querySelector('#mech-summon') as HTMLElement).addEventListener('click', () => app.summonMech());
  (dock.querySelector('#mech-dismiss') as HTMLElement).addEventListener('click', () => app.dismissMech());
  (dock.querySelector('#mech-minions') as HTMLElement).addEventListener('click', () => app.spawnMinions());
  const mechCount = dock.querySelector('#mech-count') as HTMLInputElement;
  mechCount.addEventListener('input', () => {
    app.mechSpawnCount = parseInt(mechCount.value, 10);
    (dock.querySelector('#mech-count-v') as HTMLElement).textContent = mechCount.value;
  });

  // 军情纪要
  const logs: string[] = [];
  app.ui.onLog = (msg) => {
    const t = app.battle ? `[${Math.floor(app.battle.time)}s] ` : '';
    logs.unshift(`${t}${msg}`);
    if (logs.length > 40) logs.pop();
    warLog.innerHTML = logs.map((l) => `<div class="log-entry">${l}</div>`).join('');
  };

  // 面板开关
  const panelBtn = document.getElementById('btn-panel')!;
  panelBtn.addEventListener('click', () => dock.classList.toggle('hidden-dock'));

  let t = 0;
  function tick(dt: number) {
    t += dt;
    if (t > 0.5) {
      t = 0;
      renderOrders();
      renderBuilds();
      renderUnits();
      renderTech();
    }
  }
  renderCats();
  renderBuilds();
  renderOrders();
  renderTech();
  return { tick };
}
