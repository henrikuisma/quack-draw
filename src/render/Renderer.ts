import { HAND_SKELETON_CONNECTIONS } from '../cv/HandTracker';
import { getComboMultiplier, RAIL_Y_BY_LAYER } from '../game/GameEngine';
import {
  createPixelSpriteAtlas,
  isImageReady,
  type PixelSpriteAtlas,
} from './SpriteAtlas';
import type {
  CoverProp,
  DuckEntity,
  FloatingPopup,
  FxBurst,
  GameSnapshot,
  HandBadgeState,
  HandStateSnapshot,
  Particle,
  RailLayer,
  TrackingFrame,
} from '../types';

export interface RenderOptions {
  videoElement: HTMLVideoElement | null;
  mouseFallbackActive: boolean;
  mouseAim: { x: number; y: number } | null;
  aimSensitivity: number;
}

const BADGE_COLORS: Record<HandBadgeState | 'NO HAND', { bg: string; fg: string; border: string }> = {
  READY: { bg: '#163b29', fg: '#7ae582', border: '#38b000' },
  RECOIL: { bg: '#4f2208', fg: '#ffba49', border: '#ff7b00' },
  RELOAD: { bg: '#0c3347', fg: '#72efdd', border: '#00b4d8' },
  EMPTY: { bg: '#4a1118', fg: '#ff758f', border: '#e63946' },
  'NO GUN': { bg: '#3b2c1a', fg: '#e9c46a', border: '#b07d3c' },
  'NO HAND': { bg: '#2b241d', fg: '#cbb9a4', border: '#6c584c' },
};

/**
 * 16-bit retro Wild West Canvas 2D renderer using nearest-neighbor pixel-art
 * sprites, FX frame sequences, and periodic desert parallax layers.
 */
