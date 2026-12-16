import Phaser from 'phaser';

/**
 * Open Duelyst 精灵库（CC0）—— 运行时加载多页图集 + 清单。
 * 帧名约定：dw:<unitType>:<anim>:<idx>，注册到对应页纹理。
 * 加载失败（离线/缺页）时静默回退到程序化"彩圆白字"渲染。
 */
export type AnimName = 'idle' | 'run' | 'attack' | 'death';

export interface FrameDef {
  p: number; x: number; y: number; w: number; h: number;
  dx: number; dy: number;
}

export interface UnitSpriteDef {
  /** 显示高度（世界像素） */
  h: number;
  /** 显示缩放（烘焙 1.25x → ~0.8；大体积兵种触顶更低） */
  sc: number;
  anims: Partial<Record<AnimName, { f: FrameDef[]; fps: number }>>;
}

interface Manifest {
  pages: string[];
  size: [number, number];
  units: Record<string, UnitSpriteDef>;
}

export class SpriteLib {
  ready = false;
  failed = false;
  pages: Phaser.Textures.Texture[] = [];
  units: Record<string, UnitSpriteDef> = {};

  static async load(scene: Phaser.Scene): Promise<SpriteLib | null> {
    const lib = new SpriteLib();
    try {
      const res = await fetch('assets/duelyst.json', { cache: 'force-cache' });
      if (!res.ok) throw new Error(`manifest ${res.status}`);
      const manifest = (await res.json()) as Manifest;
      const imgs = await Promise.all(manifest.pages.map((p, i) => new Promise<HTMLImageElement>((ok, err) => {
        const img = new Image();
        img.onload = () => ok(img);
        img.onerror = () => err(new Error(`page ${i}`));
        img.src = `assets/${p}`;
      })));
      manifest.pages.forEach((p, i) => {
        const key = `dw:${i}`;
        if (scene.textures.exists(key)) scene.textures.remove(key);
        lib.pages[i] = scene.textures.addImage(key, imgs[i]!)!;
      });
      for (const [type, def] of Object.entries(manifest.units)) {
        lib.units[type] = def;
        for (const [anim, ad] of Object.entries(def.anims)) {
          ad!.f.forEach((fr, k) => {
            lib.pages[fr.p]!.add(`dw:${type}:${anim}:${k}`, 0, fr.x, fr.y, fr.w, fr.h);
          });
        }
      }
      lib.ready = true;
      return lib;
    } catch (e) {
      console.warn('精灵库加载失败，回退程序化渲染', e);
      lib.failed = true;
      return null;
    }
  }

  /** 帧纹理键（页 key） */
  pageKey(p: number): string {
    return `dw:${p}`;
  }

  frameName(type: string, anim: AnimName, idx: number): string | null {
    const def = this.units[type]?.anims[anim];
    if (!def || def.f.length === 0) return null;
    return `dw:${type}:${anim}:${idx % def.f.length}`;
  }

  animOf(type: string, anim: AnimName): { f: FrameDef[]; fps: number } | null {
    return this.units[type]?.anims[anim] ?? null;
  }

  has(type: string): boolean {
    return !!this.units[type];
  }
}
