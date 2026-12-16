import type { Battle } from '@/sim/battle';
import type { FactionState } from '@/sim/faction';
import type { SimUnit } from '@/sim/unit';
import type { SimBuilding } from '@/sim/building';
import { valueTarget } from '@/sim/queries';

/**
 * 部曲编制层 —— "军队整体大脑"的空间骨架。
 *
 * 单兵网络再聪明，若无编制，也只是一盘散沙：这是"个体有神经网络、
 * 军队整体却没有"的病根。部曲（Squad）给出三样东西：
 *  1) 编制归属：同兵种 6~8 人一部曲，各推一名首领（等级最高者）；
 *  2) 集火目标：首领选定的价值目标成为全队火力焦点（focus fire）；
 *  3) 阵位锚点：首领位置即队锚，待命/阵守的部众向锚点靠拢，
 *     军队自然结成一个个"营阵"而非散点游勇。
 *
 * 刷新节奏：随宏观拍（每 ~5s）重建；死亡成员即时失效（引用判活）。
 * 全确定性（排序 + 稳定分块），不影响同种子复现。
 */

export interface Squad {
  id: number;
  fid: string;
  members: SimUnit[];
  leader: SimUnit | null;
  anchor: { x: number; y: number };
  /** 全队集火目标（引用判活；可为建筑） */
  focus: SimUnit | SimBuilding | null;
}

const SQUAD_SIZE = 7;

function rankOf(u: SimUnit): number {
  // 首位排序键：等级 → 适应度（稳定，避免首领频繁易主）
  return u.level * 1000 + u.fitness;
}

export class SquadBook {
  private nextId = 1;
  squadsByFid = new Map<string, Squad[]>();
  private unitIndex = new Map<number, Squad>();

  /** 查询单位所属部曲（无编制返回 null） */
  squadOf(u: SimUnit): Squad | null {
    const s = this.unitIndex.get(u.uid);
    if (!s) return null;
    // 编制已过期（成员被清扫后不再引用）
    return s.members.includes(u) ? s : null;
  }

  squadsOf(fid: string): Squad[] {
    return this.squadsByFid.get(fid) ?? [];
  }

  /** 重建某阵营编制（宏观拍调用；确定性） */
  refreshFaction(b: Battle, f: FactionState) {
    const my = b.unitsOf(f.id).filter((u) => u.hp > 0 && u.type !== 'commander' && !u.playerControlled);
    if (my.length === 0) {
      this.squadsByFid.set(f.id, []);
      return;
    }
    // 同类相聚：按兵种类目分组（步/骑/射/法/特/精 各自成军）
    const buckets = new Map<string, SimUnit[]>();
    for (const u of my) {
      let arr = buckets.get(u.def.category);
      if (!arr) { arr = []; buckets.set(u.def.category, arr); }
      arr.push(u);
    }
    const squads: Squad[] = [];
    for (const [, arr] of buckets) {
      // 组内按等级降序（首领优先），同兵种成军
      arr.sort((a, c) => rankOf(c) - rankOf(a) || a.uid - c.uid);
      for (let i = 0; i < arr.length; i += SQUAD_SIZE) {
        const members = arr.slice(i, i + SQUAD_SIZE);
        const leader = members[0] ?? null;
        const squad: Squad = {
          id: this.nextId++,
          fid: f.id,
          members,
          leader,
          anchor: leader ? { x: leader.x, y: leader.y } : { x: 0, y: 0 },
          focus: null,
        };
        // 集火目标：以首领视角选最高价值目标（射程放宽到视野，允许"全军压上"）
        if (leader) {
          squad.focus = valueTarget(b, leader, Math.max(leader.vision, 260));
        }
        squads.push(squad);
      }
    }
    // 重建索引
    for (const s of this.squadsByFid.get(f.id) ?? []) {
      for (const m of s.members) this.unitIndex.delete(m.uid);
    }
    this.squadsByFid.set(f.id, squads);
    for (const s of squads) {
      for (const m of s.members) this.unitIndex.set(m.uid, s);
    }
  }

  /** 全军各部曲锚点/焦点刷新（每个模拟 tick 轻量同步锚点，焦点随宏观拍刷新） */
  syncAnchors(b: Battle) {
    for (const [, squads] of this.squadsByFid) {
      for (const s of squads) {
        if (s.leader && s.leader.hp > 0) {
          s.anchor.x = s.leader.x;
          s.anchor.y = s.leader.y;
        } else {
          // 首领阵亡：推新首领（编制内最高等级）
          let best: SimUnit | null = null;
          for (const m of s.members) {
            if (m.hp > 0 && (!best || rankOf(m) > rankOf(best))) best = m;
          }
          s.leader = best;
          if (best) { s.anchor.x = best.x; s.anchor.y = best.y; }
        }
        if (s.focus && ((s.focus._kind === 'unit' && (s.focus as SimUnit).hp <= 0) ||
          (s.focus._kind === 'building' && (s.focus as SimBuilding).hp <= 0))) {
          s.focus = null;
        }
        void b;
      }
    }
  }

  /** 战斗统计（UI/简报用）：某阵营部曲数 */
  countOf(fid: string): number {
    return this.squadsByFid.get(fid)?.length ?? 0;
  }

  clear() {
    this.squadsByFid.clear();
    this.unitIndex.clear();
  }
}
