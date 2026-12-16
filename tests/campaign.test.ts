import { describe, it, expect } from 'vitest';
import {
  newCampaign, advanceSeason, serializeCampaign, deserializeCampaign, setPlayerPolicy, campaignPower,
} from '@/sim/campaign';
import { staffMicroCandidates, staffArmyDecision, assess } from '@/sim/staff';
import { HybridHooks, NN_READY_STEPS } from '@/rl/hybrid';
import { Brain } from '@/rl/brain';
import { Battle } from '@/sim/battle';
import { INITIAL_FACTIONS } from '@/data/factions';
import { PROVINCE_MAP } from '@/data/campaign';

describe('万世引擎 · 战役层', () => {
  it('新纪元确定性：同种子 → 完全一致的状态；七雄肇基', () => {
    const a = newCampaign(777, 'chi');
    const b = newCampaign(777, 'chi');
    expect(serializeCampaign(a)).toBe(serializeCampaign(b));
    expect(a.provinces).toHaveLength(13);
    expect(a.kingdoms).toHaveLength(7); // 七雄并立
    expect(a.chronicle.length).toBeGreaterThan(0);
    expect(a.rev).toBe(3);
    expect(a.phase).toBe('warring');
    expect(a.finished).toBe(false);
    expect(a.eraYear).toBe(1);
    // 州郡各有所属、属主皆存活（不变量：每州必有存活属主）
    for (const p of a.provinces) {
      const owner = a.kingdoms.find((k) => k.id === p.owner);
      expect(owner).toBeDefined();
      expect(owner!.alive).toBe(true);
    }
    // 七雄皆为草创：军械 0 档、诞生于元年
    for (const k of a.kingdoms) {
      expect(k.tech).toBe(0);
      expect(k.bornYear).toBe(1);
      expect(k.stability).toBeGreaterThan(0);
    }
  });

  it('推进 8 季：编年史增长、岁时推进、无 NaN、守恒（州郡总数恒 13）', () => {
    const st = newCampaign(20261216, 'chi');
    let capturedAny = false;
    for (let i = 0; i < 8; i++) {
      const rep = advanceSeason(st);
      expect(rep.year).toBeGreaterThanOrEqual(1);
      expect(Number.isFinite(rep.year)).toBe(true);
      expect(rep.ended).toBe(false); // 万世引擎：永无终局
      if (rep.captured.length) {
        capturedAny = true;
        // 同季可多国接力夺地：终属应为该州最后一次易主之国
        const lastBy = new Map<string, string>();
        for (const c of rep.captured) lastBy.set(c.provId, c.byFid);
        for (const [pid, fid] of lastBy) {
          const p = st.provinces.find((x) => x.id === pid)!;
          expect(p.owner).toBe(fid);
        }
      }
    }
    expect(st.chronicle.length).toBeGreaterThanOrEqual(3); // 开国叙事 + 风物逐步落笔
    expect(st.turnCount).toBe(8);
    expect(st.provinces).toHaveLength(13); // 州郡守恒
    for (const p of st.provinces) {
      expect(Number.isFinite(p.prosperity)).toBe(true);
      expect(Number.isFinite(p.garrison)).toBe(true);
      expect(p.garrison).toBeGreaterThanOrEqual(0);
      expect(p.prosperity).toBeGreaterThan(0);
    }
    for (const k of st.kingdoms) {
      expect(Number.isFinite(k.treasury)).toBe(true);
      expect(Number.isFinite(k.stability)).toBe(true);
      if (k.alive) expect(campaignPower(st, k.id)).toBeGreaterThan(0);
    }
    // 24 季内必有战事（草创生聚约五载，富国兵起 —— 各种子已验证首战 17-19 季）
    for (let i = 0; i < 16; i++) advanceSeason(st);
    expect(st.stats.battles).toBeGreaterThan(0);
    expect(st.chronicle.length).toBeGreaterThan(8); // 编年史持续增长
    void capturedAny;
  });

  it('演算确定性：同种子同国策序列 → 同轨迹', () => {
    const a = newCampaign(424242, 'chi');
    const b = newCampaign(424242, 'chi');
    setPlayerPolicy(a, 'drill');
    setPlayerPolicy(b, 'drill');
    for (let i = 0; i < 6; i++) {
      advanceSeason(a);
      advanceSeason(b);
    }
    expect(serializeCampaign(a)).toBe(serializeCampaign(b));
  });

  it('存档序列化往返：关键字段一致；编年史/档案/名将封顶瘦身', () => {
    const st = newCampaign(999, null);
    for (let i = 0; i < 5; i++) advanceSeason(st);
    const raw = serializeCampaign(st);
    const back = deserializeCampaign(raw)!;
    expect(back).not.toBeNull();
    expect(back.seed).toBe(st.seed);
    expect(back.rev).toBe(3);
    expect(back.turnCount).toBe(st.turnCount);
    expect(back.provinces.map((p) => p.owner)).toEqual(st.provinces.map((p) => p.owner));
    expect(back.chronicle.length).toBe(st.chronicle.length);
    // 损坏数据拒绝
    expect(deserializeCampaign('{"format":"nope"}')).toBeNull();
    expect(deserializeCampaign('not json')).toBeNull();
    // 编年史封顶 640（占位灌水 700 条）
    for (let i = 0; i < 700; i++) {
      st.chronicle.push({ id: st.nextEntryId++, year: st.year, season: 0, tone: 'flavor', text: `占位${i}` });
    }
    const back2 = deserializeCampaign(serializeCampaign(st))!;
    expect(back2.chronicle.length).toBeLessThanOrEqual(640);
    expect(back2.chronicle.length).toBeGreaterThan(600);
    expect(back2.chronicle[back2.chronicle.length - 1]!.text).toContain('699');
  });

  it('万世马拉松 120 季（30 年）：无终局、无 NaN、不变量恒立、兴衰有戏', () => {
    const st = newCampaign(888001, null);
    let unifiedSeen = false;
    let genesisSeen = false;
    for (let i = 0; i < 120; i++) {
      const rep = advanceSeason(st);
      expect(rep.ended).toBe(false);
      expect(st.finished).toBe(false);
      // 不变量：州郡恒 13、属主皆存活
      expect(st.provinces).toHaveLength(13);
      for (const p of st.provinces) {
        expect(Number.isFinite(p.prosperity)).toBe(true);
        expect(Number.isFinite(p.garrison)).toBe(true);
        const owner = st.kingdoms.find((k) => k.id === p.owner);
        expect(owner).toBeDefined();
        expect(owner!.alive).toBe(true);
      }
      for (const k of st.kingdoms) {
        expect(Number.isFinite(k.treasury)).toBe(true);
        expect(Number.isFinite(k.stability)).toBe(true);
        expect(Number.isFinite(k.culture)).toBe(true);
        expect(k.stability).toBeGreaterThanOrEqual(5);
        expect(k.stability).toBeLessThanOrEqual(100);
      }
      if (rep.flash) genesisSeen = true;
      if (st.phase === 'unified') unifiedSeen = true;
    }
    expect(st.stats.battles).toBeGreaterThan(0);
    expect(st.year).toBe(31); // 120 季 = 30 年
    expect(st.chronicle.length).toBeGreaterThan(30);
    // 叙事抽检（人工目验用）
    const sample = st.chronicle.filter((_, i) => i % Math.max(1, Math.floor(st.chronicle.length / 12)) === 0)
      .map((e) => e.text);
    // eslint-disable-next-line no-console
    console.log('[马拉松叙事抽检]\n' + sample.join('\n'));
    void unifiedSeen;
    void genesisSeen;
  });

  it('统一非终局：进入一统之世，改元 + 治世腐化 → 天下大乱再启', () => {
    const st = newCampaign(31337, null);
    // 构造统一局面
    for (const p of st.provinces) p.owner = 'chi';
    for (const k of st.kingdoms) if (k.id !== 'chi') { k.alive = false; k.fellYear = st.year; }
    const eraBefore = st.era;
    advanceSeason(st);
    expect(st.finished).toBe(false); // 万世引擎：统一不是终点
    expect(st.phase).toBe('unified');
    expect(st.stats.unifications).toBe(1);
    expect(st.eraYear).toBe(1); // 改元归一
    expect(st.era).not.toBe(eraBefore);
    expect(st.chronicle.some((e) => e.text.includes('一统'))).toBe(true);
    expect(st.chronicle.some((e) => e.text.includes('改元'))).toBe(true);
    const chi = st.kingdoms.find((k) => k.id === 'chi')!;
    expect(chi.stability).toBe(85); // 盛极之始
    // 治世腐化 → 崩析（压住国祚直至触发）
    let guard = 0;
    while (st.phase === 'unified' && guard++ < 60) {
      chi.stability = Math.min(chi.stability, 20);
      advanceSeason(st);
    }
    expect(guard).toBeLessThan(60);
    expect(st.phase).toBe('warring');
    expect(st.stats.splits).toBeGreaterThanOrEqual(1);
    expect(st.kingdoms.filter((k) => k.alive).length).toBeGreaterThan(1);
    // 崩析后不变量仍立：13 州、属主皆存活
    expect(st.provinces).toHaveLength(13);
    for (const p of st.provinces) {
      const owner = st.kingdoms.find((k) => k.id === p.owner);
      expect(owner).toBeDefined();
      expect(owner!.alive).toBe(true);
    }
    // 新生文明自朝代池诞生
    const born = st.kingdoms.filter((k) => k.id.startsWith('dyn') && k.alive);
    expect(born.length).toBeGreaterThanOrEqual(2);
    for (const nk of born) {
      expect(nk.stability).toBe(68);
      expect(nk.bornYear).toBeGreaterThanOrEqual(1);
      expect(nk.bornYear).toBeLessThanOrEqual(st.year);
      expect(nk.peakProvinces).toBeGreaterThanOrEqual(1);
    }
    expect(st.chronicle.some((e) => e.text.includes('天下大乱'))).toBe(true);
  });

  it('民变立国：大国国祚衰微 → 边陲举义，新文明诞生', () => {
    const st = newCampaign(555001, null);
    const chiIds = ['guanzhong', 'jiannan', 'hexi', 'hanhai', 'shuofeng', 'yunzhong'];
    for (const p of st.provinces) p.owner = chiIds.includes(p.id) ? 'chi' : 'cang';
    for (const k of st.kingdoms) {
      if (k.id === 'chi') { k.alive = true; k.stability = 19; }
      else if (k.id === 'cang') { k.alive = true; k.stability = 70; }
      else { k.alive = false; k.fellYear = st.year; }
    }
    const beforeAlive = st.kingdoms.filter((k) => k.alive).length;
    expect(beforeAlive).toBe(2);
    let guard = 0;
    let born = false;
    while (guard++ < 40 && !born) {
      const chi = st.kingdoms.find((k) => k.id === 'chi')!;
      chi.stability = Math.min(chi.stability, 19); // 维持危殆（<8 州，不触崩解，走民变路径）
      advanceSeason(st);
      born = st.kingdoms.filter((k) => k.alive).length > 2;
    }
    expect(born).toBe(true);
    expect(st.stats.uprisings).toBeGreaterThanOrEqual(1);
    const dyn = st.kingdoms.filter((k) => k.id.startsWith('dyn') && k.alive);
    expect(dyn.length).toBeGreaterThanOrEqual(1);
    // 新文明至少据 1 州，且母国失地
    const dynProvs = st.provinces.filter((p) => dyn.some((k) => k.id === p.owner));
    expect(dynProvs.length).toBeGreaterThanOrEqual(1);
    expect(st.chronicle.some((e) => e.text.includes('民变'))).toBe(true);
    // 不变量仍立
    for (const p of st.provinces) {
      const owner = st.kingdoms.find((k) => k.id === p.owner);
      expect(owner).toBeDefined();
      expect(owner!.alive).toBe(true);
    }
  });

  it('战场解算落点：战报结构完整（有战事的种子）', () => {
    const st = newCampaign(20261216, null);
    let report: ReturnType<typeof advanceSeason> | null = null;
    for (let i = 0; i < 24 && !report?.battles.length; i++) report = advanceSeason(st);
    expect(report).not.toBeNull();
    expect(report!.battles.length).toBeGreaterThan(0);
    const bt = report!.battles[0]!;
    expect(PROVINCE_MAP[bt.provId]).toBeDefined();
    expect(bt.atkUnits).toBeGreaterThanOrEqual(12);
    expect(bt.defUnits).toBeGreaterThanOrEqual(10);
    expect(bt.atkDead + bt.defDead).toBeGreaterThan(0); // 真打了一场
    expect(bt.ticks).toBeGreaterThan(0);
    expect([st.kingdoms[0]!.id, st.kingdoms[1]!.id, bt.atkFid, bt.defFid]).toContain(bt.atkFid);
  });

  it('旧档迁移：v1/v2 字段缺失 → 补全默认，可继续演算', () => {
    const legacy = {
      format: 'dw-campaign',
      seed: 42, era: '天启', year: 37, season: 2, turnCount: 144,
      kingdoms: [
        { id: 'chi', name: '赤霄', color: '#c0392b', colorLight: '#e8887d', ruler: '炎帝', alive: true, capital: 'guanzhong', treasury: 80, tech: 2, aggression: 0.6, policy: 'none' },
        { id: 'cang', name: '苍澜', color: '#2e7d9c', colorLight: '#7ec8e0', ruler: '澜王', alive: false, capital: 'jiangdong', treasury: 0, tech: 1, aggression: 0.5, policy: 'none' },
      ],
      provinces: [
        { id: 'hanhai', owner: 'chi', prosperity: 50, garrison: 40 },
        { id: 'shuofeng', owner: 'chi', prosperity: 46, garrison: 38 },
        { id: 'yunzhong', owner: 'chi', prosperity: 55, garrison: 44 },
        { id: 'liaodong', owner: 'chi', prosperity: 48, garrison: 40 },
        { id: 'hexi', owner: 'chi', prosperity: 40, garrison: 36 },
        { id: 'guanzhong', owner: 'chi', prosperity: 78, garrison: 60 },
        { id: 'hedong', owner: 'chi', prosperity: 62, garrison: 50 },
        { id: 'jiannan', owner: 'chi', prosperity: 52, garrison: 42 },
        { id: 'jingxiang', owner: 'chi', prosperity: 66, garrison: 52 },
        { id: 'huainan', owner: 'chi', prosperity: 60, garrison: 48 },
        { id: 'jiangdong', owner: 'chi', prosperity: 72, garrison: 56 },
        { id: 'lingnan', owner: 'chi', prosperity: 44, garrison: 37 },
        { id: 'jiaozhi', owner: 'chi', prosperity: 38, garrison: 34 },
      ],
      generals: [], chronicle: [{ id: 1, year: 1, season: 0, tone: 'rise', text: '四国并立' }],
      playerFid: 'chi', finished: false, winnerId: null, endText: null,
      nextEntryId: 2, nextGeneralId: 1,
      nameCursor: { s: 0, g: 0, era: [0] },
      stats: { wars: 3, battles: 9, provincesFlipped: 4 },
    };
    const st = deserializeCampaign(JSON.stringify(legacy));
    expect(st).not.toBeNull();
    expect(st!.rev).toBe(3);
    expect(st!.phase).toBe('unified'); // 独存一国 → 一统之世
    expect(st!.kingdoms[0]!.stability).toBeGreaterThan(0);
    expect(st!.kingdoms[0]!.bornYear).toBeLessThan(st!.year);
    expect(st!.nextDynastyId).toBe(1);
    // 可继续演算（治世腐化运转）
    const rep = advanceSeason(st!);
    expect(rep.ended).toBe(false);
    expect(st!.phase).toBe('unified');
  });

  it('旧档终局 → 续笔复活（万世引擎没有终点）', () => {
    const legacy = {
      format: 'dw-campaign',
      seed: 42, era: '永安', year: 30, season: 1, turnCount: 118,
      kingdoms: [
        { id: 'chi', name: '赤霄', color: '#c0392b', colorLight: '#e8887d', ruler: '炎帝', alive: true, capital: 'guanzhong', treasury: 80, tech: 3, aggression: 0.6, policy: 'none' },
      ],
      provinces: [], generals: [],
      chronicle: [{ id: 1, year: 30, season: 1, tone: 'end', text: '天下一统' }],
      playerFid: 'chi', finished: true, winnerId: 'chi', endText: '赤霄一统天下。',
      nextEntryId: 2, nextGeneralId: 1, nameCursor: { s: 0, g: 0, era: [1] },
      stats: { wars: 30, battles: 90, provincesFlipped: 40 },
    };
    const st = deserializeCampaign(JSON.stringify(legacy));
    expect(st).not.toBeNull();
    expect(st!.finished).toBe(false); // 终局被续笔复活
    expect(st!.chronicle[st!.chronicle.length - 1]!.text).toContain('续以新篇');
  });
});

