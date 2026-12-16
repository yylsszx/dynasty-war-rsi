import { describe, it, expect } from 'vitest';
import { Rng } from '@/core/rng';
import { cnYear, TECH_ERAS, DYNASTY_POOL, RULER_POOL, KINGDOMS, PROVINCES } from '@/data/campaign';
import { newCampaign } from '@/sim/campaign';
import {
  economyTick, developmentTick, stageOf, phaseLabel, populationOf, techLabel,
  bfsDistances, pruneAncient, bornKingdom,
} from '@/sim/civilization';

describe('万世引擎 · 文明动力学', () => {
  it('中文纪年：支持任意年份（万世无限时间线）', () => {
    expect(cnYear(1)).toBe('一');
    expect(cnYear(9)).toBe('九');
    expect(cnYear(10)).toBe('十');
    expect(cnYear(19)).toBe('十九');
    expect(cnYear(20)).toBe('二十');
    expect(cnYear(36)).toBe('三十六');
    expect(cnYear(99)).toBe('九十九');
    expect(cnYear(100)).toBe('一百');
    expect(cnYear(101)).toBe('一百零一');
    expect(cnYear(110)).toBe('一百一十');
    expect(cnYear(123)).toBe('一百二十三');
    expect(cnYear(200)).toBe('二百');
    expect(cnYear(999)).toBe('九百九十九');
    expect(cnYear(1000)).toBe('一千');
    expect(cnYear(1001)).toBe('一千零一');
    expect(cnYear(1010)).toBe('一千零一十');
    expect(cnYear(1100)).toBe('一千一百');
    expect(cnYear(2026)).toBe('二千零二十六');
    expect(cnYear(9999)).toBe('九千九百九十九');
    expect(cnYear(10000)).toBe('第10000年');
    expect(cnYear(0)).toBe('零');
    expect(cnYear(-5)).toBe('零');
    expect(cnYear(Number.NaN)).toBe('零');
  });

  it('数据池：朝代池/君主池/军械档名/七雄覆盖十三州', () => {
    expect(DYNASTY_POOL.length).toBeGreaterThanOrEqual(12);
    expect(RULER_POOL.length).toBeGreaterThanOrEqual(16);
    expect(TECH_ERAS).toHaveLength(4);
    expect(KINGDOMS).toHaveLength(7);
    const owned = KINGDOMS.flatMap((k) => k.provinces);
    expect(new Set(owned).size).toBe(PROVINCES.length); // 州郡无重无漏
    for (const k of KINGDOMS) {
      expect(k.provinces.length).toBeLessThanOrEqual(2); // 肇基皆为小国
      expect(k.tech).toBe(0); // 从诞生开始
    }
  });

  it('兴衰阶段：草创 → 兴起 → 鼎盛 → 衰微 → 危殆（纯派生）', () => {
    const st = newCampaign(1, null);
    const chi = st.kingdoms.find((k) => k.id === 'chi')!;
    expect(stageOf(st, chi).key).toBe('rising'); // 2 州、国祚 65
    chi.stability = 20;
    expect(stageOf(st, chi).key).toBe('terminal');
    chi.stability = 35;
    expect(stageOf(st, chi).key).toBe('decline');
    // 鼎盛：6 州 + 国祚 65 + 文治 60
    chi.stability = 65;
    chi.culture = 60;
    const chiIds = ['guanzhong', 'jiannan', 'hexi', 'hanhai', 'shuofeng', 'yunzhong'];
    for (const p of st.provinces) p.owner = chiIds.includes(p.id) ? 'chi' : 'cang';
    expect(stageOf(st, chi).key).toBe('zenith');
    // 草创：单州小国
    const yan = st.kingdoms.find((k) => k.id === 'yan')!;
    expect(stageOf(st, yan).key).toBe('nascent');
  });

  it('相位与查询：民口/军械档名', () => {
    const st = newCampaign(1, null);
    expect(phaseLabel(st)).toBe('群雄逐鹿');
    st.phase = 'unified';
    expect(phaseLabel(st)).toBe('一统之世');
    const chi = st.kingdoms.find((k) => k.id === 'chi')!;
    const expectedPop = st.provinces
      .filter((p) => p.owner === 'chi')
      .reduce((s, p) => s + p.prosperity, 0);
    expect(populationOf(st, 'chi')).toBe(Math.round(expectedPop));
    expect(techLabel(0)).toBe('甲兵');
    expect(techLabel(2)).toBe('铁骑');
    expect(techLabel(3)).toBe('神机');
    expect(techLabel(99)).toBe('神机');
    expect(techLabel(chi.tech)).toBe('甲兵');
  });

  it('BFS 距离：以关中为心的十三州跳数', () => {
    const dist = bfsDistances('guanzhong');
    expect(dist.get('guanzhong')).toBe(0);
    expect(dist.get('hexi')).toBe(1);
    expect(dist.get('jiangdong')).toBeGreaterThan(1); // 江东悬远
    expect(dist.size).toBe(13); // 全图连通
  });

  it('经济：岁入×国祚系数 − 军费维持；欠饷封底', () => {
    const st = newCampaign(11, null);
    const chi = st.kingdoms.find((k) => k.id === 'chi')!;
    chi.treasury = 0;
    economyTick(st, () => { /* 无笔 */ });
    expect(chi.treasury).toBeGreaterThan(0); // 国祚 65 → 税基正
    // 欠饷封底 -60
    chi.treasury = -1000;
    economyTick(st, () => { /* 无笔 */ });
    expect(chi.treasury).toBeGreaterThanOrEqual(-60);
    // 国祚低 → 税基缩水（对比同疆域高国祚）
    const st2 = newCampaign(11, null);
    const a = st2.kingdoms.find((k) => k.id === 'chi')!;
    const b = st2.kingdoms.find((k) => k.id === 'cang')!;
    a.stability = 100;
    b.stability = 5;
    const ta = a.treasury, tb = b.treasury;
    economyTick(st2, () => { /* 无笔 */ });
    expect(a.treasury - ta).toBeGreaterThan(b.treasury - tb);
  });

  it('发展：征战损国祚损文治；承平养文治升军械', () => {
    const st = newCampaign(13, null);
    const chi = st.kingdoms.find((k) => k.id === 'chi')!;
    chi.stability = 65;
    chi.culture = 30;
    // 恶战：2 战 1 胜 1 败失 1 州（胜仗建功 +0.6，败仗 -2.5，失州 -3）
    developmentTick(st, new Rng(3), () => { /* 无笔 */ }, new Map([['chi', { fights: 2, wins: 1, losses: 1, provLost: 1 }]]));
    expect(chi.stability).toBeLessThan(65);
    expect(chi.culture).toBeLessThan(30);
    expect(chi.warExhaustion).toBeGreaterThan(0);
    // 连胜之师：国祚不降反升（威望日隆）
    const stW = newCampaign(13, null);
    const winner = stW.kingdoms.find((k) => k.id === 'chi')!;
    winner.stability = 60;
    developmentTick(stW, new Rng(3), () => { /* 无笔 */ }, new Map([['chi', { fights: 2, wins: 2, losses: 0, provLost: 0 }]]));
    expect(winner.stability).toBeGreaterThan(60);
    // 承平：文治增长、国祚回升
    const c0 = chi.culture, s0 = chi.stability;
    chi.warExhaustion = 0;
    developmentTick(st, new Rng(3), () => { /* 无笔 */ }, new Map());
    expect(chi.culture).toBeGreaterThan(c0);
    expect(chi.stability).toBeGreaterThan(s0);
    // 军械革新：高文治高国库 → 数季之内晋档
    chi.culture = 90;
    chi.treasury = 300;
    chi.tech = 0;
    chi.techProgress = 0;
    let notes = 0;
    const rng = new Rng(5);
    for (let i = 0; i < 24; i++) {
      developmentTick(st, rng, (tone, text) => {
        if (text.includes('军械革新')) notes++;
      }, new Map());
    }
    expect(chi.tech).toBeGreaterThanOrEqual(1);
    expect(notes).toBeGreaterThanOrEqual(1);
    expect(chi.tech).toBeLessThanOrEqual(3);
  });

  it('新生文明：朝代池取号、军械降档、国祚朝气', () => {
    const st = newCampaign(17, null);
    const parent = st.kingdoms.find((k) => k.id === 'chi')!;
    parent.tech = 3;
    parent.culture = 80;
    const before = st.kingdoms.length;
    const nk = bornKingdom(st, new Rng(9), { provinces: ['hanhai'], parent, treasury: 60 });
    expect(st.kingdoms.length).toBe(before + 1);
    expect(nk.id.startsWith('dyn')).toBe(true);
    expect(nk.alive).toBe(true);
    expect(nk.stability).toBe(68);
    expect(nk.tech).toBe(2); // 承父脉降一档
    expect(nk.culture).toBeGreaterThanOrEqual(28);
    expect(nk.bornYear).toBe(st.year);
    // 易主生效
    expect(st.provinces.find((p) => p.id === 'hanhai')!.owner).toBe(nk.id);
    // 新生君主号在池内
    expect(RULER_POOL).toContain(nk.ruler);
  });

  it('往古归档：亡国逾一甲子入文明档案，名将同归', () => {
    const st = newCampaign(7, null);
    const cang = st.kingdoms.find((k) => k.id === 'cang')!;
    cang.alive = false;
    cang.fellYear = 1;
    cang.bornYear = 1;
    cang.peakProvinces = 2;
    st.generals.push({ id: 99, name: '亡国之将', fid: 'cang', kills: 1, battles: 1, renown: 2, alive: false });
    st.year = 100;
    st.season = 0; // 春档 + year % 5 === 0
    pruneAncient(st);
    expect(st.tombstones.some((t) => t.name === '苍澜')).toBe(true);
    const tomb = st.tombstones.find((t) => t.name === '苍澜')!;
    expect(tomb.peak).toBe(2);
    expect(st.kingdoms.find((k) => k.id === 'cang')).toBeUndefined();
    expect(st.generals.some((g) => g.fid === 'cang')).toBe(false);
    // 未满一甲子不归档
    const xuan = st.kingdoms.find((k) => k.id === 'xuan')!;
    xuan.alive = false;
    xuan.fellYear = 60; // 距 100 年仅 40 年
    st.year = 105;
    st.season = 0;
    pruneAncient(st);
    expect(st.kingdoms.find((k) => k.id === 'xuan')).toBeDefined();
    expect(st.tombstones.some((t) => t.name === '玄岚')).toBe(false);
  });
});
