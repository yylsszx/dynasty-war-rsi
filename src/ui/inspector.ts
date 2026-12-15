import type { App } from '@/app';
import { MICRO_ACTIONS, microActionName } from '@/sim/microactions';
import { drawLineChart } from '@/ui/charts';

/** 检视器：单位详情 + RSI 神经透视（策略分布 / 观测向量 / 价值估计） */
export function initInspector(app: App) {
  const panel = document.getElementById('inspector')!;
  const closeBtn = document.getElementById('insp-close')!;
  const basic = document.getElementById('insp-basic')!;
  const probsCanvas = document.getElementById('insp-probs') as HTMLCanvasElement;
  const obsCanvas = document.getElementById('insp-obs') as HTMLCanvasElement;
  const meta = document.getElementById('insp-meta')!;

  closeBtn.addEventListener('click', () => {
    app.inspectedUid = null;
    app.ui.onInspectChange();
  });

  let t = 0;
  function tick(dt: number) {
    t += dt;
    if (t < 0.28) return;
    t = 0;
    const b = app.battle;
    const uid = app.inspectedUid;
    const u = b?.units.find((x) => x.uid === uid);
    if (!b || !u || u.hp <= 0) {
      panel.classList.add('hidden');
      return;
    }
    panel.classList.remove('hidden');
    const f = b.factionState(u.factionId);
    const def = u.def;
    const evoTotal = Object.values(u.evolutions).reduce((s, v) => s + v, 0);
    basic.innerHTML = `
      <div class="insp-name">
        <span class="fc-dot" style="background:${f.color};color:${f.color}"></span>
        ${def.name} <span style="font-size:11px;color:#9a9689">Lv.${u.level}${u.elite ? ' · 精英' : ''}${u.mutant ? ' · 变异' : ''}</span>
      </div>
      <div class="insp-grid">
        <span>生命 <b>${Math.ceil(u.hp)}/${u.maxHp}</b></span>
        <span>耐力 <b>${Math.ceil(u.stamina)}/${u.maxStamina}</b></span>
        <span>攻击 <b>${u.damage.toFixed(1)}</b></span>
        <span>防御系数 <b>${u.defBonus.toFixed(2)}</b></span>
        <span>速度 <b>${u.baseSpeed.toFixed(1)}</b></span>
        <span>射程 <b>${u.range}</b></span>
        <span>击杀 <b>${u.kills}</b></span>
        <span>代际 <b>${u.generation}</b></span>
        <span>进化点 <b>${u.evoPoints.toFixed(0)}（${evoTotal} 级）</b></span>
        <span>适应度 <b>${u.fitness.toFixed(2)}</b></span>
        <span>当前动作 <b>${u.lastActionId >= 0 ? microActionName(u.lastActionId) : '待决策'}</b></span>
        <span>阵营 <b>${f.name}</b></span>
      </div>`;

    // —— RSI 神经透视 ——
    const nn = u.nnLast;
    if (nn) {
      // 动作概率分布
      const ctx = probsCanvas.getContext('2d')!;
      const W = probsCanvas.width, H = probsCanvas.height;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(0, 0, W, H);
      const n = MICRO_ACTIONS.length;
      const bw = (W - 8) / n;
      for (let i = 0; i < n; i++) {
        const p = nn.probs[i] ?? 0;
        const h = p * (H - 34);
        const chosen = i === nn.action;
        ctx.fillStyle = chosen ? '#e8cf9a' : 'rgba(200,169,110,0.55)';
        ctx.fillRect(4 + i * bw, H - 22 - h, bw - 2.5, h);
        ctx.fillStyle = chosen ? '#e8cf9a' : 'rgba(154,150,137,0.85)';
        ctx.font = '9px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(MICRO_ACTIONS[i]!.name.slice(-2), 4 + i * bw + (bw - 2.5) / 2, H - 10);
        if (chosen) {
          ctx.fillStyle = '#ffe9a0';
          ctx.font = 'bold 8px sans-serif';
          ctx.fillText(`${(p * 100).toFixed(0)}%`, 4 + i * bw + (bw - 2.5) / 2, H - 26 - h);
        }
      }
      ctx.fillStyle = '#9a9689';
      ctx.font = '9px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('动作概率分布（高亮=所选项）', 6, 11);
      // 观测向量
      const obsData = Array.from(nn.obs, (v) => Math.max(-1, Math.min(1, v)));
      drawLineChart(obsCanvas, obsData, { color: '#7ea8d8', grid: false });
      const obsCtx = obsCanvas.getContext('2d')!;
      obsCtx.fillStyle = '#9a9689';
      obsCtx.font = '9px sans-serif';
      obsCtx.fillText('观测向量（120 维 · 归一化）', 6, 11);
      meta.innerHTML = `
        价值估计 <b>${nn.value.toFixed(2)}</b> · 决策于 <b>${Math.max(0, Math.round((b.tickIndex - nn.atTick) / 60))}s</b> 前
        ${nn.evoDir != null ? ` · 上次进化选择了 <b>${['攻击', '防御', '速度', '体魄', '耐力', '异能'][nn.evoDir] ?? '?'}</b>` : ''}
        <br>策略网络：120→128→128→12 动作 · PPO · 参数 ${app.brain.microNet.paramCount.toLocaleString()}`;
    } else {
      meta.innerHTML = '<span style="color:#5a564d">该单位尚未决策（首次决策在入场 0.5s 内）</span>';
      const ctx = probsCanvas.getContext('2d')!;
      ctx.clearRect(0, 0, probsCanvas.width, probsCanvas.height);
      const octx = obsCanvas.getContext('2d')!;
      octx.clearRect(0, 0, obsCanvas.width, obsCanvas.height);
    }
  }
  return { tick };
}
