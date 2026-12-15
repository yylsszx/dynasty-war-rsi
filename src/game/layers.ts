import Phaser from 'phaser';
import type { Battle } from '@/sim/battle';
import { CONFIG } from '@/config/constants';
import { cellCenterIso, worldToIso } from '@/game/isometric';
import type { AtlasFull } from '@/game/textures';

/**
 * 静态图层：地形（384 菱形，一次性）+ 领地染色（4Hz 重绘）+ 前线（脉冲）+ 集结旗。
 * 小地图：俯视 2D canvas（点击跳转）。
 */
export class TerrainLayer {
  private tiles: Phaser.GameObjects.Image[] = [];

  constructor(scene: Phaser.Scene, atlas: AtlasFull, layer: Phaser.GameObjects.Container) {
    for (let r = 0; r < CONFIG.gridRows; r++) {
      for (let c = 0; c < CONFIG.gridCols; c++) {
        // 占位先画 plain，attach 时换帧
        const img = scene.add.image(0, 0, atlas.key, atlas.terrainFrame('plain', (r + c) % 2));
        layer.add(img);
        this.tiles.push(img);
      }
    }
    this.tiles.forEach((img) => img.setDepth(-100));
  }

  attach(b: Battle, atlas: AtlasFull) {
    let i = 0;
    for (let r = 0; r < CONFIG.gridRows; r++) {
      for (let c = 0; c < CONFIG.gridCols; c++) {
        const tid = b.terrain.get(r, c);
        const img = this.tiles[i]!;
        img.setFrame(atlas.terrainFrame(tid, (r + c) % 2));
        const { ix, iy } = cellCenterIso(r, c, CONFIG.worldCellSize);
        img.setPosition(ix, iy);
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
        const { ix, iy } = cellCenterIso(r, c, cs);
        const color = Phaser.Display.Color.HexStringToColor(f.color).color;
        this.g.fillStyle(color, 0.14);
        this.g.fillTriangle(ix, iy - cs * 0.31, ix + cs * 0.62, iy, ix, iy + cs * 0.31);
        this.g.fillTriangle(ix, iy - cs * 0.31, ix - cs * 0.62, iy, ix, iy + cs * 0.31);
      }
    }
    // 前线：不同拥有者的相邻格边界
    this.f.clear();
    const pulse = 0.35 + Math.sin(performance.now() / 300) * 0.18;
    const halfW = cs * 0.62 * 0.5;
    const halfH = cs * 0.31 * 0.5;
    for (let r = 0; r < CONFIG.gridRows; r++) {
      for (let c = 0; c < CONFIG.gridCols; c++) {
        const o = b.occupation.owner(r, c, 25);
        if (!o) continue;
        const right = c + 1 < CONFIG.gridCols ? b.occupation.owner(r, c + 1, 25) : null;
        const down = r + 1 < CONFIG.gridRows ? b.occupation.owner(r + 1, c, 25) : null;
        if (right && right !== o) {
          const { ix, iy } = cellCenterIso(r, c, cs);
          const x1 = ix + halfW, y1 = iy + halfH;
          const color1 = Phaser.Display.Color.HexStringToColor(b.factionState(o).color).color;
          const color2 = Phaser.Display.Color.HexStringToColor(b.factionState(right).color).color;
          this.f.lineStyle(2.5, color1, pulse);
          this.f.beginPath();
          this.f.moveTo(x1 - 3, y1 - 6);
          this.f.lineTo(x1 + 3, y1 + 6);
          this.f.strokePath();
          this.f.lineStyle(2.5, color2, pulse);
          this.f.beginPath();
          this.f.moveTo(x1 + 3 - 3, y1 + 6 + 1);
          this.f.lineTo(x1 + 3 + 3, y1 + 6 + 6);
          this.f.strokePath();
        }
        if (down && down !== o) {
          const { ix, iy } = cellCenterIso(r, c, cs);
          const x2 = ix - halfW, y2 = iy + halfH;
          const color1 = Phaser.Display.Color.HexStringToColor(b.factionState(o).color).color;
          const color2 = Phaser.Display.Color.HexStringToColor(b.factionState(down).color).color;
          this.f.lineStyle(2.5, color1, pulse);
          this.f.beginPath();
          this.f.moveTo(x2 + 3, y2 - 6);
          this.f.lineTo(x2 - 3, y2 + 6);
          this.f.strokePath();
          this.f.lineStyle(2.5, color2, pulse);
          this.f.beginPath();
          this.f.moveTo(x2 - 3 - 3, y2 + 6);
          this.f.lineTo(x2 - 3 + 3, y2 + 6 + 6);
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
        const { ix, iy } = worldToIso(f.rally!.x, f.rally!.y);
        img.setPosition(ix, iy - 8 + Math.sin(performance.now() / 400 + i) * 2);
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
    ctx.fillStyle = '#0c1420';
    ctx.fillRect(0, 0, W, H);
    const sx = W / b.WORLD_W, sy = H / b.WORLD_H;
    // 地形微缩
    for (let r = 0; r < CONFIG.gridRows; r += 1) {
      for (let c = 0; c < CONFIG.gridCols; c += 1) {
        const tid = b.terrain.get(r, c);
        if (tid !== 'plain') {
          ctx.fillStyle = { forest: '#1d3527', hill: '#33301f', river: '#16303f', building: '#2b2f36', swamp: '#26251a' }[tid] ?? '#12202c';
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
    // 单位
    for (const u of b.units) {
      ctx.fillStyle = u.factionId === 'player' ? '#ffd700' : b.factionState(u.factionId).color;
      const s = Math.max(1.5, u.size * 0.16);
      ctx.fillRect(u.x * sx - s / 2, u.y * sy - s / 2, s, s);
    }
    for (const bl of b.buildings) {
      ctx.fillStyle = '#e8e0c8';
      ctx.fillRect(bl.x * sx - 2, bl.y * sy - 2, 4, 4);
    }
    // 视口
    ctx.strokeStyle = 'rgba(200,169,110,0.9)';
    ctx.lineWidth = 1;
    ctx.strokeRect(this.vp.x * W, this.vp.y * H, this.vp.w * W, this.vp.h * H);
  }
}
