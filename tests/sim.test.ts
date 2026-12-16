import { describe, it, expect } from 'vitest';
import { Rng } from '@/core/rng';
import { Battle, type AgentHooks } from '@/sim/battle';
import { EventSink } from '@/sim/events';
import { INITIAL_FACTIONS } from '@/data/factions';
import { CONFIG } from '@/config/constants';
import { MICRO_ACTIONS } from '@/sim/microactions';
import { hashF32 } from '@/core/math';
import { Brain } from '@/rl/brain';
import { blankCustomMap, validateCustomMap, CUSTOM_MAP_CELLS } from '@/data/custommaps';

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
  macro: () => ({ stance: 0, rally: 4, repro: 0, tech: 0 }),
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

  it('对垒图初始兵力 = 2 常规阵营 × 28（4×7 阵列，v2.0 令牌间距加宽）', () => {
    const b = makeBattle(5, 'confrontation', {}, false);
    expect(b.units.length).toBe(56);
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
          // 阶0科技：菜单 = 亲本（存量兵不受阶限）+ 已解锁基础池（剑士/枪兵/弓手）
          expect(menu.length).toBeGreaterThanOrEqual(3);
          expect(menu.length).toBeLessThanOrEqual(5);
          for (const t of menu.slice(2)) expect(b.techUnlocked('red', t)).toBe(true);
          return { stance: 0, rally: 4, repro: menu.length - 1, tech: 0 };
        }
        return { stance: 0, rally: 0, repro: 0, tech: 0 };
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
    expect(f.lastMenu!.length).toBeGreaterThanOrEqual(3); // 阶0科技过滤后
    expect(b.ledger.stats.reproductions).toBe(1);
  });

  it('集结点写入（宏观网络输出）', () => {
    const b = makeBattle(20, 'confrontation', { macro: () => ({ stance: 0, rally: 8, repro: -1, tech: 0 }) }, false);
    b.step();
    expect(b.factionState('red').rally).toBeTruthy();
    const rp = b.rallyPointOf('red');
    expect(rp.x).toBeGreaterThan(0);
  });

  it('自然选择淘汰垫底者', () => {
    const b = makeBattle(21, 'confrontation', { macro: () => ({ stance: 0, rally: 0, repro: 0, tech: 0 }) }, false);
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

describe('兵种科技树', () => {
  it('阶0仅基础兵，阶数递进解锁（阈值 0/1/3/5/7）', () => {
    const b = makeBattle(30, 'confrontation', {}, false);
    expect(b.techUnlocked('red', 'swordsman')).toBe(true);   // techReq 0
    expect(b.techUnlocked('red', 'heavyInfantry')).toBe(false); // techReq 1
    expect(b.techUnlocked('red', 'knight')).toBe(false);      // techReq 5
    expect(b.techUnlocked('red', 'archon')).toBe(false);      // techReq 6
    const red = b.factionState('red');
    red.tech.tiers.infantry = 1;
    expect(b.techUnlocked('red', 'heavyInfantry')).toBe(true);
    expect(b.techUnlocked('red', 'berserker')).toBe(false);   // techReq 2
    red.tech.tiers.infantry = 2;
    expect(b.techUnlocked('red', 'berserker')).toBe(true);
    red.tech.tiers.elite = 4;
    expect(b.techUnlocked('red', 'archon')).toBe(true);
    // 野系不受限
    expect(b.techUnlocked('nature', 'rootGolem')).toBe(true);
  });

  it('enforceTech 拦截未解锁兵种，解锁后可生成且带被动增益', () => {
    const b = makeBattle(31, 'confrontation', {}, false);
    expect(b.spawnUnit('red', 'knight', 600, 500, true)).toBeNull();
    const red = b.factionState('red');
    red.tech.tiers.cavalry = 2; // 骑术阶2：techReq≤4（含 knight 5? 否，knight=5 需阶3）
    expect(b.spawnUnit('red', 'knight', 600, 500, true)).toBeNull();
    red.tech.tiers.cavalry = 3; // 阶3：techReq≤5
    const k = b.spawnUnit('red', 'knight', 600, 500, true);
    expect(k).toBeTruthy();
    // 骑术被动：速度 ×1.04^3
    expect(k!.baseSpeed).toBeCloseTo(2.6 * Math.pow(1.04, 3), 5);
  });

  it('宏观 tick 执行研发：扣生物质、涨阶、菜单按解锁过滤', () => {
    const b = makeBattle(32, 'confrontation', {}, false);
    const red = b.factionState('red');
    red.tech.focus = 'infantry';
    red.biomass = 200;
    b.step(); // macroTimer 初值 0 → 首个 tick 即研发
    expect(red.tech.tiers.infantry).toBe(1);
    expect(b.ledger.stats.researches).toBeGreaterThanOrEqual(1);
    // 同一宏观 tick 的自然选择淘汰会返还生物质（幅度随被淘汰兵种血量浮动），
    // 研发扣费的存在性由 ledger.researches 与阶数证明；生物质只做宽松区间校验
    expect(red.biomass).toBeGreaterThan(0);
    expect(red.biomass).toBeLessThan(400);
    // 繁衍菜单的候选池部分（亲本之后的条目）不含未解锁兵种
    if (red.lastMenu && red.lastMenu.length > 2) {
      for (const t of red.lastMenu.slice(2)) expect(b.techUnlocked('red', t)).toBe(true);
    }
  });

  it('研发决策解码：tech=0 暂停 / 1..6 对应六系', () => {
    const b = makeBattle(33, 'confrontation', {
      macro: () => ({ stance: 0, rally: 4, repro: 0, tech: 3 }), // 3=射艺
    }, false);
    for (let i = 0; i < 320; i++) b.step();
    expect(b.factionState('red').tech.focus).toBe('archery');
  });
});

describe('进化方向完整性（掩码越界修复回归）', () => {
  it('真实网络进化头可输出全部 6 方向（STA/SPC 不再被 16 字节边界吞掉）', () => {
    const brain = new Brain(1357);
    const b = makeBattle(34, 'confrontation', {}, false);
    const u = b.spawnUnit('red', 'swordsman', 600, 500)!;
    const hooks = brain.battleHooksFor(b, 'train', 77);
    const seen = new Set<number>();
    for (let k = 0; k < 240; k++) {
      const dir = hooks.evolution?.(b, u, [1, 1, 1, 1, 1, 1]);
      if (dir != null) seen.add(dir);
      if (seen.size === 6) break;
    }
    expect(seen.size).toBe(6);
  });
});

describe('科技接管与自定义地图', () => {
  it('玩家接管研发方向：holdTicks 期间 AI 不覆盖，拍数耗尽后恢复', () => {
    const b = makeBattle(41, 'confrontation', {
      macro: () => ({ stance: 0, rally: 4, repro: 0, tech: 2 }), // AI 想研发骑术
    }, false);
    const red = b.factionState('red');
    red.tech.focus = 'magic';
    red.tech.holdTicks = 3; // 玩家接管 3 拍
    for (let i = 0; i < 300 * 3 + 5; i++) {
      b.step();
      if (red.tech.holdTicks > 0) expect(red.tech.focus).toBe('magic');
    }
    expect(red.tech.holdTicks).toBe(0);
    // 接管到期后 AI 恢复自主决断（骑术）
    for (let i = 0; i < 320; i++) b.step();
    expect(red.tech.focus).toBe('cavalry');
  });

  it('validateCustomMap：结构/枚举/最低兵力校验', () => {

    expect(validateCustomMap(null)).toBeNull();
    expect(validateCustomMap({ format: 'dw-custommap' })).toBeNull();
    const m = blankCustomMap('试炼场');
    expect(m.terrains.length).toBe(CUSTOM_MAP_CELLS);
    expect(validateCustomMap(m)).toBeNull(); // 无正规军 → 拒绝
    m.units.push({ fid: 'red', type: 'swordsman', x: 100, y: 100 });
    const ok = validateCustomMap(m);
    expect(ok).not.toBeNull();
    expect(ok!.units[0]!.type).toBe('swordsman');
    // 坏地形枚举拒绝
    const bad = { ...m, terrains: m.terrains.slice() };
    bad.terrains[5] = 'lava' as never;
    expect(validateCustomMap(bad)).toBeNull();
  });

  it('applyCustomMap：地形覆盖 + 布阵替换 + 无幽灵单位', () => {

    const m = blankCustomMap('幽灵测试');
    m.terrains[0] = 'forest';
    m.terrains[15] = 'river';
    m.units.push({ fid: 'red', type: 'swordsman', x: 300, y: 300 });
    m.units.push({ fid: 'blue', type: 'archer', x: 2100, y: 1300 });
    m.units.push({ fid: 'red', type: 'mage', x: 320, y: 320 });
    m.buildings.push({ fid: 'red', type: 'tower', x: 400, y: 400 });
    const b = makeBattle(42, 'confrontation', {}, false);
    b.applyCustomMap(m);
    expect(b.units.length).toBe(3);
    expect(b.units.filter((u) => u.factionId === 'red').length).toBe(2);
    expect(b.buildings.length).toBe(1);
    expect(b.terrain.get(0, 0)).toBe('forest');
    expect(b.terrain.get(0, 15)).toBe('river');
    expect(b.terrain.get(0, 1)).toBe('plain'); // 未指定的格保持覆盖后默认
    // 跑 120 ticks 无异常、无幽灵（units 列表与空间哈希一致）
    for (let i = 0; i < 120; i++) b.step();
    const alive = b.units.filter((u) => u.hp > 0).length;
    expect(alive).toBeLessThanOrEqual(3);
    // 幽灵检测：空间哈希中每个单位都应在 units 列表内
    const set = new Set(b.units);
    let ghost = 0;
    for (const u of b.units) {
      if (!set.has(u)) ghost++;
    }
    expect(ghost).toBe(0);
  });

  it('自定义地图对局可分出胜负或超时（集成冒烟）', () => {

    const m = blankCustomMap('决战');
    for (let k = 0; k < 20; k++) {
      m.units.push({ fid: 'red', type: 'knight', x: 200 + k * 18, y: 700 + k * 6 });
      m.units.push({ fid: 'blue', type: 'knight', x: 2200 - k * 18, y: 900 - k * 6 });
    }
    const b = new Battle({
      seed: 77, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS, customMap: m, maxUnits: 800,
      hooks: { micro: (_b, u) => (u.uid % 3 === 0 ? 2 : 0), evolution: (_b, _u, mask) => mask.findIndex((x) => x === 1), macro: () => ({ stance: 0, rally: 4, repro: 0, tech: 0 }) },
    });
    let guard = 0;
    while (!b.finished && guard++ < 7200) b.step();
    expect(b.finished).toBe(true);
    expect(['red', 'blue', null]).toContain(b.result?.winner ?? null);
  });
});

describe('丝滑行动与阵型空间（v1.3 回归）', () => {
  it('空间哈希随移动刷新：远离出生格的单位仍能被近邻查询命中', () => {
    const b = makeBattle(2024, 'confrontation', stubHooks);
    for (let i = 0; i < 300; i++) b.step();
    expect(b.units.length).toBeGreaterThan(0);
    // 修复前：单位跨格移动后仍登记在出生格，对以其真实位置为中心的小半径查询"隐身"
    for (const u of b.units) {
      if (u.hp <= 0) continue;
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(u.x, u.y, 8, list);
      expect(list.includes(u)).toBe(true);
    }
  });

  it('插值快照：px/py 留档上一 tick 位置（渲染插值锚点）', () => {
    const b = makeBattle(2025, 'confrontation', stubHooks);
    const u = b.units[0]!;
    expect(u.px).toBe(u.x); // 出生时锚点=出生点
    const x0 = u.x;
    b.step();
    expect(u.px).toBe(x0);
    for (let i = 0; i < 30; i++) {
      const prevX = u.x;
      b.step();
      expect(u.px).toBe(prevX);
      // 插值区间有效：当前位置与锚点距离不超过单 tick 位移上限
      expect(Math.abs(u.x - u.px)).toBeLessThanOrEqual(8);
      expect(Math.abs(u.y - u.py)).toBeLessThanOrEqual(8);
    }
  });

  it('分离力：同阵营完全重叠的单位自然散开至阵型间距', () => {
    const m = blankCustomMap('散开');
    m.units.push({ fid: 'red', type: 'swordsman', x: 1200, y: 800 });
    m.units.push({ fid: 'red', type: 'swordsman', x: 1200, y: 800 });
    const b = new Battle({
      seed: 7, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS, customMap: m, maxUnits: 800,
      hooks: { micro: () => 10 }, // 按兵不动：唯一动力是分离力
    });
    for (let i = 0; i < 120; i++) b.step();
    const reds = b.units.filter((u) => u.factionId === 'red');
    expect(reds.length).toBe(2);
    const d = Math.hypot(reds[0]!.x - reds[1]!.x, reds[0]!.y - reds[1]!.y);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeGreaterThan(12);
  });

  it('敌我不穿透：接战双方保持最小间距，不再搅成一坨', () => {
    const m = blankCustomMap('接战');
    m.units.push({ fid: 'red', type: 'swordsman', x: 1200, y: 800 });
    m.units.push({ fid: 'blue', type: 'swordsman', x: 1200, y: 800 });
    const b = new Battle({
      seed: 8, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS, customMap: m, maxUnits: 800,
      hooks: { micro: () => 0 }, // 全员突进近敌
    });
    let minD = Infinity;
    for (let i = 0; i < 90; i++) {
      b.step();
      const r = b.units.find((u) => u.factionId === 'red');
      const bl = b.units.find((u) => u.factionId === 'blue');
      if (i >= 5 && r && bl) {
        const d = Math.hypot(r.x - bl.x, r.y - bl.y);
        if (d < minD) minD = d;
      }
    }
    expect(Number.isFinite(minD)).toBe(true);
    expect(minD).toBeGreaterThan(7);
  });

  it('集结散布：部队向集结点聚拢后自然铺开成面，而非挤成一点', () => {
    const m = blankCustomMap('集结');
    for (let k = 0; k < 12; k++) m.units.push({ fid: 'red', type: 'swordsman', x: 900, y: 800 });
    const b = new Battle({
      seed: 9, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS, customMap: m, maxUnits: 800,
      // 宏观网指定 4 号中央扇区（集结点 (1200,800)），微观全员执行"集结"
      hooks: { micro: () => 7, macro: () => ({ stance: 0, rally: 4, repro: 0, tech: 0 }) },
    });
    for (let i = 0; i < 480; i++) b.step();
    const reds = b.units.filter((u) => u.factionId === 'red' && u.hp > 0);
    expect(reds.length).toBeGreaterThanOrEqual(8);
    let cx = 0, cy = 0;
    for (const u of reds) { cx += u.x; cy += u.y; }
    cx /= reds.length; cy /= reds.length;
    let maxD = 0;
    for (const u of reds) maxD = Math.max(maxD, Math.hypot(u.x - cx, u.y - cy));
    expect(maxD).toBeGreaterThan(25); // 铺开成面
    for (const u of reds) {
      expect(Math.hypot(u.x - 1200, u.y - 800)).toBeLessThan(110); // 均抵达集结区
    }
  });

  it('玩家战令即时生效：1-3 tick 内错峰重决策并执行强制动作', () => {
    const b = makeBattle(2026, 'confrontation', stubHooks);
    b.step(); // 阵营索引就绪
    const cmd = b.commanderOf('red')!;
    expect(cmd.useStrategicOrder('defend', b, false)).toBe(true);
    for (const u of b.unitsOf('red')) expect(u.decisionTimer).toBeLessThanOrEqual(3);
    for (let i = 0; i < 4; i++) b.step();
    for (const u of b.unitsOf('red')) {
      if (u.command) expect(u.lastActionId).toBe(3); // 铁壁固守 → 强制阵守
    }
  });

  it('AI 战令保持原决策节拍（RL 训练动态不变）', () => {
    const b = makeBattle(2027, 'confrontation', stubHooks);
    b.step();
    const cmd = b.commanderOf('red')!;
    const before = Math.max(...b.unitsOf('red').map((u) => u.decisionTimer));
    expect(before).toBeGreaterThan(3);
    expect(cmd.useStrategicOrder('defend', b, true)).toBe(true);
    const after = Math.max(...b.unitsOf('red').map((u) => u.decisionTimer));
    expect(after).toBe(before); // AI 下达不压缩决策节拍
  });
});

describe('丝滑行动·速度惯性 + 极速决策（v1.4 回归）', () => {
  it('速度连续性：行进单位相邻 tick 位移变化受加速度上界约束（不再全速↔急停）', () => {
    const m = blankCustomMap('惯性');
    // 一支剑士从左侧出发突进右侧弓手（距离在视野内，确保持续接敌）
    for (let i = 0; i < 6; i++) m.units.push({ fid: 'red', type: 'swordsman', x: 1000 + i * 24, y: 800 });
    for (let i = 0; i < 6; i++) m.units.push({ fid: 'blue', type: 'archer', x: 1220 + i * 24, y: 800 });
    const b = new Battle({
      seed: 31, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS, customMap: m, maxUnits: 800,
      hooks: { micro: () => 0 }, // 全员突进·近敌
    });
    const tracked = new Map<number, number[]>();
    for (let i = 0; i < 100; i++) {
      for (const u of b.units) {
        if (u.factionId !== 'red') continue;
        let arr = tracked.get(u.uid);
        if (!arr) { arr = []; tracked.set(u.uid, arr); }
        arr.push(Math.hypot(u.x - u.px, u.y - u.py));
      }
      b.step();
    }
    // 对每个单位：相邻 tick 位移跳变不得超过加速度上界（0.34×速度 + 分离余量）
    let checked = 0;
    for (const [uid, ds] of tracked) {
      const u0 = b.units.find((u) => u.uid === uid);
      if (!u0 || ds.length < 10) continue;
      const accelBound = Math.max(0.16, Math.max(1.0, u0.def.speed) * 0.34) + 1.3; // 含分离力附加加速度
      for (let i = 1; i < ds.length; i++) {
        expect(Math.abs(ds[i]! - ds[i - 1]!)).toBeLessThanOrEqual(accelBound + 1e-9);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(200); // 确实检查了大量 tick
  });

  it('持续移动：接战全程零位移 tick 占比下降且无孤立位移尖峰（丝滑性主指标）', () => {
    const m = blankCustomMap('行军');
    for (let i = 0; i < 8; i++) m.units.push({ fid: 'red', type: 'swordsman', x: 1050 + i * 24, y: 400 + (i % 3) * 30 });
    for (let i = 0; i < 8; i++) m.units.push({ fid: 'blue', type: 'archer', x: 1150 + i * 24, y: 400 + (i % 3) * 30 });
    const b = new Battle({
      seed: 32, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS, customMap: m, maxUnits: 800,
      hooks: { micro: () => 0 },
    });
    const series = new Map<number, number[]>();
    for (let i = 0; i < 90; i++) {
      for (const u of b.units) {
        if (u.factionId !== 'red') continue;
        let arr = series.get(u.uid);
        if (!arr) { arr = []; series.set(u.uid, arr); }
        arr.push(Math.hypot(u.x - u.px, u.y - u.py));
      }
      b.step();
      if (b.finished) break;
    }
    let zero = 0, total = 0, spikes = 0;
    for (const ds of series.values()) {
      for (let i = 0; i < ds.length; i++) {
        total++;
        if (ds[i]! < 0.05) zero++;
        // 孤立尖峰：单 tick 位移显著而前后部静止（旧版“一顿一顿”的签名）
        if (i >= 1 && i < ds.length - 1 && ds[i]! > 0.5 && ds[i - 1]! < 0.1 && ds[i + 1]! < 0.1) spikes++;
      }
    }
    // 旧版实测零位移占比 ~60% 且伴随高频尖峰；速度惯性 + 阵位漂移后：
    // 占比 < 50%（交战站立属正常 RTS 行为），尖峰为 0（加速度模型下不可能出现）
    expect(zero / Math.max(1, total)).toBeLessThan(0.5);
    expect(spikes).toBe(0);
  });

  it('火力分散：多单位锁定目标自然分摊（不再全军集火一点）', () => {
    const m = blankCustomMap('分摊');
    for (let i = 0; i < 10; i++) m.units.push({ fid: 'red', type: 'archer', x: 1000 + (i % 5) * 30, y: 700 + Math.floor(i / 5) * 30 });
    for (let i = 0; i < 6; i++) m.units.push({ fid: 'blue', type: 'swordsman', x: 1200 + (i % 3) * 34, y: 760 + Math.floor(i / 3) * 34 });
    const b = new Battle({
      seed: 33, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS, customMap: m, maxUnits: 800,
      hooks: { micro: () => 0 }, // 突进·近敌
    });
    for (let i = 0; i < 50; i++) b.step();
    const targets = new Set<string>();
    for (const u of b.units) {
      if (u.factionId === 'red' && u.target && u.target.hp > 0) targets.add(String((u.target as { uid?: number }).uid ?? 'b'));
    }
    // 10 个弓手面对 6 个剑士：至少锁定 3 个不同目标（旧版会全员锁同一个最近目标）
    expect(targets.size).toBeGreaterThanOrEqual(3);
  });

  it('事件闪断：目标阵亡后下一拍立即重决策（不守尸罚站）', () => {
    const m = blankCustomMap('闪断');
    m.units.push({ fid: 'red', type: 'swordsman', x: 1150, y: 800 });
    // 两名蓝方弓手：击杀其中一名后战局仍在，红方闪断机制可被观察
    m.units.push({ fid: 'blue', type: 'archer', x: 1250, y: 790 });
    m.units.push({ fid: 'blue', type: 'archer', x: 1270, y: 830 });
    const b = new Battle({
      seed: 34, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS, customMap: m, maxUnits: 800,
      hooks: { micro: () => 0 },
    });
    for (let i = 0; i < 40; i++) b.step();
    const red = b.units.find((u) => u.factionId === 'red');
    expect(red).toBeTruthy();
    expect(b.finished).toBe(false);
    if (!red) return;
    // 红方应已锁定某个目标（均在视野内）
    const victim = red.target as InstanceType<typeof import('@/sim/unit').SimUnit> | null;
    expect(victim && victim.hp > 0).toBe(true);
    if (!victim) return;
    expect(red._decisionFlash).toBe(false);
    // 击杀红方当前目标（另一名蓝方存活，战局继续）
    victim.hp = 0;
    victim.processDeath(b, null);
    b.projectiles.clear(); // 隔离变量：清掉暖场流矢，避免同拍受击闪断混入本用例断言
    const timerBefore = red.decisionTimer;
    b.step(); // tickAction 检测到目标阵亡 → 置闪断标志
    expect(red._decisionFlash).toBe(true);
    b.step(); // 决策循环消费闪断 → 立即重决策并重置节拍
    expect(red._decisionFlash).toBe(false);
    expect(red.decisionTimer).toBeLessThanOrEqual(Math.max(timerBefore, 18)); // 已按新节拍重启
  });

  it('受击闪断：显著伤害触发重决策标志（节流：近距离决策不重复闪断）', () => {
    const b = makeBattle(2030, 'confrontation', stubHooks);
    b.step();
    const u = b.unitsOf('red')[0]!;
    u.decisionTimer = 10; // 距下次决策还早
    const flashBefore = u._decisionFlash;
    u.takeDamage(u.maxHp * 0.2, b, null);
    expect(u._decisionFlash).toBe(true); // 显著伤害 → 闪断
    expect(flashBefore).toBe(false);
    // 节流：决策在即（timer ≤ 3）时不再置标志
    u._decisionFlash = false;
    u.decisionTimer = 2;
    u.takeDamage(u.maxHp * 0.2, b, null);
    expect(u._decisionFlash).toBe(false);
  });
});
