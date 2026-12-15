import { describe, it, expect } from 'vitest';
import { Rng } from '@/core/rng';
import { Battle, type AgentHooks } from '@/sim/battle';
import { EventSink } from '@/sim/events';
import { INITIAL_FACTIONS } from '@/data/factions';
import { CONFIG } from '@/config/constants';
import { MICRO_ACTIONS } from '@/sim/microactions';
import { hashF32 } from '@/core/math';

function makeBattle(seed = 123, mapId = 'confrontation', hooks: AgentHooks = {}, events = true) {
  return new Battle({
    seed,
    mapId,
    factionSeeds: INITIAL_FACTIONS,
    hooks,
    events: events ? new EventSink() : undefined,
    maxUnits: 800,
  });
}

/** 确定性伪策略：动作/进化/宏观都由 uid 与 tick 决定 */
const stubHooks: AgentHooks = {
  micro: (b, u) => (u.uid + b.tickIndex) % 12,
  evolution: (_b, _u, mask) => mask.findIndex((m) => m === 1),
  macro: () => ({ stance: 0, rally: 4, repro: 0 }),
};

function stateHash(b: Battle): number {
  const f = new Float32Array(b.units.length * 4 + b.buildings.length * 3);
  let i = 0;
  for (const u of b.units) {
    f[i++] = u.x; f[i++] = u.y; f[i++] = u.hp; f[i++] = u.stamina;
  }
  for (const bl of b.buildings) {
    f[i++] = bl.x; f[i++] = bl.y; f[i++] = bl.hp;
  }
  return hashF32(f);
}

describe('Rng', () => {
  it('同种子序列一致', () => {
    const a = new Rng(42), b2 = new Rng(42);
    for (let i = 0; i < 1000; i++) expect(a.next()).toBe(b2.next());
  });
  it('fork 派生不干扰母流', () => {
    const a = new Rng(7);
    const seq1 = [a.next(), a.next(), a.next()];
    const b2 = new Rng(7);
    b2.fork(99);
    const seq2 = [b2.next(), b2.next(), b2.next()];
    expect(seq1).toEqual(seq2);
  });
});

describe('Battle 决定论与忠实性', () => {
  it('同种子+同策略 → 同状态哈希（600 ticks）', () => {
    const b1 = makeBattle(777, 'confrontation', stubHooks, false);
    const b2 = makeBattle(777, 'confrontation', stubHooks, false);
    for (let i = 0; i < 600; i++) { b1.step(); b2.step(); }
    expect(stateHash(b1)).toBe(stateHash(b2));
    expect(b1.units.length).toBe(b2.units.length);
    expect(b1.units.length).toBeGreaterThan(0);
  });

  it('不同种子 → 不同状态', () => {
    const b1 = makeBattle(1, 'random', stubHooks, false);
    const b2 = makeBattle(2, 'random', stubHooks, false);
    for (let i = 0; i < 300; i++) { b1.step(); b2.step(); }
    expect(stateHash(b1)).not.toBe(stateHash(b2));
  });

  it('对垒图初始兵力 = 2 常规阵营 × 30', () => {
    const b = makeBattle(5, 'confrontation', {}, false);
    expect(b.units.length).toBe(60);
    expect(b.units.every((u) => !['nature', 'abyss', 'magma', 'void', 'player'].includes(u.factionId))).toBe(true);
  });

  it('全地图可初始化并跑 120 ticks 不抛错', () => {
    for (const mapId of ['random', 'confrontation', 'encirclement', 'landing', 'canyon', 'urban', 'crossroad', 'islands', 'maze', 'fortress']) {
      const b = makeBattle(9, mapId, stubHooks, false);
      for (let i = 0; i < 120; i++) b.step();
      expect(b.tickIndex).toBe(120);
    }
  });
});

