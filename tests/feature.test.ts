import { describe, it, expect } from 'vitest';
import { Battle } from '@/sim/battle';
import { EventSink } from '@/sim/events';
import { BriefingTracker } from '@/sim/briefing';
import { CamState } from '@/game/camstate';
import { UNIT_TYPES, UNIT_GLYPHS } from '@/data/units';
import { BUILDING_GLYPHS, BUILDING_IDS } from '@/data/buildings';
import { INITIAL_FACTIONS } from '@/data/factions';

describe('战争简报 BriefingTracker', () => {
  function makeBattle(): Battle {
    return new Battle({
      seed: 20261216,
      mapId: 'random',
      factionSeeds: INITIAL_FACTIONS,
      events: new EventSink(),
    });
  }

  it('采样间隔前不产出，到点产出结构完整的简报', () => {
    const b = makeBattle();
    const tr = new BriefingTracker(1800);
    expect(tr.sample(b)).toBeNull();
    for (let i = 0; i < 1801; i++) b.step();
    const br = tr.sample(b);
    expect(br).not.toBeNull();
    expect(br!.factions.length).toBeGreaterThan(0);
    expect(br!.headline.length).toBeGreaterThan(0);
    expect(br!.factions[0]!.power).toBeGreaterThanOrEqual(br!.factions[br!.factions.length - 1]!.power);
    expect(br!.balance).toHaveProperty('gapPct');
    expect(typeof br!.factions[0]!.territory).toBe('number');
    expect(br!.factions[0]!.kills + br!.factions[0]!.losses).toBeGreaterThanOrEqual(0);
    // 力量历史已开始记录
    const fid = br!.factions[0]!.fid;
    expect((br!.powerHistory[fid] ?? []).length).toBeGreaterThan(0);
  });

  it('第二刊含趋势差分与标题', () => {
    const b = makeBattle();
    const tr = new BriefingTracker(600);
    for (let i = 0; i < 601; i++) b.step();
    expect(tr.sample(b)).not.toBeNull();
    for (let i = 0; i < 600; i++) b.step();
    const br2 = tr.sample(b);
    expect(br2).not.toBeNull();
    expect(br2!.id).toBe(2);
    // 趋势字段合法
    for (const f of br2!.factions) {
      expect(['up', 'down', 'flat']).toContain(f.trend);
    }
  });

  it('kill 事件累计（要闻采集不崩溃）', () => {
    const b = makeBattle();
    const tr = new BriefingTracker(300);
    b.step();
    // 人为注入若干 kill 事件（含精锐阵亡）
    tr.note(b, { t: 'kill', x: 0, y: 0, factionId: 'red', killerType: 'archer', victimType: 'archon' });
    tr.note(b, { t: 'order', factionId: 'red', order: 'totalwar' });
    for (let i = 0; i < 300; i++) b.step();
    const br = tr.sample(b);
    expect(br).not.toBeNull();
    expect(br!.events.length).toBeGreaterThan(0);
  });
});

describe('触控相机数学 CamState', () => {
  const mk = () => {
    const c = new CamState();
    c.setBounds(-140, -140, 2680, 1880);
    c.viewW = 1280;
    c.viewH = 720;
    return c;
  };

  it('拖拽平移 1:1（除以 zoom），方向正确', () => {
    const c = mk();
    c.cx = 1200; c.cy = 800; c.z = 2;
    c.panBy(100, 50); // 屏幕向右拖 100px → 世界向左
    expect(c.cx).toBeCloseTo(1200 - 50, 5);
    expect(c.cy).toBeCloseTo(800 - 25, 5);
  });

  it('变焦插值收敛到目标并保持锚点', () => {
    const c = mk();
    c.cx = 1200; c.cy = 800; c.z = 1;
    c.zoomAt(640, 360, 2); // 屏幕中心放大到 2x
    for (let i = 0; i < 240; i++) c.step(1 / 60);
    expect(c.z).toBeCloseTo(2, 2);
    // 中心点（即锚点）世界坐标在缩放前后不变
    expect(c.cx).toBeCloseTo(1200, 0);
    expect(c.cy).toBeCloseTo(800, 0);
  });

  it('惯性衰减并最终停止，且被边界拦住', () => {
    const c = mk();
    c.cx = 1200; c.cy = 800; c.z = 1;
    c.vcx = 3000; c.vcy = 0;
    for (let i = 0; i < 600; i++) c.step(1 / 60);
    expect(Math.abs(c.vcx) + Math.abs(c.vcy)).toBeLessThan(4);
    const r = c.centerRange();
    expect(c.cx).toBeLessThanOrEqual(r.maxX + 1e-6);
    expect(c.cx).toBeGreaterThanOrEqual(r.minX - 1e-6);
  });

  it('越界中心被橡皮筋拉回边界内', () => {
    const c = mk();
    c.cx = -5000; c.cy = -5000; c.z = 1;
    for (let i = 0; i < 300; i++) c.step(1 / 60);
    const r = c.centerRange();
    expect(c.cx).toBeGreaterThan(r.minX - 2);
    expect(c.cy).toBeGreaterThan(r.minY - 2);
  });

  it('screenToWorld 与锚定公式互逆', () => {
    const c = mk();
    c.cx = 1000; c.cy = 700; c.z = 1.7;
    const w = c.screenToWorld(300, 200);
    expect(w.x).toBeCloseTo(1000 + (300 - 640) / 1.7, 5);
    expect(w.y).toBeCloseTo(700 + (200 - 360) / 1.7, 5);
  });
});

describe('水墨令牌·汉字兵符覆盖', () => {
  it('全部兵种有唯一单字兵符，建筑兵符齐全', () => {
    const seen = new Map<string, string>();
    for (const [type, def] of Object.entries(UNIT_TYPES)) {
      const g = UNIT_GLYPHS[type];
      expect(g, `兵种 ${type}（${def.name}）缺汉字兵符`).toBeDefined();
      expect([...g!].length, `${type} 兵符须为单字`).toBe(1);
      const prev = seen.get(g!);
      expect(prev, `兵符「${g}」重复：${prev} 与 ${type}`).toBeUndefined();
      seen.set(g!, type);
    }
    for (const bt of BUILDING_IDS) {
      expect(BUILDING_GLYPHS[bt], `建筑 ${bt} 缺兵符`).toBeDefined();
    }
  });
});
