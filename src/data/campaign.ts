/**
 * 天下大势 —— 战役静态数据：十三州郡（邻接图谱 + 版图坐标）、七雄肇基、
 * 年号库 / 名将姓名库 / 风物事件库 / 新生朝代池 / 君主号池 / 军械档名。
 * 坐标为战役地图画布的归一化比例（0..1），渲染层按实际画布尺寸换算。
 * v3「万世引擎」：文明从诞生开始发展竞争 —— 初始七雄各仅 1-2 州、军械肇始；
 * 此后兴衰无常，新生文明自朝代池中诞生，纪元随改元流转。
 */

export interface ProvinceDef {
  id: string;
  name: string;
  /** 归一化版图（x,y,w,h ∈ 0..1） */
  x: number; y: number; w: number; h: number;
  /** 邻接州郡 id */
  adj: string[];
  /** 初始民庶（1..100，产出基数） */
  prosperity: number;
  /** 战场地形风物（影响战场 customMap 的地形点缀） */
  terrain: 'plain' | 'forest' | 'hill' | 'river' | 'swamp';
}

export const PROVINCES: ProvinceDef[] = [
  { id: 'hanhai', name: '瀚海', x: 0.06, y: 0.03, w: 0.20, h: 0.16, adj: ['hexi', 'shuofeng'], prosperity: 34, terrain: 'plain' },
  { id: 'shuofeng', name: '朔风', x: 0.30, y: 0.03, w: 0.22, h: 0.16, adj: ['hanhai', 'yunzhong', 'guanzhong', 'hexi'], prosperity: 46, terrain: 'hill' },
  { id: 'yunzhong', name: '云中', x: 0.55, y: 0.06, w: 0.20, h: 0.15, adj: ['shuofeng', 'liaodong', 'hedong', 'guanzhong'], prosperity: 55, terrain: 'plain' },
  { id: 'liaodong', name: '辽东', x: 0.79, y: 0.08, w: 0.18, h: 0.15, adj: ['yunzhong', 'hedong'], prosperity: 48, terrain: 'forest' },
  { id: 'hexi', name: '河西', x: 0.06, y: 0.22, w: 0.18, h: 0.20, adj: ['hanhai', 'shuofeng', 'guanzhong', 'jiannan'], prosperity: 40, terrain: 'swamp' },
  { id: 'guanzhong', name: '关中', x: 0.30, y: 0.24, w: 0.20, h: 0.18, adj: ['shuofeng', 'yunzhong', 'hedong', 'jingxiang', 'jiannan', 'hexi'], prosperity: 78, terrain: 'plain' },
  { id: 'hedong', name: '河东', x: 0.54, y: 0.25, w: 0.20, h: 0.17, adj: ['yunzhong', 'liaodong', 'guanzhong', 'jingxiang', 'huainan'], prosperity: 62, terrain: 'hill' },
  { id: 'jiannan', name: '剑南', x: 0.10, y: 0.50, w: 0.20, h: 0.20, adj: ['hexi', 'guanzhong', 'jingxiang', 'lingnan'], prosperity: 52, terrain: 'forest' },
  { id: 'jingxiang', name: '荆襄', x: 0.38, y: 0.47, w: 0.20, h: 0.19, adj: ['guanzhong', 'hedong', 'huainan', 'lingnan', 'jiannan'], prosperity: 66, terrain: 'river' },
  { id: 'huainan', name: '淮南', x: 0.60, y: 0.46, w: 0.155, h: 0.18, adj: ['hedong', 'jingxiang', 'jiangdong', 'jiaozhi'], prosperity: 60, terrain: 'river' },
  { id: 'jiangdong', name: '江东', x: 0.79, y: 0.42, w: 0.18, h: 0.20, adj: ['huainan', 'jiaozhi'], prosperity: 72, terrain: 'river' },
  { id: 'lingnan', name: '岭南', x: 0.30, y: 0.72, w: 0.22, h: 0.20, adj: ['jiannan', 'jingxiang', 'jiaozhi'], prosperity: 44, terrain: 'forest' },
  { id: 'jiaozhi', name: '交趾', x: 0.58, y: 0.74, w: 0.20, h: 0.18, adj: ['huainan', 'jiangdong', 'lingnan'], prosperity: 38, terrain: 'swamp' },
];

