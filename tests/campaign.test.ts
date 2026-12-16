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

describe('天下大势 · 战役引擎', () => {
  it('新纪元确定性：同种子 → 完全一致的状态', () => {
    const a = newCampaign(777, 'chi');
    const b = newCampaign(777, 'chi');
    expect(serializeCampaign(a)).toBe(serializeCampaign(b));
    expect(a.provinces).toHaveLength(13);
    expect(a.kingdoms).toHaveLength(4);
    expect(a.chronicle.length).toBeGreaterThan(0);
  });

  it('推进 8 季：编年史增长、岁时推进、无 NaN、守恒（州郡总数恒 13）', () => {
    const st = newCampaign(20261216, 'chi');
    let capturedAny = false;
    for (let i = 0; i < 8; i++) {
      const rep = advanceSeason(st);
      expect(rep.year).toBeGreaterThanOrEqual(1);
      expect(Number.isFinite(rep.year)).toBe(true);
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
    expect(st.chronicle.length).toBeGreaterThan(4);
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
      if (k.alive) expect(campaignPower(st, k.id)).toBeGreaterThan(0);
    }
    // 12 季内必有战事（该种子暖场已验证）
    for (let i = 0; i < 4; i++) advanceSeason(st);
    expect(st.stats.battles).toBeGreaterThan(0);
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

  it('存档序列化往返：关键字段一致', () => {
    const st = newCampaign(999, null);
    for (let i = 0; i < 5; i++) advanceSeason(st);
    const raw = serializeCampaign(st);
    const back = deserializeCampaign(raw)!;
    expect(back).not.toBeNull();
    expect(back.seed).toBe(st.seed);
    expect(back.turnCount).toBe(st.turnCount);
    expect(back.provinces.map((p) => p.owner)).toEqual(st.provinces.map((p) => p.owner));
    expect(back.chronicle.length).toBe(st.chronicle.length);
    // 损坏数据拒绝
    expect(deserializeCampaign('{"format":"nope"}')).toBeNull();
    expect(deserializeCampaign('not json')).toBeNull();
  });

  it('一统判定：独存之国 → 终局 + 史官结语', () => {
    const st = newCampaign(31337, null);
    for (const p of st.provinces) p.owner = 'chi';
    for (const k of st.kingdoms) if (k.id !== 'chi') k.alive = false;
    const rep = advanceSeason(st);
    expect(st.finished).toBe(true);
    expect(st.winnerId).toBe('chi');
    expect(st.endText).toContain('一统');
    expect(rep.ended).toBe(true);
    // 终局后再推进为无操作
    const rep2 = advanceSeason(st);
    expect(rep2.newChronicle).toHaveLength(0);
  });

  it('战场解算落点：战报结构完整（有战事的种子）', () => {
    const st = newCampaign(20261216, null);
    let report: ReturnType<typeof advanceSeason> | null = null;
    for (let i = 0; i < 12 && !report?.battles.length; i++) report = advanceSeason(st);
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
