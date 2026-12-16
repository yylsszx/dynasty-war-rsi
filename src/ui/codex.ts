import { UNIT_CATEGORIES } from '@/data/categories';
import { UNIT_TYPES } from '@/data/units';
import { showScreen } from '@/ui/hud';

/** 精灵预览加载器（与游戏场景无关，直接从图集页裁剪 idle 帧） */
interface PreviewData {
  imgs: HTMLImageElement[];
  units: Record<string, { p: number; x: number; y: number; w: number; h: number; sc: number }[]>;
}
const spritePreview = (() => {
  let cache: PreviewData | null = null;
  let loading: Promise<PreviewData | null> | null = null;
  const load = (): Promise<PreviewData | null> => {
    if (cache) return Promise.resolve(cache);
    if (loading) return loading;
    loading = (async (): Promise<PreviewData | null> => {
      try {
        const res = await fetch('assets/duelyst.json', { cache: 'force-cache' });
        if (!res.ok) throw new Error('manifest');
        const m = await res.json();
        const imgs = await Promise.all((m.pages as string[]).map((p) => new Promise<HTMLImageElement>((ok, err) => {
          const img = new Image();
          img.onload = () => ok(img);
          img.onerror = err;
          img.src = `assets/${p}`;
        })));
        const units: Record<string, { p: number; x: number; y: number; w: number; h: number; sc: number }[]> = {};
        for (const [type, def] of Object.entries(m.units as Record<string, { sc: number; anims: Record<string, { f: { p: number; x: number; y: number; w: number; h: number }[] }> }>)) {
          units[type] = (def.anims.idle?.f ?? []).map((f) => ({ ...f, sc: def.sc }));
        }
        cache = { imgs, units };
        return cache;
      } catch {
        cache = null;
        return null;
      }
    })();
    return loading;
  };
  return { load };
})();

/** 兵法图鉴 */
export function initCodex() {
  const tabs = document.getElementById('codex-tabs')!;
  const list = document.getElementById('codex-list')!;
  let cur = Object.keys(UNIT_CATEGORIES)[0]!;

  const abilityTags = (type: string): string[] => {
    const d = UNIT_TYPES[type]!;
    const tags: string[] = [];
    if (d.critChance) tags.push('暴击');
    if (d.chargeBonus) tags.push('冲锋');
    if (d.armorPierce) tags.push('破甲');
    if (d.precision) tags.push('精准');
    if (d.healAlly) tags.push('治疗');
    if (d.healAura) tags.push('治疗光环');
    if (d.aoeCharge) tags.push('溅射冲锋');
    if (d.chainLightning) tags.push('链电');
    if (d.burnChance) tags.push('灼烧');
    if (d.freezeChance) tags.push('冻结');
    if (d.confusionChance) tags.push('乱神');
    if (d.multiShot) tags.push('多重射击');
    if (d.curseDebuff) tags.push('恶咒');
    if (d.elementalAoe) tags.push('元素溅射');
    if (d.stealth) tags.push('潜行');
    if (d.ethereal) tags.push('虚体');
    if (d.phaseShift) tags.push('相位闪避');
    if (d.frontalShield) tags.push('正面格挡');
    if (d.coralArmor) tags.push('珊瑚甲');
    if (d.holyShield) tags.push('圣盾');
    if (d.shieldAura) tags.push('护盾光环');
    if (d.terrorAura) tags.push('恐惧光环');
    if (d.vortexSlow) tags.push('漩涡迟滞');
    if (d.rootSlow) tags.push('缠绕');
    if (d.antiCharge) tags.push('反冲锋');
    if (d.flankBonus) tags.push('背袭');
    if (d.formationBonus) tags.push('军阵');
    if (d.rangedCharge) tags.push('远装填');
    if (d.siegeBonus) tags.push('攻坚');
    if (d.splash) tags.push('溅射');
    if (d.breath) tags.push('龙息锥形');
    if (d.splitOnDeath) tags.push('死亡裂变');
    if (d.splitBlades) tags.push('分光');
    if (d.selfDestruct) tags.push('自爆');
    if (d.turret) tags.push('自动炮台');
    if (d.summon) tags.push('召唤');
    if (d.burrow) tags.push('钻地');
    if (d.massGrow) tags.push('吞噬成长');
    if (d.lobAttack) tags.push('抛射');
    if (d.waterAffinity) tags.push('水泽亲和');
    if (d.markTarget) tags.push('烙印');
    if (d.blackHole) tags.push('引力塌缩');
    if (d.rubberChicken) tags.push('橡胶鸡');
    if (d.divine) tags.push('神威');
    if (d.shieldCap) tags.push('能量护盾');
    if (d.regenAmount) tags.push('再生');
    return tags;
  };

  function render() {
    tabs.innerHTML = '';
    for (const key of Object.keys(UNIT_CATEGORIES)) {
      const btn = document.createElement('button');
      btn.textContent = UNIT_CATEGORIES[key]!.name;
      if (key === cur) btn.classList.add('active');
      btn.addEventListener('click', () => { cur = key; render(); });
      tabs.appendChild(btn);
    }
    list.innerHTML = '';
    for (const type of UNIT_CATEGORIES[cur]!.units) {
      const d = UNIT_TYPES[type]!;
      const card = document.createElement('div');
      card.className = 'codex-card';
      const tags = abilityTags(type).map((t) => `<span>${t}</span>`).join('');
      card.innerHTML = `
        <div class="cx-head">
          <div class="cx-glyph sprite-slot" data-type="${type}">${d.letter}</div>
          <div>
            <div class="cx-name">${d.name}</div>
            <div class="cx-cat">${UNIT_CATEGORIES[cur]!.name} · 兵阶 ${d.techReq}</div>
          </div>
        </div>
        <div class="cx-stats">
          <span>生命 <b>${d.hp}</b></span>
          <span>攻击 <b>${d.damage}</b></span>
          <span>射程 <b>${d.range}</b></span>
          <span>速度 <b>${d.speed}</b></span>
          <span>耐力 <b>${d.stamina}</b></span>
          <span>视野 <b>${d.vision}</b></span>
        </div>
        <div class="cx-desc">${d.desc}</div>
        ${tags ? `<div class="cx-tags">${tags}</div>` : ''}`;
      list.appendChild(card);
    }
    fillSpritePreviews(list);
  }

  /** 用图集 idle 帧替换字母占位（加载失败保持字纹） */
  function fillSpritePreviews(root: HTMLElement) {
    spritePreview.load().then((data) => {
      if (!data) return;
      root.querySelectorAll<HTMLElement>('.sprite-slot').forEach((slot) => {
        const type = slot.dataset.type!;
        const frames = data.units[type];
        if (!frames || frames.length === 0) return;
        const f = frames[Math.floor(frames.length / 2)]!;
        const cv = document.createElement('canvas');
        const W = 56, H = 56;
        cv.width = W * 2; cv.height = H * 2;
        cv.style.width = `${W}px`;
        cv.style.height = `${H}px`;
        const ctx = cv.getContext('2d')!;
        ctx.imageSmoothingEnabled = false;
        const s = Math.min((W * 2 * 0.92) / f.w, (H * 2 * 0.92) / f.h);
        const dw = f.w * s, dh = f.h * s;
        ctx.drawImage(data.imgs[f.p]!, f.x, f.y, f.w, f.h, (W * 2 - dw) / 2, H * 2 - dh, dw, dh);
        slot.innerHTML = '';
        slot.appendChild(cv);
      });
    });
  }

  document.getElementById('codex-back')!.addEventListener('click', () => showScreen('menu'));
  render();
}