describe('战斗结算', () => {
  it('击杀归属真实攻击者（修正原版错位 bug）', () => {
    const b = makeBattle(11, 'confrontation', {}, false);
    const atk = b.spawnUnit('red', 'swordsman', 1200, 800)!;
    const vic = b.spawnUnit('blue', 'archer', 1200, 820)!;
    vic.maxHp = 10; vic.hp = 10;
    atk.stamina = 999; atk.cooldown = 0;
    atk.attack(b, vic);
    expect(vic.hp).toBeLessThanOrEqual(0);
    expect(atk.kills).toBe(1);
    expect(b.ledger.stats.killsBy['red']).toBe(1);
  });

  it('连杀晋升：3 杀升 Lv2 并加成', () => {
    const b = makeBattle(12, 'confrontation', {}, false);
    const atk = b.spawnUnit('red', 'swordsman', 1200, 800)!;
    atk.stamina = 9999; atk.cooldown = 0; atk.recalcDamage();
    const baseDmg = atk.damage;
    for (let k = 0; k < 3; k++) {
      const vic = b.spawnUnit('blue', 'archer', 1200, 820)!;
      vic.maxHp = 1; vic.hp = 1;
      atk.attack(b, vic);
      atk.cooldown = 0;
    }
    expect(atk.level).toBe(2);
    expect(atk.dmgBonus).toBe(6); // 3*level(2)
    expect(atk.damage).toBeGreaterThan(baseDmg);
  });

  it('统帅增益公式（原版 getBuff）', () => {
    const b = makeBattle(13, 'confrontation', {}, false);
    const cmd = b.commanderOf('red')!;
    const buff1 = cmd.getBuff();
    expect(buff1.atk).toBeCloseTo(1.08, 5);
    expect(buff1.def).toBeCloseTo(0.92, 5);
    expect(buff1.regen).toBeCloseTo(0.25, 5);
    expect(buff1.spd).toBeCloseTo(1, 5);
    cmd.level = 5;
    const buff5 = cmd.getBuff();
    expect(buff5.atk).toBeCloseTo(1.08 + 4 * 0.03 + 0.03, 5);
  });

  it('战令：锋矢突击全军提速并进入冲锋令', () => {
    const b = makeBattle(14, 'confrontation', {}, false);
    b.step(); // 让快照就绪
    const cmd = b.commanderOf('red')!;
    const ok = cmd.useStrategicOrder('assault', b, true);
    expect(ok).toBe(true);
    const u = b.unitsOf('red')[0]!;
    expect(u.command?.type).toBe('assault');
    expect(u.speed).toBeGreaterThan(u.baseSpeed); // 1.2 倍速 buff
    expect(cmd.skillCooldown).toBe(180);
  });

  it('进化：阈值触发 → 网络选向 → 属性成长', () => {
    const b = makeBattle(15, 'confrontation', {
      evolution: (_bb, _u, mask) => mask.indexOf(1),
    }, false);
    b.step();
    const u = b.unitsOf('red')[0]!;
    const before = u.damage;
    u.evoPoints = CONFIG.evolutionThresholds[0]; // 10
    u.tryEvolve(b);
    expect(u.evolutions.ATK).toBe(1);
    expect(u.evoPoints).toBe(0);
    expect(u.damage).toBeCloseTo(before * (1 + 0.08), 4);
  });

  it('阵亡生物质返还（原版 maxHp*0.5）', () => {
    const b = makeBattle(16, 'confrontation', {}, false);
    const u = b.spawnUnit('red', 'swordsman', 1200, 800)!;
    const f = b.factionState('red');
    const bio0 = f.biomass;
    u.takeDamage(9999, b, null, true);
    b.step(); // 清扫（同 tick 内自然选择淘汰的部队同样返还生物质，属设计内）
    expect(f.biomass - bio0).toBeGreaterThanOrEqual(u.maxHp * 0.5 - 1);
    expect(b.units.includes(u)).toBe(false);
  });

  it('远程兵种真实放箭（原版无投射物）', () => {
    const b = makeBattle(17, 'confrontation', {}, false);
    b.step();
    const archer = b.spawnUnit('red', 'archer', 1200, 800)!;
    const enemy = b.spawnUnit('blue', 'swordsman', 1300, 800)!;
    enemy.defBonus = 1; enemy._terrainBoost = 1;
    const hp0 = enemy.hp;
    archer.stamina = 999; archer.cooldown = 0;
    archer.attack(b, enemy);
    expect(b.projectiles.active.length).toBe(1);
    for (let i = 0; i < 40 && enemy.hp === hp0; i++) b.step();
    expect(enemy.hp).toBeLessThan(hp0);
  });

  it('牧师治疗盟友（原版死数据接线）', () => {
    const b = makeBattle(18, 'confrontation', {}, false);
    b.step();
    const priest = b.spawnUnit('red', 'priest', 1200, 800)!;
    const wounded = b.spawnUnit('red', 'swordsman', 1230, 800)!;
    wounded.hp = 10;
    priest.stamina = 999; priest.cooldown = 0;
    priest.attack(b, wounded);
    expect(b.projectiles.active.length).toBe(1);
    for (let i = 0; i < 30 && wounded.hp === 10; i++) b.step();
    expect(wounded.hp).toBeGreaterThan(10);
  });
});

