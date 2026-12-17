import { PROVINCES, PROVINCE_MAP, KINGDOMS, type ProvinceDef } from '@/data/campaign';
import type { CampaignState, KingdomState, ProvinceState } from '@/sim/campaign';

/**
 * 山河舆图 · 疆域地图引擎（v3.1 呈现层）。
 *
 * 普通战略游戏形式：连续疆域地图为主体 ——
 * Voronoi 归属栅格把十三州织成一张无缝天下图，领土连片成国、
 * 有机疆界即国界；军队行军、战场交锋、领土易主皆在图上实时呈现。
 *
 * 纯几何/推导函数与 DOM 无关（可测试）；CampaignMap 只做绘制与命中。
 * 渲染不反馈模拟：一切疆界形状仅由静态州郡数据推导，演算层零感知。
 */

// ————————————————— 疆域栅格（Voronoi + 中值平滑）—————————————————

export interface TerritoryGrid {
  /** 格边长（px） */
  cell: number;
  cols: number;
  rows: number;
  /** 格 → 州序号（PROVINCES 下标）；255 不出现（栅格全覆盖） */
  owner: Uint8Array;
  /** 州站点像素坐标（州中心，Voronoi 种子） */
  seeds: { x: number; y: number }[];
}

/** 州中心（版图归一化矩形的心）—— 站点与标注锚点 */
export function provinceCenter(pd: ProvinceDef, w: number, h: number): { x: number; y: number } {
  return { x: (pd.x + pd.w / 2) * w, y: (pd.y + pd.h / 2) * h };
}

/**
 * 构建疆域归属栅格：每格归属最近州站点，再做一轮 3×3 众数平滑去毛刺。
 * 纯函数、确定性 —— 同尺寸两次构建结果逐格一致。
 */
export function buildTerritoryGrid(w: number, h: number, cell = 4): TerritoryGrid {
  const cols = Math.max(1, Math.floor(w / cell));
  const rows = Math.max(1, Math.floor(h / cell));
  const seeds = PROVINCES.map((p) => provinceCenter(p, w, h));
  const owner = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const px = (c + 0.5) * cell, py = (r + 0.5) * cell;
      let best = 0, bd = Infinity;
      for (let i = 0; i < seeds.length; i++) {
        const s = seeds[i]!;
        const d = (s.x - px) ** 2 + (s.y - py) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
      owner[r * cols + c] = best;
    }
  }
  // 一轮 3×3 众数平滑（边界更有机；中位格保持，多数票取最小序号防并列漂移）
  const out = new Uint8Array(owner);
  const cnt = new Uint8Array(PROVINCES.length);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cnt.fill(0);
      let total = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) continue;
          const o = owner[rr * cols + cc]!;
          if (o < cnt.length) { cnt[o]++; total++; }
        }
      }
      if (!total) continue;
      const self = owner[r * cols + c]!;
      let pickIdx = -1, pickN = 0;
      for (let i = 0; i < cnt.length; i++) {
        if (cnt[i]! > pickN) { pickN = cnt[i]!; pickIdx = i; }
      }
      // 自身占多数（含并列）则保持，防小州被大邻吞噬
      out[r * cols + c] = pickN >= 5 && cnt[self]! < 5 ? pickIdx : self;
    }
  }
  return { cell, cols, rows, owner: out, seeds };
}

/** 画布像素 → 州序号（null = 界外） */
export function provinceIndexAt(g: TerritoryGrid, px: number, py: number): number | null {
  if (px < 0 || py < 0) return null;
  const c = Math.floor(px / g.cell), r = Math.floor(py / g.cell);
  if (c < 0 || c >= g.cols || r < 0 || r >= g.rows) return null;
  const o = g.owner[r * g.cols + c]!;
  return o < PROVINCES.length ? o : null;
}

// ————————————————— 行军推导（渲染侧，不反馈模拟）—————————————————

/**
 * 进攻方出发州：与目标州邻接的己方州中驻军最深者（兵锋所出）。
 * 无邻接己方州（守土复国等罕见情形）退化为都城。
 */
export function marchOriginOf(
  provinces: ProvinceState[],
  atkFid: string,
  targetProvId: string,
): string {
  const targetDef = PROVINCE_MAP[targetProvId];
  if (!targetDef) return '';
  const mine = provinces.filter((p) => p.owner === atkFid);
  const border = mine
    .filter((p) => targetDef.adj.includes(p.id))
    .sort((a, b) => b.garrison - a.garrison);
  if (border.length) return border[0]!.id;
  return mine[0]?.id ?? '';
}

export interface MarchPath {
  x0: number; y0: number; x1: number; y1: number;
  /** 二次贝塞尔控制点：中点沿法向偏移（笔锋提捺，弧线行军） */
  cx: number; cy: number;
}