export class Renderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly atlas: PixelSpriteAtlas;
  private width = 1280;
  private height = 720;

  public constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D rendering context.');
    }
    this.ctx = ctx;
    this.atlas = createPixelSpriteAtlas();
    this.resize();
  }

  public resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = Math.max(320, Math.round(rect.width || window.innerWidth));
    const cssHeight = Math.max(240, Math.round(rect.height || window.innerHeight));

    this.width = cssWidth;
    this.height = cssHeight;

    const targetW = Math.round(cssWidth * dpr);
    const targetH = Math.round(cssHeight * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  public render(game: GameSnapshot, tracking: TrackingFrame, options: RenderOptions): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const pxUnit = Math.max(2, Math.round(Math.min(w, h) / 240));

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);

    const shakeX = Math.round(game.shakeOffsetX * w);
    const shakeY = Math.round(game.shakeOffsetY * h);

    ctx.save();
    ctx.translate(shakeX, shakeY);

    this.drawPixelParallaxBackdrop(ctx, w, h, game.elapsedMs, pxUnit);

    // Layer 0 (Back rail): Fast Golden Ducks & distant Classics
    this.drawRailDucks(ctx, w, h, game.ducks, 0, game.elapsedMs);
    this.drawPixelWaterAndRail(ctx, w, h, 0, game.railScrollOffsets[0], pxUnit);

    // Layer 1 (Mid rail): Classic Yellow Ducks
    this.drawRailDucks(ctx, w, h, game.ducks, 1, game.elapsedMs);
    this.drawPixelWaterAndRail(ctx, w, h, 1, game.railScrollOffsets[1], pxUnit);

    // Bandit Ducks emerge from behind foreground crates & barrels
    this.drawBanditDucks(ctx, w, h, game.ducks, game.elapsedMs);
    this.drawCoverProps(ctx, w, h, game.coverProps);

    // Layer 2 (Front rail): Large Classic Ducks
    this.drawRailDucks(ctx, w, h, game.ducks, 2, game.elapsedMs);
    this.drawPixelWaterAndRail(ctx, w, h, 2, game.railScrollOffsets[2], pxUnit);

    // Wooden booth columns, striped awning marquee & pixel bulbs
    this.drawBoothFrame(ctx, w, h, game.elapsedMs, pxUnit);

    // Pixel FX bursts, crisp square pixel particles, floating score popups
    this.drawFxBursts(ctx, w, h, game.fxBursts);
    this.drawPixelParticles(ctx, w, h, game.particles, pxUnit);
    this.drawPopups(ctx, w, h, game.popups);

    ctx.restore();

    // Crosshair reticles sit crisply above the gallery without screen shake blur.
    this.drawReticles(ctx, w, h, tracking, options);

    // Bottom wooden stall counter with score plaque & 16-bit rotating revolver cylinders.
    this.drawBottomHud(ctx, w, h, game, tracking, pxUnit);

    // Top-left corner PiP webcam preview with hand skeleton, aim box & thumb reload vector.
    this.drawPipWebcamDebug(ctx, w, h, tracking, options);

    ctx.restore();
  }

  private drawPixelParallaxBackdrop(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    elapsedMs: number,
    pxUnit: number,
  ): void {
    ctx.imageSmoothingEnabled = false;
    const stageH = Math.ceil(h * 0.84);
    const { sky, clouds, farMesa, midRidge } = this.atlas.parallax;

    if (isImageReady(sky)) {
      ctx.drawImage(sky, 0, 0, w, stageH);
    } else {
      ctx.fillStyle = '#7a2a26';
      ctx.fillRect(0, 0, w, stageH);
    }

    // Seamless periodic drifting 16-bit sunset clouds
    if (isImageReady(clouds)) {
      const cloudShift = Math.round(((elapsedMs * 0.008) % w + w) % w);
      ctx.drawImage(clouds, -cloudShift, 0, w, stageH);
      ctx.drawImage(clouds, w - cloudShift, 0, w, stageH);
    }

    if (isImageReady(farMesa)) {
      ctx.drawImage(farMesa, 0, 0, w, stageH);
    }

    if (isImageReady(midRidge)) {
      ctx.drawImage(midRidge, 0, 0, w, stageH);
    }

    // Crisp 16-bit Saguaro cacti perched along the desert horizon
    if (isImageReady(this.atlas.props.cactus)) {
      const cactus = this.atlas.props.cactus;
      const scaleLeft = Math.max(2, Math.round((Math.min(w, h) * 0.145) / cactus.naturalHeight));
      const scaleRight = Math.max(2, Math.round((Math.min(w, h) * 0.165) / cactus.naturalHeight));
      const lw = cactus.naturalWidth * scaleLeft;
      const lh = cactus.naturalHeight * scaleLeft;
      const rw = cactus.naturalWidth * scaleRight;
      const rh = cactus.naturalHeight * scaleRight;
      ctx.drawImage(cactus, Math.round(w * 0.12 - lw * 0.5), Math.round(h * 0.43 - lh * 0.82), lw, lh);
      ctx.drawImage(cactus, Math.round(w * 0.86 - rw * 0.5), Math.round(h * 0.42 - rh * 0.82), rw, rh);
    }

    // Subtle weathered wooden carnival backboard plank seams
    const plankCount = 16;
    const plankW = w / plankCount;
    ctx.fillStyle = 'rgba(26, 18, 24, 0.2)';
    for (let i = 1; i < plankCount; i += 1) {
      ctx.fillRect(Math.round(i * plankW), Math.round(h * 0.12), Math.max(2, pxUnit - 1), Math.round(h * 0.7));
    }

    // Carnival triangular pixel pennant bunting draped beneath the marquee
    const sway = Math.round(Math.sin(elapsedMs * 0.0022) * pxUnit);
    const pennantColors = ['#c7222b', '#ffd83b', '#36a2a8', '#fff5e1'];
    const segments = 14;
    ctx.strokeStyle = '#1a1218';
    ctx.lineWidth = Math.max(2, pxUnit);
    ctx.beginPath();
    ctx.moveTo(w * 0.04, h * 0.155);
    ctx.quadraticCurveTo(w * 0.5, h * 0.215 + sway, w * 0.96, h * 0.155);
    ctx.stroke();

    for (let i = 1; i < segments; i += 1) {
      const t = i / segments;
      const px = Math.round(w * (0.04 + 0.92 * t));
      const py = Math.round(h * 0.155 + 4 * t * (1 - t) * (h * 0.03 + sway * 0.5));
      const flagW = Math.round(w * 0.026);
      const flagH = Math.round(h * 0.038);
      ctx.fillStyle = '#1a1218';
      ctx.beginPath();
      ctx.moveTo(px - flagW * 0.5 - 2, py - 1);
      ctx.lineTo(px + flagW * 0.5 + 2, py - 1);
      ctx.lineTo(px, py + flagH + 3);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = pennantColors[i % pennantColors.length] ?? '#ffd83b';
      ctx.beginPath();
      ctx.moveTo(px - flagW * 0.5, py);
      ctx.lineTo(px + flagW * 0.5, py);
      ctx.lineTo(px, py + flagH);
      ctx.closePath();
      ctx.fill();
    }
  }

  private drawPixelWaterAndRail(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    layer: RailLayer,
    scrollOffset: number,
    pxUnit: number,
  ): void {
    const railBaseY = Math.round(RAIL_Y_BY_LAYER[layer] * h);
    const waveTopY = railBaseY + [18, 22, 26][layer]!;
    const waveAmp = [6, 8, 10][layer]!;
    const waveLength = [68, 86, 108][layer]!;
    const waterHeight = [30, 38, 48][layer]!;
    const step = Math.max(4, pxUnit * 2);

    const deepWater = ['#154552', '#175763', '#134c5c'][layer]!;
    const midWater = ['#1f6f78', '#26848c', '#1e7685'][layer]!;
    const foamColor = ['#8ee0d8', '#aef0e8', '#e2fcf7'][layer]!;
    const phasePx = scrollOffset * waveLength * 4;

    // Stepped 16-bit pixel carnival wave columns
    for (let x = 0; x < w; x += step) {
      const rawY = waveTopY + Math.sin(((x + phasePx) / waveLength) * Math.PI * 2) * waveAmp;
      const snappedY = Math.round(rawY / pxUnit) * pxUnit;
      const colH = Math.max(pxUnit * 2, waveTopY + waterHeight - snappedY);

      // 1px dark pixel outline above crest
      ctx.fillStyle = '#1a1218';
      ctx.fillRect(x, snappedY - pxUnit, step, pxUnit);

      // Crisp pixel foam cap
      ctx.fillStyle = foamColor;
      ctx.fillRect(x, snappedY, step, pxUnit);

      // Mid turquoise body
      ctx.fillStyle = midWater;
      ctx.fillRect(x, snappedY + pxUnit, step, Math.max(pxUnit, colH - pxUnit * 3));

      // Deep shaded trough at bottom
      ctx.fillStyle = deepWater;
      ctx.fillRect(x, snappedY + colH - pxUnit * 2, step, pxUnit * 2);
    }

    // Pixel-beveled wooden rail timber beneath each water trough
    const beamY = Math.round((waveTopY + waterHeight * 0.56) / pxUnit) * pxUnit;
    const beamH = Math.max(pxUnit * 4, [14, 18, 24][layer]!);

    ctx.fillStyle = '#1a1218';
    ctx.fillRect(0, beamY - pxUnit, w, beamH + pxUnit * 2);

    ctx.fillStyle = layer === 0 ? '#824c24' : layer === 1 ? '#965933' : '#a86936';
    ctx.fillRect(0, beamY, w, pxUnit * 2);

    ctx.fillStyle = layer === 0 ? '#593015' : layer === 1 ? '#6b3b1e' : '#7c4521';
    ctx.fillRect(0, beamY + pxUnit * 2, w, Math.max(pxUnit, beamH - pxUnit * 3));

    ctx.fillStyle = '#3d2114';
    ctx.fillRect(0, beamY + beamH - pxUnit, w, pxUnit);

    // Scrolling square brass pixel rivets
    const rivetSpacing = [72, 92, 118][layer]!;
    const rivetShift = ((scrollOffset * rivetSpacing * 4) % rivetSpacing + rivetSpacing) % rivetSpacing;
    const rivetSize = Math.max(4, pxUnit * 2);
    const rivetY = Math.round(beamY + (beamH - rivetSize) * 0.5);

    for (let rx = -rivetShift; rx < w + rivetSpacing; rx += rivetSpacing) {
      const ix = Math.round(rx);
      ctx.fillStyle = '#1a1218';
      ctx.fillRect(ix - 1, rivetY - 1, rivetSize + 2, rivetSize + 2);
      ctx.fillStyle = '#e8b43c';
      ctx.fillRect(ix, rivetY, rivetSize, rivetSize);
      ctx.fillStyle = '#fff4b8';
      ctx.fillRect(ix, rivetY, Math.max(2, pxUnit), Math.max(2, pxUnit));
    }
  }

  private drawRailDucks(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    ducks: ReadonlyArray<DuckEntity>,
    layer: RailLayer,
    elapsedMs: number,
  ): void {
    for (const duck of ducks) {
      if (duck.kind !== 'bandit' && duck.layer === layer) {
        this.drawDuck(ctx, w, h, duck, elapsedMs);
      }
    }
  }

  private drawBanditDucks(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    ducks: ReadonlyArray<DuckEntity>,
    elapsedMs: number,
  ): void {
    for (const duck of ducks) {
      if (duck.kind === 'bandit') {
        this.drawDuck(ctx, w, h, duck, elapsedMs);
      }
    }
  }

  private drawDuck(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    duck: DuckEntity,
    elapsedMs: number,
  ): void {
    const cx = Math.round(duck.x * w);
    const cy = Math.round(duck.y * h);
    const unit = Math.min(w, h) * 0.055 * duck.scale;

    const framePeriod = duck.kind === 'golden' ? 160 : duck.kind === 'bandit' ? 260 : 240;
    const frameIdx = Math.floor((elapsedMs + duck.id * 90) / framePeriod) % 2;
    const spritePair = this.atlas.ducks[duck.kind];
    const sprite = spritePair[frameIdx as 0 | 1];

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(cx, cy);

    // Pixel wooden carnival target stick beneath the duck
    const stickW = Math.max(6, Math.round(unit * 0.24));
    const stickH = Math.round(unit * 0.95);
    ctx.fillStyle = '#1a1218';
    ctx.fillRect(-Math.round(stickW * 0.5) - 2, Math.round(unit * 0.45), stickW + 4, stickH);
    ctx.fillStyle = '#6b3b1e';
    ctx.fillRect(-Math.round(stickW * 0.5), Math.round(unit * 0.45), stickW, stickH);
    ctx.fillStyle = '#a86936';
    ctx.fillRect(-Math.round(stickW * 0.5), Math.round(unit * 0.45), Math.max(2, Math.round(stickW * 0.35)), stickH);

    // Backward hinge flip animation when hit
    if (duck.hit) {
      const hingeY = Math.round(unit * 0.55);
      const flipCos = Math.max(0.06, Math.cos(duck.hitFlipProgress * Math.PI * 0.52));
      ctx.translate(0, hingeY);
      ctx.scale(1, flipCos);
      ctx.translate(0, -hingeY);
      ctx.globalAlpha = Math.max(0.2, 1 - duck.hitFlipProgress * 0.65);
    }

    ctx.scale(duck.facing, 1);

    if (isImageReady(sprite)) {
      const targetW = Math.round(unit * (duck.kind === 'bandit' ? 2.55 : 2.38));
      const targetH = Math.round((targetW * sprite.naturalHeight) / sprite.naturalWidth);
      const drawY =
        duck.kind === 'bandit'
          ? -Math.round(targetH * 0.6)
          : duck.kind === 'golden'
            ? -Math.round(targetH * 0.58)
            : -Math.round(targetH * 0.54);
      ctx.drawImage(sprite, -Math.round(targetW * 0.5), drawY, targetW, targetH);
    } else {
      // Fallback block during initial image decode
      ctx.fillStyle = duck.kind === 'golden' ? '#ffd83b' : '#f2b626';
      ctx.fillRect(-Math.round(unit * 0.8), -Math.round(unit * 0.6), Math.round(unit * 1.6), Math.round(unit * 1.1));
    }

    ctx.restore();
  }

  private drawCoverProps(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    props: ReadonlyArray<CoverProp>,
  ): void {
    const baseSize = Math.min(w, h) * 0.125;
    ctx.save();
    ctx.imageSmoothingEnabled = false;

    for (const prop of props) {
      const cx = Math.round(prop.x * w);
      const topY = Math.round(prop.y * h - baseSize * 0.22);
      const sprite = prop.kind === 'crate' ? this.atlas.props.crate : this.atlas.props.barrel;

      if (isImageReady(sprite)) {
        const drawH = Math.round(baseSize * 1.05);
        const drawW = Math.round((drawH * sprite.naturalWidth) / sprite.naturalHeight);
        ctx.drawImage(sprite, cx - Math.round(drawW * 0.5), topY, drawW, drawH);
      } else {
        ctx.fillStyle = '#824c24';
        ctx.fillRect(cx - Math.round(baseSize * 0.5), topY, Math.round(baseSize), Math.round(baseSize));
      }
    }

    ctx.restore();
  }

  private drawBoothFrame(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    elapsedMs: number,
    pxUnit: number,
  ): void {
    const postW = Math.max(20, Math.round(w * 0.036));
    const headerH = Math.max(58, Math.round(h * 0.115));

    // Pixel-beveled wooden side columns
    const drawPost = (x: number) => {
      ctx.fillStyle = '#1a1218';
      ctx.fillRect(x, 0, postW, Math.round(h * 0.82));
      ctx.fillStyle = '#4f2814';
      ctx.fillRect(x + pxUnit, 0, postW - pxUnit * 2, Math.round(h * 0.82));
      ctx.fillStyle = '#7c4521';
      ctx.fillRect(x + pxUnit * 2, 0, Math.max(pxUnit, Math.round(postW * 0.35)), Math.round(h * 0.82));
      ctx.fillStyle = '#a86936';
      ctx.fillRect(x + pxUnit * 2, 0, pxUnit, Math.round(h * 0.82));
    };

    drawPost(0);
    drawPost(w - postW);

    // Striped 16-bit carnival awning tabs under the top fascia
    const stripeCount = 18;
    const stripeW = Math.ceil(w / stripeCount);
    const scallopY = headerH;
    const scallopH = Math.max(12, Math.round(h * 0.024));
    for (let i = 0; i < stripeCount; i += 1) {
      const sx = i * stripeW;
      const isRed = i % 2 === 0;
      ctx.fillStyle = '#1a1218';
      ctx.fillRect(sx, scallopY, stripeW, scallopH + pxUnit);
      ctx.fillStyle = isRed ? '#b8252a' : '#fff5e1';
      ctx.fillRect(sx + 1, scallopY, stripeW - 2, scallopH - pxUnit);
      ctx.fillStyle = isRed ? '#78121a' : '#d6c29e';
      ctx.fillRect(sx + 1, scallopY + scallopH - pxUnit, stripeW - 2, pxUnit);
    }

    // Top timber marquee board
    ctx.fillStyle = '#1a1218';
    ctx.fillRect(0, 0, w, headerH + pxUnit);
    ctx.fillStyle = '#593015';
    ctx.fillRect(pxUnit, pxUnit, w - pxUnit * 2, headerH - pxUnit);
    ctx.fillStyle = '#824c24';
    ctx.fillRect(pxUnit, pxUnit, w - pxUnit * 2, pxUnit * 2);
    ctx.fillStyle = '#3d2114';
    ctx.fillRect(pxUnit, headerH - pxUnit * 2, w - pxUnit * 2, pxUnit * 2);

    // Brass pixel trim border
    ctx.strokeStyle = '#e8b43c';
    ctx.lineWidth = Math.max(2, pxUnit);
    ctx.strokeRect(
      Math.round(postW * 0.6),
      8,
      Math.round(w - postW * 1.2),
      headerH - 16,
    );

    // Chasing warm square pixel marquee bulbs
    const bulbCount = Math.max(12, Math.floor(w / 62));
    const bulbStep = (w - postW * 2) / bulbCount;
    const activePhase = Math.floor(elapsedMs / 280) % 2;
    const bulbSize = Math.max(6, pxUnit * 2);
    for (let i = 0; i <= bulbCount; i += 1) {
      const bx = Math.round(postW + i * bulbStep - bulbSize * 0.5);
      const by = Math.round(headerH - 10 - bulbSize * 0.5);
      const lit = i % 2 === activePhase;
      if (lit) {
        ctx.fillStyle = 'rgba(255, 224, 102, 0.32)';
        ctx.fillRect(bx - pxUnit, by - pxUnit, bulbSize + pxUnit * 2, bulbSize + pxUnit * 2);
      }
      ctx.fillStyle = '#1a1218';
      ctx.fillRect(bx - 1, by - 1, bulbSize + 2, bulbSize + 2);
      ctx.fillStyle = lit ? '#fff8c9' : '#7a5828';
      ctx.fillRect(bx, by, bulbSize, bulbSize);
    }

    // Centered Wild West arcade marquee title
    const signFontSize = Math.max(20, Math.min(34, Math.round(headerH * 0.46)));
    ctx.save();
    ctx.font = `900 ${signFontSize}px "Rockwell", "Georgia", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#1a1218';
    ctx.fillText('★  QUACK DRAW  ★', Math.round(w * 0.5) + 3, Math.round(headerH * 0.44) + 3);
    ctx.fillStyle = '#ffe047';
    ctx.fillText('★  QUACK DRAW  ★', Math.round(w * 0.5), Math.round(headerH * 0.44));
    ctx.restore();
  }

  private drawFxBursts(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    bursts: ReadonlyArray<FxBurst>,
  ): void {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    const baseSize = Math.min(w, h) * 0.22;

    for (const burst of bursts) {
      const frames = this.atlas.fx[burst.kind];
      if (!frames || frames.length === 0) {
        continue;
      }
      const progress = Math.max(0, Math.min(0.999, burst.ageMs / burst.durationMs));
      const frameIndex = Math.floor(progress * frames.length);
      const frame = frames[frameIndex];
      if (!isImageReady(frame)) {
        continue;
      }
      const size = Math.round(baseSize * burst.scale);
      const cx = Math.round(burst.x * w);
      const cy = Math.round(burst.y * h);
      ctx.drawImage(frame, cx - Math.round(size * 0.5), cy - Math.round(size * 0.5), size, size);
    }

    ctx.restore();
  }

  private drawPixelParticles(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    particles: ReadonlyArray<Particle>,
    pxUnit: number,
  ): void {
    for (const p of particles) {
      // Skip procedural smoke blobs since the pixel muzzle FX renders smoke frames crisply.
      if (p.kind === 'smoke') {
        continue;
      }
      const px = Math.round(p.x * w);
      const py = Math.round(p.y * h);
      const size = Math.max(pxUnit * 2, Math.round((p.radius * 1.1) / pxUnit) * pxUnit);

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, p.alpha));
      ctx.fillStyle = '#1a1218';
      ctx.fillRect(px - Math.round(size * 0.5) - 1, py - Math.round(size * 0.5) - 1, size + 2, size + 2);
      ctx.fillStyle = p.color;
      ctx.fillRect(px - Math.round(size * 0.5), py - Math.round(size * 0.5), size, size);
      ctx.restore();
    }
  }

  private drawPopups(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    popups: ReadonlyArray<FloatingPopup>,
  ): void {
    for (const popup of popups) {
      const progress = popup.ageMs / popup.lifeMs;
      const alpha = progress < 0.7 ? 1 : Math.max(0, (1 - progress) / 0.3);
      const popScale = progress < 0.14 ? 0.75 + (progress / 0.14) * 0.35 : 1.05 - progress * 0.08;
      const px = Math.round(popup.x * w);
      const py = Math.round(popup.y * h);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(px, py);
      ctx.scale(popup.scale * popScale, popup.scale * popScale);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const mainSize = Math.max(18, Math.round(Math.min(w, h) * 0.036));
      ctx.font = `900 ${mainSize}px "Rockwell", "Georgia", serif`;
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#1a1218';
      ctx.strokeText(popup.text, 0, 0);
      ctx.fillStyle = popup.color;
      ctx.fillText(popup.text, 0, 0);

      if (popup.subtext) {
        const subSize = Math.max(12, Math.round(mainSize * 0.56));
        ctx.font = `800 ${subSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#1a1218';
        ctx.strokeText(popup.subtext, 0, mainSize * 0.82);
        ctx.fillStyle = '#ffe047';
        ctx.fillText(popup.subtext, 0, mainSize * 0.82);
      }

      ctx.restore();
    }
  }

  private drawReticles(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    tracking: TrackingFrame,
    options: RenderOptions,
  ): void {
    const activeHands: HandStateSnapshot[] = [];
    if (tracking.hands.right.active) {
      activeHands.push(tracking.hands.right);
    }
    if (tracking.hands.left.active) {
      activeHands.push(tracking.hands.left);
    }

    for (const hand of activeHands) {
      const accent = hand.id === 'right' ? '#ffe047' : '#72efdd';
      const x = Math.round(hand.aimX * w);
      const y = Math.round(hand.aimY * h);
      const lx = Math.round(hand.lookbackAimX * w);
      const ly = Math.round(hand.lookbackAimY * h);

      if (Math.hypot(x - lx, y - ly) > 7) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(lx, ly);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.55;
        ctx.fillRect(lx - 3, ly - 3, 6, 6);
        ctx.restore();
      }

      const recoilExpand = hand.muzzleFlashRemainingMs > 0 ? 8 : 0;
      const radius = 20 + recoilExpand;
      const ringColor =
        hand.badge === 'EMPTY'
          ? '#ff4d6d'
          : hand.badge === 'RELOAD'
            ? '#48cae4'
            : hand.badge === 'NO GUN'
              ? '#c8b6a6'
              : accent;

      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = hand.isGunPose ? 0.98 : 0.44;

      // Crisp pixel-styled Western arcade reticle
      ctx.strokeStyle = '#1a1218';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 3;
      if (hand.badge === 'EMPTY' || hand.badge === 'NO GUN') {
        ctx.setLineDash([6, 5]);
      }
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      if (hand.badge === 'RELOAD') {
        ctx.strokeStyle = '#90e0ef';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(0, 0, radius + 6, -Math.PI * 0.5, -Math.PI * 0.5 + hand.reloadProgress * Math.PI * 2);
        ctx.stroke();
      }

      const notchIn = radius * 0.45;
      const notchOut = radius + 9;
      ctx.strokeStyle = '#1a1218';
      ctx.lineWidth = 5;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(dx * notchIn, dy * notchIn);
        ctx.lineTo(dx * notchOut, dy * notchOut);
        ctx.stroke();
      }
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 2.5;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(dx * notchIn, dy * notchIn);
        ctx.lineTo(dx * notchOut, dy * notchOut);
        ctx.stroke();
      }

      // Square center pixel sight bead
      ctx.fillStyle = '#1a1218';
      ctx.fillRect(-4, -4, 8, 8);
      ctx.fillStyle = '#fffbe0';
      ctx.fillRect(-2, -2, 4, 4);

      if (activeHands.length > 1) {
        ctx.font = '800 11px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = ringColor;
        ctx.fillText(hand.id === 'right' ? 'R' : 'L', 0, radius + 20);
      }

      ctx.restore();
    }

    if (options.mouseFallbackActive && options.mouseAim && activeHands.length === 0) {
      const mx = Math.round(options.mouseAim.x * w);
      const my = Math.round(options.mouseAim.y * h);
      ctx.save();
      ctx.translate(mx, my);
      ctx.strokeStyle = '#1a1218';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#ffe047';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#fffbe0';
      ctx.fillRect(-2, -2, 4, 4);
      ctx.restore();
    }
  }

  private drawBottomHud(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    game: GameSnapshot,
    tracking: TrackingFrame,
    pxUnit: number,
  ): void {
    const counterY = Math.round(h * 0.805);
    const counterH = h - counterY;

    // 16-bit pixel-beveled wooden shooting stall counter
    ctx.fillStyle = '#1a1218';
    ctx.fillRect(0, counterY - pxUnit, w, pxUnit);
    ctx.fillStyle = '#a86936';
    ctx.fillRect(0, counterY, w, pxUnit * 2);
    ctx.fillStyle = '#663922';
    ctx.fillRect(0, counterY + pxUnit * 2, w, counterH * 0.45);
    ctx.fillStyle = '#3d2114';
    ctx.fillRect(0, Math.round(counterY + counterH * 0.45), w, counterH);

    // Center Score & Streak Multiplier plaque
    const plaqueW = Math.min(340, Math.round(w * 0.36));
    const plaqueH = Math.min(104, Math.round(counterH * 0.82));
    const plaqueX = Math.round((w - plaqueW) * 0.5);
    const plaqueY = Math.round(counterY + (counterH - plaqueH) * 0.52);

    ctx.save();
    ctx.fillStyle = '#1a1218';
    ctx.fillRect(plaqueX - pxUnit, plaqueY - pxUnit, plaqueW + pxUnit * 2, plaqueH + pxUnit * 2);
    ctx.fillStyle = '#e8b43c';
    ctx.fillRect(plaqueX, plaqueY, plaqueW, plaqueH);
    ctx.fillStyle = '#241410';
    ctx.fillRect(plaqueX + pxUnit, plaqueY + pxUnit, plaqueW - pxUnit * 2, plaqueH - pxUnit * 2);

    const multiplier = getComboMultiplier(game.combo);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = '#d6b68a';
    ctx.font = '800 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('SCORE', Math.round(w * 0.5 - plaqueW * 0.22), Math.round(plaqueY + plaqueH * 0.26));

    const scoreFont = Math.max(22, Math.min(34, Math.round(plaqueH * 0.36)));
    ctx.fillStyle = '#fff8c9';
    ctx.font = `900 ${scoreFont}px "Rockwell", "Georgia", serif`;
    ctx.fillText(
      game.score.toLocaleString(),
      Math.round(w * 0.5 - plaqueW * 0.22),
      Math.round(plaqueY + plaqueH * 0.62),
    );

    // Divider
    ctx.fillStyle = 'rgba(232, 180, 60, 0.4)';
    ctx.fillRect(Math.round(w * 0.5 + plaqueW * 0.06), plaqueY + 12, 2, plaqueH - 24);

    // Streak multiplier readout
    const streakCenterX = Math.round(w * 0.5 + plaqueW * 0.28);
    ctx.fillStyle = '#d6b68a';
    ctx.font = '800 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('STREAK', streakCenterX, Math.round(plaqueY + plaqueH * 0.24));

    ctx.fillStyle = multiplier >= 3 ? '#ff9c38' : multiplier >= 2 ? '#ffe047' : '#e6ccb2';
    ctx.font = `900 ${Math.round(scoreFont * 0.92)}px "Rockwell", "Georgia", serif`;
    ctx.fillText(`x${multiplier}`, streakCenterX, Math.round(plaqueY + plaqueH * 0.56));

    const accuracy = game.shotsFired > 0 ? Math.round((game.hits / game.shotsFired) * 100) : 100;
    ctx.fillStyle = '#c8b6a6';
    ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(
      game.combo >= 2
        ? `${game.combo} HIT STREAK`
        : `BEST ${game.bestScore.toLocaleString()} · ${accuracy}%`,
      streakCenterX,
      Math.round(plaqueY + plaqueH * 0.84),
    );
    ctx.restore();

    // 16-bit Pixel Revolver Cylinders per active hand
    const rightActive = tracking.hands.right.active;
    const leftActive = tracking.hands.left.active;
    const cylinderRadius = Math.max(30, Math.min(46, Math.round(counterH * 0.36)));
    const cylinderY = Math.round(counterY + counterH * 0.54);

    if (leftActive) {
      const leftX = Math.max(cylinderRadius + 72, plaqueX - cylinderRadius - 74);
      this.drawPixelRevolverCylinder(ctx, leftX, cylinderY, cylinderRadius, tracking.hands.left, 'LEFT');
    }

    const rightHandToDraw = rightActive || !leftActive ? tracking.hands.right : null;
    if (rightHandToDraw) {
      const rightX = Math.min(w - cylinderRadius - 72, plaqueX + plaqueW + cylinderRadius + 74);
      this.drawPixelRevolverCylinder(ctx, rightX, cylinderY, cylinderRadius, rightHandToDraw, 'RIGHT');
    }
  }

  private drawPixelRevolverCylinder(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    hand: HandStateSnapshot,
    label: string,
  ): void {
    const drumSprite = this.atlas.props.cylinder;
    const shellSprite = this.atlas.props.cartridge;

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(hand.cylinderAngleRad);

    const drumDiameter = radius * 2;
    if (isImageReady(drumSprite)) {
      ctx.drawImage(drumSprite, -radius, -radius, drumDiameter, drumDiameter);
    } else {
      ctx.fillStyle = '#464e63';
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
    }

    // Overlay crisp 16-bit brass cartridge sprites inside loaded chambers
    const chamberOrbit = radius * 0.56;
    const shellSize = Math.max(14, Math.round(radius * 0.54));
    for (let i = 0; i < hand.ammo; i += 1) {
      const angle = -Math.PI * 0.5 + (i * Math.PI * 2) / hand.maxAmmo;
      const hx = Math.round(Math.cos(angle) * chamberOrbit);
      const hy = Math.round(Math.sin(angle) * chamberOrbit);
      if (isImageReady(shellSprite)) {
        ctx.drawImage(
          shellSprite,
          hx - Math.round(shellSize * 0.5),
          hy - Math.round(shellSize * 0.5),
          shellSize,
          shellSize,
        );
      } else {
        ctx.fillStyle = '#e8b43c';
        ctx.fillRect(hx - 4, hy - 4, 8, 8);
      }
    }

    ctx.restore();

    // Top chamber indicator triangle
    ctx.fillStyle = hand.badge === 'EMPTY' ? '#ff4d6d' : '#ffe047';
    ctx.beginPath();
    ctx.moveTo(cx, cy - radius - 2);
    ctx.lineTo(cx - 5, cy - radius - 10);
    ctx.lineTo(cx + 5, cy - radius - 10);
    ctx.closePath();
    ctx.fill();

    // Side status caption beside cylinder
    const isLeftSlot = label === 'LEFT';
    const textX = isLeftSlot ? cx - radius - 12 : cx + radius + 12;
    ctx.textAlign = isLeftSlot ? 'right' : 'left';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = '#f3dfc1';
    ctx.font = '800 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(label, textX, cy - 16);

    ctx.fillStyle = hand.ammo === 0 ? '#ff758f' : '#fff8c9';
    ctx.font = '900 16px "Rockwell", "Georgia", serif';
    ctx.fillText(`${hand.ammo}/${hand.maxAmmo}`, textX, cy + 2);

    const badgeStyle = BADGE_COLORS[hand.badge];
    ctx.fillStyle = badgeStyle.fg;
    ctx.font = '800 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(hand.badge, textX, cy + 19);

    ctx.restore();
  }

  private drawPipWebcamDebug(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    tracking: TrackingFrame,
    options: RenderOptions,
  ): void {
    const pipW = Math.max(180, Math.min(240, Math.round(w * 0.19)));
    const pipH = Math.round((pipW * 9) / 16);
    const pipX = Math.max(18, Math.round(w * 0.044));
    const pipY = Math.max(76, Math.round(h * 0.145));

    ctx.save();

    // Outer pixel-framed wooden viewfinder
    ctx.fillStyle = 'rgba(26, 18, 24, 0.92)';
    ctx.strokeStyle = '#e8b43c';
    ctx.lineWidth = 2.5;
    ctx.fillRect(pipX - 4, pipY - 4, pipW + 8, pipH + 30);
    ctx.strokeRect(pipX - 4, pipY - 4, pipW + 8, pipH + 30);

    ctx.save();
    ctx.beginPath();
    ctx.rect(pipX, pipY, pipW, pipH);
    ctx.clip();

    const video = options.videoElement;
    if (video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.translate(pipX + pipW, pipY);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, pipW, pipH);
      ctx.restore();
      ctx.fillStyle = 'rgba(18, 12, 8, 0.18)';
      ctx.fillRect(pipX, pipY, pipW, pipH);
    } else {
      ctx.fillStyle = '#1b1410';
      ctx.fillRect(pipX, pipY, pipW, pipH);
      ctx.fillStyle = '#a89684';
      ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        options.mouseFallbackActive ? 'MOUSE PRACTICE MODE' : 'WEBCAM OFFLINE',
        pipX + pipW * 0.5,
        pipY + pipH * 0.5,
      );
    }

    // Active aimSensitivity region box
    if (options.aimSensitivity > 1.02) {
      const boxW = pipW / options.aimSensitivity;
      const boxH = pipH / options.aimSensitivity;
      const boxX = pipX + (pipW - boxW) * 0.5;
      const boxY = pipY + (pipH - boxH) * 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 224, 71, 0.35)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.2;
      ctx.strokeRect(boxX, boxY, boxW, boxH);
      ctx.restore();
    }

    // MediaPipe hand skeletons + thumb reload vector inside PiP
    for (const slotId of ['right', 'left'] as const) {
      const hand = tracking.hands[slotId];
      if (!hand.active || hand.landmarks.length === 0) {
        continue;
      }

      const boneColor = slotId === 'right' ? '#ffe047' : '#72efdd';
      ctx.strokeStyle = boneColor;
      ctx.lineWidth = 1.6;
      for (const [aIdx, bIdx] of HAND_SKELETON_CONNECTIONS) {
        const a = hand.landmarks[aIdx];
        const b = hand.landmarks[bIdx];
        if (!a || !b) {
          continue;
        }
        ctx.beginPath();
        ctx.moveTo(pipX + a.x * pipW, pipY + a.y * pipH);
        ctx.lineTo(pipX + b.x * pipW, pipY + b.y * pipH);
        ctx.stroke();
      }

      // Highlight thumb reload vector (MCP 2 -> TIP 4)
      const thumbMcp = hand.landmarks[2];
      const thumbTip = hand.landmarks[4];
      if (thumbMcp && thumbTip) {
        ctx.strokeStyle = hand.rollAngleDeg >= 46 ? '#48cae4' : '#7ae582';
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.moveTo(pipX + thumbMcp.x * pipW, pipY + thumbMcp.y * pipH);
        ctx.lineTo(pipX + thumbTip.x * pipW, pipY + thumbTip.y * pipH);
        ctx.stroke();
      }

      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < hand.landmarks.length; i += 1) {
        const pt = hand.landmarks[i];
        if (!pt) {
          continue;
        }
        ctx.fillRect(
          Math.round(pipX + pt.x * pipW) - (i === 8 ? 3 : 1),
          Math.round(pipY + pt.y * pipH) - (i === 8 ? 3 : 1),
          i === 8 ? 6 : 3,
          i === 8 ? 6 : 3,
        );
      }

      const tipPt = hand.landmarks[8];
      if (tipPt) {
        const rx = pipX + tipPt.x * pipW;
        const ry = pipY + tipPt.y * pipH;
        ctx.strokeStyle = hand.badge === 'EMPTY' ? '#ff4d6d' : boneColor;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(rx, ry, 7, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    ctx.restore();

    const footerY = pipY + pipH + 13;
    const badgeKey: HandBadgeState | 'NO HAND' =
      tracking.telemetry.primaryBadge === 'IDLE' ? 'NO HAND' : tracking.telemetry.primaryBadge;
    const badgeStyle = BADGE_COLORS[badgeKey];

    const pillW = 68;
    const pillH = 18;
    ctx.fillStyle = badgeStyle.bg;
    ctx.strokeStyle = badgeStyle.border;
    ctx.lineWidth = 1.4;
    ctx.fillRect(pipX + 2, footerY - pillH * 0.5, pillW, pillH);
    ctx.strokeRect(pipX + 2, footerY - pillH * 0.5, pillW, pillH);

    ctx.fillStyle = badgeStyle.fg;
    ctx.font = '800 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeKey, pipX + 2 + pillW * 0.5, footerY + 0.5);

    ctx.textAlign = 'right';
    ctx.fillStyle = tracking.telemetry.activeHands === 2 ? '#72efdd' : '#cbb9a4';
    ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const rightLabel =
      tracking.telemetry.activeHands === 2
        ? `AKIMBO · ${tracking.telemetry.fps} FPS`
        : `${tracking.telemetry.fps} CV FPS`;
    ctx.fillText(rightLabel, pipX + pipW - 2, footerY + 0.5);

    ctx.restore();
  }
}
