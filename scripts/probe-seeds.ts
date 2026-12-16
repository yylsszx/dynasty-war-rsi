/* eslint-disable no-console */
/** 探针：各种子首场战役发生在第几季（测试窗口校准用，非 CI） */
import { newCampaign, advanceSeason } from '@/sim/campaign';

for (const seed of [20261216, 777, 12345, 555, 31337, 424242, 999, 888001, 777777, 2024, 65535, 13579]) {
  const st = newCampaign(seed, null);
  let first = -1;
  for (let i = 0; i < 40; i++) {
    const rep = advanceSeason(st);
    if (rep.battles.length > 0) { first = i + 1; break; }
  }
  console.log(`种子 ${seed}: 首战于第 ${first} 季`);
}
