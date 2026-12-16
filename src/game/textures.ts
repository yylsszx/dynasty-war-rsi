import Phaser from 'phaser';
import { UNIT_TYPES } from '@/data/units';
import { BUILDING_TYPES } from '@/data/buildings';
import { TERRAIN_TYPES, type TerrainId } from '@/data/terrains';
import { FACTION_PALETTE } from '@/data/factions';

/**
 * 程序化纹理图集（俯视 2D 精美版）—— 零外部资产。
 * 结构：白字字纹（叠加在彩色圆底上，忠实原版"彩圆白字"）+ 17 色阵营调色板
 * 预烘焙圆底/箭矢/血条（Canvas 2D 渲染器不支持 tint，烘焙保证双渲染器一致）+
 * 地形方格（棋盘微差 + 装饰）+ 圆环/图标/投射物等通用元素。
 */
const CELL = 64;
const GLYPH_COLS = 12;

export interface AtlasFull {
  key: string;
  frameOf: (name: string) => string;
  glyphFrame: (letter: string) => string;
  terrainFrame: (tid: string, checker: number) => string;
  frames: Record<string, string>;
  /** 白字字纹（叠加在染色圆底上） */
  letterFrame: (letter: string) => string;
  /** 调色板索引 → 预烘焙彩色圆底帧 */
  baseFrameOf: (paletteIdx: number) => string;
  /** 调色板索引 → 预烘焙彩色箭矢帧 */
  arrowFrameOf: (paletteIdx: number) => string;
  /** 调色板索引 → 预烘焙阵营地面环帧（精灵模式） */
  gringFrameOf: (paletteIdx: number) => string;
  /** 血量比例 → 血条帧 */
  hpBarFrame: (frac: number) => string;
}

