/**
 * 天下大势 —— 战役静态数据：十三州郡（邻接图谱 + 版图坐标）、四大王朝、
 * 年号库 / 名将姓名库 / 风物事件库。
 * 坐标为战役地图画布的归一化比例（0..1），渲染层按实际画布尺寸换算。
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
  /** 起始军械（决定战场兵种构成档次） */
  tech: number;
}

export const KINGDOMS: KingdomDef[] = [
  { id: 'chi', name: '赤霄', color: '#c0392b', colorLight: '#e8887d', ruler: '炎帝', provinces: ['guanzhong', 'hexi', 'shuofeng', 'jiannan'], aggression: 0.62, tech: 2 },
  { id: 'cang', name: '苍澜', color: '#2e7d9c', colorLight: '#7ec8e0', ruler: '澜王', provinces: ['jiangdong', 'huainan', 'hedong', 'liaodong'], aggression: 0.5, tech: 2 },
  { id: 'xuan', name: '玄岚', color: '#9b59b6', colorLight: '#c9a0e8', ruler: '岚主', provinces: ['yunzhong', 'hanhai'], aggression: 0.44, tech: 1 },
  { id: 'zhu', name: '朱明', color: '#e67e22', colorLight: '#f5b04c', ruler: '明公', provinces: ['lingnan', 'jiaozhi', 'jingxiang'], aggression: 0.4, tech: 1 },
];

/** 年号库（新纪元随机取一，循环不复用直至枯竭） */
export const ERA_NAMES = ['天启', '永安', '建武', '景和', '隆熙', '延祚', '乾元', '泰始', '光启', '神武', '端拱', '至德', '广顺', '景炎', '嘉禾', '黄初'];

/** 名将姓名库 */
export const GENERAL_SURNAMES = ['赵', '钱', '孙', '李', '周', '吴', '郑', '王', '冯', '陈', '萧', '杨', '慕容', '尉迟', '诸葛', '司马', '上官', '东方', '独孤', '令狐', '夏侯', '皇甫', '长孙', '宇文'];
export const GENERAL_GIVEN = ['云起', '承风', '破军', '惊鸿', '无忌', '镇岳', '玄策', '凌霄', '定边', '安世', '崇文', '尚武', '靖安', '怀远', '明彻', '铁衣', '长风', '归鸿', '振鹭', '景略', '仲坚', '伯约'];

/** 风物事件文案（丰年/灾异/贤士/民变） */
export const FLAVOR_EVENTS = {
  harvest: ['风调雨顺，{p}五谷丰登', '{p}仓廪充实，流民归附', '{p}商旅络绎，市井繁华'],
  plague: ['{p}大疫，民庶凋敝', '{p}蝗灾过境，禾稼尽毁', '{p}洪涝泛溢，庐舍漂没'],
  sage: ['贤士出山，辅佐{f}', '{f}广纳贤才，国力日盛'],
  unrest: ['{p}民变骤起，官军弹压', '{p}盗匪横行，商路断绝'],
} as const;

/** 汉字数字（纪年） */
const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
export function cnYear(n: number): string {
  if (n <= 0) return CN_NUM[0]!;
  if (n < 10) return CN_NUM[n]!;
  if (n === 10) return '十';
  if (n < 20) return `十${CN_NUM[n % 10]!}`;
  const tens = Math.floor(n / 10), ones = n % 10;
  return ones === 0 ? `${CN_NUM[tens]!}十` : `${CN_NUM[tens]!}十${CN_NUM[ones]!}`;
}

export const SEASON_NAMES = ['春', '夏', '秋', '冬'] as const;

/** 战场兵种构成（按军械档次：tech 0/1/2/3 → 越高越精锐） */
export const ARMY_TIERS: string[][] = [
  ['swordsman', 'archer', 'pikeman'],
  ['swordsman', 'archer', 'pikeman', 'knight', 'crossbow'],
  ['heavyInfantry', 'archer', 'pikeman', 'knight', 'mage', 'crossbow'],
  ['heavyInfantry', 'longbow', 'legionary', 'heavyCavalry', 'mage', 'priest', 'sniper'],
];