export function marchPathOf(from: ProvinceDef, to: ProvinceDef, w: number, h: number): MarchPath {
  const a = provinceCenter(from, w, h), b = provinceCenter(to, w, h);
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const bend = Math.min(26, len * 0.14);
  // 偏向画布中心一侧（内弧，避免行军线贴边）
  const toCx = w / 2 - mx, toCy = h / 2 - my;
  const nx = -dy / len, ny = dx / len;
  const sign = (nx * toCx + ny * toCy) >= 0 ? 1 : -1;
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y, cx: mx + nx * bend * sign, cy: my + ny * bend * sign };
}

/** t∈[0,1] → 行军位置（夹紧；首尾恒为端点，路径连续） */
export function marchPointAt(p: MarchPath, t: number): { x: number; y: number } {
  const u = Math.max(0, Math.min(1, t));
  const iv = 1 - u;
  return {
    x: iv * iv * p.x0 + 2 * iv * u * p.cx + u * u * p.x1,
    y: iv * iv * p.y0 + 2 * iv * u * p.cy + u * u * p.y1,
  };
}

// ————————————————— 动效曲线 ——————————————————

/** 战场冲击圈半径（t∈[0,1] → 6..30px，ease-out） */
export function burstRadius(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return 6 + 24 * (1 - (1 - u) ** 2);
}

