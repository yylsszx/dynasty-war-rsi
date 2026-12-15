import type { App } from '@/app';
import { CONFIG } from '@/config/constants';
import { TERRAIN_TYPES, TERRAIN_IDS, type TerrainId } from '@/data/terrains';
import { UNIT_TYPES } from '@/data/units';
import { BUILDING_TYPES, BUILDING_IDS, type BuildingType } from '@/data/buildings';
import {
  blankCustomMap, validateCustomMap, PLACEABLE_FACTIONS,
  type CustomMapData,
} from '@/data/custommaps';
import { loadCustomMaps, upsertCustomMap, deleteCustomMap, downloadJson, readJsonFile } from '@/persistence/store';
import { showScreen } from '@/ui/hud';

/**
 * 地图工坊 —— 自定义地图编辑器。
 * 画布 768×512（24×16 格 × 32px）；地形拖刷 + 兵力/工事点放；
 * 图库存 localStorage，导出/导入 JSON，试玩直入战场。
 */

const COLS = CONFIG.gridCols;
const ROWS = CONFIG.gridRows;
const CELL = 32;

const TERRAIN_COLORS: Record<TerrainId, string> = {
  plain: '#8a9b6e',
  forest: '#3e6b46',
  hill: '#a58f5f',
  river: '#3f6f9e',
  building: '#7a6a58',
  swamp: '#5c6b52',
};

type Tool =
  | { kind: 'terrain'; id: TerrainId }
  | { kind: 'erase' }
  | { kind: 'unit'; fid: string; type: string }
  | { kind: 'building'; fid: string; type: BuildingType }
  | { kind: 'remove' };

