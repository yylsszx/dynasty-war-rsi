import { describe, expect, it } from 'vitest';
import { PROVINCES, PROVINCE_MAP } from '@/data/campaign';
import {
  buildTerritoryGrid, provinceIndexAt, provinceCenter,
  marchOriginOf, marchPathOf, marchPointAt,
  burstRadius, blendAlpha, chainSegments, chaikin,
} from '@/ui/campaignMap';
import type { ProvinceState } from '@/sim/campaign';

/**
 * 山河舆图引擎 · 纯几何/推导函数测试。
 * 呈现层不反馈模拟：形状仅由静态州郡数据推导，此处保证
 * 确定性（同尺寸两次构建逐格一致）、全覆盖（每格皆有属州）、
 * 命中正确性、行军路径端点与单调性。
 */

const W = 760, H = 560;

describe('山河舆图 · 疆域栅格', () => {
  it('全覆盖：每格归属一个州（无空档），十三州各至少一格', () => {
    const g = buildTerritoryGrid(W, H, 4);
    expect(g.owner.length).toBe(g.cols * g.rows);
    const counts = new Uint32Array(PROVINCES.length);
    for (const o of g.owner) {
      expect(o).toBeLessThan(PROVINCES.length);
      counts[o]! += 1;
    }
    for (const n of counts) expect(n).toBeGreaterThan(0);
  });

  it('确定性：同尺寸两次构建逐格一致', () => {
    const a = buildTerritoryGrid(W, H, 4);
    const b = buildTerritoryGrid(W, H, 4);
    expect([...a.owner]).toEqual([...b.owner]);
    expect(a.seeds).toEqual(b.seeds);
  });

  it('栅格尺寸：cols*cell 覆盖画布宽（余量小于一格）', () => {
    const g = buildTerritoryGrid(W, H, 4);
    expect(g.cols).toBe(Math.floor(W / 4));
    expect(g.rows).toBe(Math.floor(H / 4));
    expect(W - g.cols * 4).toBeLessThan(4);
  });

  it('命中：各州站点处命中本州；画布外为 null', () => {
    const g = buildTerritoryGrid(W, H, 4);
    PROVINCES.forEach((p, i) => {
      const c = provinceCenter(p, W, H);
      expect(provinceIndexAt(g, c.x, c.y)).toBe(i);
      // 站点周边 2px 仍在本州（中心区域稳定）
      expect(provinceIndexAt(g, c.x + 2, c.y + 2)).toBe(i);
    });
    expect(provinceIndexAt(g, -5, 10)).toBeNull();
    expect(provinceIndexAt(g, 10, -5)).toBeNull();
    expect(provinceIndexAt(g, W + 5, 10)).toBeNull();
    expect(provinceIndexAt(g, 10, H + 5)).toBeNull();
  });
});

describe('山河舆图 · 行军推导', () => {
  const mk = (id: string, owner: string, garrison: number): ProvinceState => ({ id, owner, prosperity: 50, garrison });

  it('出发州 = 与目标邻接的己方州中驻军最深者', () => {
    const provs = [
      mk('guanzhong', 'chi', 60), mk('jiannan', 'chi', 40), mk('jingxiang', 'chi', 90),
      mk('huainan', 'cang', 30),
    ];
    // 目标岭南（adj: 剑南/荆襄/交趾）；chi 的己方邻接州 = 剑南(40) 与 荆襄(90) → 取最深者荆襄
    expect(marchOriginOf(provs, 'chi', 'lingnan')).toBe('jingxiang');
    // 敌方州（淮南属 cang）不参与
    expect(marchOriginOf(provs, 'cang', 'lingnan')).toBe('huainan');
    // 无己方州 → 空串
    expect(marchOriginOf([], 'chi', 'lingnan')).toBe('');
    // 无邻接己方州：退化为首个己方州（都城）
    expect(marchOriginOf([mk('guanzhong', 'chi', 60)], 'chi', 'lingnan')).toBe('guanzhong');
  });

  it('行军路径：t=0 在起点、t=1 在终点、中途单调逼近', () => {
    const from = PROVINCE_MAP['guanzhong']!;
    const to = PROVINCE_MAP['jingxiang']!;
    const p = marchPathOf(from, to, W, H);
    expect(marchPointAt(p, 0)).toEqual({ x: p.x0, y: p.y0 });
    expect(marchPointAt(p, 1)).toEqual({ x: p.x1, y: p.y1 });
    // 超界夹紧
    expect(marchPointAt(p, -1)).toEqual({ x: p.x0, y: p.y0 });
    expect(marchPointAt(p, 2)).toEqual({ x: p.x1, y: p.y1 });
    // 单调：到终点距离递减
    let prev = Infinity;
    for (let i = 0; i <= 10; i++) {
      const pt = marchPointAt(p, i / 10);
      const d = Math.hypot(p.x1 - pt.x, p.y1 - pt.y);
      expect(d).toBeLessThanOrEqual(prev + 1e-9);
      prev = d;
    }
    // 路径不出画布
    for (let i = 0; i <= 10; i++) {
      const pt = marchPointAt(p, i / 10);
      expect(pt.x).toBeGreaterThan(0);
      expect(pt.x).toBeLessThan(W);
      expect(pt.y).toBeGreaterThan(0);
      expect(pt.y).toBeLessThan(H);
    }
  });
});

