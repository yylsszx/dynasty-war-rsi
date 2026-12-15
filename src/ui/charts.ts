/** 迷你折线图（零依赖 canvas） */
export function drawLineChart(
  canvas: HTMLCanvasElement,
  data: number[],
  opts: { color?: string; fill?: string; yMin?: number; yMax?: number; grid?: boolean } = {},
) {
  const ctx = canvas.getContext('2d')!;
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(0, 0, W, H);
  if (!data.length) {
    ctx.fillStyle = '#5a564d';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('暂无数据', W / 2, H / 2);
    return;
  }
  let min = opts.yMin ?? Math.min(...data);
  let max = opts.yMax ?? Math.max(...data);
  if (min === max) { min -= 0.5; max += 0.5; }
  const pad = (max - min) * 0.08;
  min -= pad; max += pad;
  const x = (i: number) => (data.length === 1 ? W / 2 : (i / (data.length - 1)) * (W - 8) + 4);
  const y = (v: number) => H - 6 - ((v - min) / (max - min)) * (H - 12);

  if (opts.grid !== false) {
    ctx.strokeStyle = 'rgba(200,169,110,0.08)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(0, (H / 4) * i);
      ctx.lineTo(W, (H / 4) * i);
      ctx.stroke();
    }
  }
  if (opts.fill) {
    ctx.beginPath();
    ctx.moveTo(x(0), H);
    for (let i = 0; i < data.length; i++) ctx.lineTo(x(i), y(data[i]!));
    ctx.lineTo(x(data.length - 1), H);
    ctx.closePath();
    ctx.fillStyle = opts.fill;
    ctx.fill();
  }
  ctx.beginPath();
  for (let i = 0; i < data.length; i++) {
    if (i === 0) ctx.moveTo(x(i), y(data[i]!));
    else ctx.lineTo(x(i), y(data[i]!));
  }
  ctx.strokeStyle = opts.color ?? '#c8a96e';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // 末值
  const last = data[data.length - 1]!;
  ctx.fillStyle = '#e8cf9a';
  ctx.beginPath();
  ctx.arc(x(data.length - 1), y(last), 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(232,207,154,0.75)';
  ctx.fillText(fmt(last), W - 4, 12);
}

function fmt(v: number): string {
  if (Math.abs(v) >= 10000) return `${(v / 1000).toFixed(1)}k`;
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 1) return v.toFixed(2);
  return v.toFixed(3);
}
