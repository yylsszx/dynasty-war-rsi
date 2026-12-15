import type { BrainFile } from '@/rl/serialize';

/**
 * 出厂权重加载 —— 优先级：localStorage > 预训练包（src/data/pretrained/*.json）。
 * 预训练包由 scripts/train.ts 在沙箱内深度强化学习训练后生成。
 */
let cache: { micro: BrainFile; macro: BrainFile } | null | undefined;

export async function loadPretrained(): Promise<{ micro: BrainFile; macro: BrainFile } | null> {
  if (cache !== undefined) return cache;
  try {
    const mods = import.meta.glob('/src/data/pretrained/*.json') as Record<string, () => Promise<{ default: BrainFile }>>;
    const keys = Object.keys(mods).filter((k) => !k.includes('report'));
    const microKey = keys.find((k) => k.includes('micro'));
    const macroKey = keys.find((k) => k.includes('macro'));
    if (!microKey || !macroKey) {
      cache = null;
      return null;
    }
    const micro = (await mods[microKey]!()).default;
    const macro = (await mods[macroKey]!()).default;
    if (micro?.format === 'dw-brain' && macro?.format === 'dw-brain') {
      cache = { micro, macro };
      return cache;
    }
    cache = null;
    return null;
  } catch {
    cache = null;
    return null;
  }
}

/** 训练报告（图鉴页/设置页展示） */
export async function loadTrainingReport(): Promise<unknown | null> {
  try {
    const mods = import.meta.glob('/src/data/pretrained/report.json') as Record<string, () => Promise<{ default: unknown }>>;
    const keys = Object.keys(mods);
    if (!keys.length) return null;
    return (await mods[keys[0]!]!()).default;
  } catch {
    return null;
  }
}
