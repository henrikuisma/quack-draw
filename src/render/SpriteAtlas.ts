export type FxClipKind = 'muzzle' | 'duck_hit' | 'miss_puff';

export interface PixelSpriteAtlas {
  ducks: {
    classic: [HTMLImageElement, HTMLImageElement];
    golden: [HTMLImageElement, HTMLImageElement];
    bandit: [HTMLImageElement, HTMLImageElement];
  };
  props: {
    crate: HTMLImageElement;
    barrel: HTMLImageElement;
    cactus: HTMLImageElement;
    cylinder: HTMLImageElement;
    cartridge: HTMLImageElement;
  };
  fx: Record<FxClipKind, HTMLImageElement[]>;
  parallax: {
    sky: HTMLImageElement;
    clouds: HTMLImageElement;
    farMesa: HTMLImageElement;
    midRidge: HTMLImageElement;
  };
}

function loadPixelImage(src: string): HTMLImageElement {
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
  return img;
}

function loadFxSequence(prefix: FxClipKind, frameCount: number): HTMLImageElement[] {
  const frames: HTMLImageElement[] = [];
  for (let i = 0; i < frameCount; i += 1) {
    const idx = String(i).padStart(2, '0');
    frames.push(loadPixelImage(`/assets/pixel/fx/${prefix}-${idx}.png`));
  }
  return frames;
}

export function isImageReady(img: HTMLImageElement | undefined): img is HTMLImageElement {
  return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
}

/**
 * Loads the 16-bit retro Wild West pixel-art sprites, FX sequences, and parallax layers.
 */
export function createPixelSpriteAtlas(): PixelSpriteAtlas {
  return {
    ducks: {
      classic: [
        loadPixelImage('/assets/pixel/ducks/classic-0.png'),
        loadPixelImage('/assets/pixel/ducks/classic-1.png'),
      ],
      golden: [
        loadPixelImage('/assets/pixel/ducks/golden-0.png'),
        loadPixelImage('/assets/pixel/ducks/golden-1.png'),
      ],
      bandit: [
        loadPixelImage('/assets/pixel/ducks/bandit-0.png'),
        loadPixelImage('/assets/pixel/ducks/bandit-1.png'),
      ],
    },
    props: {
      crate: loadPixelImage('/assets/pixel/props/crate.png'),
      barrel: loadPixelImage('/assets/pixel/props/barrel.png'),
      cactus: loadPixelImage('/assets/pixel/props/cactus.png'),
      cylinder: loadPixelImage('/assets/pixel/props/cylinder.png'),
      cartridge: loadPixelImage('/assets/pixel/props/cartridge.png'),
    },
    fx: {
      muzzle: loadFxSequence('muzzle', 5),
      duck_hit: loadFxSequence('duck_hit', 5),
      miss_puff: loadFxSequence('miss_puff', 5),
    },
    parallax: {
      sky: loadPixelImage('/assets/pixel/parallax/sky.png'),
      clouds: loadPixelImage('/assets/pixel/parallax/clouds.png'),
      farMesa: loadPixelImage('/assets/pixel/parallax/far_mesa.png'),
      midRidge: loadPixelImage('/assets/pixel/parallax/mid_ridge.png'),
    },
  };
}
