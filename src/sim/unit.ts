import { UNIT_TYPES, type UnitDef, EVO_DIRECTIONS } from '@/data/units';
import { CONFIG } from '@/config/constants';
import type { TerrainId } from '@/data/terrains';
import { clamp } from '@/core/math';
import type { Battle } from '@/sim/battle';
import type { SimBuilding } from '@/sim/building';

export type UnitTarget = SimUnit | SimBuilding | null;

/**
 * 战场单位 —— 完整移植原版 Unit 的数值与流程，并做三类修正：
 * 1) 击杀归属：原版把击杀记在被击杀者自己的 target 头上（错位），本版记在真实攻击者头上；
 * 2) 光环复利：原版统帅/盾卫/堡垒每 tick 连乘（指数爆炸），本版改为一次性比例；
 * 3) 原版“死数据”能力（治疗/多重/诅咒/龙息/炮台/召唤/钻地/正面盾…）全部接线。
 */
export class SimUnit {
  readonly _kind = 'unit' as const;
  uid = 0;
  factionId: string;
  type: string;
  def: UnitDef;
  x = 0; y = 0;
  hp: number; maxHp: number;
  baseSpeed: number; speed: number;
  baseRange: number; range: number;
  baseDamage: number; damage: number;
  dmgBonus = 0;
  hpBonus = 0;
  maxStamina: number; stamina: number;
  size: number;
  attackCost: number; moveCost: number;
  vision: number;
  defBonus: number; baseDefBonus: number;
  level = 1; kills = 0;
  /** 上一 tick 位置（渲染插值用；构造时等于出生点，每 tick 开头由 Battle 快照） */
  px = 0; py = 0;
  cooldown = 0; specialCd = 0; buildCd = 0; attackTimer = 0;
  shield = 0; holyShield: number;
  rageStack = 0;
  facing = 0;

  burnTimer = 0; freezeTimer = 0; confusedTimer = 0; danceTimer = 0;
  stealthTimer = 0; rootSlowTimer = 0; slowAuraTimer = 0; curseTimer = 0;
  markTimer = 0; fortifiedTicks = 0; terrorTimer = 0;
  harassTimer = 0; flankSide = 1; flankReady = false;
  burrowedTicks = 0; lifetime = -1;

  /** 当前速度（px/tick）—— 速度惯性模型：向期望速度加速逼近，起停滑行（丝滑行动） */
  vx = 0; vy = 0;
  /** 事件闪断：受击/目标阵亡 → 下一拍立即重决策（极速反应） */
  _decisionFlash = false;
  target: UnitTarget = null;
  lastActionId = -1;
  decisionTimer = 0;
  command: { type: string; duration: number } | null = null;
  playerControlled = false;

  evolutions: Record<string, number> = {};
  evoPoints = 0; fitness = 0;
  lastCombatTime = 0;
  generation = 0; parent1Id: string | null = null; parent2Id: string | null = null;
  birthTime = 0; mutant = false; elite = false;

  activeBuffs: { prop: 'speed' | 'damage' | 'defBonus'; multiplier: number; duration: number }[] = [];
  _cellCol = -1; _cellRow = -1;
  _deathProcessed = false;
  _spawnerTimer = 0;
  _mirrorTimer = 0;
  _divineHealCd = 0; _divineSummonCd = 0;
  _growTimer = 0; _turretCd = 0; _summonCd = 0;
  _markTarget: SimUnit | null = null;
  _markTimerEye = 0;
  _commanderAuraTicks = 0;
  _terrainBoost = 1;
  _consecutiveKills = 0; _consecTimer = 0;
  _tx = 0; _ty = 0; _targetFacing = 0;
  nnLast: {
    obs: Float32Array; probs: Float32Array; value: number;
    action: number; evoDir: number | null; atTick: number;
  } | null = null;

  constructor(factionId: string, type: string, x: number, y: number) {
    this.factionId = factionId;
    this.type = type;
    this.def = UNIT_TYPES[type];
    const cfg = this.def;
    this.maxHp = cfg.hp; this.hp = cfg.hp;
    this.baseSpeed = cfg.speed; this.speed = cfg.speed;
    this.baseRange = cfg.range; this.range = cfg.range;
    this.baseDamage = cfg.damage; this.damage = cfg.damage;
    this.maxStamina = cfg.stamina; this.stamina = cfg.stamina;
    this.size = cfg.size;
    this.attackCost = cfg.attackCost; this.moveCost = cfg.moveCost;
    this.vision = cfg.vision;
    this.baseDefBonus = cfg.defBonus ?? 1;
    this.defBonus = this.baseDefBonus;
    this.holyShield = cfg.holyShield ?? 0;
    this.x = x; this.y = y;
    this.px = x; this.py = y;
    this.lifetime = cfg.lifetime ?? -1;
    this._spawnerTimer = cfg.spawnTimer ?? 0;
    this._mirrorTimer = cfg.mirrorTimer ?? 0;
    this.flankSide = 1;
    for (const d of EVO_DIRECTIONS) this.evolutions[d] = 0;
  }

