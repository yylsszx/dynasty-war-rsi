import { dist2 } from '@/core/math';
import { ENGINE } from '@/config/constants';
import type { Battle } from '@/sim/battle';
import type { SimUnit } from '@/sim/unit';
import type { SimBuilding } from '@/sim/building';

export type ProjectileKind = 'arrow' | 'magic' | 'heal' | 'lob' | 'bullet';
export type ProjectileTarget = SimUnit | SimBuilding | null;

/**
 * 投射物 —— 移植原版（追踪弹）；本版扩展：
 * - 远程兵种终于会真的放箭/放法球（原版所有兵种攻击都是瞬发结算，无投射物）
 * - lob（火山弹/投石车）改为抛物线落点结算
 */
export class Projectile {
  active = false;
  x = 0; y = 0; vx = 0; vy = 0;
  /** 上一 tick 位置（渲染插值用） */
  px = 0; py = 0;
  speed = 7;
  damage = 0;
  factionId = '';
  kind: ProjectileKind = 'arrow';
  aoe = 0;          // 溅射半径
  splash = 1;       // 溅射比例
  burnChance = 0;
  freezeChance = 0;
  target: ProjectileTarget = null;
  destX = 0; destY = 0;    // lob 落点
  height = 0; heightV = 0; // lob 抛物高度（仅视觉）
  color = '#ffffff';

  init(opts: {
    x: number; y: number; target?: ProjectileTarget; dest?: { x: number; y: number };
    damage: number; factionId: string; kind: ProjectileKind;
    aoe?: number; splash?: number; burnChance?: number; freezeChance?: number; color?: string;
  }) {
    this.x = opts.x; this.y = opts.y;
    this.px = opts.x; this.py = opts.y;
    this.damage = opts.damage;
    this.factionId = opts.factionId;
    this.kind = opts.kind;
    this.aoe = opts.aoe ?? 0;
    this.splash = opts.splash ?? 1;
    this.burnChance = opts.burnChance ?? 0;
    this.freezeChance = opts.freezeChance ?? 0;
    this.color = opts.color ?? '#ffffff';
    this.target = opts.target ?? null;
    this.speed = this.kind === 'magic' ? 5 : this.kind === 'lob' ? 4 : this.kind === 'heal' ? 6 : this.kind === 'bullet' ? 13 : 7;
    const tgtObj = opts.target;
    const tx0 = tgtObj ? tgtObj.x : opts.dest!.x;
    const ty0 = tgtObj ? tgtObj.y : opts.dest!.y;
    // —— 预判提前量（v2.0）：按弹速飞行时间预测目标位置 ——
    //   lob（落点锁定）：满量预判（否则永远砸空地）；追踪弹：半量预判（起始弹道更顺，追踪兜底）
    let tx = tx0, ty = ty0;
    if (tgtObj && tgtObj._kind === 'unit') {
      const tv = tgtObj as SimUnit;
      const d0 = Math.max(1, Math.sqrt(dist2(this.x, this.y, tx0, ty0)));
      const lead = (d0 / this.speed) * (this.kind === 'lob' ? 0.9 : 0.4);
      tx = tx0 + tv.vx * lead;
      ty = ty0 + tv.vy * lead;
    }
    this.destX = tx; this.destY = ty;
    const d = Math.max(1, Math.sqrt(dist2(this.x, this.y, tx, ty)));
    this.vx = ((tx - this.x) / d) * this.speed;
    this.vy = ((ty - this.y) / d) * this.speed;
    if (this.kind === 'lob') {
      // 抛物线：飞行时间 ≈ 距离/速度，峰高 40
      this.height = 0;
      this.heightV = (d / this.speed) > 0 ? 40 / (d / this.speed / 2) : 1;
    }
    this.active = true;
  }

  update(b: Battle): boolean {
    if (!this.active) return false;
    this.px = this.x; this.py = this.y;
    if (this.kind === 'lob') {
      // 落点固定（发射时锁定）
      this.x += this.vx; this.y += this.vy;
      this.height += this.heightV;
      this.heightV -= 0.06;
      if (dist2(this.x, this.y, this.destX, this.destY) < 16 * 16 || (this.vx === 0 && this.vy === 0)) {
        this.impact(b, this.destX, this.destY);
        return false;
      }
    } else {
      // 追踪目标（目标死亡则原地消散）
      const t = this.target;
      if (!t || t.hp <= 0) { this.active = false; return false; }
      const d = Math.sqrt(dist2(this.x, this.y, t.x, t.y));
      if (d < 12) {
        this.impact(b, t.x, t.y, t);
        return false;
      }
      this.vx = ((t.x - this.x) / d) * this.speed;
      this.vy = ((t.y - this.y) / d) * this.speed;
      this.x += this.vx; this.y += this.vy;
    }
    if (this.x < 0 || this.x > b.WORLD_W || this.y < 0 || this.y > b.WORLD_H) { this.active = false; return false; }
    return true;
  }

  private impact(b: Battle, ix: number, iy: number, direct?: ProjectileTarget) {
    this.active = false;
    const ev = b.events;
    if (this.kind === 'heal' && direct) {
      const u = direct as SimUnit;
      u.hp = Math.min(u.maxHp, u.hp + this.damage);
      ev.emit({ t: 'particle', x: u.x, y: u.y, color: '#5a8a6a', speed: 1.2, life: 12, size: 2, count: 5 });
      return;
    }
    if (this.aoe > 0) {
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(ix, iy, this.aoe, list);
      for (const u of list) {
        if (u.factionId === this.factionId || u.hp <= 0) continue;
        if (direct && u === direct) continue;
        u.takeDamage(this.damage * this.splash, b, null);
      }
      ev.emit({ t: 'particle', x: ix, y: iy, color: '#ff8844', speed: 3, life: 22, size: 4, count: 10 });
      b.shake(3);
    }
    if (direct && direct.hp > 0) {
      direct.takeDamage(this.damage, b, null);
      if (direct._kind === 'unit' && this.burnChance > 0 && b.rng.chance(this.burnChance)) direct.burnTimer = 180;
      if (direct._kind === 'unit' && this.freezeChance > 0 && b.rng.chance(this.freezeChance)) direct.freezeTimer = 120;
    }
    ev.emit({
      t: 'particle', x: ix, y: iy,
      color: this.kind === 'magic' ? '#9b59b6' : this.color,
      speed: this.kind === 'magic' ? 3 : 2, life: this.kind === 'magic' ? 25 : 15,
      size: this.kind === 'magic' ? 4 : 2, count: this.kind === 'magic' ? 12 : 5,
    });
  }
}

/** 投射物池（复用，避免 GC） */
export class ProjectilePool {
  private pool: Projectile[] = [];
  active: Projectile[] = [];

  constructor(initial = ENGINE.maxProjectiles) {
    for (let i = 0; i < initial; i++) this.pool.push(new Projectile());
  }

  spawn(opts: Parameters<Projectile['init']>[0], _b?: Battle): Projectile | null {
    if (this.active.length >= ENGINE.maxProjectiles) return null;
    const p = this.pool.pop() ?? new Projectile();
    p.init(opts);
    this.active.push(p);
    return p;
  }

  update(b: Battle) {
    for (let i = this.active.length - 1; i >= 0; i--) {
      const p = this.active[i];
      const alive = p.update(b);
      if (!alive) {
        this.active.splice(i, 1);
        if (this.pool.length < ENGINE.maxProjectiles) this.pool.push(p);
      }
    }
  }

  clear() {
    for (const p of this.active) if (this.pool.length < ENGINE.maxProjectiles) this.pool.push(p);
    this.active.length = 0;
  }
}