/** 领土易色混合度（smoothstep） */
export function blendAlpha(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

// ————————————————— 国界平滑（段链化 + Chaikin 切角）—————————————————

type Seg = [number, number, number, number];

/** 把无序边界段串成折线（闭合环末点重复首点；开放链首尾即端点） */
export function chainSegments(segs: Seg[]): number[][] {
  const pkey = (x: number, y: number) => `${Math.round(x * 8)},${Math.round(y * 8)}`;
  const byPoint = new Map<string, number[]>();
  const used = new Array<boolean>(segs.length).fill(false);
  segs.forEach((s, i) => {
    for (const [px, py] of [[s[0], s[1]] as const, [s[2], s[3]] as const]) {
      const k = pkey(px, py);
      let arr = byPoint.get(k);
      if (!arr) { arr = []; byPoint.set(k, arr); }
      arr.push(i);
    }
  });
  const out: number[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const s0 = segs[i]!;
    const pts: number[] = [s0[0], s0[1], s0[2], s0[3]];
    let cx = s0[2], cy = s0[3];
    for (;;) {
      if (Math.abs(cx - pts[0]!) < 0.6 && Math.abs(cy - pts[1]!) < 0.6) break; // 已闭合
      const cand = (byPoint.get(pkey(cx, cy)) ?? []).filter((j) => !used[j]);
      if (!cand.length) break;
      // 拐点择优：取与来向转角最小的段（避免三州交界处碎片链）
      let pick = cand[0]!;
      let pickCross = Infinity;
      for (const j of cand) {
        const t = segs[j]!;
        const fromStart = Math.abs(t[0] - cx) < 0.6 && Math.abs(t[1] - cy) < 0.6;
        const nx = fromStart ? t[2] : t[0];
        const ny = fromStart ? t[3] : t[1];
        const inx = cx - pts[pts.length - 4]!, iny = cy - pts[pts.length - 3]!;
        const cross = inx * (ny - cy) - iny * (nx - cx);
        const dot = inx * (nx - cx) + iny * (ny - cy);
        if (Math.abs(cross) < pickCross && dot >= 0) { pickCross = Math.abs(cross); pick = j; }
      }
      used[pick] = true;
      const t = segs[pick]!;
      const fromStart = Math.abs(t[0] - cx) < 0.6 && Math.abs(t[1] - cy) < 0.6;
      const nx = fromStart ? t[2] : t[0];
      const ny = fromStart ? t[3] : t[1];
      pts.push(nx, ny);
      cx = nx; cy = ny;
    }
    out.push(pts);
  }
  return out;
}

/** 国界/州界/色块轮廓平滑轮数（3 轮：宏观拐角 ~11°，配合柔边晕染） */
const SMOOTH_ROUNDS = 3;

/** Chaikin 切角平滑；开放链保首尾顶点，闭合环首尾相接 */
export function chaikin(pts: number[], rounds = 2): number[] {
  let cur = pts;
  for (let r = 0; r < rounds; r++) {
    const n = cur.length / 2;
    if (n < 3) return cur;
    const closed = Math.abs(cur[0]! - cur[cur.length - 2]!) < 0.6 && Math.abs(cur[1]! - cur[cur.length - 1]!) < 0.6;
    const src = closed ? cur.slice(0, cur.length - 2) : cur; // 去重复尾点
    const m = src.length / 2;
    const next: number[] = [];
    if (!closed) next.push(src[0]!, src[1]!); // 开放链保首顶点
    const upto = closed ? m : m - 1;
    for (let i = 0; i < upto; i++) {
      const x0 = src[i * 2]!, y0 = src[i * 2 + 1]!;
      const j = i + 1 < m ? i + 1 : 0;
      const x1 = src[j * 2]!, y1 = src[j * 2 + 1]!;
      next.push(x0 * 0.75 + x1 * 0.25, y0 * 0.75 + y1 * 0.25);
      next.push(x0 * 0.25 + x1 * 0.75, y0 * 0.25 + y1 * 0.75);
    }
    if (!closed) { next.length -= 2; next.push(src[m * 2 - 2]!, src[m * 2 - 1]!); } // 末双点换原末顶点
    else next.push(next[0]!, next[1]!); // 闭合补重复首点（用本轮新首点，跨轮闭合判定才成立）
    cur = next;
  }
  return cur;
}

// ————————————————— 渲染引擎 ——————————————————

export interface MarchActor {
  atkFid: string;
  color: string;
  path: MarchPath;
  /** 0..1 行军进度（<1 途中；1 = 抵达交战） */
  t: number;
  label: string;
}

export interface TerritoryBlend {
  /** 正在易色的州 */
  provIndex: number;
  /** 旧属国浅色（light） */
  fromColor: string;
  /** 新属国浅色（light） */
  toColor: string;
  /** 0..1（1 = 完成，触发 resync） */
  t: number;
}

export interface BattleMark {
  x: number; y: number;
  color: string;
  /** 克 / 拒 / 持 */
  label: string;
  /** 特效进度 0..1（>=1 静默显示印鉴） */
  t: number;
}

const INK = '#38322a';
const FONT_SERIF = '"Noto Serif SC","Songti SC","SimSun",serif';

/** 无主/已灭国的兜底样式（防御性） */
const DEAD_K = { alive: false, color: '#777777', colorLight: '#aaaaaa', name: '—', capital: '' } as const;

type Owner = KingdomState | typeof DEAD_K;

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgba(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

export class CampaignMap {
  private ctx: CanvasRenderingContext2D;
  /** 静态底（宣纸 + 地形风物 + 天下界），尺寸变化时重建 */
  private base: HTMLCanvasElement;
  private grid: TerritoryGrid;
  private W: number;
  private H: number;
  /** 领土色块（主色 0.26 洗染），按国分桶缓存，sync 时重建 */
  private fillPaths = new Map<string, { path: Path2D; color: string }>();
  /** 州际淡界（同国）：sync 时链化 + Chaikin 平滑后的折线 */
  private bordersInner: number[][] = [];
  /** 各州平滑外轮廓（链化 + Chaikin），blend 与色块共用 */
  private provOutlines: number[][][] = [];
  /** 色块层离屏缓存（sync 重绘一次：主色 0.26 + 同色 3px 描边消缝 + 4px 柔边晕染） */
  private fillsLayer: HTMLCanvasElement;
  private st: CampaignState | null = null;
  private ownerOf: Owner[] = [];
  private capitalIdx = new Map<string, number>();
  /** 异国界段（fid 对，含画布边缘）：sync 时链化 + Chaikin 平滑；边缘段只用于描金 */
  private bordersOuter = new Map<string, { color: string; segs: [number, number, number, number][]; smooth: number[][] }>();
  marches: MarchActor[] = [];
  blends: TerritoryBlend[] = [];
  marks: BattleMark[] = [];
  /** 玩家国描金 / 一统水印所需 */
  pulse = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.W = canvas.width;
    this.H = canvas.height;
    this.ctx = canvas.getContext('2d')!;
    this.grid = buildTerritoryGrid(this.W, this.H, 3);
    this.base = document.createElement('canvas');
    this.base.width = this.W; this.base.height = this.H;
    this.paintBase();
    this.fillsLayer = document.createElement('canvas');
    // 外扩 16px 边距：贴边州的柔边晕染不被离屏边界裁切
    this.fillsLayer.width = this.W + 16;
    this.fillsLayer.height = this.H + 16;
  }

  // ——— 静态底：宣纸 / 界 / 河山 ———
  private paintBase(): void {
    const g = this.base.getContext('2d')!;
    g.fillStyle = '#ece2c8';
    g.fillRect(0, 0, this.W, this.H);
    // 纸纤维
    for (let i = 0; i < 140; i++) {
      const x = (i * 137.5) % this.W, y = (i * 91.7) % this.H;
      g.strokeStyle = i % 3 ? 'rgba(118,102,74,0.05)' : 'rgba(255,250,232,0.5)';
      g.lineWidth = 0.6;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + 4 + (i % 7), y + 2);
      g.stroke();
    }
    // 天下界（画布内缘双线，普通舆图的图廓）
    g.strokeStyle = 'rgba(90,76,54,0.55)';
    g.lineWidth = 1.4;
    g.shadowColor = 'rgba(90,76,54,0.4)';
    g.shadowBlur = 3;
    g.beginPath();
    g.roundRect(5.5, 5.5, this.W - 11, this.H - 11, 10);
    g.stroke();
    g.shadowBlur = 0;
    g.strokeStyle = 'rgba(90,76,54,0.28)';
    g.lineWidth = 0.8;
    g.beginPath();
    g.roundRect(10.5, 10.5, this.W - 21, this.H - 21, 7);
    g.stroke();
    // 河流（贯穿 river 州：关中 → 荆襄 → 淮南 → 江东入海）+ 剑南一脉
    const river = (pts: [number, number][], width: number) => {
      g.strokeStyle = 'rgba(46,125,156,0.5)';
      g.lineWidth = width;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(pts[0]![0], pts[0]![1]);
      for (let i = 1; i < pts.length - 1; i++) {
        const a = pts[i]!, b = pts[i + 1]!;
        g.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      }
      const last = pts[pts.length - 1]!;
      g.lineTo(last[0], last[1]);
      g.stroke();
    };
    const P = (id: string) => {
      const pd = PROVINCE_MAP[id]!;
      return provinceCenter(pd, this.W, this.H);
    };
    // 大江：关中 → 荆襄 → 淮南 → 江东入海（避州中心文字区，穿州下部）
    const guan = P('guanzhong'), jing = P('jingxiang'), huai = P('huainan'), jdong = P('jiangdong');
    river([[guan.x + 26, guan.y + 34], [jing.x - 22, jing.y + 22], [jing.x + 16, jing.y + 24], [huai.x - 6, huai.y + 16], [jdong.x - 10, jdong.y + 22], [this.W - 14, jdong.y + 30]], 3.2);
    // 支流：剑南 → 岭南入南海（沿州下部，避开州名/兵额）
    const jian = P('jiannan'), ling = P('lingnan');
    river([[jian.x + 32, jian.y + 18], [ling.x - 8, ling.y + 30], [ling.x + 4, this.H - 14]], 2.2);
    // 山脉（hill 州非都城者；符号置于州下部，避开州名/兵额）
    const capitalOf = (pid: string): boolean => KINGDOMS.some((k) => k.provinces[0] === pid);
    const mountains = (cx: number, cy: number, n: number) => {
      for (let i = 0; i < n; i++) {
        const x = cx + (i - (n - 1) / 2) * 26, y = cy + (i % 2) * 7;
        g.strokeStyle = 'rgba(76,66,50,0.6)';
        g.lineWidth = 1.3;
        g.beginPath();
        g.moveTo(x - 10, y + 6);
        g.quadraticCurveTo(x, y - 9, x + 10, y + 6);
        g.stroke();
        g.beginPath();
        g.moveTo(x - 4, y + 6);
        g.lineTo(x - 4, y + 10);
        g.moveTo(x + 4, y + 6);
        g.lineTo(x + 4, y + 10);
        g.stroke();
      }
    };
    const shuo = P('shuofeng'), hed = P('hedong'), hanh = P('hanhai');
    if (!capitalOf('shuofeng')) mountains(shuo.x, shuo.y + 36, 3);
    if (!capitalOf('hedong')) mountains(hed.x + 14, hed.y + 36, 3);
    if (!capitalOf('hanhai')) mountains(hanh.x, hanh.y + 38, 2);
    // 墨松（forest 州非都城）与 水泽（swamp 州非都城）：置于州下部
    for (const pd of PROVINCES) {
      if (capitalOf(pd.id)) continue;
      const c = provinceCenter(pd, this.W, this.H);
      if (pd.terrain === 'forest') {
        for (let i = 0; i < 3; i++) {
          const x = c.x - 34 + i * 32, y = c.y + 36 + (i % 2) * 8;
          g.strokeStyle = 'rgba(76,110,74,0.5)';
          g.lineWidth = 1.2;
          g.beginPath();
          g.moveTo(x, y + 8);
          g.lineTo(x, y + 2);
          g.stroke();
          g.beginPath();
          g.moveTo(x - 6, y + 2);
          g.lineTo(x, y - 7);
          g.lineTo(x + 6, y + 2);
          g.closePath();
          g.stroke();
        }
      } else if (pd.terrain === 'swamp') {
        g.strokeStyle = 'rgba(46,125,156,0.4)';
        g.lineWidth = 1;
        for (let i = 0; i < 3; i++) {
          const x = c.x - 26 + i * 26, y = c.y + 38 + (i % 2) * 6;
          g.beginPath();
          g.arc(x, y, 5, Math.PI * 0.15, Math.PI * 0.85);
          g.stroke();
        }
      }
    }
  }

  // ——— 状态同步（领土 / 属主变化后调用；O(栅格) 级重建缓存）———
  sync(state: CampaignState): void {
    this.st = state;
    this.ownerOf = PROVINCES.map((pd) => {
      const ps = state.provinces.find((p) => p.id === pd.id);
      const k = ps ? state.kingdoms.find((x) => x.id === ps.owner) : undefined;
      return (k as Owner) ?? DEAD_K;
    });
    this.capitalIdx.clear();
    for (const k of state.kingdoms) {
      if (!k.alive) continue;
      const idx = PROVINCES.findIndex((p) => p.id === k.capital);
      if (idx >= 0) this.capitalIdx.set(k.id, idx);
    }
    this.rebuildFills();
  }

  /** 领土色块（主色 0.26）与 州界/国界缓存；色块与国界同源平滑（Chaikin） */
  private rebuildFills(): void {
    const st = this.st!;
    const fillPaths = new Map<string, { path: Path2D; color: string }>();
    const innerSegs: [number, number, number, number][] = [];
    this.bordersOuter.clear();
    const { cell, cols, rows, owner } = this.grid;
    const colorOf = (i: number): string => {
      const ps = st.provinces.find((p) => p.id === PROVINCES[i]!.id);
      const k = ps ? st.kingdoms.find((x) => x.id === ps.owner) : undefined;
      return k?.alive ? k.color : '#777777';
    };
    // 州外轮廓段（州与邻州异属即收，含画布边缘）——色块与 blend 的平滑依据
    const provSegs: [number, number, number, number][][] = PROVINCES.map(() => []);
    // 边界扫描：右邻 + 下邻异属 → 线段（同国=州界淡线；异国=国界粗线）
    const idOf = (i: number): string => {
      const ps = st.provinces.find((p) => p.id === PROVINCES[i]!.id);
      return ps?.owner ?? '';
    };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const o = owner[r * cols + c]!;
        // 右邻
        if (c + 1 < cols) {
          const or = owner[r * cols + c + 1]!;
          if (or !== o) this.pushBorder(innerSegs, idOf(o), idOf(or), colorOf(o),
            (c + 1) * cell, r * cell, (c + 1) * cell, (r + 1) * cell);
        } else {
          this.pushEdge(idOf(o), colorOf(o), cols * cell, r * cell, cols * cell, (r + 1) * cell);
        }
        // 下邻
        if (r + 1 < rows) {
          const od = owner[(r + 1) * cols + c]!;
          if (od !== o) this.pushBorder(innerSegs, idOf(o), idOf(od), colorOf(o),
            c * cell, (r + 1) * cell, (c + 1) * cell, (r + 1) * cell);
        } else {
          this.pushEdge(idOf(o), colorOf(o), c * cell, rows * cell, (c + 1) * cell, rows * cell);
        }
      }
    }
    // 州外轮廓段直接按格归属差提取（与国界/州界无关，含同国异州与画布边缘）
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const o = owner[r * cols + c]!;
        // 右邻
        if (c + 1 < cols) {
          const or = owner[r * cols + c + 1]!;
          if (or !== o) {
            provSegs[o]!.push([(c + 1) * cell, r * cell, (c + 1) * cell, (r + 1) * cell]);
            provSegs[or]!.push([(c + 1) * cell, r * cell, (c + 1) * cell, (r + 1) * cell]);
          }
        } else {
          provSegs[o]!.push([cols * cell, r * cell, cols * cell, (r + 1) * cell]);
        }
        // 下邻
        if (r + 1 < rows) {
          const od = owner[(r + 1) * cols + c]!;
          if (od !== o) {
            provSegs[o]!.push([c * cell, (r + 1) * cell, (c + 1) * cell, (r + 1) * cell]);
            provSegs[od]!.push([c * cell, (r + 1) * cell, (c + 1) * cell, (r + 1) * cell]);
          }
        } else {
          provSegs[o]!.push([c * cell, rows * cell, (c + 1) * cell, rows * cell]);
        }
      }
    }
    // 州轮廓平滑 + 国色桶（平滑环填充，无格块锯齿）
    this.provOutlines = [];
    for (let i = 0; i < PROVINCES.length; i++) {
      const outlines = chainSegments(provSegs[i]!).map((ln) => chaikin(ln, SMOOTH_ROUNDS));
      this.provOutlines.push(outlines);
      const ps = st.provinces.find((p) => p.id === PROVINCES[i]!.id);
      const k = ps ? st.kingdoms.find((x) => x.id === ps.owner) : undefined;
      const key = k?.alive ? k.color : '#777777';
      let bucket = fillPaths.get(key);
      if (!bucket) { bucket = { path: new Path2D(), color: key }; fillPaths.set(key, bucket); }
      for (const ln of outlines) {
        bucket.path.moveTo(ln[0]!, ln[1]!);
        for (let j = 1; j < ln.length / 2; j++) bucket.path.lineTo(ln[j * 2]!, ln[j * 2 + 1]!);
        bucket.path.closePath();
      }
    }
    this.fillPaths = fillPaths;
    // 州界（同国淡点线）也链化 + 平滑；国界同步；色块层离屏重绘
    this.bordersInner = chainSegments(innerSegs).map((ln) => chaikin(ln, SMOOTH_ROUNDS));
    for (const [, bucket] of this.bordersOuter) {
      bucket.smooth = chainSegments(bucket.segs).map((ln) => chaikin(ln, SMOOTH_ROUNDS));
    }
    this.paintFillsLayer();
  }

  /** 色块层：主色 0.26 + 同色描边消缝 + 柔边晕染（仅 sync 时重绘一次；外扩 8px 边距） */
  private paintFillsLayer(): void {
    const g = this.fillsLayer.getContext('2d')!;
    g.clearRect(0, 0, this.fillsLayer.width, this.fillsLayer.height);
    g.lineJoin = 'round';
    g.translate(8, 8);
    for (const [, b] of this.fillPaths) {
      const style = rgba(b.color, 0.26);
      g.fillStyle = style;
      g.strokeStyle = style;
      g.shadowColor = style;
      g.shadowBlur = 4;
      g.lineWidth = 3;
      g.fill(b.path);
      g.stroke(b.path);
    }
    g.shadowBlur = 0;
    g.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** 异属段入桶：国界段以两国 fid 排序键存放；同国州界段收 innerSegs */
  private pushBorder(
    inner: [number, number, number, number][],
    a: string, b: string, ca: string,
    x0: number, y0: number, x1: number, y1: number,
  ): void {
    if (a === b) inner.push([x0, y0, x1, y1]);
    else {
      const key = a < b ? a + '⟩' + b : b + '⟩' + a;
      let bucket = this.bordersOuter.get(key);
      if (!bucket) { bucket = { color: ca, segs: [], smooth: [] }; this.bordersOuter.set(key, bucket); }
      bucket.segs.push([x0, y0, x1, y1]);
    }
  }

  private pushEdge(
    fid: string, color: string,
    x0: number, y0: number, x1: number, y1: number,
  ): void {
    // 画布边缘段只用于玩家国描金，不描国界色线（天下界由静态图廓承担）
    const key = 'edge⟩' + fid;
    let bucket = this.bordersOuter.get(key);
    if (!bucket) { bucket = { color, segs: [], smooth: [] }; this.bordersOuter.set(key, bucket); }
    bucket.segs.push([x0, y0, x1, y1]);
  }

  // ——— 命中 ———
  provinceHit(px: number, py: number): ProvinceDef | null {
    const idx = provinceIndexAt(this.grid, px, py);
    return idx === null ? null : PROVINCES[idx]!;
  }

  // ——— 主绘制 ———
  draw(dt: number): void {
    const ctx = this.ctx;
    const st = this.st;
    if (!st) return;
    this.pulse += dt;
    ctx.clearRect(0, 0, this.W, this.H);
    ctx.drawImage(this.base, 0, 0);

    // 1. 领土色块层（离屏缓存：主色 0.26 + 消缝描边 + 柔边晕染；含 8px 边距）
    ctx.drawImage(this.fillsLayer, -8, -8);
    // 易色中的州：纸底重置 → 旧色退 / 新色进（与 fillPaths 同为主色 0.26，过渡无缝）；
    // 全部完成后重同步国界
    const hadBlends = this.blends.length > 0;
    for (let i = this.blends.length - 1; i >= 0; i--) {
      const bl = this.blends[i]!;
      const ps = st.provinces.find((p) => p.id === PROVINCES[bl.provIndex]!.id);
      if (!ps) { this.blends.splice(i, 1); continue; }
      this.fillOutline(ctx, bl.provIndex, '#ece2c8');
      const bt = blendAlpha(bl.t);
      if (bt < 1) this.fillOutline(ctx, bl.provIndex, rgba(bl.fromColor, 0.26 * (1 - bt)));
      // 新色浓染洇开：中途峰值 ~0.56，两端衔接常态 0.26（水墨洇染定色）
      if (bt > 0) this.fillOutline(ctx, bl.provIndex, rgba(bl.toColor, 0.26 + 0.3 * Math.sin(Math.PI * bt)));
      bl.t += dt / 0.8;
      if (bl.t >= 1) this.blends.splice(i, 1);
    }
    if (hadBlends && this.blends.length === 0) this.sync(st);

    // 2. 州界（同国 · 淡点线，平滑折线）与国界（异国 · 粗实线，平滑折线）
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(90,76,54,0.16)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    for (const ln of this.bordersInner) {
      ctx.moveTo(ln[0]!, ln[1]!);
      for (let j = 1; j < ln.length / 2; j++) ctx.lineTo(ln[j * 2]!, ln[j * 2 + 1]!);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    // 国界：平滑折线（Chaikin）；画布边缘段不描色线（静态图廓即天下界）
    for (const [key, bucket] of this.bordersOuter) {
      if (key.startsWith('edge⟩')) continue;
      ctx.strokeStyle = rgba(bucket.color, 0.85);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (const ln of bucket.smooth) {
        ctx.moveTo(ln[0]!, ln[1]!);
        for (let i = 1; i < ln.length / 2; i++) ctx.lineTo(ln[i * 2]!, ln[i * 2 + 1]!);
      }
      ctx.stroke();
    }

    // 3. 玩家国描金（沿其与列国的国界平滑折线虚线金描）
    if (st.playerFid) {
      const my = st.kingdoms.find((k) => k.id === st.playerFid);
      if (my?.alive) {
        let goldLines = 0;
        ctx.beginPath();
        for (const [key, bucket] of this.bordersOuter) {
          if (key === 'edge⟩' + my.id || key.includes('⟩' + my.id + '⟩') || key.startsWith(my.id + '⟩')) {
            for (const ln of bucket.smooth) {
              ctx.moveTo(ln[0]!, ln[1]!);
              for (let i = 1; i < ln.length / 2; i++) ctx.lineTo(ln[i * 2]!, ln[i * 2 + 1]!);
              goldLines++;
            }
          }
        }
        if (goldLines) {
          ctx.strokeStyle = 'rgba(200,150,60,0.95)';
          ctx.lineWidth = 2.4;
          ctx.setLineDash([6, 5]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    // 4. 州名 / 兵额 / 都城 / 国名
    ctx.textAlign = 'center';
    for (let i = 0; i < PROVINCES.length; i++) {
      const pd = PROVINCES[i]!;
      const ps = st.provinces.find((p) => p.id === pd.id);
      if (!ps) continue;
      const owner = this.ownerOf[i] ?? DEAD_K;
      const c = this.grid.seeds[i]!;
      const isCap = owner.alive && this.capitalIdx.get(owner.id) === i;
      // 州名（白描边提高对比，普通战略形式的图上直读）
      ctx.font = `bold 13px ${FONT_SERIF}`;
      ctx.textBaseline = 'alphabetic';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(250,246,232,0.88)';
      ctx.strokeText(pd.name, c.x, c.y - 8);
      ctx.fillStyle = INK;
      ctx.fillText(pd.name, c.x, c.y - 8);
      // 兵额
      ctx.font = `bold 10px ${FONT_SERIF}`;
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = 'rgba(250,246,232,0.82)';
      ctx.strokeText(`兵 ${Math.round(ps.garrison)}`, c.x, c.y + (isCap ? 30 : 8));
      ctx.fillStyle = 'rgba(56,50,42,0.85)';
      ctx.fillText(`兵 ${Math.round(ps.garrison)}`, c.x, c.y + (isCap ? 30 : 8));
      // 都城：城郭（三层台） + 国名
      if (isCap) {
        const col = owner.color;
        ctx.fillStyle = rgba(col, 0.92);
        ctx.beginPath();
        ctx.roundRect(c.x - 7, c.y + 2, 14, 5, 1.5);
        ctx.fill();
        ctx.beginPath();
        ctx.roundRect(c.x - 10, c.y + 7, 20, 5, 1.5);
        ctx.fill();
        ctx.beginPath();
        ctx.roundRect(c.x - 13, c.y + 12, 26, 6, 2);
        ctx.fill();
        ctx.fillStyle = '#f6f0dc';
        ctx.font = `bold 8px ${FONT_SERIF}`;
        ctx.textBaseline = 'middle';
        ctx.fillText('都', c.x, c.y + 9);
        // 国名（白描边：浅色国名在淡色块上也直读）
        ctx.font = `bold 15px ${FONT_SERIF}`;
        ctx.textBaseline = 'alphabetic';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(250,246,232,0.85)';
        ctx.strokeText(owner.name, c.x, c.y - 26);
        ctx.fillStyle = rgba(col, 0.96);
        ctx.fillText(owner.name, c.x, c.y - 26);
        ctx.font = `9px ${FONT_SERIF}`;
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = 'rgba(250,246,232,0.8)';
        ctx.strokeText(owner.ruler, c.x, c.y - 42);
        ctx.fillStyle = 'rgba(56,50,42,0.6)';
        ctx.fillText(owner.ruler, c.x, c.y - 42);
      }
    }

    // 5. 行军军团
    for (const m of this.marches) {
      const head = marchPointAt(m.path, m.t);
      const tail = marchPointAt(m.path, Math.max(0, m.t - 0.18));
      // 尾迹
      ctx.strokeStyle = rgba(m.color, 0.4);
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();
      ctx.setLineDash([]);
      // 军团 3×3 点阵
      ctx.fillStyle = rgba(m.color, 0.95);
      for (let dr = 0; dr < 3; dr++) {
        for (let dc = 0; dc < 3; dc++) {
          ctx.beginPath();
          ctx.arc(head.x - 6 + dc * 6, head.y - 6 + dr * 6, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // 前导旗
      ctx.strokeStyle = rgba(m.color, 0.95);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(head.x + 8, head.y - 12);
      ctx.lineTo(head.x + 8, head.y + 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(head.x + 8, head.y - 12);
      ctx.lineTo(head.x + 17, head.y - 9.5);
      ctx.lineTo(head.x + 8, head.y - 7);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f6f0dc';
      ctx.font = `bold 8px ${FONT_SERIF}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.label, head.x + 8, head.y - 15.5);
    }

    // 6. 战场印记（交锋相：冲击圈 + 交叉剑；贯穿至淡出：胜负印）
    for (let i = this.marks.length - 1; i >= 0; i--) {
      const mk = this.marks[i]!;
      const a = Math.max(0.25, 1 - mk.t * 0.75);
      if (mk.t < 1) {
        // 冲击圈
        ctx.strokeStyle = rgba(mk.color, a * 0.9);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(mk.x, mk.y, burstRadius(mk.t), 0, Math.PI * 2);
        ctx.stroke();
        // 交叉剑（仅交锋相，与圈同形态；落定后只余胜负印）
        ctx.strokeStyle = `rgba(181,58,58,${a})`;
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(mk.x - 9, mk.y - 9);
        ctx.lineTo(mk.x + 9, mk.y + 9);
        ctx.moveTo(mk.x + 9, mk.y - 9);
        ctx.lineTo(mk.x - 9, mk.y + 9);
        ctx.stroke();
      }
      // 印（恒定形态：克=朱红 / 拒·持=墨色）
      ctx.fillStyle = mk.label === '克' ? 'rgba(181,58,58,0.95)' : 'rgba(58,51,42,0.85)';
      ctx.font = `bold 12px ${FONT_SERIF}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(mk.label, mk.x + 1, mk.y - 18);
      if (mk.t >= 1.6) this.marks.splice(i, 1);
      else mk.t += dt / 0.9;
    }

    // 7. 一统之世水印 / 旧档终局幕
    if (st.phase === 'unified') {
      ctx.fillStyle = 'rgba(107,82,38,0.85)';
      ctx.font = `bold 14px ${FONT_SERIF}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`〔 一统之世 · ${st.era} 〕`, this.W / 2, 20);
    }
    if (st.finished) {
      ctx.fillStyle = 'rgba(236,226,200,0.82)';
      ctx.fillRect(0, this.H / 2 - 52, this.W, 104);
      ctx.strokeStyle = 'rgba(138,106,52,0.6)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(this.W * 0.08, this.H / 2 - 44, this.W * 0.84, 88);
      ctx.fillStyle = '#6b5226';
      ctx.font = `bold 26px ${FONT_SERIF}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const winner = st.kingdoms.find((k) => k.id === st.winnerId);
      ctx.fillText(st.winnerId ? `${winner?.name ?? ''} · 天下既定` : '两败俱伤', this.W / 2, this.H / 2 - 12);
      ctx.font = `12px ${FONT_SERIF}`;
      ctx.fillStyle = 'rgba(56,50,42,0.85)';
      const lines = this.wrap(st.endText ?? '', this.W * 0.72);
      lines.slice(0, 2).forEach((ln, i) => ctx.fillText(ln, this.W / 2, this.H / 2 + 12 + i * 16));
    }
  }

  private wrap(text: string, maxW: number): string[] {
    const ctx = this.ctx;
    const lines: string[] = [];
    let cur = '';
    for (const ch of text) {
      if (ctx.measureText(cur + ch).width > maxW) { lines.push(cur); cur = ch; }
      else cur += ch;
    }
    if (cur) lines.push(cur);
    return lines;
  }

  /** 以州平滑外轮廓填充 + 同色描边/晕染消缝（blend 过渡用） */
  private fillOutline(ctx: CanvasRenderingContext2D, provIndex: number, style: string): void {
    ctx.fillStyle = style;
    ctx.strokeStyle = style;
    ctx.shadowColor = style;
    ctx.shadowBlur = 4;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    for (const ln of this.provOutlines[provIndex] ?? []) {
      ctx.beginPath();
      ctx.moveTo(ln[0]!, ln[1]!);
      for (let j = 1; j < ln.length / 2; j++) ctx.lineTo(ln[j * 2]!, ln[j * 2 + 1]!);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.shadowBlur = 0;
  }
}
