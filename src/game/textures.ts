import Phaser from 'phaser';
import { UNIT_TYPES } from '@/data/units';
import { BUILDING_TYPES } from '@/data/buildings';
import { TERRAIN_TYPES, type TerrainId } from '@/data/terrains';

/**
 * 程序化纹理图集 —— 零外部资产：单位字纹（白底供染色）、地形菱形、
 * 血条/耐力条、状态图标、投射物、选择环、集结旗等。
 */
const CELL = 64;
const GLYPH_COLS = 12;

export interface AtlasFull {
  key: string;
  frameOf: (name: string) => number;
  glyphFrame: (letter: string) => number;
  terrainFrame: (tid: string, checker: number) => number;
  frames: Record<string, number>;
}

export function buildAtlas(scene: Phaser.Scene): AtlasFull {
  const letters = Object.keys(UNIT_TYPES).map((k) => UNIT_TYPES[k]!.letter);
  const uniqLetters = [...new Set(letters)];
  const glyphRows = Math.ceil(uniqLetters.length / GLYPH_COLS);
  const extraRows = 6; // 通用元素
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

  // ——— 单位字纹（白圈白字，游戏内染色） ———
  const glyphFrames: Record<string, number> = {};
  for (const letter of uniqLetters) {
    const idx = register(`glyph:${letter}`);
    const { x, y } = cellRect(idx);
    ctx.save();
    ctx.translate(x + CELL / 2, y + CELL / 2);
    // 底圆（留透明，游戏内用 tint 染色叠加在白圆上）
    const grad = ctx.createRadialGradient(0, -6, 4, 0, 0, 24);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(1, 'rgba(255,255,255,0.55)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = '#14161c';
    const fs = letter.length <= 1 ? 30 : letter.length === 2 ? 21 : 17;
    ctx.font = `bold ${fs}px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, 0, 1.5);
    ctx.restore();
    glyphFrames[letter] = idx;
  }

  // ——— 地形菱形 ———
  const terrainFrames: Record<string, number> = {};
  const terrainColors: Record<TerrainId, [string, string]> = {
    plain: ['#1a2433', '#1d2939'],
    forest: ['#1d3527', '#22402e'],
    hill: ['#33301f', '#3d3926'],
    river: ['#16303f', '#1b3a4d'],
    building: ['#2b2f36', '#333841'],
    swamp: ['#26251a', '#2e2d20'],
  };
  for (const tid of Object.keys(TERRAIN_TYPES) as TerrainId[]) {
    for (let checker = 0; checker < 2; checker++) {
      const idx = register(`terrain:${tid}:${checker}`);
      const { x, y } = cellRect(idx);
      const [c1, c2] = terrainColors[tid]!;
      ctx.save();
      ctx.translate(x + CELL / 2, y + CELL / 2);
      const w = 124, h = 62;
      ctx.beginPath();
      ctx.moveTo(0, -h / 2);
      ctx.lineTo(w / 2, 0);
      ctx.lineTo(0, h / 2);
      ctx.lineTo(-w / 2, 0);
      ctx.closePath();
      ctx.fillStyle = checker === 0 ? c1 : c2;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.25)';
      ctx.lineWidth = 1;
      ctx.stroke();
      // 装饰
      ctx.clip();
      if (tid === 'forest') {
        ctx.fillStyle = 'rgba(70,160,100,0.35)';
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.arc(-30 + i * 18, -6 + (i % 2) * 12, 7, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (tid === 'hill') {
        ctx.fillStyle = 'rgba(200,170,110,0.15)';
        ctx.beginPath();
        ctx.ellipse(0, 4, 40, 14, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (tid === 'river') {
        ctx.strokeStyle = 'rgba(90,180,240,0.35)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-50, 6);
        ctx.quadraticCurveTo(0, -10, 50, 8);
        ctx.stroke();
      } else if (tid === 'swamp') {
        ctx.fillStyle = 'rgba(120,140,70,0.25)';
        ctx.beginPath();
        ctx.ellipse(-10, 2, 34, 12, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (tid === 'building') {
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.fillRect(-16, -14, 32, 26);
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.strokeRect(-16, -14, 32, 26);
      }
      ctx.restore();
      terrainFrames[`${tid}:${checker}`] = idx;
    }
  }

  // ——— 通用元素 ———
  const mkSimple = (name: string, draw: (c: CanvasRenderingContext2D) => void) => {
    const idx = register(name);
    const { x, y } = cellRect(idx);
    ctx.save();
    ctx.translate(x + CELL / 2, y + CELL / 2);
    draw(ctx);
    ctx.restore();
    return idx;
  };

  const barBg = mkSimple('bar:bg', (c) => {
    c.fillStyle = 'rgba(0,0,0,0.62)';
    c.fillRect(-30, -3, 60, 6);
  });
  const barHp = mkSimple('bar:hp', (c) => {
    c.fillStyle = '#ffffff';
    c.fillRect(-30, -3, 60, 6);
  });
  const barSt = mkSimple('bar:st', (c) => {
    c.fillStyle = '#5dade2';
    c.fillRect(-30, -1.5, 60, 3);
  });
  const ringSel = mkSimple('ring:sel', (c) => {
    c.strokeStyle = '#ffe9a0';
    c.lineWidth = 2.5;
    c.setLineDash([6, 5]);
    c.beginPath();
    c.ellipse(0, 4, 34, 17, 0, 0, Math.PI * 2);
    c.stroke();
    c.setLineDash([]);
  });
  const ringAura = mkSimple('ring:aura', (c) => {
    c.strokeStyle = 'rgba(255,255,255,0.55)';
    c.lineWidth = 2;
    c.beginPath();
    c.ellipse(0, 3, 28, 14, 0, 0, Math.PI * 2);
    c.stroke();
  });
  const ringElite = mkSimple('ring:elite', (c) => {
    c.strokeStyle = '#ffd700';
    c.lineWidth = 2;
    c.beginPath();
    c.ellipse(0, 4, 30, 15, 0, 0, Math.PI * 2);
    c.stroke();
  });
  const projArrow = mkSimple('proj:arrow', (c) => {
    c.strokeStyle = '#ffffff';
    c.lineWidth = 2.4;
    c.beginPath();
    c.moveTo(-9, -3);
    c.lineTo(9, 3);
    c.stroke();
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.arc(9, 3, 2, 0, Math.PI * 2);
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
  const iconShield = mkSimple('icon:shield', (c) => {
    c.strokeStyle = 'rgba(255,255,255,0.8)';
    c.lineWidth = 2;
    c.beginPath();
    c.ellipse(0, 4, 30, 15, 0, 0, Math.PI * 2);
    c.stroke();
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
    c.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
      const a2 = a + Math.PI / 5;
      c.lineTo(Math.cos(a) * 8, Math.sin(a) * 8);
      c.lineTo(Math.cos(a2) * 3.5, Math.sin(a2) * 3.5);
    }
    c.closePath();
    c.fill();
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
    frameOf: (name: string) => frameNames.indexOf(name),
    glyphFrame: (letter: string) => glyphFrames[letter] ?? glyphFrames['S']!,
    terrainFrame: (tid: string, checker: number) => terrainFrames[`${tid}:${checker}`] ?? terrainFrames['plain:0']!,
    frames: { barBg, barHp, barSt, ringSel, ringAura, ringElite, projArrow, projMagic, projHeal, projLob, iconBurn, iconFreeze, iconDance, iconShield, dot, flag, star },
  };
}

export function glyphOfUnit(type: string): string {
  return UNIT_TYPES[type]?.letter ?? '?';
}

export function glyphOfBuilding(type: string): string {
  return BUILDING_TYPES[type as keyof typeof BUILDING_TYPES]?.letter ?? '?';
}