  // ————————————————— 数值派生 —————————————————

  evoMult(dir: string): number {
    const lvl = this.evolutions[dir] ?? 0;
    const per: Record<string, number> = { ATK: 0.08, DEF: 0.06, SPD: 0.07, HP: 0.1, STA: 0.12, SPC: 0 };
    return 1 + lvl * (per[dir] ?? 0);
  }

  applyEvoEffects() {
    this.recalcDamage(); this.recalcSpeed();
    this.defBonus = this.baseDefBonus * (1 - Math.min(0.3, (this.evolutions.DEF ?? 0) * 0.06));
    this.maxHp = Math.floor(this.def.hp * this.evoMult('HP')) + this.hpBonus;
    this.hp = Math.min(this.hp, this.maxHp);
    this.maxStamina = Math.floor(this.def.stamina * this.evoMult('STA'));
    this.stamina = Math.min(this.stamina, this.maxStamina);
  }

  recalcDamage() {
    let mul = 1;
    for (const bf of this.activeBuffs) if (bf.prop === 'damage') mul *= bf.multiplier;
    this.damage = (this.baseDamage + this.dmgBonus) * mul * this.evoMult('ATK');
  }

  recalcSpeed() {
    let mul = 1;
    for (const bf of this.activeBuffs) if (bf.prop === 'speed') mul *= bf.multiplier;
    this.speed = this.baseSpeed * mul * this.evoMult('SPD');
  }

  applyBuff(prop: 'speed' | 'damage' | 'defBonus', multiplier: number, durationSec: number) {
    this.activeBuffs.push({ prop, multiplier, duration: Math.round(durationSec * 60) });
    if (prop === 'damage') this.recalcDamage();
    else if (prop === 'speed') this.recalcSpeed();
    else this.defBonus = this.baseDefBonus * multiplier;
  }

  private updateBuffs() {
    for (let i = this.activeBuffs.length - 1; i >= 0; i--) {
      const bf = this.activeBuffs[i];
      bf.duration--;
      if (bf.duration <= 0) {
        this.activeBuffs.splice(i, 1);
        if (bf.prop === 'damage') this.recalcDamage();
        else if (bf.prop === 'speed') this.recalcSpeed();
        else this.defBonus = this.baseDefBonus;
      }
    }
  }

  /** 本 tick 生效速度（地形/冰冻/缠绕/钻地等），执行器与玩家机甲共用 */
  effectiveSpeed(b: Battle, tid: TerrainId): number {
    if (this.freezeTimer > 0) return 0;
    if (this.burrowedTicks > 0) return this.baseSpeed * 1.6;
    const cfg = this.def;
    let s = this.speed * b.terrain.speedMul(tid);
    if (cfg.scoutBonus) s *= cfg.scoutBonus;
    if (cfg.waterAffinity && (tid === 'river' || tid === 'swamp')) s *= 1.8;
    if (this.type === 'archon') s *= 1.2;
    if (this.rageStack > 0) s *= 1 + this.rageStack * 0.15;
    if (this.rootSlowTimer > 0 || this.slowAuraTimer > 0) s *= 0.5;
    if (this.confusedTimer > 0) s = -s;
    return s;
  }

