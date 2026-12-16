import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import { CONFIG } from '@/config/constants';
import { cellCenter } from '@/game/viewproj';
import type { AtlasFull } from '@/game/textures';

/**
 * 静态图层（俯视 2D）：地形方格（384 块，一次性）+ 金色细网格 + 世界边框、
 * 领地染色（4Hz 重绘）+ 前线（轴对齐脉冲发光边界）+ 集结旗。
 * 小地图：俯视 2D canvas（点击跳转）。
 */
export class TerrainLayer {
  private tiles: Phaser.GameObjects.Image[] = [];
  private grid: Phaser.GameObjects.Graphics;
  private border: Phaser.GameObjects.Graphics;

  constructor(scene: Phaser.Scene, atlas: AtlasFull, layer: Phaser.GameObjects.Container) {
    for (let r = 0; r < CONFIG.gridRows; r++) {
      for (let c = 0; c < CONFIG.gridCols; c++) {
        // 占位先画 plain，attach 时换帧
        const img = scene.add.image(0, 0, atlas.key, atlas.terrainFrame('plain', (r + c) % 2));
        img.setScale(CONFIG.worldCellSize / 64);
        layer.add(img);
        this.tiles.push(img);
      }
    }
    this.tiles.forEach((img) => img.setDepth(-100));
    // 细网格（原版形式：极淡金线）
    this.grid = scene.add.graphics();
    this.grid.setDepth(-99);
    layer.add(this.grid);
    const cs = CONFIG.worldCellSize;
    this.grid.lineStyle(0.6, 0x5a4c36, 0.1);
    for (let c = 0; c <= CONFIG.gridCols; c++) {
      this.grid.beginPath();
      this.grid.moveTo(c * cs, 0);
      this.grid.lineTo(c * cs, CONFIG.gridRows * cs);
      this.grid.strokePath();
    }
    for (let r = 0; r <= CONFIG.gridRows; r++) {
      this.grid.beginPath();
      this.grid.moveTo(0, r * cs);
      this.grid.lineTo(CONFIG.gridCols * cs, r * cs);
      this.grid.strokePath();
    }
    // 世界边框（鎏金细框 + 外渐暗）
    this.border = scene.add.graphics();
    this.border.setDepth(-98);
    layer.add(this.border);
    this.border.lineStyle(2.4, 0x50442f, 0.4);
    this.border.strokeRect(0, 0, CONFIG.gridCols * cs, CONFIG.gridRows * cs);
    this.border.lineStyle(1, 0x50442f, 0.18);
    this.border.strokeRect(-6, -6, CONFIG.gridCols * cs + 12, CONFIG.gridRows * cs + 12);
  }

  attach(b: Battle, atlas: AtlasFull) {
    let i = 0;
    for (let r = 0; r < CONFIG.gridRows; r++) {
      for (let c = 0; c < CONFIG.gridCols; c++) {
        const tid = b.terrain.get(r, c);
        const img = this.tiles[i]!;
        img.setFrame(atlas.terrainFrame(tid, (r + c) % 2));
        const { x, y } = cellCenter(r, c, CONFIG.worldCellSize);
        img.setPosition(x, y);
        i++;
      }
    }
  }
}

export class TerritoryLayer {
  private g: Phaser.GameObjects.Graphics;
  private f: Phaser.GameObjects.Graphics;
  private acc = 0;

  constructor(scene: Phaser.Scene, layer: Phaser.GameObjects.Container) {
    this.g = scene.add.graphics();
    this.f = scene.add.graphics();
    layer.add(this.g);
    layer.add(this.f);
    this.g.setDepth(-90);
    this.f.setDepth(-80);
  }

  update(b: Battle, dt: number) {
    this.acc += dt;
    if (this.acc < 0.25) return;
    this.acc = 0;
    this.g.clear();
    const cs = CONFIG.worldCellSize;
    for (let r = 0; r < CONFIG.gridRows; r++) {
      for (let c = 0; c < CONFIG.gridCols; c++) {
        const owner = b.occupation.owner(r, c, 30);
        if (!owner) continue;
        const f = b.factionState(owner);
        const color = Phaser.Display.Color.HexStringToColor(f.color).color;
        this.g.fillStyle(color, 0.13);
        this.g.fillRect(c * cs, r * cs, cs, cs);
      }
    }
    // 前线：不同拥有者的相邻格边界（原版轴对齐形式 + 脉冲发光）
    this.f.clear();
    const pulse = 0.42 + Math.sin(performance.now() / 300) * 0.2;
    for (let r = 0; r < CONFIG.gridRows; r++) {
      for (let c = 0; c < CONFIG.gridCols; c++) {
        const o = b.occupation.owner(r, c, 25);
        if (!o) continue;
        const right = c + 1 < CONFIG.gridCols ? b.occupation.owner(r, c + 1, 25) : null;
        const down = r + 1 < CONFIG.gridRows ? b.occupation.owner(r + 1, c, 25) : null;
        if (right && right !== o) {
          const x = (c + 1) * cs;
          const color1 = Phaser.Display.Color.HexStringToColor(b.factionState(o).color).color;
          const color2 = Phaser.Display.Color.HexStringToColor(b.factionState(right).color).color;
          // 发光底
          this.f.lineStyle(6, color1, 0.10 * pulse);
          this.f.beginPath();
          this.f.moveTo(x, r * cs + 1);
          this.f.lineTo(x, (r + 1) * cs - 1);
          this.f.strokePath();
          // 主线
          this.f.lineStyle(2.4, color1, pulse);
          this.f.beginPath();
          this.f.moveTo(x - 1.2, r * cs + 2);
          this.f.lineTo(x - 1.2, (r + 1) * cs - 2);
          this.f.strokePath();
          this.f.lineStyle(2.4, color2, pulse);
          this.f.beginPath();
          this.f.moveTo(x + 1.2, r * cs + 2);
          this.f.lineTo(x + 1.2, (r + 1) * cs - 2);
          this.f.strokePath();
        }
        if (down && down !== o) {
          const y = (r + 1) * cs;
          const color1 = Phaser.Display.Color.HexStringToColor(b.factionState(o).color).color;
          const color2 = Phaser.Display.Color.HexStringToColor(b.factionState(down).color).color;
          this.f.lineStyle(6, color1, 0.10 * pulse);
          this.f.beginPath();
          this.f.moveTo(c * cs + 1, y);
          this.f.lineTo((c + 1) * cs - 1, y);
          this.f.strokePath();
          this.f.lineStyle(2.4, color1, pulse);
          this.f.beginPath();
          this.f.moveTo(c * cs + 2, y - 1.2);
          this.f.lineTo((c + 1) * cs - 2, y - 1.2);
          this.f.strokePath();
          this.f.lineStyle(2.4, color2, pulse);
          this.f.beginPath();
          this.f.moveTo(c * cs + 2, y + 1.2);
          this.f.lineTo((c + 1) * cs - 2, y + 1.2);
          this.f.strokePath();
        }
      }
    }
  }
}