export function buildAtlas(scene: Phaser.Scene): AtlasFull {
  const letters = Object.keys(UNIT_TYPES).map((k) => UNIT_TYPES[k]!.letter);
  const uniqLetters = [...new Set(letters)];
  const glyphRows = Math.ceil((uniqLetters.length + FACTION_PALETTE.length * 2 + 10) / GLYPH_COLS);
  const extraRows = 16; // 通用元素 + 特效帧 + 地面环（余量充足）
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

  // ——— 颜色工具：调亮/调暗 ———
  const shade = (hex: string, mul: number): string => {
    const n = Phaser.Display.Color.HexStringToColor(hex);
    const f = (v: number) => Math.max(0, Math.min(255, Math.round(v * mul)));
    return `rgb(${f(n.red)},${f(n.green)},${f(n.blue)})`;
  };

  const at = (idx: number) => {
    const { x, y } = cellRect(idx);
    ctx.save();
    ctx.translate(x + CELL / 2, y + CELL / 2);
    return () => ctx.restore();
  };

  // ——— 单位彩色圆底（调色板预烘焙：径向渐变 + 顶部高光 + 底部内阴影 + 亮描边） ———
  const drawUnitBase = (c: CanvasRenderingContext2D, r: number, color: string) => {
    const grad = c.createRadialGradient(-r * 0.25, -r * 0.35, r * 0.1, 0, 0, r);
    grad.addColorStop(0, shade(color, 1.45));
    grad.addColorStop(0.55, color);
    grad.addColorStop(1, shade(color, 0.62));
    c.fillStyle = grad;
    c.beginPath();
    c.arc(0, 0, r, 0, Math.PI * 2);
    c.fill();
    // 底部内阴影（体积感）
    c.save();
    c.clip();
    const sh = c.createRadialGradient(0, r * 0.55, r * 0.2, 0, r * 0.45, r * 1.05);
    sh.addColorStop(0, 'rgba(0,0,0,0.26)');
    sh.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = sh;
    c.beginPath();
    c.arc(0, 0, r, 0, Math.PI * 2);
    c.fill();
    // 顶部高光
    const gl = c.createRadialGradient(-r * 0.3, -r * 0.42, 0, -r * 0.3, -r * 0.42, r * 0.55);
    gl.addColorStop(0, 'rgba(255,255,255,0.5)');
    gl.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = gl;
    c.beginPath();
    c.arc(-r * 0.28, -r * 0.4, r * 0.5, 0, Math.PI * 2);
    c.fill();
    c.restore();
    // 外描边（亮色）
    c.strokeStyle = shade(color, 1.6);
    c.lineWidth = Math.max(2, r * 0.1);
    c.beginPath();
    c.arc(0, 0, r, 0, Math.PI * 2);
    c.stroke();
  };

  const baseFrames: string[] = FACTION_PALETTE.map((color, i) => {
    const idx = register(`base:${i}`);
    const done = at(idx);
    drawUnitBase(ctx, 25, color);
    done();
    return `base:${i}`;
  });

  const arrowFrames: string[] = FACTION_PALETTE.map((color, i) => {
    const idx = register(`arrow:${i}`);
    const done = at(idx);
    ctx.strokeStyle = shade(color, 1.3);
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(-9, -3);
    ctx.lineTo(9, 3);
    ctx.stroke();
    ctx.fillStyle = shade(color, 1.5);
    ctx.beginPath();
    ctx.arc(9, 3, 2.2, 0, Math.PI * 2);
    ctx.fill();
    done();
    return `arrow:${i}`;
  });

  // ——— 白字字纹（深色描边，任意染色底上可读） ———
  const letterFrames: Record<string, string> = {};
  for (const letter of uniqLetters) {
    const lidx = register(`letter:${letter}`);
    const lr = cellRect(lidx);
    ctx.save();
    ctx.translate(lr.x + CELL / 2, lr.y + CELL / 2);
    ctx.font = `bold ${letter.length <= 1 ? 30 : letter.length === 2 ? 21 : 16}px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(20,22,28,0.85)';
    ctx.lineWidth = 4;
    ctx.strokeText(letter, 0, 1.5);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(letter, 0, 1.5);
    ctx.restore();
    letterFrames[letter] = `letter:${letter}`;
  }

  // ——— 地形方格（满幅 64×64，棋盘双色微差 + 装饰） ———
  const terrainFrames: Record<string, string> = {};
  const terrainColors: Record<TerrainId, [string, string]> = {
    plain: ['#131c27', '#15202c'],
    forest: ['#152619', '#182b1d'],
    hill: ['#242213', '#2a2816'],
    river: ['#10222e', '#132939'],
    building: ['#1f2228', '#24272e'],
    swamp: ['#1a1910', '#1e1d12'],
  };
  for (const tid of Object.keys(TERRAIN_TYPES) as TerrainId[]) {
    for (let checker = 0; checker < 2; checker++) {
      const idx = register(`terrain:${tid}:${checker}`);
      const { x, y } = cellRect(idx);
      const [c1, c2] = terrainColors[tid]!;
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = checker === 0 ? c1 : c2;
      ctx.fillRect(0, 0, CELL, CELL);
      // 细腻纹理（确定性装饰）
      ctx.clip();
      if (tid === 'forest') {
        for (let i = 0; i < 5; i++) {
          const px = 8 + ((i * 13 + checker * 7) % 48);
          const py = 8 + ((i * 29 + checker * 11) % 48);
          ctx.fillStyle = i % 2 ? 'rgba(64,150,96,0.30)' : 'rgba(40,110,72,0.34)';
          ctx.beginPath();
          ctx.arc(px, py, 5 + ((i * 3) % 3), 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(120,200,140,0.16)';
          ctx.beginPath();
          ctx.arc(px - 1.5, py - 1.5, 1.6, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (tid === 'hill') {
        ctx.strokeStyle = 'rgba(200,170,110,0.13)';
        ctx.lineWidth = 1.4;
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          ctx.ellipse(32, 34, 26 - k * 8, 12 - k * 3.5, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(230,200,140,0.10)';
        ctx.beginPath();
        ctx.arc(32, 32, 3, 0, Math.PI * 2);
        ctx.fill();
      } else if (tid === 'river') {
        ctx.strokeStyle = 'rgba(90,180,240,0.30)';
        ctx.lineWidth = 2.2;
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          ctx.moveTo(-2, 14 + k * 18);
          ctx.quadraticCurveTo(20, 8 + k * 18, 38, 15 + k * 18);
          ctx.quadraticCurveTo(54, 21 + k * 18, 66, 14 + k * 18);
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(160,220,255,0.18)';
        for (let k = 0; k < 4; k++) {
          ctx.beginPath();
          ctx.arc(10 + k * 15, 26 + ((k * 23) % 26), 1.4, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (tid === 'swamp') {
        for (let i = 0; i < 4; i++) {
          const px = 10 + ((i * 21 + checker * 5) % 44);
          const py = 12 + ((i * 27) % 40);
          ctx.strokeStyle = 'rgba(130,150,80,0.20)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(px, py, 3 + (i % 2) * 2, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(90,110,60,0.12)';
        ctx.beginPath();
        ctx.ellipse(30, 34, 26, 13, 0.3, 0, Math.PI * 2);
        ctx.fill();
      } else if (tid === 'building') {
        const bw = 34, bh = 30;
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.fillRect(15, 17, bw, bh);
        ctx.strokeStyle = 'rgba(255,255,255,0.10)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(15, 17, bw, bh);
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        ctx.fillRect(15, 17 + bh, bw, 4);
        ctx.strokeStyle = 'rgba(200,169,110,0.16)';
        ctx.beginPath();
        ctx.moveTo(13, 17); ctx.lineTo(32, 8); ctx.lineTo(51, 17);
        ctx.stroke();
      }
      ctx.restore();
      terrainFrames[`${tid}:${checker}`] = `terrain:${tid}:${checker}`;
    }
  }

  // ——— 通用元素 ———
  const mkSimple = (name: string, draw: (c: CanvasRenderingContext2D) => void): string => {
    const idx = register(name);
    const done = at(idx);
    draw(ctx);
    done();
    return name;
  };

  const barBg = mkSimple('bar:bg', (c) => {
    c.fillStyle = 'rgba(0,0,0,0.62)';
    c.fillRect(-30, -3, 60, 6);
    c.strokeStyle = 'rgba(255,255,255,0.10)';
    c.lineWidth = 0.8;
    c.strokeRect(-30, -3, 60, 6);
  });
  const hpGreen = mkSimple('bar:hp:green', (c) => {
    const g = c.createLinearGradient(0, -3, 0, 3);
    g.addColorStop(0, '#4fdc8b');
    g.addColorStop(1, '#2a9d57');
    c.fillStyle = g;
    c.fillRect(-30, -3, 60, 6);
  });
  const hpOrange = mkSimple('bar:hp:orange', (c) => {
    const g = c.createLinearGradient(0, -3, 0, 3);
    g.addColorStop(0, '#f7b955');
    g.addColorStop(1, '#c97f16');
    c.fillStyle = g;
    c.fillRect(-30, -3, 60, 6);
  });
  const hpRed = mkSimple('bar:hp:red', (c) => {
    const g = c.createLinearGradient(0, -3, 0, 3);
    g.addColorStop(0, '#f2705f');
    g.addColorStop(1, '#b52f24');
    c.fillStyle = g;
    c.fillRect(-30, -3, 60, 6);
  });
  const barSt = mkSimple('bar:st:blue', (c) => {
    c.fillStyle = '#5dade2';
    c.fillRect(-30, -1.5, 60, 3);
  });
  const ringSel = mkSimple('ring:sel', (c) => {
    c.strokeStyle = '#ffe9a0';
    c.lineWidth = 2.5;
    c.setLineDash([7, 5]);
    c.beginPath();
    c.arc(0, 0, 32, 0, Math.PI * 2);
    c.stroke();
    c.setLineDash([]);
  });
  const ringAura = mkSimple('ring:aura', (c) => {
    c.strokeStyle = 'rgba(255,255,255,0.55)';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(0, 0, 29, 0, Math.PI * 2);
    c.stroke();
  });
  const ringElite = mkSimple('ring:elite', (c) => {
    c.strokeStyle = '#ffd700';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(0, 0, 31, 0, Math.PI * 2);
    c.stroke();
    c.strokeStyle = 'rgba(255,215,0,0.45)';
    c.lineWidth = 1;
    c.beginPath();
    c.arc(0, 0, 34.5, 0, Math.PI * 2);
    c.stroke();
  });
  const shadow = mkSimple('unit:shadow', (c) => {
    const g = c.createRadialGradient(0, 0, 2, 0, 0, 22);
    g.addColorStop(0, 'rgba(0,0,0,0.42)');
    g.addColorStop(0.7, 'rgba(0,0,0,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 22, 0, Math.PI * 2);
    c.fill();
  });
  const flash = mkSimple('unit:flash', (c) => {
    c.fillStyle = 'rgba(255,255,255,0.9)';
    c.beginPath();
    c.arc(0, 0, 28, 0, Math.PI * 2);
    c.fill();
  });
  const projMagic = mkSimple('proj:magic', (c) => {
    const g = c.createRadialGradient(0, 0, 1, 0, 0, 9);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.5, 'rgba(220,190,255,0.8)');
    g.addColorStop(1, 'rgba(160,110,240,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 9, 0, Math.PI * 2);
    c.fill();
  });
  const projHeal = mkSimple('proj:heal', (c) => {
    c.fillStyle = '#9fe6a8';
    c.fillRect(-2.5, -8, 5, 16);
    c.fillRect(-8, -2.5, 16, 5);
  });
  const projLob = mkSimple('proj:lob', (c) => {
    c.fillStyle = '#9a917f';
    c.beginPath();
    c.arc(0, 0, 6, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = 'rgba(255,150,80,0.5)';
    c.beginPath();
    c.arc(2, -2, 3, 0, Math.PI * 2);
    c.fill();
  });
  const iconBurn = mkSimple('icon:burn', (c) => {
    c.fillStyle = '#ff6622';
    c.beginPath();
    c.moveTo(0, -9);
    c.quadraticCurveTo(7, 0, 3, 8);
    c.quadraticCurveTo(0, 10, -3, 8);
    c.quadraticCurveTo(-7, 0, 0, -9);
    c.fill();
  });
  const iconFreeze = mkSimple('icon:freeze', (c) => {
    c.strokeStyle = '#9adcff';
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
    c.fillStyle = '#ff88cc';
    c.font = 'bold 16px sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('♪', 0, 0);
  });
  const dot = mkSimple('dot', (c) => {
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.arc(0, 0, 8, 0, Math.PI * 2);
    c.fill();
  });
  const flag = mkSimple('rally:flag', (c) => {
    c.strokeStyle = '#ffd700';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(0, 12);
    c.lineTo(0, -12);
    c.stroke();
    c.fillStyle = 'rgba(255,215,0,0.8)';
    c.beginPath();
    c.moveTo(0, -12);
    c.lineTo(16, -7);
    c.lineTo(0, -2);
    c.closePath();
    c.fill();
  });
  const star = mkSimple('pip:star', (c) => {
    c.fillStyle = '#ffd700';
    c.strokeStyle = 'rgba(120,80,0,0.55)';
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
  const ringSpawn = mkSimple('ring:spawn', (c) => {
    c.strokeStyle = 'rgba(255,235,170,0.9)';
    c.lineWidth = 2.4;
    c.beginPath();
    c.arc(0, 0, 20, 0, Math.PI * 2);
    c.stroke();
  });

  // ——— 兵种差异化特效帧（Canvas 渲染器不支持 tint，颜色全部预烘焙）———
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
  mkRing('fx:ring:orange', 'rgba(255,150,60,0.95)', 'rgba(255,90,20,0.55)');
  mkRing('fx:ring:purple', 'rgba(190,120,255,0.95)', 'rgba(130,60,220,0.55)');
  mkRing('fx:ring:green', 'rgba(120,235,150,0.95)', 'rgba(50,190,90,0.55)');
  mkRing('fx:ring:gold', 'rgba(255,220,110,0.95)', 'rgba(255,180,40,0.55)');
  mkRing('fx:ring:cyan', 'rgba(130,225,255,0.95)', 'rgba(50,160,230,0.55)');

  const fxSlash = mkSimple('fx:slash', (c) => {
    c.strokeStyle = 'rgba(255,255,255,0.95)';
    c.lineWidth = 5;
    c.lineCap = 'round';
    c.beginPath();
    c.arc(0, 0, 20, -Math.PI * 0.42, Math.PI * 0.42);
    c.stroke();
    c.strokeStyle = 'rgba(255,235,190,0.45)';
    c.lineWidth = 10;
    c.beginPath();
    c.arc(0, 0, 20, -Math.PI * 0.36, Math.PI * 0.36);
    c.stroke();
  });
  const fxBreath = mkSimple('fx:breath', (c) => {
    const g = c.createLinearGradient(0, 0, 46, 0);
    g.addColorStop(0, 'rgba(255,200,80,0.85)');
    g.addColorStop(0.5, 'rgba(255,120,30,0.55)');
    g.addColorStop(1, 'rgba(255,60,10,0)');
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(4, -5);
    c.lineTo(46, -24);
    c.lineTo(46, 24);
    c.lineTo(4, 5);
    c.closePath();
    c.fill();
    c.fillStyle = 'rgba(255,240,180,0.8)';
    c.beginPath();
    c.arc(8, 0, 4, 0, Math.PI * 2);
    c.fill();
  });
  const fxHeal = mkSimple('fx:heal', (c) => {
    const g = c.createRadialGradient(0, 0, 2, 0, 0, 20);
    g.addColorStop(0, 'rgba(160,255,190,0.9)');
    g.addColorStop(1, 'rgba(80,220,120,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 20, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#eafff0';
    c.fillRect(-2.5, -9, 5, 18);
    c.fillRect(-9, -2.5, 18, 5);
  });
  const fxCrit = mkSimple('fx:crit', (c) => {
    const g = c.createRadialGradient(0, 0, 2, 0, 0, 22);
    g.addColorStop(0, 'rgba(255,255,220,0.95)');
    g.addColorStop(0.4, 'rgba(255,215,90,0.75)');
    g.addColorStop(1, 'rgba(255,180,40,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, 22, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = 'rgba(255,245,200,0.95)';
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
      c.strokeStyle = `rgba(${170 + k * 20},${90 + k * 40},${255},${0.85 - k * 0.22})`;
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
  const projBullet = mkSimple('proj:bullet', (c) => {
    const g = c.createLinearGradient(-10, 0, 8, 0);
    g.addColorStop(0, 'rgba(255,220,120,0)');
    g.addColorStop(0.6, 'rgba(255,230,150,0.85)');
    g.addColorStop(1, 'rgba(255,255,230,1)');
    c.fillStyle = g;
    c.fillRect(-10, -1.6, 18, 3.2);
    c.fillStyle = '#fff8dd';
    c.beginPath();
    c.arc(7, 0, 2.4, 0, Math.PI * 2);
    c.fill();
  });

  // ——— 阵营地面环（精灵模式下的脚下标识，17 色预烘焙）———
  const gringFrames: string[] = FACTION_PALETTE.map((color, i) => {
    const idx = register(`gring:${i}`);
    const done = at(idx);
    const r = 15;
    ctx.save();
    ctx.scale(1, 0.62);
    const g = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, r);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.72, 'rgba(0,0,0,0)');
    g.addColorStop(0.86, shade(color, 0.85));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = shade(color, 1.35);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.86, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    done();
    return `gring:${i}`;
  });
  // 注册纹理与帧
  if (scene.textures.exists('atlas')) scene.textures.remove('atlas');
  const tex = scene.textures.createCanvas('atlas', W, H)!;
  (tex as Phaser.Textures.CanvasTexture).context.drawImage(canvas, 0, 0);
  (tex as Phaser.Textures.CanvasTexture).refresh();
  frameNames.forEach((name, i) => {
    const { x, y } = cellRect(i);
    tex.add(name, 0, x, y, CELL, CELL);
  });
  return {
    key: 'atlas',
    frameOf: (name: string) => name,
    glyphFrame: (letter: string) => letterFrames[letter] ?? letterFrames['S']!,
    terrainFrame: (tid: string, checker: number) => terrainFrames[`${tid}:${checker}`] ?? terrainFrames['plain:0']!,
    letterFrame: (letter: string) => letterFrames[letter] ?? letterFrames['S']!,
    baseFrameOf: (paletteIdx: number) => baseFrames[Math.max(0, Math.min(baseFrames.length - 1, paletteIdx))],
    arrowFrameOf: (paletteIdx: number) => arrowFrames[Math.max(0, Math.min(arrowFrames.length - 1, paletteIdx))],
    hpBarFrame: (frac: number) => (frac > 0.5 ? hpGreen : frac > 0.25 ? hpOrange : hpRed),
    // 键与注册名（冒号风格）严格一致 —— views/layers 以此查询；驼峰为兼容别名
    /** 调色板索引 → 预烘焙地面环帧（精灵模式阵营标识） */
    gringFrameOf: (paletteIdx: number) => gringFrames[Math.max(0, Math.min(gringFrames.length - 1, paletteIdx))],
    frames: {
      'bar:bg': barBg, 'bar:hp': hpGreen, 'bar:st': barSt,
      'ring:sel': ringSel, 'ring:aura': ringAura, 'ring:elite': ringElite, 'ring:spawn': ringSpawn,
      'unit:shadow': shadow, 'unit:flash': flash,
      'proj:arrow': arrowFrames[0]!, 'proj:magic': projMagic, 'proj:heal': projHeal, 'proj:lob': projLob, 'proj:bullet': projBullet,
      'icon:burn': iconBurn, 'icon:freeze': iconFreeze, 'icon:dance': iconDance,
      'rally:flag': flag, 'pip:star': star, dot,
      'fx:slash': fxSlash, 'fx:breath': fxBreath, 'fx:heal': fxHeal, 'fx:crit': fxCrit, 'fx:portal': fxPortal,
      'fx:ring:orange': 'fx:ring:orange', 'fx:ring:purple': 'fx:ring:purple',
      'fx:ring:green': 'fx:ring:green', 'fx:ring:gold': 'fx:ring:gold', 'fx:ring:cyan': 'fx:ring:cyan',
      barBg, barHp: hpGreen, barSt, ringSel, ringAura, ringElite, ringSpawn,
      projArrow: arrowFrames[0]!, projMagic, projHeal, projLob, projBullet,
      iconBurn, iconFreeze, iconDance, flag, star, shadow, flash,
      fxSlash, fxBreath, fxHeal, fxCrit, fxPortal,
    },
  };
}

export function glyphOfUnit(type: string): string {
  return UNIT_TYPES[type]?.letter ?? '?';
}

export function glyphOfBuilding(type: string): string {
  return BUILDING_TYPES[type as keyof typeof BUILDING_TYPES]?.letter ?? '?';
}
