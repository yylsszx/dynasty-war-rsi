import Phaser from 'phaser';
import { UNIT_GLYPHS, unitGlyph } from '@/data/units';
import { BUILDING_GLYPHS, BUILDING_TYPES } from '@/data/buildings';
import { TERRAIN_TYPES, type TerrainId } from '@/data/terrains';
import { FACTION_PALETTE } from '@/data/factions';

/**
 * 程序化纹理图集（v2.0 水墨舆图风）—— 零外部资产，全 Canvas 程序化绘制。
 * 美学：宣纸底 · 墨色山水 · 将棋式令牌棋子 · 汉字兵符 · 朱印点缀。
 * 兼容：帧名与 v1.5 保持一致（views/layers/fx 无缝切换视觉）；
 *       颜色全部预烘焙（Canvas 渲染器不支持 tint，双渲染器一致）。
 */
const CELL = 64;
const GLYPH_COLS = 12;

export interface AtlasFull {
  key: string;
  frameOf: (name: string) => string;
  glyphFrame: (letter: string) => string;
  terrainFrame: (tid: string, checker: number) => string;
  frames: Record<string, string>;
  /** 汉字兵符（叠加在令牌上；键=汉字） */
  letterFrame: (letter: string) => string;
  /** 调色板索引 → 预烘焙令牌帧（单位：五边形将棋驹） */
  baseFrameOf: (paletteIdx: number) => string;
  /** 调色板索引 → 预烘焙建筑令牌帧（八边形石面） */
  buildingTokenFrameOf: (paletteIdx: number) => string;
  /** 调色板索引 → 预烘焙箭矢帧 */
  arrowFrameOf: (paletteIdx: number) => string;
  /** 调色板索引 → 预烘焙阵营地面环帧（精灵/令牌模式共用） */
  gringFrameOf: (paletteIdx: number) => string;
  /** 调色板索引 → 预烘焙军旗帧（统帅/部曲首领） */
  bannerFrameOf: (paletteIdx: number) => string;
  /** 血量比例 → 血条帧 */
  hpBarFrame: (frac: number) => string;
  /** 任意颜色 → 最近色相圆点帧（粒子/墨溅用） */
  dotFrameOf: (hex: string) => string;
}

