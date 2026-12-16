/**
 * 模拟事件 —— sim 层不直接触碰渲染/DOM，只往 EventSink 投递事件。
 * 训练时用 NullSink（零开销），实战时由渲染层消费。
 */
export type SimEvent =
  | { t: 'particle'; x: number; y: number; color: string; speed: number; life: number; size: number; count?: number }
  | { t: 'log'; msg: string }
  | { t: 'toast'; msg: string }
  | { t: 'tactic'; text: string }
  | { t: 'shake'; power: number }
  | { t: 'kill'; x: number; y: number; factionId: string; killerType: string; victimType?: string }
  | { t: 'spawn'; x: number; y: number; factionId: string; color: string }
  | { t: 'levelup'; x: number; y: number; unitName: string; level: number; factionId: string }
  | { t: 'evo'; x: number; y: number; unitName: string; dir: string; lv: number; factionId: string }
  | { t: 'order'; factionId: string; order: string }
  | { t: 'promote'; factionId: string; childType: string; generation: number }
  | { t: 'fx'; kind: 'slash' | 'bolt' | 'breath' | 'ring' | 'heal' | 'portal' | 'crit'; x: number; y: number; x2?: number; y2?: number; angle?: number; color?: string };

export class EventSink {
  events: SimEvent[] = [];
  /** 每帧粒子配额（渲染层按设置钳制），训练时为 0 */
  particleQuota = 300;

  emit(e: SimEvent) {
    if (e.t === 'particle') {
      if (this.particleQuota <= 0) return;
      this.particleQuota--;
    }
    if (this.events.length < 4096) this.events.push(e);
  }
  drain(): SimEvent[] {
    if (this.events.length === 0) return _empty;
    const out = this.events;
    this.events = [];
    return out;
  }
  clear() { this.events.length = 0; }
}

const _empty: SimEvent[] = [];

export class NullSink {
  events: SimEvent[] = [];
  particleQuota = 0;
  emit(_e: SimEvent) { /* noop */ }
  drain(): SimEvent[] { return _empty; }
  clear() { /* noop */ }
}