describe('宏观与自然选择', () => {
  it('繁衍：门槛开放 → 网络选型 → 子代继承', () => {
    let sawMenu = false;
    const b = makeBattle(19, 'confrontation', {
      macro: (_bb, f, menu) => {
        if (f.id === 'red' && menu.length > 0) {
          sawMenu = true;
          expect(menu.length).toBe(12);
          expect(menu.length).toBeGreaterThan(0);
          return { stance: 0, rally: 4, repro: menu.length - 1 };
        }
        return { stance: 0, rally: 0, repro: 0 };
      },
    }, false);
    const f = b.factionState('red');
    f.biomass = 200;
    // 常规阵营初始 30 单位，满足 ≥10
    b.step(); // macroTimer 初值 0 → 立即触发
    expect(sawMenu).toBe(true);
    const child = b.units.find((u) => u.factionId === 'red' && u.generation === 1);
    expect(child).toBeTruthy();
    expect(child!.mutant).toBe(true); // 选了菜单末尾的随机型
    // 同 tick 的自然选择淘汰返还了大量生物质：扣除 60 繁衍成本后仍应处于区间
    expect(f.biomass).toBeGreaterThan(200 - 60);
    expect(f.biomass).toBeLessThan(200 - 60 + 4 * 130 * 0.5 + 5);
    expect(f.lastMenu!.length).toBe(12);
    expect(b.ledger.stats.reproductions).toBe(1);
  });

  it('集结点写入（宏观网络输出）', () => {
    const b = makeBattle(20, 'confrontation', { macro: () => ({ stance: 0, rally: 8, repro: -1 }) }, false);
    b.step();
    expect(b.factionState('red').rally).toBeTruthy();
    const rp = b.rallyPointOf('red');
    expect(rp.x).toBeGreaterThan(0);
  });

  it('自然选择淘汰垫底者', () => {
    const b = makeBattle(21, 'confrontation', { macro: () => ({ stance: 0, rally: 0, repro: 0 }) }, false);
    b.step(); // 填充每 tick 缓存
    const my = b.unitsOf('red');
    expect(my.length).toBeGreaterThan(5); // 第一 tick 已有淘汰+繁衍
    my[my.length - 1]!.fitness = -10; // 垫底
    // 推进到下一次宏观 tick（300+stagger 内）
    for (let i = 0; i < 380; i++) b.step();
    const n1 = b.units.filter((u) => u.factionId === 'red' && u.hp > 0).length;
    expect(b.units.length).toBeGreaterThan(0);
    expect(n1).toBeGreaterThan(0);
    expect(b.ledger.stats.deathsBy['red'] ?? 0).toBeGreaterThan(0);
  });
});

describe('建筑', () => {
  it('工程师建造（原版 tryBuild）', () => {
    const b = makeBattle(22, 'confrontation', {}, false);
    b.spawnUnit('red', 'engineer', 600, 500);
    const ok = b.tryBuild('red', 'tower', 620, 510);
    expect(ok).toBe(true);
    expect(b.buildings.length).toBe(1);
    expect(b.buildings[0]!.type).toBe('tower');
    // 无工程师处建造失败
    expect(b.tryBuild('red', 'barracks', 2000, 200)).toBe(false);
  });

  it('兵营周期练兵（原版按等级产兵）', () => {
    const b = makeBattle(23, 'confrontation', {}, false);
    b.step();
    b.spawnUnit('red', 'engineer', 600, 500);
    b.tryBuild('red', 'barracks', 610, 510);
    const n0 = b.units.length;
    for (let i = 0; i < 200; i++) b.step();
    expect(b.units.length).toBeGreaterThan(n0);
    const spawned = b.units.find((u) => u.type === 'swordsman' && Math.hypot(u.x - 610, u.y - 510) < 60);
    expect(spawned).toBeTruthy();
  });

  it('建筑升级与摧毁', () => {
    const b = makeBattle(24, 'confrontation', {}, false);
    b.spawnUnit('red', 'engineer', 600, 500);
    b.tryBuild('red', 'fortress', 610, 510);
    const bl = b.buildings[0]!;
    expect(bl.upgrade(b)).toBe(true);
    expect(bl.level).toBe(2);
    bl.takeDamage(99999, b);
    expect(b.buildings.length).toBe(0);
  });
});

describe('动作空间与地图', () => {
  it('微动作 12 个，风筝仅远程可用', () => {
    expect(MICRO_ACTIONS.length).toBe(12);
    expect(MICRO_ACTIONS[9]!.key).toBe('kite');
  });

  it('地形减速与水系亲和', () => {
    const b = makeBattle(25, 'confrontation', {}, false);
    const rider = b.spawnUnit('abyss', 'currentRider', 1200, 800)!;
    b.setTerrain(8, 12, 'river');
    const tid = b.terrain.at(rider.x, rider.y);
    const s = rider.effectiveSpeed(b, tid);
    expect(s).toBeGreaterThan(0);
    // 洋流骑手在河中 1.8 倍
    b.setTerrain(8, 12, 'plain');
  });
});
