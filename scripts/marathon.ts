/* eslint-disable no-console */
/**
 * 万世引擎长程验证（开发脚本，非 CI）：
 * 模拟 2000 季（500 年），检验王朝周期律是否真正运转 ——
 * 统一 → 治世腐化 → 天下大乱 → 群雄逐鹿 → 再统一 ……
 * 输出纪元大事记与相位统计。
 *
 * 运行：npm run tsx scripts/marathon.ts  （或 npx tsx scripts/marathon.ts）
 */
import { newCampaign, advanceSeason, serializeCampaign } from '@/sim/campaign';
import type { CampaignState } from '@/sim/campaign';
import { PROVINCE_MAP } from '@/data/campaign';

const SEASONS = 3000;

function run(seed: number): void {
  const st: CampaignState = newCampaign(seed, null);
  const phaseYears: Record<string, number> = { warring: 0, unified: 0 };
  const epochs: string[] = [];
  let lastYear = 1;
  for (let i = 0; i < SEASONS; i++) {
    const before = st.phase;
    advanceSeason(st);
    if (st.phase !== before) {
      epochs.push(`第${st.year}年 ${before === 'unified' ? '一统之世' : '群雄逐鹿'} → ${st.phase === 'unified' ? '一统之世' : '群雄逐鹿'}${st.year - lastYear > 0 ? `（历时${st.year - lastYear}年）` : ''}`);
      lastYear = st.year;
    }
    phaseYears[st.phase] += 1;
  }
  console.log(`\n===== 种子 ${seed} · ${SEASONS} 季（${Math.floor(SEASONS / 4)} 年）=====`);
  console.log('相位更迭：');
  for (const e of epochs) console.log('  ' + e);
  console.log(`相位占比：群雄逐鹿 ${Math.round((phaseYears.warring / SEASONS) * 100)}% / 一统之世 ${Math.round((phaseYears.unified / SEASONS) * 100)}%`);
  console.log(`统计：统一 ${st.stats.unifications} 次 · 崩解 ${st.stats.splits} 次 · 民变 ${st.stats.uprisings} 次 · 改元 ${st.stats.eras} 次 · 大战 ${st.stats.battles} 场 · 夺州 ${st.stats.provincesFlipped} 次`);
  console.log(`文明：在朝 ${st.kingdoms.filter((k) => k.alive).length} · 已灭未档 ${st.kingdoms.filter((k) => !k.alive).length} · 档案 ${st.tombstones.length} 位`);
  const alive = st.kingdoms.filter((k) => k.alive);
  console.log('当朝：' + alive.map((k) => `${k.name}(${st.provinces.filter((p) => p.owner === k.id).length}州,祚${Math.round(k.stability)},文${Math.round(k.culture)},械${k.tech})`).join(' '));
  console.log('往古：' + st.tombstones.map((t) => `${t.name}(${t.born}-${t.fell},盛${t.peak}州)`).slice(0, 12).join(' '));
  const big = st.chronicle.filter((e) => e.tone === 'end' || e.text.includes('天下大乱') || e.text.includes('一统') || e.text.includes('社稷倾覆') || e.text.includes('举义旗'));
  console.log(`大事记（${big.length} 条，末 8 条）：`);
  for (const e of big.slice(-8)) console.log(`  ${e.eraName ?? ''}${e.eraYear ?? e.year}·${['春', '夏', '秋', '冬'][e.season]} ${e.text}`);
  // 不变量终检
  if (st.provinces.length !== 13) throw new Error('州郡守恒破坏');
  for (const p of st.provinces) {
    const owner = st.kingdoms.find((k) => k.id === p.owner);
    if (!owner?.alive) throw new Error(`州 ${PROVINCE_MAP[p.id]?.name ?? p.id} 属主失效`);
  }
  const bytes = serializeCampaign(st).length;
  console.log(`存档体积：${(bytes / 1024).toFixed(1)} KB`);
  console.log('不变量全部成立 ✓');
}

run(20261216);
run(777777);