export const PROVINCE_MAP: Record<string, ProvinceDef> = Object.fromEntries(PROVINCES.map((p) => [p.id, p]));

/** 王朝（战役层独立编制；色彩沿用封闭调色板，供战场令牌复用） */
export interface KingdomDef {
  id: string;
  name: string;
  color: string;
  colorLight: string;
  ruler: string;
  /** 初始州郡（首个为都） */
  provinces: string[];
  /** 朝策秉性：攻伐欲望基数 */
  aggression: number;
  /** 起始军械（v3：一律 0 档，文明从诞生开始发展） */
  tech: number;
}

/** 七雄肇基：十三州郡各有所属，天下草昧并起 */
export const KINGDOMS: KingdomDef[] = [
  { id: 'chi', name: '赤霄', color: '#c0392b', colorLight: '#e8887d', ruler: '炎帝', provinces: ['guanzhong', 'jiannan'], aggression: 0.62, tech: 0 },
  { id: 'cang', name: '苍澜', color: '#2e7d9c', colorLight: '#7ec8e0', ruler: '澜王', provinces: ['jiangdong', 'huainan'], aggression: 0.5, tech: 0 },
  { id: 'xuan', name: '玄岚', color: '#9b59b6', colorLight: '#c9a0e8', ruler: '岚主', provinces: ['yunzhong', 'shuofeng'], aggression: 0.44, tech: 0 },
  { id: 'zhu', name: '朱明', color: '#e67e22', colorLight: '#f5b04c', ruler: '明公', provinces: ['lingnan', 'jiaozhi'], aggression: 0.4, tech: 0 },
  { id: 'qing', name: '青丘', color: '#148f77', colorLight: '#7de3cb', ruler: '鹤侯', provinces: ['hedong', 'liaodong'], aggression: 0.48, tech: 0 },
  { id: 'jin', name: '金川', color: '#b7950b', colorLight: '#f4d03f', ruler: '金乌王', provinces: ['hexi', 'hanhai'], aggression: 0.38, tech: 0 },
  { id: 'yan', name: '燕云', color: '#546e7a', colorLight: '#b0bec5', ruler: '雁门公', provinces: ['jingxiang'], aggression: 0.55, tech: 0 },
];

/** 新生文明池（民变立国 / 帝国崩解 / 治世崩析时诞生的新朝代） */
export interface DynastyPoolEntry {
  name: string;
  color: string;
  colorLight: string;
  baseAggression: number;
}

export const DYNASTY_POOL: DynastyPoolEntry[] = [
  { name: '青丘', color: '#148f77', colorLight: '#7de3cb', baseAggression: 0.48 },
  { name: '金川', color: '#b7950b', colorLight: '#f4d03f', baseAggression: 0.4 },
  { name: '燕云', color: '#546e7a', colorLight: '#b0bec5', baseAggression: 0.55 },
  { name: '黛岭', color: '#1e8449', colorLight: '#82e0aa', baseAggression: 0.36 },
  { name: '曜火', color: '#c2185b', colorLight: '#f06292', baseAggression: 0.6 },
  { name: '玄溟', color: '#3949ab', colorLight: '#7986cb', baseAggression: 0.42 },
  { name: '檀渊', color: '#8d6e63', colorLight: '#d7ccc8', baseAggression: 0.34 },
  { name: '铁衣', color: '#37474f', colorLight: '#90a4ae', baseAggression: 0.52 },
  { name: '素鸾', color: '#935116', colorLight: '#eab588', baseAggression: 0.46 },
  { name: '沧雪', color: '#7cb342', colorLight: '#aed581', baseAggression: 0.3 },
  { name: '绛霄', color: '#6a1b9a', colorLight: '#ce93d8', baseAggression: 0.5 },
  { name: '雾隐', color: '#78909c', colorLight: '#cfd8dc', baseAggression: 0.44 },
];

/** 新生君主号池（与新朝代名无绑定，抽取循环使用） */
export const RULER_POOL: string[] = [
  '玄鹤侯', '白鹿公', '苍梧王', '金乌帝', '雁门公', '沧溟君', '铁冠侯', '素王',
  '檀渊公', '云麾君', '曜武王', '黛山君', '丹霄子', '玄狐公', '雪岭侯', '雾隐君',
];