/** 确定性噪声（纤维/装饰摆位，不用 RNG 流，保同种子复现） */
function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export function buildAtlas(scene: Phaser.Scene): AtlasFull {
  // —— 汉字兵符全集（单位 + 建筑 + 兜底）——
  const glyphChars = [...new Set([
    ...Object.values(UNIT_GLYPHS),
    ...Object.values(BUILDING_GLYPHS),
    '兵', '帅', '殁', '胜',
  ])];

  const paletteFrames = FACTION_PALETTE.length; // 17
  const glyphRows = Math.ceil((glyphChars.length + paletteFrames * 4 + 24) / GLYPH_COLS);
  const extraRows = 18;
  const rows = glyphRows + extraRows;
  const W = GLYPH_COLS * CELL;
  const H = rows * CELL;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  const frameNames: string[] = [];
  let frameIdx = 0;
  const register = (name: string) => {
    frameNames.push(name);
    return frameIdx++;
  };
  const cellRect = (idx: number) => ({ x: (idx % GLYPH_COLS) * CELL, y: Math.floor(idx / GLYPH_COLS) * CELL });

  const shade = (hex: string, mul: number): string => {
    const n = Phaser.Display.Color.HexStringToColor(hex);
    const f = (v: number) => Math.max(0, Math.min(255, Math.round(v * mul)));
    return `rgb(${f(n.red)},${f(n.green)},${f(n.blue)})`;
  };
  const withAlpha = (hex: string, a: number): string => {
    const n = Phaser.Display.Color.HexStringToColor(hex);
    return `rgba(${n.red},${n.green},${n.blue},${a})`;
  };

  const at = (idx: number) => {
    const { x, y } = cellRect(idx);
    ctx.save();
    ctx.translate(x + CELL / 2, y + CELL / 2);
    return () => ctx.restore();
  };
  const mkSimple = (name: string, draw: (c: CanvasRenderingContext2D) => void): string => {
    const idx = register(name);
    const done = at(idx);
    draw(ctx);
    done();
    return name;
  };

  // ———————————— 宣纸地形方格 ————————————
  const paperBase = (c: CanvasRenderingContext2D, checker: number) => {
    c.fillStyle = checker === 0 ? '#ece2c8' : '#e7dcc0';
    c.fillRect(-CELL / 2, -CELL / 2, CELL, CELL);
    // 纸纤维（确定性）—— 加浓：纤维更长更密，远看也有纸面质感
    for (let i = 0; i < 30; i++) {
      const h1 = hash(checker * 97 + i * 13);
      const h2 = hash(checker * 31 + i * 7 + 5);
      const px = -CELL / 2 + h1 * CELL;
      const py = -CELL / 2 + h2 * CELL;
      const len = 4 + hash(i * 3 + checker) * 10;
      const a = hash(i + checker * 11) * Math.PI;
      c.strokeStyle = i % 3 === 0 ? 'rgba(255,250,232,0.6)' : 'rgba(118,102,74,0.10)';
      c.lineWidth = 0.7;
      c.beginPath();
      c.moveTo(px, py);
      c.lineTo(px + Math.cos(a) * len, py + Math.sin(a) * len);
      c.stroke();
    }
    // 格心淡墨锚点（远看给纸面稳定的质感基准）
    c.fillStyle = 'rgba(118,102,74,0.07)';
    c.beginPath();
    c.arc(0, 0, 1.4, 0, Math.PI * 2);
    c.fill();
  };
  const wash = (c: CanvasRenderingContext2D, hex: string, alpha: number) => {
    c.fillStyle = withAlpha(hex, alpha);
    c.fillRect(-CELL / 2, -CELL / 2, CELL, CELL);
  };
  // 墨松（森林）
  const pine = (c: CanvasRenderingContext2D, px: number, py: number, s: number) => {
    c.strokeStyle = 'rgba(56,78,60,0.62)';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(px, py + s * 0.5);
    c.lineTo(px, py - s * 0.1);
    c.stroke();
    for (let k = 0; k < 3; k++) {
      const w = s * (0.78 - k * 0.22);
      const yy = py - k * s * 0.32;
      c.beginPath();
      c.moveTo(px - w, yy);
      c.lineTo(px, yy - s * 0.4);
      c.lineTo(px + w, yy);
      c.stroke();
    }
  };
  // 峰形轮廓（山丘）
  const hillMark = (c: CanvasRenderingContext2D, px: number, py: number, s: number) => {
    c.strokeStyle = 'rgba(104,90,64,0.5)';
    c.lineWidth = 1.4;
    c.beginPath();
    c.moveTo(px - s, py + s * 0.34);
    c.quadraticCurveTo(px - s * 0.4, py - s * 0.56, px, py - s * 0.08);
    c.quadraticCurveTo(px + s * 0.5, py - s * 0.74, px + s, py + s * 0.34);
    c.stroke();
    c.strokeStyle = 'rgba(104,90,64,0.22)';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(px - s * 0.4, py + s * 0.36);
    c.quadraticCurveTo(px - s * 0.1, py - s * 0.1, px + s * 0.3, py + s * 0.2);
    c.stroke();
  };
  // 鱼鳞水纹（河流）
  const wave = (c: CanvasRenderingContext2D, px: number, py: number, s: number) => {
    c.strokeStyle = 'rgba(72,112,134,0.42)';
    c.lineWidth = 1.1;
    c.beginPath();
    c.arc(px, py + s * 0.5, s, Math.PI * 1.12, Math.PI * 1.88);
    c.stroke();
  };
  // 芦苇（沼泽）
  const reed = (c: CanvasRenderingContext2D, px: number, py: number, s: number) => {
    c.strokeStyle = 'rgba(96,104,66,0.5)';
    c.lineWidth = 1.1;
    for (let k = -1; k <= 1; k++) {
      c.beginPath();
      c.moveTo(px + k * s * 0.4, py + s * 0.5);
      c.quadraticCurveTo(px + k * s * 0.55, py, px + k * s * 0.75, py - s * 0.6);
      c.stroke();
    }
  };
  // 飞檐（建筑地）
  const roofMark = (c: CanvasRenderingContext2D, px: number, py: number, s: number) => {
    c.strokeStyle = 'rgba(84,78,72,0.5)';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(px - s, py - s * 0.1);
    c.quadraticCurveTo(px - s * 0.5, py - s * 0.55, px, py - s * 0.5);
    c.quadraticCurveTo(px + s * 0.5, py - s * 0.55, px + s, py - s * 0.1);
    c.moveTo(px - s * 0.78, py - s * 0.16);
    c.lineTo(px + s * 0.78, py - s * 0.16);
    c.stroke();
  };

  const terrainFrames: Record<string, string> = {};
  const TERRAIN_STYLE: Record<TerrainId, { tint: string; alpha: number; draw: (c: CanvasRenderingContext2D, checker: number) => void }> = {
    plain: { tint: '#8a7c58', alpha: 0, draw: () => { /* 素纸 */ } },
    forest: {
      tint: '#5a7a52', alpha: 0.17,
      draw: (c, ck) => {
        for (let i = 0; i < 5; i++) {
          pine(c, -24 + hash(ck * 7 + i) * 48, -22 + hash(ck * 13 + i * 3) * 44, 8 + hash(i * 5 + ck) * 5);
        }
      },
    },
    hill: {
      tint: '#9a8452', alpha: 0.15,
      draw: (c, ck) => {
        hillMark(c, -14 + hash(ck * 3) * 8, -8, 16);
        hillMark(c, 10 + hash(ck * 5) * 6, 12, 11);
        hillMark(c, -2 + hash(ck * 9) * 5, 20, 7);
      },
    },
    river: {
      tint: '#5a8296', alpha: 0.21,
      draw: (c, ck) => {
        for (let r = 0; r < 3; r++) {
          for (let i = 0; i < 3; i++) {
            wave(c, -20 + i * 20 + hash(ck + r * 7 + i) * 5, -18 + r * 17, 7);
          }
        }
      },
    },
    building: {
      tint: '#8a8078', alpha: 0.12,
      draw: (c, ck) => {
        roofMark(c, -13, -9 + hash(ck * 7) * 4, 12);
        roofMark(c, 12, 11 - hash(ck * 11) * 4, 9);
      },
    },
    swamp: {
      tint: '#7a8058', alpha: 0.18,
      draw: (c, ck) => {
        reed(c, -14, -8, 9);
        reed(c, 13, 10, 8);
        reed(c, -4 + hash(ck * 17) * 6, 18, 7);
        c.fillStyle = 'rgba(96,104,66,0.16)';
        c.beginPath();
        c.ellipse(2, 4, 18, 8, 0.2, 0, Math.PI * 2);
        c.fill();
      },
    },
  };
  for (const tid of Object.keys(TERRAIN_TYPES) as TerrainId[]) {
    for (let checker = 0; checker < 2; checker++) {
      const idx = register(`terrain:${tid}:${checker}`);
      const done = at(idx);
      paperBase(ctx, checker);
      const st = TERRAIN_STYLE[tid] ?? TERRAIN_STYLE.plain!;
      wash(ctx, st.tint, st.alpha);
      st.draw(ctx, checker);
      // 地形轮廓：非素纸格加淡墨内框，地形区块可辨
      if (tid !== 'plain') {
        ctx.strokeStyle = 'rgba(90,76,54,0.20)';
        ctx.lineWidth = 1;
        ctx.strokeRect(-CELL / 2 + 1, -CELL / 2 + 1, CELL - 2, CELL - 2);
      }
      done();
      terrainFrames[`${tid}:${checker}`] = `terrain:${tid}:${checker}`;
    }
  }

  // ———————————— 单位令牌（将棋驹五边形 · 阵营缘环）————————————
  const drawKoma = (c: CanvasRenderingContext2D, color: string) => {
    const w = 15, h = 18;
    const path = () => {
      c.beginPath();
      c.moveTo(0, -h);
      c.lineTo(w * 0.86, -h * 0.42);
      c.lineTo(w * 0.66, h);
      c.lineTo(-w * 0.66, h);
      c.lineTo(-w * 0.86, -h * 0.42);
      c.closePath();
    };
    // 木纹渐变
    const g = c.createLinearGradient(0, -h, 0, h);
    g.addColorStop(0, '#f7efd9');
    g.addColorStop(0.55, '#ecdfc0');
    g.addColorStop(1, '#d9c9a0');
    path();
    c.fillStyle = g;
    c.fill();
    // 底部内阴影（体积）
    c.save();
    path();
    c.clip();
    const sh = c.createLinearGradient(0, h * 0.2, 0, h);
    sh.addColorStop(0, 'rgba(90,70,40,0)');
    sh.addColorStop(1, 'rgba(90,70,40,0.3)');
    c.fillStyle = sh;
    c.fillRect(-w, -h, w * 2, h * 2);
    c.restore();
    // 阵营缘环 + 墨线描边
    path();
    c.strokeStyle = shade(color, 1.08);
    c.lineWidth = 3.2;
    c.stroke();
    path();
    c.strokeStyle = 'rgba(46,40,33,0.9)';
    c.lineWidth = 1.1;
    c.stroke();
    // 驹面刻线
    c.strokeStyle = 'rgba(122,100,68,0.4)';
    c.lineWidth = 0.8;
    c.beginPath();
    c.moveTo(0, -h * 0.8);
    c.lineTo(w * 0.6, -h * 0.32);
    c.lineTo(w * 0.47, h * 0.8);
    c.lineTo(-w * 0.47, h * 0.8);
    c.lineTo(-w * 0.6, -h * 0.32);
    c.closePath();
    c.stroke();
    // 阵营顶尖角标
    c.fillStyle = shade(color, 1.25);
    c.beginPath();
    c.moveTo(0, -h * 0.98);
    c.lineTo(w * 0.34, -h * 0.58);
    c.lineTo(-w * 0.34, -h * 0.58);
    c.closePath();
    c.fill();
    c.strokeStyle = 'rgba(46,40,33,0.55)';
    c.lineWidth = 0.7;
    c.stroke();
  };
  const baseFrames: string[] = FACTION_PALETTE.map((color, i) => mkSimple(`base:${i}`, (c) => drawKoma(c, color)));

  // ———————————— 建筑令牌（八边形 · 石面）————————————
  const drawBuildingToken = (c: CanvasRenderingContext2D, color: string) => {
    const r = 21;
    const path = () => {
      c.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        const x = Math.cos(a) * r, y = Math.sin(a) * r;
        if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.closePath();
    };
    const g = c.createLinearGradient(0, -r, 0, r);
    g.addColorStop(0, '#efe7d2');
    g.addColorStop(1, '#cfc2a2');
    path();
    c.fillStyle = g;
    c.fill();
    path();
    c.strokeStyle = shade(color, 1.05);
    c.lineWidth = 3;
    c.stroke();
    path();
    c.strokeStyle = 'rgba(46,40,33,0.9)';
    c.lineWidth = 1.2;
    c.stroke();
    // 城堞刻线
    c.strokeStyle = 'rgba(100,90,70,0.5)';
    c.lineWidth = 1;
    c.beginPath();
    c.arc(0, 0, r * 0.62, 0, Math.PI * 2);
    c.stroke();
  };
  const buildingTokenFrames: string[] = FACTION_PALETTE.map((color, i) => mkSimple(`btok:${i}`, (c) => drawBuildingToken(c, color)));

  // ———————————— 汉字兵符 ————————————
  const glyphFrames: Record<string, string> = {};
  for (const ch of glyphChars) {
    glyphFrames[ch] = mkSimple(`glyph:${ch}`, (c) => {
      c.font = 'bold 30px "Noto Serif SC","Songti SC","STSong","SimSun",serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      // 淡墨衬底（碑刻感）
      c.strokeStyle = 'rgba(240,234,214,0.9)';
      c.lineWidth = 4;
      c.strokeText(ch, 0, 2);
      // 墨字
      c.fillStyle = 'rgba(43,37,30,0.95)';
      c.fillText(ch, 0, 2);
    });
  }

  // ———————————— 箭矢（阵营色墨杆箭）————————————
  const arrowFrames: string[] = FACTION_PALETTE.map((color, i) =>
    mkSimple(`arrow:${i}`, (c) => {
      c.strokeStyle = 'rgba(52,46,38,0.85)';
      c.lineWidth = 1.8;
      c.beginPath();
      c.moveTo(-10, -2.5);
      c.lineTo(7, 2);
      c.stroke();
      c.fillStyle = shade(color, 1.25);
      c.beginPath();
      c.moveTo(11, 3);
      c.lineTo(5, -1.4);
      c.lineTo(6.4, 4.2);
      c.closePath();
      c.fill();
      c.strokeStyle = 'rgba(46,40,33,0.7)';
      c.lineWidth = 0.6;
      c.stroke();
      // 尾羽
      c.strokeStyle = shade(color, 1.1);
      c.lineWidth = 1.2;
      c.beginPath();
      c.moveTo(-10, -2.5); c.lineTo(-13, -5);
      c.moveTo(-9, -2.2); c.lineTo(-12.5, -1);
      c.stroke();
    }));

  // ———————————— 阵营地面环（令牌脚下 · 椭圆淡洗）————————————
  const gringFrames: string[] = FACTION_PALETTE.map((color, i) =>
    mkSimple(`gring:${i}`, (c) => {
      const r = 15;
      c.save();
      c.scale(1, 0.6);
      const g = c.createRadialGradient(0, 0, r * 0.3, 0, 0, r);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.68, withAlpha(color, 0));
      g.addColorStop(0.85, withAlpha(color, 0.4));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(0, 0, r, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = withAlpha(color, 0.75);
      c.lineWidth = 2;
      c.beginPath();
      c.arc(0, 0, r * 0.85, 0, Math.PI * 2);
      c.stroke();
      c.restore();
    }));

  // ———————————— 军旗（统帅/部曲首领 · 阵营色竖旗）————————————
  const bannerFrames: string[] = FACTION_PALETTE.map((color, i) =>
    mkSimple(`banner:${i}`, (c) => {
      // 旗杆
      c.strokeStyle = 'rgba(70,58,42,0.9)';
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(0, 16);
      c.lineTo(0, -18);
      c.stroke();
      // 旗面（燕尾）
      c.fillStyle = withAlpha(color, 0.92);
      c.beginPath();
      c.moveTo(0, -18);
      c.lineTo(14, -15);
      c.lineTo(11, -10.5);
      c.lineTo(14, -6);
      c.lineTo(0, -4);
      c.closePath();
      c.fill();
      c.strokeStyle = 'rgba(46,40,33,0.65)';
      c.lineWidth = 0.8;
      c.stroke();
      // 杆顶缨
      c.fillStyle = shade(color, 1.3);
      c.beginPath();
      c.arc(0, -18.5, 2, 0, Math.PI * 2);
      c.fill();
    }));

  // ———————————— 朝向刻度（令牌边缘小墨签）————————————
  mkSimple('tick:facing', (c) => {
    c.fillStyle = 'rgba(40,34,28,0.9)';
    c.beginPath();
    c.moveTo(9, -3.2);
    c.lineTo(15.5, 0);
    c.lineTo(9, 3.2);
    c.closePath();
    c.fill();
  });

  // ———————————— 血条（墨底 + 碧/琥珀/朱）————————————
  const barBg = mkSimple('bar:bg', (c) => {
    c.fillStyle = 'rgba(38,32,26,0.78)';
    c.fillRect(-30, -3, 60, 6);
    c.strokeStyle = 'rgba(245,238,218,0.55)';
    c.lineWidth = 0.8;
    c.strokeRect(-30, -3, 60, 6);
  });
  const hpJade = mkSimple('bar:hp:green', (c) => {
    const g = c.createLinearGradient(0, -3, 0, 3);
    g.addColorStop(0, '#7fbf98');
    g.addColorStop(1, '#3f8f6b');
    c.fillStyle = g;
    c.fillRect(-30, -3, 60, 6);
  });
  const hpAmber = mkSimple('bar:hp:orange', (c) => {
    const g = c.createLinearGradient(0, -3, 0, 3);
    g.addColorStop(0, '#e8b45f');
    g.addColorStop(1, '#c9862e');
    c.fillStyle = g;
    c.fillRect(-30, -3, 60, 6);
  });
  const hpCinnabar = mkSimple('bar:hp:red', (c) => {
    const g = c.createLinearGradient(0, -3, 0, 3);
    g.addColorStop(0, '#d96a5a');
    g.addColorStop(1, '#a83a2e');
    c.fillStyle = g;
    c.fillRect(-30, -3, 60, 6);
  });
  const barSt = mkSimple('bar:st:blue', (c) => {
    const g = c.createLinearGradient(0, -1.5, 0, 1.5);
    g.addColorStop(0, '#8aa8c0');
    g.addColorStop(1, '#5a7a9a');
    c.fillStyle = g;
    c.fillRect(-30, -1.5, 60, 3);
  });

  // ———————————— 圆环（选中/光环/精英/集结）————————————
  const ringSel = mkSimple('ring:sel', (c) => {
    c.strokeStyle = '#b53a3a';
    c.lineWidth = 2.4;
    c.setLineDash([7, 5]);
    c.beginPath();
    c.arc(0, 0, 32, 0, Math.PI * 2);
    c.stroke();
    c.setLineDash([]);
  });
  const ringAura = mkSimple('ring:aura', (c) => {
    c.strokeStyle = 'rgba(250,246,232,0.7)';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(0, 0, 29, 0, Math.PI * 2);
    c.stroke();
  });
  const ringElite = mkSimple('ring:elite', (c) => {
    c.strokeStyle = '#c8963c';
    c.lineWidth = 2.2;
    c.beginPath();
    c.arc(0, 0, 31, 0, Math.PI * 2);
    c.stroke();
    c.strokeStyle = 'rgba(200,150,60,0.45)';
    c.lineWidth = 1;
    c.beginPath();
    c.arc(0, 0, 34.5, 0, Math.PI * 2);
    c.stroke();
  });
  const ringSpawn = mkSimple('ring:spawn', (c) => {
    c.strokeStyle = 'rgba(200,150,60,0.9)';
    c.lineWidth = 2.4;
    c.beginPath();
    c.arc(0, 0, 20, 0, Math.PI * 2);
    c.stroke();
  });

  // ———————————— 阴影 / 受击闪白 ————————————
  const shadow = mkSimple('unit:shadow', (c) => {
    const g = c.createRadialGradient(0, 0, 2, 0, 0, 22);
    g.addColorStop(0, 'rgba(60,50,36,0.4)');
    g.addColorStop(0.7, 'rgba(60,50,36,0.2)');
    g.addColorStop(1, 'rgba(60,50,36,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 22, 0, Math.PI * 2);
    c.fill();
  });
  const flash = mkSimple('unit:flash', (c) => {
    c.fillStyle = 'rgba(255,252,240,0.92)';
    c.beginPath();
    c.arc(0, 0, 28, 0, Math.PI * 2);
    c.fill();
  });
  const dot = mkSimple('dot', (c) => {
    c.fillStyle = '#f4eeda';
    c.beginPath();
    c.arc(0, 0, 8, 0, Math.PI * 2);
    c.fill();
  });
  // —— 色相圆点（粒子/墨溅预烘焙：Canvas 渲染器不支持 tint，按色相量化取最近帧）——
  const DOT_HUES = 16;
  const dotHueFrames: string[] = [];
  for (let hi = 0; hi < DOT_HUES; hi++) {
    const h = hi / DOT_HUES;
    const clr = Phaser.Display.Color.HSVToRGB(h, 0.72, 0.86) as { r: number; g: number; b: number };
    const hex = Phaser.Display.Color.RGBToString(clr.r, clr.g, clr.b);
    dotHueFrames.push(mkSimple(`dot:h${hi}`, (c) => {
      const g = c.createRadialGradient(-2, -2, 1, 0, 0, 8);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.45, hex);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(0, 0, 8, 0, Math.PI * 2);
      c.fill();
    }));
  }
  /** 任意颜色 → 最近色相圆点帧（粒子/墨溅用） */
  const dotFrameOf = (hex: string): string => {
    const n = Phaser.Display.Color.HexStringToColor(hex);
    const { h, s, v } = Phaser.Display.Color.RGBToHSV(n.red, n.green, n.blue);
    if (s < 0.12) return v > 0.72 ? 'dot' : 'dot:h0'; // 近白/近灰走默认
    const idx = Math.round(h * DOT_HUES) % DOT_HUES;
    return dotHueFrames[idx]!;
  };

  // ———————————— 投射物 ————————————
  const projMagic = mkSimple('proj:magic', (c) => {
    const g = c.createRadialGradient(0, 0, 1, 0, 0, 9);
    g.addColorStop(0, 'rgba(255,252,240,1)');
    g.addColorStop(0.5, 'rgba(216,106,90,0.8)');
    g.addColorStop(1, 'rgba(160,60,50,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 9, 0, Math.PI * 2);
    c.fill();
  });
  const projHeal = mkSimple('proj:heal', (c) => {
    c.fillStyle = '#6fbf95';
    c.fillRect(-2.5, -8, 5, 16);
    c.fillRect(-8, -2.5, 16, 5);
  });
  const projLob = mkSimple('proj:lob', (c) => {
    const g = c.createRadialGradient(-2, -2, 1, 0, 0, 6.5);
    g.addColorStop(0, '#8a8072');
    g.addColorStop(1, '#4a4238');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 6, 0, Math.PI * 2);
    c.fill();
  });
  const projBullet = mkSimple('proj:bullet', (c) => {
    const g = c.createLinearGradient(-10, 0, 8, 0);
    g.addColorStop(0, 'rgba(200,150,60,0)');
    g.addColorStop(0.6, 'rgba(230,180,90,0.85)');
    g.addColorStop(1, 'rgba(255,248,225,1)');
    c.fillStyle = g;
    c.fillRect(-10, -1.6, 18, 3.2);
    c.fillStyle = '#fff6dd';
    c.beginPath();
    c.arc(7, 0, 2.4, 0, Math.PI * 2);
    c.fill();
  });

  // ———————————— 状态图标 ————————————
  const iconBurn = mkSimple('icon:burn', (c) => {
    c.strokeStyle = '#b53a3a';
    c.lineWidth = 2.2;
    c.beginPath();
    c.moveTo(-7, 7);
    c.quadraticCurveTo(-8, -2, 0, -9);
    c.quadraticCurveTo(8, -2, 7, 7);
    c.stroke();
  });
  const iconFreeze = mkSimple('icon:freeze', (c) => {
    c.strokeStyle = '#6a9ab8';
    c.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI;
      c.beginPath();
      c.moveTo(-Math.cos(a) * 8, -Math.sin(a) * 8);
      c.lineTo(Math.cos(a) * 8, Math.sin(a) * 8);
      c.stroke();
    }
  });
  const iconDance = mkSimple('icon:dance', (c) => {
    c.fillStyle = '#b56a8a';
    c.font = 'bold 16px "Noto Serif SC","Songti SC","SimSun",serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('♪', 0, 0);
  });

  // ———————————— 集结旗 / 等级星 ————————————
  const flag = mkSimple('rally:flag', (c) => {
    c.strokeStyle = '#8a6a34';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(0, 12);
    c.lineTo(0, -12);
    c.stroke();
    c.fillStyle = 'rgba(200,150,60,0.85)';
    c.beginPath();
    c.moveTo(0, -12);
    c.lineTo(16, -8);
    c.lineTo(0, -3);
    c.closePath();
    c.fill();
  });
  const star = mkSimple('pip:star', (c) => {
    c.fillStyle = '#c8963c';
    c.strokeStyle = 'rgba(90,60,20,0.6)';
    c.lineWidth = 0.8;
    c.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
      const a2 = a + Math.PI / 5;
      c.lineTo(Math.cos(a) * 8, Math.sin(a) * 8);
      c.lineTo(Math.cos(a2) * 3.5, Math.sin(a2) * 3.5);
    }
    c.closePath();
    c.fill();
    c.stroke();
  });

  // ———————————— 兵种差异化特效（水墨化）————————————
  const mkRing = (name: string, inner: string, outer: string) => mkSimple(name, (c) => {
    const g = c.createRadialGradient(0, 0, 8, 0, 0, 26);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.62, 'rgba(0,0,0,0)');
    g.addColorStop(0.8, outer);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 26, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = inner;
    c.lineWidth = 2.6;
    c.beginPath();
    c.arc(0, 0, 21, 0, Math.PI * 2);
    c.stroke();
  });
  mkRing('fx:ring:orange', 'rgba(200,110,60,0.95)', 'rgba(180,84,34,0.5)');
  mkRing('fx:ring:purple', 'rgba(150,110,190,0.95)', 'rgba(110,70,160,0.5)');
  mkRing('fx:ring:green', 'rgba(100,180,130,0.95)', 'rgba(60,140,90,0.5)');
  mkRing('fx:ring:gold', 'rgba(210,170,90,0.95)', 'rgba(170,130,50,0.5)');
  mkRing('fx:ring:cyan', 'rgba(110,180,200,0.95)', 'rgba(60,130,160,0.5)');

  const fxSlash = mkSimple('fx:slash', (c) => {
    // 飞白笔锋弧（两道弧叠出枯笔感）
    c.strokeStyle = 'rgba(52,46,38,0.85)';
    c.lineWidth = 3.2;
    c.lineCap = 'round';
    c.beginPath();
    c.arc(0, 0, 20, -Math.PI * 0.4, Math.PI * 0.4);
    c.stroke();
    c.strokeStyle = 'rgba(245,240,226,0.9)';
    c.lineWidth = 1.4;
    c.beginPath();
    c.arc(0, 0, 20, -Math.PI * 0.34, Math.PI * 0.34);
    c.stroke();
  });
  const fxBreath = mkSimple('fx:breath', (c) => {
    const g = c.createLinearGradient(0, 0, 46, 0);
    g.addColorStop(0, 'rgba(200,110,60,0.8)');
    g.addColorStop(0.5, 'rgba(170,70,40,0.5)');
    g.addColorStop(1, 'rgba(120,50,30,0)');
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(4, -5);
    c.lineTo(46, -24);
    c.lineTo(46, 24);
    c.lineTo(4, 5);
    c.closePath();
    c.fill();
  });
  const fxHeal = mkSimple('fx:heal', (c) => {
    const g = c.createRadialGradient(0, 0, 2, 0, 0, 20);
    g.addColorStop(0, 'rgba(140,220,170,0.85)');
    g.addColorStop(1, 'rgba(70,160,110,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 20, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#eafff0';
    c.fillRect(-2.5, -9, 5, 18);
    c.fillRect(-9, -2.5, 18, 5);
  });
  const fxCrit = mkSimple('fx:crit', (c) => {
    // 朱印爆裂
    const g = c.createRadialGradient(0, 0, 2, 0, 0, 22);
    g.addColorStop(0, 'rgba(255,248,230,0.95)');
    g.addColorStop(0.4, 'rgba(200,90,60,0.75)');
    g.addColorStop(1, 'rgba(170,60,40,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 22, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = 'rgba(181,58,58,0.95)';
    c.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      c.beginPath();
      c.moveTo(Math.cos(a) * 8, Math.sin(a) * 8);
      c.lineTo(Math.cos(a) * 20, Math.sin(a) * 20);
      c.stroke();
    }
  });
  const fxPortal = mkSimple('fx:portal', (c) => {
    for (let k = 0; k < 3; k++) {
      c.strokeStyle = `rgba(${140 + k * 20},${100 + k * 30},${190},${0.85 - k * 0.22})`;
      c.lineWidth = 3 - k * 0.7;
      c.beginPath();
      for (let t = 0; t <= 1.001; t += 0.05) {
        const a = t * Math.PI * 2.6 + k * 2.1;
        const r = 4 + t * 20;
        const x = Math.cos(a) * r, y = Math.sin(a) * r;
        if (t === 0) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.stroke();
    }
  });
  // 墨溅死亡（朵状墨点）
  const fxInkDeath = mkSimple('fx:inkdeath', (c) => {
    const blobs = [
      [0, 0, 10, 0.9], [-9, -6, 5, 0.7], [8, -8, 4, 0.6], [11, 6, 5, 0.65], [-8, 9, 4, 0.6],
      [-14, -2, 2.5, 0.5], [4, -14, 2.5, 0.5], [15, -4, 2, 0.45], [-3, 15, 2.5, 0.5],
    ] as const;
    for (const [bx, by, br, ba] of blobs) {
      c.fillStyle = `rgba(40,34,28,${ba})`;
      c.beginPath();
      c.arc(bx, by, br, 0, Math.PI * 2);
      c.fill();
    }
  });

  // ———————————— 注册纹理 ————————————
  if (scene.textures.exists('atlas')) scene.textures.remove('atlas');
  const tex = scene.textures.createCanvas('atlas', W, H)!;
  (tex as Phaser.Textures.CanvasTexture).context.drawImage(canvas, 0, 0);
  (tex as Phaser.Textures.CanvasTexture).refresh();
  frameNames.forEach((name, i) => {
    const { x, y } = cellRect(i);
    tex.add(name, 0, x, y, CELL, CELL);
  });

  void BUILDING_TYPES;
  void unitGlyph;

  const pickFrame = (arr: string[], idx: number) => arr[Math.max(0, Math.min(arr.length - 1, idx))];

  return {
    key: 'atlas',
    frameOf: (name: string) => name,
    glyphFrame: (letter: string) => glyphFrames[letter] ?? glyphFrames['兵']!,
    terrainFrame: (tid: string, checker: number) => terrainFrames[`${tid}:${checker}`] ?? terrainFrames['plain:0']!,
    letterFrame: (letter: string) => glyphFrames[letter] ?? glyphFrames['兵']!,
    baseFrameOf: (paletteIdx: number) => pickFrame(baseFrames, paletteIdx),
    buildingTokenFrameOf: (paletteIdx: number) => pickFrame(buildingTokenFrames, paletteIdx),
    arrowFrameOf: (paletteIdx: number) => pickFrame(arrowFrames, paletteIdx),
    gringFrameOf: (paletteIdx: number) => pickFrame(gringFrames, paletteIdx),
    bannerFrameOf: (paletteIdx: number) => pickFrame(bannerFrames, paletteIdx),
    hpBarFrame: (frac: number) => (frac > 0.5 ? hpJade : frac > 0.25 ? hpAmber : hpCinnabar),
    dotFrameOf,
    frames: {
      'bar:bg': barBg, 'bar:hp': hpJade, 'bar:st': barSt,
      'ring:sel': ringSel, 'ring:aura': ringAura, 'ring:elite': ringElite, 'ring:spawn': ringSpawn,
      'unit:shadow': shadow, 'unit:flash': flash,
      'proj:arrow': arrowFrames[0]!, 'proj:magic': projMagic, 'proj:heal': projHeal, 'proj:lob': projLob, 'proj:bullet': projBullet,
      'icon:burn': iconBurn, 'icon:freeze': iconFreeze, 'icon:dance': iconDance,
      'rally:flag': flag, 'pip:star': star, dot,
      'fx:slash': fxSlash, 'fx:breath': fxBreath, 'fx:heal': fxHeal, 'fx:crit': fxCrit, 'fx:portal': fxPortal,
      'fx:inkdeath': fxInkDeath, 'tick:facing': 'tick:facing',
      'fx:ring:orange': 'fx:ring:orange', 'fx:ring:purple': 'fx:ring:purple',
      'fx:ring:green': 'fx:ring:green', 'fx:ring:gold': 'fx:ring:gold', 'fx:ring:cyan': 'fx:ring:cyan',
      // 兼容别名（驼峰）
      barBg, barHp: hpJade, barSt, ringSel, ringAura, ringElite, ringSpawn,
      projArrow: arrowFrames[0]!, projMagic, projHeal, projLob, projBullet,
      iconBurn, iconFreeze, iconDance, flag, star, shadow, flash,
      fxSlash, fxBreath, fxHeal, fxCrit, fxPortal, fxInkDeath: 'fx:inkdeath',
    },
  };
}

export function glyphOfUnit(type: string): string {
  return unitGlyph(type);
}

export function glyphOfBuilding(type: string): string {
  return BUILDING_GLYPHS[type as keyof typeof BUILDING_GLYPHS] ?? '营';
}