export class RallyLayer {
  private flags: Phaser.GameObjects.Image[] = [];
  constructor(private scene: Phaser.Scene, private atlas: AtlasFull, private layer: Phaser.GameObjects.Container) {}

  update(b: Battle) {
    const factions = b.factions.filter((f) => f.rally);
    while (this.flags.length < factions.length) {
      const img = this.scene.add.image(0, 0, this.atlas.key, this.atlas.frames['rally:flag']!).setScale(0.7);
      img.setDepth(100000);
      this.layer.add(img);
      this.flags.push(img);
    }
    this.flags.forEach((img, i) => {
      if (i < factions.length) {
        const f = factions[i]!;
        img.setPosition(f.rally!.x, f.rally!.y - 8 + Math.sin(performance.now() / 400 + i) * 2.5);
        img.setTint(Phaser.Display.Color.HexStringToColor(f.color).color);
        img.setVisible(true);
      } else img.setVisible(false);
    });
  }
}

export class Minimap {
  private ctx: CanvasRenderingContext2D;
  private acc = 999;
  private vp = { x: 0, y: 0, w: 1, h: 1 };

  constructor(private canvas: HTMLCanvasElement, private onJump: (x: number, y: number) => void) {
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('pointerdown', (e) => {
      const rect = canvas.getBoundingClientRect();
      const fx = (e.clientX - rect.left) / rect.width;
      const fy = (e.clientY - rect.top) / rect.height;
      this.onJump(fx, fy);
    });
  }

  setViewport(x: number, y: number, w: number, h: number) {
    this.vp = { x, y, w, h };
  }

  update(b: Battle, dt: number) {
    this.acc += dt;
    if (this.acc < 0.35) return;
    this.acc = 0;
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    // 纸面底
    ctx.fillStyle = '#e7dcc0';
    ctx.fillRect(0, 0, W, H);
    const sx = W / b.WORLD_W, sy = H / b.WORLD_H;
    // 地形微缩
    for (let r = 0; r < CONFIG.gridRows; r += 1) {
      for (let c = 0; c < CONFIG.gridCols; c += 1) {
        const tid = b.terrain.get(r, c);
        if (tid !== 'plain') {
          ctx.fillStyle = { forest: '#c9d2bd', hill: '#d8cdb0', river: '#c2d0d8', building: '#cfc9bc', swamp: '#c8cbb4' }[tid] ?? '#e0d5b8';
          ctx.fillRect(c * CONFIG.worldCellSize * sx, r * CONFIG.worldCellSize * sy, CONFIG.worldCellSize * sx, CONFIG.worldCellSize * sy);
        }
      }
    }
    // 领地
    for (let r = 0; r < CONFIG.gridRows; r++) {
      for (let c = 0; c < CONFIG.gridCols; c++) {
        const owner = b.occupation.owner(r, c, 30);
        if (!owner) continue;
        ctx.fillStyle = b.factionState(owner).color + '40';
        ctx.fillRect(c * CONFIG.worldCellSize * sx, r * CONFIG.worldCellSize * sy, CONFIG.worldCellSize * sx, CONFIG.worldCellSize * sy);
      }
    }
    // 单位（墨点）
    for (const u of b.units) {
      ctx.fillStyle = u.factionId === 'player' ? '#a8842e' : b.factionState(u.factionId).color;
      const s = Math.max(1.5, u.size * 0.16);
      ctx.beginPath();
      ctx.arc(u.x * sx, u.y * sy, s, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const bl of b.buildings) {
      ctx.fillStyle = '#5a4c36';
      ctx.fillRect(bl.x * sx - 2, bl.y * sy - 2, 4, 4);
    }
    // 视口（墨框）
    ctx.strokeStyle = 'rgba(80,68,47,0.9)';
    ctx.lineWidth = 1;
    ctx.strokeRect(this.vp.x * W, this.vp.y * H, this.vp.w * W, this.vp.h * H);
  }
}