describe('山河舆图 · 动效曲线', () => {
  it('burstRadius：边界 6/30，单调递增', () => {
    expect(burstRadius(0)).toBe(6);
    expect(burstRadius(1)).toBeCloseTo(30, 5);
    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const v = burstRadius(i / 20);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    // 超界夹紧
    expect(burstRadius(-3)).toBe(6);
    expect(burstRadius(3)).toBeCloseTo(30, 5);
  });

  it('blendAlpha：smoothstep 边界与中点', () => {
    expect(blendAlpha(0)).toBe(0);
    expect(blendAlpha(1)).toBe(1);
    expect(blendAlpha(0.5)).toBeCloseTo(0.5, 9);
    expect(blendAlpha(0.25)).toBeGreaterThan(0);
    expect(blendAlpha(0.75)).toBeLessThan(1);
    // 超界夹紧
    expect(blendAlpha(-1)).toBe(0);
    expect(blendAlpha(2)).toBe(1);
  });
});

describe('山河舆图 · 国界平滑', () => {
  it('chainSegments：正方形四段乱序 → 单条闭合折线（首尾重合）', () => {
    const sq = 10;
    // 逆序 + 乱起点，验证链接不依赖输入顺序
    const segs: [number, number, number, number][] = [
      [sq, sq, 0, sq],       // 上边 →左
      [0, 0, sq, 0],         // 下边 →右
      [sq, 0, sq, sq],       // 右边 →下
      [0, sq, 0, 0],         // 左边 →上
    ];
    const lines = chainSegments(segs);
    expect(lines.length).toBe(1);
    const ln = lines[0]!;
    expect(ln.length).toBe(10); // 5 顶点（首尾重复）
    expect(ln[0]).toBe(sq); expect(ln[1]).toBe(sq);
    expect(ln[ln.length - 2]).toBe(sq); expect(ln[ln.length - 1]).toBe(sq);
    // 所有顶点都在正方形边上
    for (let i = 0; i < ln.length / 2; i++) {
      const x = ln[i * 2]!, y = ln[i * 2 + 1]!;
      expect(x === 0 || x === sq || y === 0 || y === sq).toBe(true);
    }
  });

  it('chainSegments：两段不相连 → 两条开放链', () => {
    const lines = chainSegments([[0, 0, 4, 0], [10, 10, 14, 10]]);
    expect(lines.length).toBe(2);
    expect(lines[0]).toEqual([0, 0, 4, 0]);
    expect(lines[1]).toEqual([10, 10, 14, 10]);
  });

  it('chaikin：闭合环平滑后仍闭合，顶点数翻倍', () => {
    const sq = 10;
    const closed = [sq, sq, sq, 0, 0, 0, 0, sq, sq, sq]; // 5 点闭合（尾重复首）
    const out = chaikin(closed, 2);
    // 仍闭合：末点 == 首点
    expect(out[out.length - 2]).toBeCloseTo(out[0]!, 6);
    expect(out[out.length - 1]).toBeCloseTo(out[1]!, 6);
    // 顶点数：4 段 → 一轮 8 点 → 两轮 16 点（+闭合重复 1 点 = 17*2）
    expect(out.length / 2).toBe(17);
    // 点全部落在原正方形内部或边上（凸形状 Chaikin 不外扩）
    for (let i = 0; i < out.length / 2; i++) {
      const x = out[i * 2]!, y = out[i * 2 + 1]!;
      expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(sq);
      expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(sq);
    }
  });

  it('chaikin：开放链保首尾顶点', () => {
    const open = [0, 0, 5, 3, 10, 0];
    const out = chaikin(open, 2);
    expect(out[0]).toBe(0); expect(out[1]).toBe(0);
    expect(out[out.length - 2]).toBe(10); expect(out[out.length - 1]).toBe(0);
    // 内部点严格在原链的凸包内（y 不超过 3）
    for (let i = 0; i < out.length / 2; i++) {
      expect(out[i * 2 + 1]!).toBeLessThanOrEqual(3);
    }
  });

  it('chaikin：少于 3 顶点原样返回', () => {
    expect(chaikin([0, 0, 4, 4], 2)).toEqual([0, 0, 4, 4]);
  });
});