/** 军械四档名（tech 0..3 → 战场兵种构成档次 + 文明面貌） */
export const TECH_ERAS = ['甲兵', '劲弩', '铁骑', '神机'] as const;
export const TECH_MAX = 3;

/** 年号库（新纪元随机取一，循环不复用直至枯竭；万世引擎下改元流转不息） */
export const ERA_NAMES = ['天启', '永安', '建武', '景和', '隆熙', '延祚', '乾元', '泰始', '光启', '神武', '端拱', '至德', '广顺', '景炎', '嘉禾', '黄初', '昭宁', '广德', '元贞', '崇宁'];

/** 名将姓名库 */
export const GENERAL_SURNAMES = ['赵', '钱', '孙', '李', '周', '吴', '郑', '王', '冯', '陈', '萧', '杨', '慕容', '尉迟', '诸葛', '司马', '上官', '东方', '独孤', '令狐', '夏侯', '皇甫', '长孙', '宇文'];
export const GENERAL_GIVEN = ['云起', '承风', '破军', '惊鸿', '无忌', '镇岳', '玄策', '凌霄', '定边', '安世', '崇文', '尚武', '靖安', '怀远', '明彻', '铁衣', '长风', '归鸿', '振鹭', '景略', '仲坚', '伯约'];

/** 风物事件文案（丰年/灾异/贤士/民变 + 治世承平/王朝腐化） */
export const FLAVOR_EVENTS = {
  harvest: ['风调雨顺，{p}五谷丰登', '{p}仓廪充实，流民归附', '{p}商旅络绎，市井繁华'],
  plague: ['{p}大疫，民庶凋敝', '{p}蝗灾过境，禾稼尽毁', '{p}洪涝泛溢，庐舍漂没'],
  sage: ['贤士出山，辅佐{f}', '{f}广纳贤才，国力日盛'],
  unrest: ['{p}民变骤起，官军弹压', '{p}盗匪横行，商路断绝'],
  peace: ['海内晏然，四方无事', '仓廪渐实，闾里相闻', '商旅络绎，道不拾遗', '使者相望于道，四境安然'],
  decay: ['承平日久，法度浸弛', '赋敛日重，民力渐竭', '吏治因循，纲纪废弛', '内宠用事，贤路壅塞'],
} as const;

/** 汉字数字（纪年；万世引擎下支持至 9999 —— 一百二十三 / 二千零二十六） */
const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const CN_UNITS = ['', '十', '百', '千'];
export function cnYear(n: number): string {
  if (!Number.isFinite(n)) return CN_NUM[0]!;
  n = Math.floor(n);
  if (n <= 0) return CN_NUM[0]!;
  if (n < 10) return CN_NUM[n]!;
  if (n === 10) return '十';
  if (n < 20) return `十${CN_NUM[n % 10]!}`;
  if (n < 100) {
    const tens = Math.floor(n / 10), ones = n % 10;
    return ones === 0 ? `${CN_NUM[tens]!}十` : `${CN_NUM[tens]!}十${CN_NUM[ones]!}`;
  }
  if (n >= 10000) return `第${n}年`;
  // 100..9999：标准中文数位算法（内零补一个「零」；高位独立「十」不带「一」）
  const s = String(n);
  const len = s.length;
  let out = '';
  let zeroPending = false;
  for (let i = 0; i < len; i++) {
    const d = s.charCodeAt(i) - 48;
    const pos = len - 1 - i; // 0=个 1=十 2=百 3=千
    if (d === 0) {
      if (out) zeroPending = true;
      continue;
    }
    if (out && zeroPending) out += '零';
    zeroPending = false;
    if (pos === 1 && d === 1 && out === '') out = '十';
    else out += CN_NUM[d]! + CN_UNITS[pos]!;
  }
  return out || CN_NUM[0]!;
}

export const SEASON_NAMES = ['春', '夏', '秋', '冬'] as const;

/** 战场兵种构成（按军械档次：tech 0/1/2/3 → 越高越精锐） */
export const ARMY_TIERS: string[][] = [
  ['swordsman', 'archer', 'pikeman'],
  ['swordsman', 'archer', 'pikeman', 'knight', 'crossbow'],
  ['heavyInfantry', 'archer', 'pikeman', 'knight', 'mage', 'crossbow'],
  ['heavyInfantry', 'longbow', 'legionary', 'heavyCavalry', 'mage', 'priest', 'sniper'],
];