export function initEditor(app: App) {
  const $ = (id: string) => document.getElementById(id)!;
  const canv = $('editor-canvas') as HTMLCanvasElement;
  const ctx = canv.getContext('2d')!;
  const nameInput = $('ed-name') as HTMLInputElement;
  const unitTypeSel = $('ed-unit-type') as HTMLSelectElement;
  const bldTypeSel = $('ed-bld-type') as HTMLSelectElement;
  const unitCountEl = $('ed-unit-count'), bldCountEl = $('ed-bld-count');

  let map: CustomMapData = blankCustomMap();
  let tool: Tool = { kind: 'terrain', id: 'plain' };
  let brushFaction = 'red';
  let bldFaction = 'red';
  let painting = false;
  let hover: { r: number; c: number } | null = null;

  // ———— 工具面板 ————
  const terrainTools = $('ed-terrain-tools');
  const eraseBtn = document.createElement('button');
  eraseBtn.textContent = '抹除';
  eraseBtn.className = 'ed-tool';
  eraseBtn.title = '恢复平原';
  eraseBtn.addEventListener('click', () => { tool = { kind: 'terrain', id: 'plain' }; refreshToolBtns(); });
  terrainTools.appendChild(eraseBtn);
  for (const id of TERRAIN_IDS) {
    const btn = document.createElement('button');
    btn.className = 'ed-tool';
    btn.innerHTML = `<i class="ed-sw" style="background:${TERRAIN_COLORS[id]}"></i>${TERRAIN_TYPES[id].name}`;
    btn.title = `${TERRAIN_TYPES[id].name}（减速×${TERRAIN_TYPES[id].speedMul} 防御×${TERRAIN_TYPES[id].defMul}）`;
    btn.addEventListener('click', () => { tool = { kind: 'terrain', id }; refreshToolBtns(); });
    terrainTools.appendChild(btn);
  }

  const factionTools = $('ed-faction-tools');
  for (const f of PLACEABLE_FACTIONS) {
    const btn = document.createElement('button');
    btn.className = 'ed-tool ed-fac';
    btn.dataset.fid = f.id;
    btn.innerHTML = `<i class="ed-dot" style="background:${f.color}"></i>${f.name}`;
    btn.addEventListener('click', () => {
      brushFaction = f.id;
      tool = { kind: 'unit', fid: f.id, type: unitTypeSel.value };
      refreshToolBtns();
    });
    factionTools.appendChild(btn);
  }
  for (const [k, d] of Object.entries(UNIT_TYPES)) {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = `${d.name}（${d.letter}）`;
    unitTypeSel.appendChild(opt);
  }
  unitTypeSel.value = 'swordsman';
  unitTypeSel.addEventListener('change', () => {
    if (tool.kind === 'unit') tool = { kind: 'unit', fid: brushFaction, type: unitTypeSel.value };
  });

  const bldFacTools = $('ed-bld-faction-tools');
  for (const f of PLACEABLE_FACTIONS.filter((x) => x.id === 'red' || x.id === 'blue')) {
    const btn = document.createElement('button');
    btn.className = 'ed-tool ed-fac';
    btn.dataset.bldfid = f.id;
    btn.innerHTML = `<i class="ed-dot" style="background:${f.color}"></i>${f.name}`;
    btn.addEventListener('click', () => {
      bldFaction = f.id;
      tool = { kind: 'building', fid: f.id, type: bldTypeSel.value as BuildingType };
      refreshToolBtns();
    });
    bldFacTools.appendChild(btn);
  }
  for (const id of BUILDING_IDS) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = BUILDING_TYPES[id].name;
    bldTypeSel.appendChild(opt);
  }
  bldTypeSel.addEventListener('change', () => {
    if (tool.kind === 'building') tool = { kind: 'building', fid: bldFaction, type: bldTypeSel.value as BuildingType };
  });

  function refreshToolBtns() {
    const isPlain = tool.kind === 'terrain' && (tool as { id: TerrainId }).id === 'plain';
    terrainTools.querySelectorAll('.ed-tool').forEach((b) => {
      const el = b as HTMLElement;
      el.classList.toggle('active', el === eraseBtn ? isPlain : tool.kind === 'terrain' && !isPlain && el.textContent === TERRAIN_TYPES[(tool as { id: TerrainId }).id]?.name);
    });
    factionTools.querySelectorAll('.ed-tool').forEach((b) => (b as HTMLElement).classList.toggle('active', tool.kind === 'unit' && (b as HTMLElement).dataset.fid === brushFaction));
    bldFacTools.querySelectorAll('.ed-tool').forEach((b) => (b as HTMLElement).classList.toggle('active', tool.kind === 'building' && (b as HTMLElement).dataset.bldfid === bldFaction));
  }

  // ———— 画布坐标 ————
  function cellAt(e: MouseEvent): { r: number; c: number } | null {
    const rect = canv.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canv.width;
    const y = ((e.clientY - rect.top) / rect.height) * canv.height;
    const c = Math.floor(x / CELL), r = Math.floor(y / CELL);
    if (r < 0 || r >= ROWS || c < 0 || c >= COLS) return null;
    return { r, c };
  }

  function applyTool(e: MouseEvent) {
    const cell = cellAt(e);
    if (!cell) return;
    const { r, c } = cell;
    const x = (c + 0.5) * CONFIG.worldCellSize;
    const y = (r + 0.5) * CONFIG.worldCellSize;
    const erase = e.button === 2 || e.shiftKey;
    if (tool.kind === 'terrain') {
      map.terrains[r * COLS + c] = tool.id;
      return;
    }
    if (erase || tool.kind === 'remove' || tool.kind === 'erase') {
      // 抹除：移除该格附近的兵力/工事
      const cx = (c + 0.5) * CONFIG.worldCellSize, cy = (r + 0.5) * CONFIG.worldCellSize;
      map.units = map.units.filter((u) => Math.hypot(u.x - cx, u.y - cy) > CONFIG.worldCellSize * 0.45);
      map.buildings = map.buildings.filter((b) => Math.hypot(b.x - cx, b.y - cy) > CONFIG.worldCellSize * 0.45);
      map.terrains[r * COLS + c] = 'plain';
      return;
    }
    if (tool.kind === 'unit') {
      if (map.units.length >= CONFIG.maxUnits) { app.ui.onToast('兵力已达上限'); return; }
      map.units.push({ fid: tool.fid, type: tool.type, x, y });
      return;
    }
    if (tool.kind === 'building') {
      if (map.buildings.length >= 40) { app.ui.onToast('工事已达上限'); return; }
      map.buildings.push({ fid: tool.fid, type: tool.type, x, y });
    }
  }

  canv.addEventListener('contextmenu', (e) => e.preventDefault());
  canv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    painting = true;
    applyTool(e);
    draw();
  });
  canv.addEventListener('pointermove', (e) => {
    hover = cellAt(e);
    if (painting && tool.kind === 'terrain') { applyTool(e); }
    draw();
  });
  window.addEventListener('pointerup', () => { painting = false; });
  canv.addEventListener('pointerleave', () => { hover = null; draw(); });

  // ———— 渲染 ————
  function draw() {
    // 地形格
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const id = map.terrains[r * COLS + c] ?? 'plain';
        ctx.fillStyle = TERRAIN_COLORS[id];
        ctx.fillRect(c * CELL, r * CELL, CELL, CELL);
        // 棋盘微差（原版风味的明暗格）
        if ((r + c) % 2 === 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.03)';
          ctx.fillRect(c * CELL, r * CELL, CELL, CELL);
        }
        // 地形纹理点缀
        ctx.fillStyle = 'rgba(0,0,0,0.16)';
        if (id === 'forest') { ctx.beginPath(); ctx.arc(c * CELL + CELL * 0.32, r * CELL + CELL * 0.36, 4, 0, Math.PI * 2); ctx.arc(c * CELL + CELL * 0.66, r * CELL + CELL * 0.6, 3.4, 0, Math.PI * 2); ctx.fill(); }
        else if (id === 'hill') { ctx.beginPath(); ctx.arc(c * CELL + CELL * 0.5, r * CELL + CELL * 0.62, 7, Math.PI, 0); ctx.fill(); }
        else if (id === 'river') { ctx.fillRect(c * CELL + 4, r * CELL + CELL * 0.4, CELL - 8, 3); }
        else if (id === 'swamp') { ctx.fillRect(c * CELL + CELL * 0.25, r * CELL + CELL * 0.55, 6, 2); ctx.fillRect(c * CELL + CELL * 0.6, r * CELL + CELL * 0.3, 6, 2); }
      }
      ctx.strokeStyle = 'rgba(0,0,0,0.10)';
      ctx.beginPath();
      ctx.moveTo(0, (r + 1) * CELL);
      ctx.lineTo(COLS * CELL, (r + 1) * CELL);
      ctx.stroke();
    }
    for (let c = 0; c <= COLS; c++) {
      ctx.strokeStyle = 'rgba(0,0,0,0.10)';
      ctx.beginPath();
      ctx.moveTo(c * CELL, 0);
      ctx.lineTo(c * CELL, ROWS * CELL);
      ctx.stroke();
    }
    // 工事（方块字纹）
    for (const b of map.buildings) {
      const c = Math.floor(b.x / CONFIG.worldCellSize), r = Math.floor(b.y / CONFIG.worldCellSize);
      const f = PLACEABLE_FACTIONS.find((x) => x.id === b.fid);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(c * CELL + 5, r * CELL + 5, CELL - 10, CELL - 10);
      ctx.fillStyle = f?.color ?? '#999';
      ctx.fillRect(c * CELL + 6, r * CELL + 6, CELL - 12, CELL - 12);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 12px "Noto Sans SC",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(BUILDING_TYPES[b.type as BuildingType]?.letter ?? '?', c * CELL + CELL / 2, r * CELL + CELL / 2);
    }
    // 兵力（彩圆白字，忠实原版）
    for (const u of map.units) {
      const c = Math.floor(u.x / CONFIG.worldCellSize), r = Math.floor(u.y / CONFIG.worldCellSize);
      const f = PLACEABLE_FACTIONS.find((x) => x.id === u.fid);
      const d = UNIT_TYPES[u.type];
      const cx = c * CELL + CELL / 2, cy = r * CELL + CELL / 2;
      if (d) {
        const rad = 5 + Math.min(5, d.size * 0.55);
        ctx.fillStyle = 'rgba(0,0,0,0.4)';
        ctx.beginPath(); ctx.arc(cx + 1, cy + 2, rad, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = f?.color ?? '#999';
        ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 8px "Noto Sans SC",sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(d.letter.slice(0, 2), cx, cy);
      }
    }
    // 悬停高亮
    if (hover) {
      ctx.strokeStyle = 'rgba(255,235,180,0.9)';
      ctx.lineWidth = 2;
      ctx.strokeRect(hover.c * CELL + 1, hover.r * CELL + 1, CELL - 2, CELL - 2);
    }
    unitCountEl.textContent = String(map.units.length);
    bldCountEl.textContent = String(map.buildings.length);
  }

  // ———— 图库 ————
  function renderList() {
    const list = $('ed-maplist');
    list.innerHTML = '';
    const maps = loadCustomMaps();
    if (!maps.length) {
      list.innerHTML = '<li class="ed-empty">尚无存图 —— 画好布阵后「保存此图」</li>';
      return;
    }
    for (const m of maps) {
      const li = document.createElement('li');
      li.className = 'ed-map-item';
      li.innerHTML = `
        <div class="ed-map-info">
          <b>${m.name}</b>
          <span>${m.units.length} 兵 · ${m.buildings.length} 工事</span>
        </div>
        <div class="ed-map-ops">
          <button data-op="edit" title="载入编辑">载入</button>
          <button data-op="play" title="立即试玩">试玩</button>
          <button data-op="del" title="删除" class="danger">删</button>
        </div>`;
      li.querySelector('[data-op="edit"]')!.addEventListener('click', () => { loadMap(m); });
      li.querySelector('[data-op="play"]')!.addEventListener('click', () => { playMap(m); });
      li.querySelector('[data-op="del"]')!.addEventListener('click', () => {
        if (!confirm(`删除「${m.name}」？`)) return;
        deleteCustomMap(m.createdAt);
        renderList();
      });
      list.appendChild(li);
    }
  }

  function loadMap(m: CustomMapData) {
    map = { ...m, terrains: m.terrains.slice(), units: m.units.map((u) => ({ ...u })), buildings: m.buildings.map((b) => ({ ...b })) };
    nameInput.value = m.name;
    draw();
    app.ui.onToast(`已载入「${m.name}」`);
  }

  function playMap(m: CustomMapData) {
    app.newBattle('random', m);
    showScreen('battle');
  }

  function currentMap(): CustomMapData | null {
    map.name = nameInput.value.trim() || '未名战场';
    if (!map.units.some((u) => u.fid === 'red' || u.fid === 'blue')) {
      app.ui.onToast('至少需要一支赤霄或苍澜兵力才能开战');
      return null;
    }
    return map;
  }

  $('ed-save').addEventListener('click', () => {
    const m = currentMap();
    if (!m) return;
    upsertCustomMap(m);
    renderList();
    app.ui.onToast(`「${m.name}」已存入图库`);
  });
  $('ed-play').addEventListener('click', () => {
    const m = currentMap();
    if (!m) return;
    playMap(m);
  });
  $('ed-clear').addEventListener('click', () => {
    if (!confirm('清空全部地形与布阵？')) return;
    map = blankCustomMap(nameInput.value.trim() || '未名战场');
    draw();
  });
  $('ed-export').addEventListener('click', () => {
    const m = currentMap();
    if (!m) return;
    downloadJson(m, `dynasty-war-map-${m.name}.json`);
  });
  $('ed-import').addEventListener('click', () => ($('ed-import-file') as HTMLInputElement).click());
  ($('ed-import-file') as HTMLInputElement).addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      const parsed = validateCustomMap(await readJsonFile(file));
      if (!parsed) { alert('地图文件无效（需含赤霄/苍澜兵力）'); return; }
      loadMap(parsed);
      upsertCustomMap(parsed);
      renderList();
    } catch {
      alert('导入失败：文件解析错误');
    }
    (e.target as HTMLInputElement).value = '';
  });
  $('editor-back').addEventListener('click', () => showScreen('menu'));

  refreshToolBtns();
  draw();
  renderList();
  return { draw };
}