describe('战场罢战语义（v3）', () => {
  it('战役战场：timeoutWinner none → 超时两军罢战，不裁定胜者', () => {
    const b = new Battle({
      seed: 9, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS,
      maxTicks: 5, timeoutWinner: 'none',
    });
    while (!b.finished) b.step();
    expect(b.result!.reason).toBe('timeout');
    expect(b.result!.winner).toBeNull();
  });

  it('遭遇战场：默认超时仍按占领+军力裁定胜者（游玩模式不变）', () => {
    const b = new Battle({
      seed: 9, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS,
      maxTicks: 5,
    });
    while (!b.finished) b.step();
    expect(b.result!.reason).toBe('timeout');
    expect(b.result!.winner).not.toBeNull();
  });
});

describe('幕僚混合智能', () => {
  function mkBattle(): Battle {
    const b = new Battle({ seed: 7, mapId: 'confrontation', factionSeeds: INITIAL_FACTIONS });
    b.step(); // 首步后 _unitsByFaction 索引就绪
    return b;
  }

  it('幕僚候选：统帅守后、医疗支援、自爆贴脸', () => {
    const b = mkBattle();
    const cmd = b.units.find((u) => u.type === 'commander')!;
    if (cmd) {
      const cands = staffMicroCandidates(b, cmd);
      expect(cands).toEqual([3, 7, 4]); // 阵守/集结/撤退
    }
    const healer = b.unitsOf('red').find((u) => u.type === 'priest' || (u.def.healAlly ?? 0) > 0);
    if (healer) {
      expect(staffMicroCandidates(b, healer)[0]).toBe(6); // 支援
    }
  });

  it('军团幕僚：宏观决策四元组在合法域内', () => {
    const b = mkBattle();
    const f = b.factions.find((x) => x.id === 'red')!;
    const plan = staffArmyDecision(b, f, []);
    expect(plan.order).toBeGreaterThanOrEqual(0);
    expect(plan.rally).toBeGreaterThanOrEqual(0);
    expect(plan.rally).toBeLessThanOrEqual(8);
    expect(plan.tech).toBeGreaterThanOrEqual(0);
    expect(plan.tech).toBeLessThanOrEqual(6);
    expect(['attack', 'hold', 'defend']).toContain(plan.doctrine);
    const a = assess(b, f);
    expect(a.ratio).toBeGreaterThan(0);
    expect(a.myCount).toBeGreaterThan(0);
  });

  it('HybridHooks：网络未出师 → 幕僚兜底（不比规则差）', () => {
    const brain = new Brain(11);
    expect(brain.metrics.microSteps).toBeLessThan(NN_READY_STEPS);
    const hooks = new HybridHooks(brain, 1, 'deploy', 'hybrid');
    const b = mkBattle();
    const u = b.unitsOf('red').find((x) => x.type !== 'commander')!;
    const action = hooks.micro(b, u)!;
    // 兜底动作 = 幕僚首选，且在合法域
    expect(action).toBeGreaterThanOrEqual(0);
    expect(action).toBeLessThanOrEqual(11);
    expect(action).toBe(staffMicroCandidates(b, u)[0]);
    const f = b.factions.find((x) => x.id === 'red')!;
    const dec = hooks.macro(b, f, []);
    expect(dec).not.toBeNull();
    if (dec) {
      expect(dec.stance).toBeGreaterThanOrEqual(0);
      expect(dec.rally).toBeLessThanOrEqual(8);
    }
  });

  it('部曲编制：重建后同兵种成军、首领在编', () => {
    const b = mkBattle();
    b.step();
    b.step();
    for (const f of b.factions) {
      if (f.wild || f.player) continue;
      b.squads.refreshFaction(b, f);
    }
    const red = b.unitsOf('red').filter((u) => u.type !== 'commander');
    const squads = b.squads.squadsOf('red');
    expect(squads.length).toBeGreaterThan(0);
    // 每支部曲 ≤ 8 人且首领在成员列表
    for (const s of squads) {
      expect(s.members.length).toBeLessThanOrEqual(8);
      if (s.leader) expect(s.members).toContain(s.leader);
    }
    // 全员入编
    let covered = 0;
    for (const u of red) if (b.squads.squadOf(u)) covered++;
    expect(covered).toBe(red.length);
  });
});