  /** 出手伤害倍率（统帅光环/恐惧/诅咒/怒气/军阵/背刺/远装填等情境项） */
  attackMultiplier(b: Battle, isBuilding: boolean): number {
    let m = 1;
    if (this._commanderAuraTicks > 0) m *= 1.18;             // 统帅攻势光环（非复利）
    if (this.terrorTimer > 0) m *= 0.7;             // 被战争使者震慑
    if (this.curseTimer > 0) m *= 0.8;              // 术士恶咒
    if (this.rageStack > 0) m *= 1 + this.rageStack * 0.2;
    if (this.def.formationBonus) {
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(this.x, this.y, 60, list);
      let n = 0;
      for (const u of list) if (u.type === this.type && u.factionId === this.factionId) n++;
      if (n >= 3) m *= this.def.formationBonus;
    }
    if (this.def.flankBonus && !isBuilding) {
      // 从目标侧后方切入（目标看我 vs 目标朝向）
      const dirToMe = Math.atan2(this.y - this._ty, this.x - this._tx) ;
      const off = Math.abs(((dirToMe - this._targetFacing + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      if (off > Math.PI / 2) m *= this.def.flankBonus;
    }
    if (this.def.rangedCharge && !isBuilding) {
      const d = Math.hypot(this._tx - this.x, this._ty - this.y);
      if (d > 100) m *= 1.5;
    }
    if (isBuilding && this.def.siegeBonus) m *= this.def.siegeBonus;
    return m;
  }

  // ————————————————— 被动 tick —————————————————
  passiveUpdate(b: Battle) {
    if (this.hp <= 0) return;
    const ev = b.events;
    const cfg = this.def;

    if (this.burnTimer > 0) {
      this.burnTimer--;
      this.takeDamage(0.8, b, null, true);
      if (this.burnTimer % 30 === 0)
        ev.emit({ t: 'particle', x: this.x, y: this.y, color: '#ff6600', speed: 1, life: 8, size: 3, count: 2 });
    }
    if (this.freezeTimer > 0) this.freezeTimer--;
    if (this.confusedTimer > 0) this.confusedTimer--;
    if (this.danceTimer > 0) { this.danceTimer--; this.x += b.rng.float(-2, 2); this.y += b.rng.float(-2, 2); }
    if (this.rootSlowTimer > 0) this.rootSlowTimer--;
    if (this.slowAuraTimer > 0) this.slowAuraTimer--;
    if (this.curseTimer > 0) this.curseTimer--;
    if (this.markTimer > 0) this.markTimer--;
    if (this.terrorTimer > 0) this.terrorTimer--;
    if (this.fortifiedTicks > 0) this.fortifiedTicks--;
    if (this._commanderAuraTicks > 0) this._commanderAuraTicks--;
    if (this.harassTimer > 0) this.harassTimer--;
    if (this.burrowedTicks > 0) this.burrowedTicks--;
    if (cfg.stealth) {
      if (this.stealthTimer > 0) this.stealthTimer--;
      else if (b.rng.chance(0.008)) this.stealthTimer = 45;
    }
    if (this.lifetime > 0) {
      this.lifetime--;
      if (this.lifetime === 0) { this.processDeath(b, null); return; }
    }
    if (b.tickIndex - this.lastCombatTime > 60) {
      this.evoPoints = Math.max(0, this.evoPoints - CONFIG.evoDecayPerSec / 60);
      this.fitness = Math.max(-10, Math.min(10, this.fitness - CONFIG.fitnessDecayPerSec / 60));
    }
    this.evoPoints += CONFIG.evoGainOnSurvive / 60;
    if (this._consecTimer > 0) { this._consecTimer--; if (this._consecTimer === 0) this._consecutiveKills = 0; }
    if (this.holyShield > 0 && this.holyShield < (cfg.holyShield ?? 0)) {
      this.holyShield = Math.min(cfg.holyShield ?? 0, this.holyShield + 0.3);
    }
    this.updateBuffs();
    this.recalcDamage(); this.recalcSpeed();

    if (cfg.shieldCap) {
      // 机甲护盾回充
      this.shield = Math.min(cfg.shieldCap, this.shield + (cfg.shieldRegen ?? 0) / 60);
    }

    const friendly = b.isFriendlyZone(this);
    const snap = b.factionSnapshot(this.factionId);
    const regen = (friendly ? CONFIG.staminaRegenFriendly : CONFIG.staminaRegen) + snap.regen;
    this.stamina = Math.min(this.maxStamina, this.stamina + regen);
    this._terrainBoost = b.terrain.defMul(b.terrain.at(this.x, this.y));

    if (this.type === 'commander') {
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(this.x, this.y, cfg.auraRange ?? 140, list);
      for (const u of list) {
        if (u.factionId === this.factionId && u !== this) {
          u._commanderAuraTicks = 3;
          u.shield = Math.min(40, u.shield + 0.5);
        }
      }
      const blds = b.borrowScratchBuildings();
      b.spatial.collectBuildings(this.x, this.y, cfg.auraRange ?? 140, blds);
      for (const bl of blds) if (bl.factionId === this.factionId) bl._auraBoost = 3;
    }
    if (cfg.shieldAura) {
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(this.x, this.y, 60, list);
      for (const u of list) {
        if (u.factionId === this.factionId && u !== this)
          u.shield = Math.min(24, u.shield + cfg.shieldAura * 0.3);
      }
    }
    if (cfg.healAura && this.specialCd <= 0) {
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(this.x, this.y, 70, list);
      for (const u of list) {
        if (u.factionId === this.factionId && u.hp > 0 && u.hp / u.maxHp < 0.9) {
          u.hp = Math.min(u.maxHp, u.hp + cfg.healAura);
          this.specialCd = 60;
          ev.emit({ t: 'particle', x: u.x, y: u.y, color: '#ffe9a0', speed: 0.8, life: 14, size: 3, count: 3 });
          break;
        }
      }
    }
    if (this.specialCd > 0) this.specialCd--;
    if (this.cooldown > 0) this.cooldown--;
    if (this.buildCd > 0) this.buildCd--;
    if (this.attackTimer > 0) this.attackTimer--;

    // ———— 兵种特有被动 ————
    if (cfg.spawnInterval) {
      if (this._spawnerTimer <= 0) {
        if (b.units.length < CONFIG.maxUnits) {
          const child = this.type === 'vineSpawner' ? 'spore' : 'emberSpawn';
          b.spawnUnit(this.factionId, child, this.x + b.rng.float(-22, 22), this.y + b.rng.float(-22, 22));
          ev.emit({ t: 'fx', kind: 'portal', x: this.x, y: this.y });
          this._spawnerTimer = cfg.spawnInterval;
        }
      } else this._spawnerTimer--;
    }
    if (this.type === 'phantomMoth') {
      if (this._mirrorTimer <= 0) {
        if (b.units.length < CONFIG.maxUnits) {
          const mirror = b.spawnUnit(this.factionId, 'phantomMoth', this.x + b.rng.float(-15, 15), this.y + b.rng.float(-15, 15));
          if (mirror) {
            mirror.maxHp = Math.floor(this.maxHp * 0.4); mirror.hp = mirror.maxHp;
            mirror._mirrorTimer = 9999;
          }
          this._mirrorTimer = 600;
        }
      } else this._mirrorTimer--;
    }
    if (this.type === 'rootGolem' && cfg.regenAmount) this.hp = Math.min(this.maxHp, this.hp + cfg.regenAmount);
    if (this.type === 'archon') {
      if (this._divineHealCd <= 0) {
        const ha = 35 + this.level * 5;
        this.hp = Math.min(this.maxHp, this.hp + ha);
        const list = b.borrowScratchUnits();
        b.spatial.collectUnits(this.x, this.y, 90, list);
        for (const u of list) {
          if (u.factionId === this.factionId && u.hp > 0 && u !== this) u.hp = Math.min(u.maxHp, u.hp + ha * 0.6);
        }
        ev.emit({ t: 'particle', x: this.x, y: this.y, color: '#FFD966', speed: 2, life: 25, size: 6, count: 6 });
        this._divineHealCd = 90;
      } else this._divineHealCd--;
      if (this._divineSummonCd <= 0 && b.units.length < CONFIG.maxUnits) {
        const angle = b.rng.next() * Math.PI * 2;
        const sx = clamp(this.x + Math.cos(angle) * 80, 30, b.WORLD_W - 30);
        const sy = clamp(this.y + Math.sin(angle) * 80, 30, b.WORLD_H - 30);
        const st = b.rng.chance(0.5) ? 'swordsman' : 'mage';
        const nu = b.spawnUnit(this.factionId, st, sx, sy);
        if (nu) {
          ev.emit({ t: 'fx', kind: 'portal', x: sx, y: sy });
          nu.level = 2; nu.hpBonus = 20; nu.dmgBonus = 5;
          nu.applyEvoEffects(); nu.hp = nu.maxHp;
          ev.emit({ t: 'log', msg: `${b.factionName(this.factionId)} 神谕者召唤了${UNIT_TYPES[st].name}守护者` });
        }
        this._divineSummonCd = 220;
      } else this._divineSummonCd--;
    }
    if (this.type === 'voidEye') {
      if (this._markTarget && (this._markTarget.hp <= 0 || this._markTimerEye <= 0)) this._markTarget = null;
      if (!this._markTarget) {
        const list = b.borrowScratchUnits();
        b.spatial.collectUnits(this.x, this.y, this.vision, list);
        let best: SimUnit | null = null, bd = Infinity;
        for (const u of list) {
          if (u.factionId === this.factionId) continue;
          const d = Math.hypot(u.x - this.x, u.y - this.y);
          if (d < bd) { bd = d; best = u; }
        }
        if (best) { this._markTarget = best; this._markTimerEye = 300; }
      }
      if (this._markTarget) {
        this._markTimerEye--;
        this._markTarget.markTimer = Math.max(this._markTarget.markTimer, 6);
        this.target = this._markTarget;
      }
    }
    if (this.type === 'gravityWell' && this.specialCd <= 0) {
      this.specialCd = 180;
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(this.x, this.y, 120, list);
      for (const u of list) {
        if (u.factionId === this.factionId) continue;
        const angle = Math.atan2(this.y - u.y, this.x - u.x);
        u.x += Math.cos(angle) * 2.5; u.y += Math.sin(angle) * 2.5;
        u.takeDamage(8, b, null, true);
      }
      ev.emit({ t: 'particle', x: this.x, y: this.y, color: '#8b4dc4', speed: 2, life: 18, size: 4, count: 8 });
    }
    if (cfg.turret && this._turretCd <= 0) {
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(this.x, this.y, 120, list);
      let best: SimUnit | null = null, bd = Infinity;
      for (const u of list) {
        if (u.factionId === this.factionId) continue;
        const d = Math.hypot(u.x - this.x, u.y - this.y);
        if (d < bd) { bd = d; best = u; }
      }
      if (best) {
        b.projectiles.spawn({ x: this.x, y: this.y, target: best, damage: 10, factionId: this.factionId, kind: 'arrow', color: '#9ab' }, b);
        this._turretCd = 90;
      }
    } else if (this._turretCd > 0) this._turretCd--;
    if (cfg.summon && this._summonCd <= 0) {
      if (b.units.length < CONFIG.maxUnits) {
        const px = this.x + b.rng.float(-30, 30), py = this.y + b.rng.float(-30, 30);
        b.spawnUnit(this.factionId, 'beastPet', px, py);
        ev.emit({ t: 'fx', kind: 'portal', x: px, y: py });
        this._summonCd = 480;
      }
    } else if (this._summonCd > 0) this._summonCd--;
    if (cfg.massGrow) {
      this._growTimer++;
      if (this._growTimer >= 240) {
        this._growTimer = 0;
        this.size = Math.min(22, this.size + 0.5);
        this.hpBonus += 20; this.applyEvoEffects(); this.hp += 20;
      }
    }
    if (cfg.burrow && this.burrowedTicks === 0 && this.hp / this.maxHp < 0.4) this.burrowedTicks = 300;
    if (this.type === 'warBringer' && cfg.terrorAura) {
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(this.x, this.y, 110, list);
      for (const u of list) if (u.factionId !== this.factionId) u.terrorTimer = Math.max(u.terrorTimer, 6);
    }
    if (this.type === 'tideCaller' && cfg.vortexSlow) {
      const list = b.borrowScratchUnits();
      b.spatial.collectUnits(this.x, this.y, 120, list);
      for (const u of list) if (u.factionId !== this.factionId) u.slowAuraTimer = Math.max(u.slowAuraTimer, 6);
    }
  }

  // ————————————————— 进化 —————————————————
  tryEvolve(b: Battle): boolean {
    while (this.evoPoints >= CONFIG.evolutionThresholds[0]) {
      let evolved = false;
      for (const th of CONFIG.evolutionThresholds) {
        if (this.evoPoints < th) continue;
        const dir = b.requestEvolution(this);
        if (dir == null) return false;
        if ((this.evolutions[dir] ?? 0) < CONFIG.maxEvoLevel) {
          this.evolutions[dir] = (this.evolutions[dir] ?? 0) + 1;
          this.evoPoints -= th;
          this.applyEvoEffects();
          b.events.emit({
            t: 'evo', x: this.x, y: this.y, unitName: UNIT_TYPES[this.type].name,
            dir, lv: this.evolutions[dir]!, factionId: this.factionId,
          });
          evolved = true;
          break;
        }
      }
      if (!evolved) break;
    }
    return true;
  }

  // ————————————————— 攻击 —————————————————
  canAttack(): boolean {
    return this.cooldown <= 0 && this.stamina >= this.attackCost && this.burrowedTicks === 0 && this.hp > 0;
  }

  attack(b: Battle, target: UnitTarget): void {
    if (!target || target.hp <= 0) return;
    const cfg = this.def;
    const tgt = target as (SimUnit | SimBuilding);
    const isBuilding = tgt._kind === 'building';
    const tu = tgt as SimUnit;
    const targetFacing: number = isBuilding ? 0 : (tu as SimUnit).facing;
    this._tx = tgt.x; this._ty = tgt.y; this._targetFacing = targetFacing;

    let fd = (this.damage * (0.9 + this.level * 0.1)) * b.factionSnapshot(this.factionId).atk;
    fd *= this.attackMultiplier(b, isBuilding);

    if (this.type === 'assassin' && b.rng.chance(cfg.critChance ?? 0.35)) { fd *= 1.8; b.events.emit({ t: 'fx', kind: 'crit', x: tgt.x, y: tgt.y }); }
    if (this.type === 'sniper' && b.rng.chance(cfg.critChance ?? 0.45)) { fd *= 2.2; b.events.emit({ t: 'fx', kind: 'crit', x: tgt.x, y: tgt.y }); }
    if (this.type === 'crossbow') fd *= cfg.armorPierce ?? 1.2;
    if (this.type === 'longbow') fd *= cfg.precision ?? 1.25;
    if (this.type === 'musketeer') fd *= 1.35;
    if (this.level >= 5 && this.type === 'dragonKnight') fd *= 1.25;
    if (this.level >= 8 && this.type === 'colossus') fd *= 1.3;
    if (this.type === 'archon') fd *= 1.25;

    // 状态附加
    if (cfg.confusionChance && b.rng.chance(cfg.confusionChance)) {
      tu.confusedTimer = 180;
      b.events.emit({ t: 'particle', x: tgt.x, y: tgt.y, color: '#aa66ff', speed: 2, life: 15, size: 4, count: 3 });
    }
    if (this.type === 'vineSpawner' && cfg.rootSlow) tu.rootSlowTimer = Math.max(tu.rootSlowTimer, 120);
    if (cfg.burnChance && b.rng.chance(cfg.burnChance)) tu.burnTimer = 180;
    if (cfg.freezeChance && b.rng.chance(cfg.freezeChance)) tu.freezeTimer = 120;
    if (cfg.rubberChicken && b.rng.chance(0.08)) {
      tu.danceTimer = 90;
      b.events.emit({ t: 'log', msg: `${UNIT_TYPES[this.type].name} 扔出了橡胶鸡！${b.unitDisplayName(tu)} 开始跳舞` });
      b.events.emit({ t: 'particle', x: tgt.x, y: tgt.y, color: '#ff88cc', speed: 3, life: 12, size: 5, count: 4 });
    }
    if (cfg.curseDebuff) tu.curseTimer = 240;

    this.stamina -= this.attackCost;
    this.cooldown = this.type === 'archon' ? 12 : this.type === 'knight' ? 25 : 18;
    this.attackTimer = 8;
    this.lastCombatTime = b.tickIndex;
    this.facing = Math.atan2(tgt.y - this.y, tgt.x - this.x);
    b.ledger.attackCommitted(this, fd);

    // 治疗盟友（牧师/德鲁伊终于真正会奶人了）
    const healAmt = cfg.healAlly ?? 0;
    if (healAmt > 0 && !isBuilding && tu.factionId === this.factionId) {
      b.projectiles.spawn(
        { x: this.x, y: this.y, target: tu, damage: healAmt, factionId: this.factionId, kind: 'heal', color: '#7cc98a' },
        b,
      );
      b.events.emit({ t: 'fx', kind: 'heal', x: tu.x, y: tu.y });
      b.ledger.healCast(this, healAmt);
      return;
    }

    const ranged = this.range >= 80;
    if (ranged) {
      const magic = cfg.category === 'magic';
      const gun = cfg.gunpowder === true || this.type === 'sniper' || this.type === 'musketeerCavalry';
      const kind = cfg.lobAttack ? 'lob' : gun ? 'bullet' : magic ? 'magic' : 'arrow';
      const aoeR = cfg.elementalAoe ? 42 : cfg.lobAttack ? 60 : cfg.splash ? 50 : 0;
      const splash = cfg.elementalAoe ?? (cfg.lobAttack ? 0.4 : cfg.splash ?? 1);
      if ((cfg.multiShot ?? 0) > 1) {
        const list = b.borrowScratchUnits();
        b.spatial.collectUnits(this.x, this.y, this.range * 1.2, list);
        const enemies: SimUnit[] = [];
        for (const u of list) {
          if (u.factionId !== this.factionId && u.hp > 0) enemies.push(u);
          if (enemies.length >= (cfg.multiShot ?? 3)) break;
        }
        if (enemies.length === 0 && !isBuilding && tu.hp > 0 && tu.factionId !== this.factionId) enemies.push(tu);
        for (const e of enemies) {
          b.projectiles.spawn(
            { x: this.x, y: this.y, target: e, damage: fd * 0.75, factionId: this.factionId, kind: 'arrow', color: b.factionLight(this.factionId) },
            b,
          );
        }
      } else {
        b.projectiles.spawn(
          {
            x: this.x, y: this.y, target: tgt, damage: fd, factionId: this.factionId, kind,
            aoe: aoeR, splash, burnChance: cfg.burnChance ?? 0, freezeChance: cfg.freezeChance ?? 0,
            color: b.factionLight(this.factionId),
          },
          b,
        );
      }
      if (this.type === 'phantomMoth' && b.rng.chance(0.3)) {
        const angle = Math.atan2(this.y - tgt.y, this.x - tgt.x);
        this.x = clamp(tgt.x + Math.cos(angle) * 60, this.size, b.WORLD_W - this.size);
        this.y = clamp(tgt.y + Math.sin(angle) * 60, this.size, b.WORLD_H - this.size);
        this.vx = 0; this.vy = 0; // 闪现重置惯性，避免旧速度方向拉扯
        b.events.emit({ t: 'particle', x: this.x, y: this.y, color: '#aaccdd', speed: 3, life: 12, size: 5, count: 4 });
      }
    } else {
      // 近战直接结算
      b.events.emit({ t: 'fx', kind: 'slash', x: tgt.x, y: tgt.y, angle: this.facing });
      if (cfg.chainLightning) {
        const list = b.borrowScratchUnits();
        b.spatial.collectUnits(tgt.x, tgt.y, 80, list);
        const near = list.filter((u) => u !== tgt && u.factionId !== this.factionId);
        if (near.length > 0) {
          const nt = b.rng.pick(near);
          nt.takeDamage(fd * 0.5, b, this);
          b.events.emit({ t: 'fx', kind: 'bolt', x: this.x, y: this.y, x2: nt.x, y2: nt.y });
          b.events.emit({ t: 'particle', x: nt.x, y: nt.y, color: '#ffff00', speed: 3, life: 8, size: 4, count: 3 });
        }
      }
      if (cfg.breath) {
        b.events.emit({ t: 'fx', kind: 'breath', x: this.x, y: this.y, angle: this.facing });
        const list = b.borrowScratchUnits();
        b.spatial.collectUnits(this.x, this.y, 70, list);
        for (const u of list) {
          if (u.factionId === this.factionId || u === tgt) continue;
          const ang = Math.atan2(u.y - this.y, u.x - this.x);
          if (Math.abs(((ang - this.facing + Math.PI * 3) % (Math.PI * 2)) - Math.PI) > Math.PI / 2.5) continue;
          u.takeDamage(fd * 0.5, b, this);
          u.burnTimer = 180;
        }
        b.events.emit({ t: 'particle', x: tgt.x, y: tgt.y, color: '#ff7733', speed: 2.5, life: 20, size: 5, count: 8 });
      }
      if (!isBuilding) tu.takeDamage(fd, b, this);
      else (tgt as SimBuilding).takeDamage(fd, b);
      if (cfg.splash) {
        b.events.emit({ t: 'fx', kind: 'ring', x: tgt.x, y: tgt.y, color: 'orange' });
        const list = b.borrowScratchUnits();
        b.spatial.collectUnits(tgt.x, tgt.y, 50, list);
        for (const u of list) {
          if (u.factionId === this.factionId || u === tgt) continue;
          u.takeDamage(fd * cfg.splash, b, this);
        }
      }
      if (cfg.splitBlades && tgt.hp <= 0) {
        const list = b.borrowScratchUnits();
        b.spatial.collectUnits(this.x, this.y, 80, list);
        const near = list.filter((u) => u.factionId !== this.factionId).slice(0, 2);
        for (const u of near) u.takeDamage(fd * 0.5, b, this);
      }
    }
    if (this.type === 'spore') this.processDeath(b, this.target as SimUnit | null);
  }

  // ————————————————— 受击 —————————————————
  takeDamage(dmg: number, b: Battle, attacker: SimUnit | null, internal = false): void {
    if (this.hp <= 0) return;
    const snap = b.factionSnapshot(this.factionId);
    let d = dmg;
    d *= snap.def;
    d *= this.defBonus;
    if (this.markTimer > 0) d *= 0.5;
    if (this.def.ethereal && b.rng.chance(0.3)) {
      b.events.emit({ t: 'particle', x: this.x, y: this.y, color: '#aaccff', speed: 2, life: 10, size: 3, count: 4 });
      return;
    }
    if (this.def.phaseShift && b.rng.chance(0.3)) return;
    if (this.def.stealth && this.stealthTimer > 0) d *= 0.5;
    if (this.def.coralArmor) d *= 0.8;
    if (this.fortifiedTicks > 0) d *= 0.85;
    if (this._commanderAuraTicks > 0) { d *= 0.85; }
    if (this.def.frontalShield && attacker) {
      const dirToAttacker = Math.atan2(attacker.y - this.y, attacker.x - this.x);
      const off = Math.abs(((dirToAttacker - this.facing + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      if (off < Math.PI / 3) d *= 0.5;
    }
    if (this.shield > 0) {
      this.shield -= d;
      if (this.shield < 0) { d = -this.shield; this.shield = 0; } else d = 0;
    }
    d *= this._terrainBoost;
    if (this.holyShield > 0) {
      this.holyShield -= d * 0.4;
      d *= 0.6;
      if (this.holyShield < 0) this.holyShield = 0;
    }
    this.hp -= d;
    this.lastCombatTime = b.tickIndex;
    if (d > 0) {
      this.evoPoints += d * CONFIG.evoGainOnDamageTaken;
      if (this.def.rageBonus && this.hp / this.maxHp < 0.5) this.rageStack = Math.min(3, this.rageStack + 1);
      if (attacker) b.ledger.damageDealt(attacker, d);
      b.ledger.damageTaken(this, d);
      // 受击闪断：显著伤害立即触发重决策（节流：距下次决策 >3 拍才闪）
      if (!internal && d > this.maxHp * 0.05 && this.decisionTimer > 3) this._decisionFlash = true;
      if (!internal) {
        b.events.emit({ t: 'particle', x: this.x, y: this.y, color: b.factionColor(this.factionId), speed: 1.5, life: 10, size: 2, count: 3 });
      }
      if (attacker && this.def.antiCharge && attacker.def.category === 'cavalry' && !internal) {
        attacker.takeDamage(dmg * this.def.antiCharge, b, null, true);
        b.events.emit({ t: 'log', msg: `${UNIT_TYPES[attacker.type].name} 撞上了${UNIT_TYPES[this.type].name}的枪阵！` });
      }
    }
    if (this.hp <= 0) this.processDeath(b, attacker);
  }

  // ————————————————— 死亡 —————————————————
  processDeath(b: Battle, attacker: SimUnit | null): void {
    if (this._deathProcessed) return;
    this._deathProcessed = true;
    this.hp = 0;
    const ev = b.events;
    ev.emit({ t: 'kill', x: this.x, y: this.y, factionId: this.factionId, killerType: attacker?.type ?? '', victimType: this.type });
    ev.emit({ t: 'particle', x: this.x, y: this.y, color: '#ffaa00', speed: 3, life: 20, size: 3, count: 8 });
    ev.emit({ t: 'particle', x: this.x, y: this.y, color: '#ffffff', speed: 4, life: 12, size: 5, count: 1 });
    this.fitness += CONFIG.fitnessOnDeath;
    b.ledger.unitDied(this, attacker);
    if (attacker && attacker.hp > 0 && attacker.factionId !== this.factionId) {
      attacker.kills++;
      attacker.evoPoints += CONFIG.evoGainOnKill;
      attacker.fitness += CONFIG.fitnessOnKill;
      attacker._consecutiveKills++;
      attacker._consecTimer = 180;
      const kn = attacker.level < 5 ? CONFIG.killsPerLevel : CONFIG.killsPerLevelAfter5;
      if (attacker.kills >= kn && attacker.level < CONFIG.maxUnitLevel) {
        attacker.kills = 0;
        attacker.level++;
        attacker.hpBonus += 15 * attacker.level;
        attacker.dmgBonus += 3 * attacker.level;
        attacker.applyEvoEffects();
        attacker.hp = Math.min(attacker.maxHp, attacker.hp + 15 * attacker.level);
        ev.emit({ t: 'levelup', x: attacker.x, y: attacker.y, unitName: UNIT_TYPES[attacker.type].name, level: attacker.level, factionId: attacker.factionId });
      }
      b.commanderOf(attacker.factionId)?.addExp(CONFIG.commanderExpPerKill, b);
    }
    if (this.def.splitOnDeath) {
      for (let i = 0; i < 3; i++) {
        const angle = (i / 3) * Math.PI * 2;
        b.spawnUnit(this.factionId, 'rootling', this.x + Math.cos(angle) * 30, this.y + Math.sin(angle) * 30);
      }
    }
  }

  get category() { return this.def.category; }
}
