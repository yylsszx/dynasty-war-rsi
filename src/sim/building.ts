import { BUILDING_TYPES, type BuildingType, type BuildingCfg } from '@/data/buildings';
import { UNIT_TYPES } from '@/data/units';
import { clamp } from '@/core/math';
import { CONFIG } from '@/config/constants';
import type { Battle } from '@/sim/battle';

/**
 * 建筑 —— 移植原版五种工事行为。
 * 修正：堡垒减伤改为“即时标记”而非每 tick 复利叠乘（原版 defBonus×0.85^∞）。
 */
export class SimBuilding {
  readonly _kind = 'building' as const;
  factionId: string;
  type: BuildingType;
  x: number; y: number;
  level = 1;
  hp: number; maxHp: number;
  size: number;
  active = true;
  _auraBoost = 0;

  // 塔与投石车
  attackRange = 0; attackDamage = 0; attackCooldown = 0; cdMax = 35;
  // 兵营
  productionCd = 0;
  // 医帐
  healCd = 0;
  // 堡垒
  auraRange = 75;

  constructor(factionId: string, type: BuildingType, x: number, y: number) {
    this.factionId = factionId;
    this.type = type;
    this.x = x; this.y = y;
    const cfg: BuildingCfg = BUILDING_TYPES[type];
    this.maxHp = cfg.maxHp; this.hp = cfg.maxHp;
    this.size = cfg.size;
    if (type === 'tower' || type === 'catapult') {
      this.attackRange = cfg.attackRange ?? 130;
      this.attackDamage = cfg.attackDamage ?? 28;
      this.cdMax = cfg.attackCd ?? 35;
      this.attackCooldown = Math.floor((cfg.attackCd ?? 35) / 2);
    }
    if (type === 'barracks') this.productionCd = 60;
    if (type === 'fortress') this.auraRange = cfg.auraRange ?? 75;
    if (type === 'hospital') this.healCd = 10;
  }

  update(b: Battle) {
    if (this.hp <= 0) return;
    if (this.type === 'tower' || this.type === 'catapult') {
      if (this.attackCooldown > 0) this.attackCooldown--;
      else {
        const list = b.borrowScratchUnits();
        b.spatial.collectUnits(this.x, this.y, this.attackRange, list);
        let best: (typeof list)[number] | null = null, bd = Infinity;
        for (const u of list) {
          if (u.factionId === this.factionId) continue;
          const d = Math.hypot(u.x - this.x, u.y - this.y);
          if (d < bd) { bd = d; best = u; }
        }
        if (best) {
          const auraMul = this._auraBoost > 0 ? 1.3 : 1;
          if (this._auraBoost > 0) this._auraBoost--;
          const dmg = this.attackDamage * (0.8 + this.level * 0.1) * auraMul;
          if (this.type === 'catapult') {
            b.projectiles.spawn(
              { x: this.x, y: this.y, target: best, damage: dmg, factionId: this.factionId, kind: 'lob', aoe: 60, splash: 0.4, color: '#aaa' },
              b,
            );
          } else {
            b.projectiles.spawn({ x: this.x, y: this.y, target: best, damage: dmg, factionId: this.factionId, kind: 'arrow', color: '#c8a96e' }, b);
          }
          this.attackCooldown = this.cdMax;
        }
      }
    } else if (this.type === 'barracks') {
      if (this.productionCd <= 0 && b.units.length < CONFIG.maxUnits) {
        const sut = this.level === 1 ? 'swordsman' : this.level === 2 ? 'archer' : 'knight';
        const cx = clamp(this.x + b.rng.float(-25, 25), 20, b.WORLD_W - 20);
        const cy = clamp(this.y + b.rng.float(-25, 25), 20, b.WORLD_H - 20);
        b.spawnUnit(this.factionId, sut, cx, cy);
        this.productionCd = 180 - (this.level - 1) * 20;
        b.events.emit({ t: 'log', msg: `${b.factionName(this.factionId)} 兵营训练出了${UNIT_TYPES[sut].name}` });
      } else if (this.productionCd > 0) this.productionCd--;
    } else if (this.type === 'fortress') {
      // 标记周边友军获得堡垒减伤（非复利）
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(this.x, this.y, this.auraRange, list);
      for (const u of list) {
        if (u.factionId === this.factionId && u.hp > 0) u.fortifiedTicks = 3;
      }
    } else if (this.type === 'hospital') {
      if (this.healCd <= 0) {
        let healed = false;
        const list = b.borrowScratchUnits();
        b.spatial.collectUnits(this.x, this.y, 80, list);
        for (const u of list) {
          if (u.factionId === this.factionId && u.hp > 0 && u.hp < u.maxHp) {
            u.hp = Math.min(u.maxHp, u.hp + 8);
            healed = true;
          }
        }
        if (healed) this.healCd = 30;
      } else this.healCd--;
    }
  }

  takeDamage(amount: number, b: Battle) {
    if (this.hp <= 0) return;
    this.hp -= amount;
    if (this.hp <= 0) {
      this.active = false;
      b.events.emit({
        t: 'log',
        msg: `${b.factionName(this.factionId)} 的${BUILDING_TYPES[this.type].name}轰然倒塌！`,
      });
      b.events.emit({ t: 'particle', x: this.x, y: this.y, color: '#88a', speed: 3, life: 30, size: 5, count: 14 });
      b.onBuildingDestroyed(this);
    }
  }

  repair(amount: number) { this.hp = Math.min(this.maxHp, this.hp + amount); }

  upgrade(b: Battle): boolean {
    if (this.level < 5) {
      this.level++;
      this.maxHp += 100; this.hp += 100;
      if (this.type === 'tower' || this.type === 'catapult') this.attackDamage += 10;
      b.events.emit({ t: 'log', msg: `${b.factionName(this.factionId)} 的${BUILDING_TYPES[this.type].name}升至 Lv.${this.level}` });
      return true;
    }
    return false;
  }
}
