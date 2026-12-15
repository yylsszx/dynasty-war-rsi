import type { BrainFile } from '@/rl/serialize';

/** 本地持久化（设置 + 大脑权重），导出/导入为 JSON 文件 */
const SETTINGS_KEY = 'dwr.settings.v1';
const BRAIN_KEY = 'dwr.brain.v1';

export interface AppSettings {
  stableMode: boolean;
  onlineLearning: boolean;
  showIntent: boolean;
  showBars: boolean;
  eliteMark: boolean;
  particles: number;
  speed: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  stableMode: true,
  onlineLearning: true,
  showIntent: true,
  showBars: true,
  eliteMark: true,
  particles: 300,
  speed: 1,
};

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(s: AppSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch { /* ignore */ }
}

export function saveBrainLocal(micro: BrainFile, macro: BrainFile) {
  try {
    localStorage.setItem(BRAIN_KEY, JSON.stringify({ micro, macro }));
    return true;
  } catch {
    return false;
  }
}

export function loadBrainLocal(): { micro: BrainFile; macro: BrainFile } | null {
  try {
    const raw = localStorage.getItem(BRAIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { micro: BrainFile; macro: BrainFile };
    if (parsed?.micro?.format === 'dw-brain' && parsed?.macro?.format === 'dw-brain') return parsed;
    return null;
  } catch {
    return null;
  }
}

export function clearBrainLocal() {
  try { localStorage.removeItem(BRAIN_KEY); } catch { /* ignore */ }
}

export function downloadJson(obj: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function readJsonFile(file: File): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try { resolve(JSON.parse(String(reader.result))); } catch (e) { reject(e); }
    };
    reader.onerror = reject;
    reader.readAsText(file);
  });
}
