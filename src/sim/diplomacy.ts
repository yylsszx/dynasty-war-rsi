import type { Battle } from '@/sim/battle';
import { clamp } from '@/core/math';

/**
 * 外交 —— 移植原版 Diplomacy（性格/关系/记忆/条约/均势）。
 * 原版 Math.random 全部换为 Battle.rng（可复现）。
 */
export class Diplomacy {
  personalities: Record<string, { aggression: number; honor: number; vengefulness: number; expansion: number; trustworthiness: number }> = {};
  relations: Record<string, Record<string, number>> = {};
  memories: Record<string, { time: number; type: string; target: string; impact: number }[]> = {};
  treaties: Record<string, Record<string, string>> = {};

  initPersonality(fid: string, b: Battle) {
    const seed = () => b.rng.float(-1, 1);
    this.personalities[fid] = {
      aggression: seed(), honor: seed(), vengefulness: seed(), expansion: seed(), trustworthiness: seed(),
    };
  }

  initRelations(fids: string[]) {
    for (const a of fids) {
      if (!this.relations[a]) this.relations[a] = {};
      for (const c of fids) if (c !== a) this.relations[a][c] = this.relations[a][c] ?? 0;
    }
  }

  getRelation(a: string, c: string) { return this.relations[a]?.[c] ?? 0; }

  changeRelation(a: string, c: string, delta: number) {
    if (!this.relations[a]) this.relations[a] = {};
    this.relations[a][c] = clamp((this.relations[a][c] ?? 0) + delta, -1, 1);
  }

  addMemory(fid: string, type: string, target: string, impact: number) {
    if (!this.memories[fid]) this.memories[fid] = [];
    const list = this.memories[fid]!;
    list.push({ time: Date.now() & 0x3fffffff, type, target, impact });
    if (list.length > 50) list.shift();
  }

  evaluateStance(fid: string, target: string): 'hostile' | 'cold' | 'allied' | 'friendly' | 'neutral' {
    const rel = this.getRelation(fid, target);
    const p = this.personalities[fid] ?? { vengefulness: 0 };
    if (rel < -0.3 && p.vengefulness > 0.3) return 'hostile';
    if (rel < 0) return 'cold';
    if (rel > 0.7 && this.treaties[fid]?.[target] === 'alliance') return 'allied';
    if (rel > 0.3) return 'friendly';
    return 'neutral';
  }

  proposeTreaty(from: string, to: string, type: string, b: Battle): boolean {
    const trust = this.personalities[to]?.trustworthiness ?? 0;
    const rel = this.getRelation(from, to);
    const common = this.hasCommonEnemy(from, to);
    const accept = 0.3 + rel * 0.3 + trust * 0.2 + (common ? 0.3 : 0);
    if (b.rng.next() < accept) {
      if (!this.treaties[from]) this.treaties[from] = {};
      if (!this.treaties[to]) this.treaties[to] = {};
      this.treaties[from]![to] = type;
      this.treaties[to]![from] = type;
      this.changeRelation(from, to, 0.3);
      this.changeRelation(to, from, 0.3);
      this.addMemory(from, 'treaty_signed', to, 0.5);
      this.addMemory(to, 'treaty_signed', from, 0.5);
      b.events.emit({ t: 'log', msg: `外交：${b.factionName(from)} 与 ${b.factionName(to)} 缔结${type === 'alliance' ? '同盟' : '互不侵犯'}条约` });
      return true;
    }
    return false;
  }

  hasCommonEnemy(a: string, c: string): boolean {
    const enemiesA = new Set<string>();
    for (const fid of Object.keys(this.relations[a] ?? {})) if ((this.relations[a]![fid] ?? 0) < -0.3) enemiesA.add(fid);
    for (const fid of Object.keys(this.relations[c] ?? {})) if ((this.relations[c]![fid] ?? 0) < -0.3 && enemiesA.has(fid)) return true;
    return false;
  }

  handleAttackEvent(attacker: string, defender: string, b: Battle) {
    if (attacker === defender) return;
    this.changeRelation(attacker, defender, -0.05);
    this.changeRelation(defender, attacker, -0.08);
    this.addMemory(attacker, 'attack', defender, -0.1);
    this.addMemory(defender, 'attacked', attacker, -0.15);
    if (this.treaties[attacker]?.[defender]) {
      delete this.treaties[attacker]![defender];
      delete this.treaties[defender]![attacker];
      this.changeRelation(attacker, defender, -0.4);
      this.changeRelation(defender, attacker, -0.5);
      b.events.emit({ t: 'log', msg: `背叛！${b.factionName(attacker)} 撕毁了与 ${b.factionName(defender)} 的条约` });
    }
    for (const fid of Object.keys(this.treaties[defender] ?? {})) {
      if (this.treaties[defender]![fid] === 'alliance' && fid !== attacker) {
        this.changeRelation(fid, attacker, -0.2);
        this.addMemory(fid, 'ally_attacked', attacker, -0.2);
      }
    }
  }

  updateBalanceOfPower(b: Battle) {
    const powers: Record<string, number> = {};
    for (const f of b.factions) {
      if (f.player) continue;
      powers[f.id] = b.unitsOf(f.id).reduce((s, u) => s + u.hp + u.stamina, 0);
    }
    const total = Object.values(powers).reduce((a, c) => a + c, 0);
    if (total <= 0) return;
    const ids = Object.keys(powers);
    for (const fid of ids) {
      if (powers[fid]! > total * 0.5) {
        for (const other of ids) {
          if (other !== fid) {
            this.changeRelation(other, fid, -0.02);
            if (b.rng.chance(0.005)) {
              const third = ids.find((x) => x !== fid && x !== other);
              if (third) this.proposeTreaty(other, third, 'defensive', b);
            }
          }
        }
      }
    }
  }
}
