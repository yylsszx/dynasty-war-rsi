import type { Battle } from '@/sim/battle';
import { CONFIG } from '@/config/constants';

/**
 * 战场地形图 —— 移植原版 10 张地图的生成逻辑（原用 Math.random，本版统一走 Battle.rng 以保证可复现）。
 */
export interface MapDef { name: string; setup: (b: Battle) => void }

const skip = (id: string) => id === 'nature' || id === 'abyss' || id === 'magma' || id === 'void' || id === 'player';

function regulars(b: Battle) {
  return b.factions.filter((f) => !f.wild && !f.player);
}

export const MAPS: Record<string, MapDef> = {
  random: {
    name: '随机遭遇',
    setup(b) {
      b.clearTerrain();
      const pos = b.getStartPositions();
      regulars(b).forEach((f) => {
        const base = pos[b.factionIndex(f.id) % pos.length];
        for (let k = 0; k < 28; k++) {
          const type = ['swordsman', 'archer', 'knight', 'mage', 'pikeman', 'crossbow', 'priest'][k % 7];
          b.spawnUnit(f.id, type, base.x + b.rng.float(-45, 45), base.y + b.rng.float(-45, 45));
        }
      });
    },
  },
  confrontation: {
    name: '两军对垒',
    setup(b) {
      b.clearTerrain();
      const pos = b.getStartPositions();
      regulars(b).forEach((f) => {
        const base = pos[b.factionIndex(f.id) % pos.length];
        for (let row = 0; row < 5; row++)
          for (let col = 0; col < 6; col++) {
            const type = ['knight', 'swordsman', 'archer', 'mage', 'pikeman', 'assassin'][col % 6];
            b.spawnUnit(f.id, type, base.x + (col - 3) * 22, base.y + (row - 2) * 28);
          }
      });
    },
  },
  encirclement: {
    name: '包围战',
    setup(b) {
      b.clearTerrain();
      const reg = regulars(b);
      if (reg.length >= 2) {
        const center = reg[0];
        const surrounds = reg.slice(1);
        const cx = b.WORLD_W / 2, cy = b.WORLD_H / 2;
        for (let i = 0; i < 30; i++) {
          const angle = (i / 30) * Math.PI * 2;
          const r = Math.min(b.WORLD_W, b.WORLD_H) * 0.38;
          surrounds.forEach((f, idx) => {
            if (skip(f.id)) return;
            b.spawnUnit(f.id, idx % 2 === 0 ? 'knight' : 'archer', cx + Math.cos(angle + idx) * r, cy + Math.sin(angle + idx) * r);
          });
        }
        for (let i = 0; i < 24; i++)
          b.spawnUnit(center.id, i < 8 ? 'swordsman' : 'mage', cx + b.rng.float(-60, 60), cy + b.rng.float(-60, 60));
      }
    },
  },
  landing: {
    name: '登陆作战',
    setup(b) {
      b.clearTerrain();
      for (let r = 3; r < CONFIG.gridRows; r++)
        for (let c = 0; c < CONFIG.gridCols; c++)
          if (b.rng.next() > 0.3) b.setTerrain(r, c, 'river');
      const pos = b.getStartPositions();
      regulars(b).forEach((f, i) => {
        const isAttacker = i === 1;
        const yBase = isAttacker ? b.WORLD_H * 0.2 : b.WORLD_H * 0.7;
        const xBase = pos[b.factionIndex(f.id) % pos.length].x;
        for (let k = 0; k < 26; k++)
          b.spawnUnit(
            f.id,
            isAttacker ? ['knight', 'swordsman', 'dragonKnight'][k % 3] : ['swordsman', 'archer', 'priest'][k % 3],
            xBase + b.rng.float(-40, 40), yBase + b.rng.float(-30, 30),
          );
      });
    },
  },
  canyon: {
    name: '峡谷争夺',
    setup(b) {
      b.clearTerrain();
      const midC = Math.floor(CONFIG.gridCols / 2);
      for (let r = 0; r < CONFIG.gridRows; r++) {
        b.setTerrain(r, midC, 'river');
        if (r % 2 === 0) b.setTerrain(r, midC - 1, 'hill');
        else b.setTerrain(r, midC + 1, 'hill');
      }
      const pos = b.getStartPositions();
      regulars(b).forEach((f) => {
        const base = pos[b.factionIndex(f.id) % pos.length];
        for (let k = 0; k < 26; k++)
          b.spawnUnit(f.id, ['swordsman', 'archer', 'knight', 'mage', 'beastmaster'][k % 5], base.x + b.rng.float(-50, 50), base.y + b.rng.float(-40, 40));
      });
    },
  },
  urban: {
    name: '城市巷战',
    setup(b) {
      b.clearTerrain();
      for (let i = 0; i < 18; i++) {
        const r = b.rng.int(0, CONFIG.gridRows - 1), c = b.rng.int(0, CONFIG.gridCols - 1);
        b.setTerrain(r, c, 'building');
      }
      const pos = b.getStartPositions();
      regulars(b).forEach((f) => {
        const base = pos[b.factionIndex(f.id) % pos.length];
        for (let k = 0; k < 28; k++)
          b.spawnUnit(f.id, ['assassin', 'engineer', 'swordsman', 'crossbow', 'priest'][k % 5], base.x + b.rng.float(-55, 55), base.y + b.rng.float(-55, 55));
      });
    },
  },
  crossroad: {
    name: '十字路口',
    setup(b) {
      b.clearTerrain();
      const midC = Math.floor(CONFIG.gridCols / 2), midR = Math.floor(CONFIG.gridRows / 2);
      for (let r = 0; r < CONFIG.gridRows; r++) b.setTerrain(r, midC, 'river');
      for (let c = 0; c < CONFIG.gridCols; c++) b.setTerrain(midR, c, 'river');
      const pos = b.getStartPositions();
      regulars(b).forEach((f) => {
        const base = pos[b.factionIndex(f.id) % pos.length];
        for (let k = 0; k < 24; k++)
          b.spawnUnit(f.id, ['swordsman', 'archer', 'knight', 'colossus'][k % 4], base.x + b.rng.float(-50, 50), base.y + b.rng.float(-50, 50));
      });
    },
  },
  islands: {
    name: '群岛混战',
    setup(b) {
      b.clearTerrain();
      for (let r = 0; r < CONFIG.gridRows; r++)
        for (let c = 0; c < CONFIG.gridCols; c++)
          if ((r + c) % 3 !== 0) b.setTerrain(r, c, 'river');
      const pos = b.getStartPositions();
      regulars(b).forEach((f) => {
        const base = pos[b.factionIndex(f.id) % pos.length];
        for (let k = 0; k < 22; k++)
          b.spawnUnit(f.id, ['dragonKnight', 'archer', 'mage', 'specter'][k % 4], base.x + b.rng.float(-35, 35), base.y + b.rng.float(-35, 35));
      });
    },
  },
  maze: {
    name: '迷宫突围',
    setup(b) {
      b.clearTerrain();
      for (let r = 1; r < CONFIG.gridRows - 1; r += 2)
        for (let c = 1; c < CONFIG.gridCols - 1; c += 2) b.setTerrain(r, c, 'building');
      const pos = b.getStartPositions();
      regulars(b).forEach((f) => {
        const base = pos[b.factionIndex(f.id) % pos.length];
        for (let k = 0; k < 26; k++)
          b.spawnUnit(f.id, ['assassin', 'swordsman', 'priest', 'beastmaster'][k % 4], base.x + b.rng.float(-45, 45), base.y + b.rng.float(-45, 45));
      });
    },
  },
  fortress: {
    name: '要塞攻防',
    setup(b) {
      b.clearTerrain();
      const cx = Math.floor(CONFIG.gridCols / 2), cy = Math.floor(CONFIG.gridRows / 2);
      for (let r = cy - 2; r <= cy + 2; r++)
        for (let c = cx - 2; c <= cx + 2; c++)
          if (r === cy - 2 || r === cy + 2 || c === cx - 2 || c === cx + 2) b.setTerrain(r, c, 'building');
      b.setTerrain(cy, cx, 'hill');
      const reg = regulars(b);
      if (!reg.length) return;
      const defender = reg[0], attackers = reg.slice(1);
      for (let i = 0; i < 18; i++)
        b.spawnUnit(defender.id, ['swordsman', 'archer', 'priest', 'colossus'][i % 4], b.WORLD_W / 2 + b.rng.float(-35, 35), b.WORLD_H / 2 + b.rng.float(-35, 35));
      attackers.forEach((f, idx) => {
        for (let i = 0; i < 26; i++) {
          const angle = (idx * Math.PI * 2) / attackers.length + (i / 26) * Math.PI * 2;
          const r = Math.min(b.WORLD_W, b.WORLD_H) * 0.42;
          b.spawnUnit(f.id, ['knight', 'dragonKnight', 'mage', 'engineer'][i % 4], b.WORLD_W / 2 + Math.cos(angle) * r, b.WORLD_H / 2 + Math.sin(angle) * r);
        }
      });
    },
  },
};

export const MAP_IDS = Object.keys(MAPS);
