import { HAND_SKELETON_CONNECTIONS } from '../cv/HandTracker';
import { getComboMultiplier, RAIL_Y_BY_LAYER } from '../game/GameEngine';
import type {
  CoverProp,
  DuckEntity,
  FloatingPopup,
  GameSnapshot,
  HandBadgeState,
  HandStateSnapshot,
  MuzzleFlash,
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
 * Procedural HTML5 Canvas 2D renderer for the Wild West carnival duck gallery,
 * depth-layered scrolling rails, animated targets, bottom revolver HUD, and
 * top-left PiP webcam computer vision debug viewfinder.
 */
export class Renderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private width = 1280;
  private height = 720;

  public constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D rendering context.');
    }
    this.ctx = ctx;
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

    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // Apply brief recoil / hit screen shake to the shooting gallery scene.
    const shakeX = game.shakeOffsetX * w;
    const shakeY = game.shakeOffsetY * h;

    ctx.save();
    ctx.translate(shakeX, shakeY);

    this.drawPaintedBackdrop(ctx, w, h, game.elapsedMs);

    // Layer 0 (Back rail): Fast Golden Ducks & distant Classics
    this.drawRailDucks(ctx, w, h, game.ducks, 0);
    this.drawWaterAndRail(ctx, w, h, 0, game.railScrollOffsets[0]);

    // Layer 1 (Mid rail): Classic Yellow Ducks
    this.drawRailDucks(ctx, w, h, game.ducks, 1);
    this.drawWaterAndRail(ctx, w, h, 1, game.railScrollOffsets[1]);

    // Bandit Ducks rise from behind the foreground crates & barrels
    this.drawBanditDucks(ctx, w, h, game.ducks);
    this.drawCoverProps(ctx, w, h, game.coverProps);

    // Layer 2 (Front rail): Large Classic Ducks
    this.drawRailDucks(ctx, w, h, game.ducks, 2);
    this.drawWaterAndRail(ctx, w, h, 2, game.railScrollOffsets[2]);

    // Wooden booth columns, awning marquee & lights
    this.drawBoothFrame(ctx, w, h, game.elapsedMs);

    // Combat juice: muzzle flashes, smoke, feathers, floating score popups
    this.drawMuzzleFlashes(ctx, w, h, game.muzzleFlashes);
    this.drawParticles(ctx, w, h, game.particles);
    this.drawPopups(ctx, w, h, game.popups);

    ctx.restore();

    // Crosshair reticles sit crisply above the gallery without screen shake blur.
    this.drawReticles(ctx, w, h, tracking, options);

    // Bottom wooden stall counter with score plaque & rotating 6-chamber cylinders.
    this.drawBottomHud(ctx, w, h, game, tracking);

    // Top-left corner PiP webcam preview with hand skeleton & live state badge.
    this.drawPipWebcamDebug(ctx, w, h, tracking, options);

    ctx.restore();
  }

  private drawPaintedBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number, elapsedMs: number): void {
    // Sunset gradient painted across worn saloon wood boards
    const skyGrad = ctx.createLinearGradient(0, h * 0.12, 0, h * 0.78);
    skyGrad.addColorStop(0, '#5a221d');
    skyGrad.addColorStop(0.28, '#a74224');
    skyGrad.addColorStop(0.58, '#de8233');
    skyGrad.addColorStop(0.84, '#f2bc57');
    skyGrad.addColorStop(1, '#c97d3c');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle vertical carnival backboard planks
    const plankCount = 18;
    const plankW = w / plankCount;
    ctx.strokeStyle = 'rgba(42, 18, 8, 0.22)';
    ctx.lineWidth = 1.5;
    for (let i = 1; i < plankCount; i += 1) {
      const px = i * plankW;
      ctx.beginPath();
      ctx.moveTo(px, h * 0.14);
      ctx.lineTo(px, h * 0.8);
      ctx.stroke();
    }

    // Western sun disc
    const sunX = w * 0.5;
    const sunY = h * 0.34;
    const sunR = Math.min(w, h) * 0.14;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, sunR * 0.2, sunX, sunY, sunR * 1.9);
    sunGlow.addColorStop(0, 'rgba(255, 240, 178, 0.95)');
    sunGlow.addColorStop(0.55, 'rgba(255, 198, 92, 0.45)');
    sunGlow.addColorStop(1, 'rgba(255, 160, 60, 0)');
    ctx.fillStyle = sunGlow;
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR * 1.9, 0, Math.PI * 2);
    ctx.fill();

    // Distant painted canyon mesas
    ctx.fillStyle = '#73311f';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.46);
    ctx.lineTo(w * 0.11, h * 0.34);
    ctx.lineTo(w * 0.22, h * 0.34);
    ctx.lineTo(w * 0.28, h * 0.42);
    ctx.lineTo(w * 0.4, h * 0.42);
    ctx.lineTo(w * 0.46, h * 0.36);
    ctx.lineTo(w * 0.57, h * 0.36);
    ctx.lineTo(w * 0.64, h * 0.43);
    ctx.lineTo(w * 0.77, h * 0.31);
    ctx.lineTo(w * 0.89, h * 0.31);
    ctx.lineTo(w, h * 0.43);
    ctx.lineTo(w, h * 0.5);
    ctx.lineTo(0, h * 0.5);
    ctx.closePath();
    ctx.fill();

    // Closer desert ridge & painted saguaro silhouettes
    ctx.fillStyle = '#4e2217';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.45);
    ctx.quadraticCurveTo(w * 0.25, h * 0.39, w * 0.5, h * 0.44);
    ctx.quadraticCurveTo(w * 0.75, h * 0.48, w, h * 0.42);
    ctx.lineTo(w, h * 0.52);
    ctx.lineTo(0, h * 0.52);
    ctx.closePath();
    ctx.fill();

    this.drawCactusSilhouette(ctx, w * 0.16, h * 0.41, Math.min(w, h) * 0.052);
    this.drawCactusSilhouette(ctx, w * 0.84, h * 0.39, Math.min(w, h) * 0.06);

    // Subtle carnival pennant bunting hanging beneath the marquee
    const sway = Math.sin(elapsedMs * 0.0022) * 3;
    const pennantColors = ['#d62828', '#f7b801', '#2a9d8f', '#f4f1de'];
    const segments = 14;
    ctx.strokeStyle = '#3b2010';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w * 0.04, h * 0.16);
    ctx.quadraticCurveTo(w * 0.5, h * 0.23 + sway, w * 0.96, h * 0.16);
    ctx.stroke();

    for (let i = 1; i < segments; i += 1) {
      const t = i / segments;
      const px = w * (0.04 + 0.92 * t);
      const py = h * 0.16 + 4 * t * (1 - t) * (h * 0.036 + sway * 0.5);
      const flagW = w * 0.028;
      const flagH = h * 0.042;
      ctx.fillStyle = pennantColors[i % pennantColors.length] ?? '#f7b801';
      ctx.beginPath();
      ctx.moveTo(px - flagW * 0.5, py);
      ctx.lineTo(px + flagW * 0.5, py);
      ctx.lineTo(px + sway * 0.4, py + flagH);
      ctx.closePath();
      ctx.fill();
    }
  }

  private drawCactusSilhouette(ctx: CanvasRenderingContext2D, x: number, baseY: number, size: number): void {
    ctx.fillStyle = '#3a1811';
    const trunkW = size * 0.22;
    const trunkH = size * 1.15;

    ctx.beginPath();
    ctx.roundRect(x - trunkW * 0.5, baseY - trunkH, trunkW, trunkH, trunkW * 0.5);
    ctx.roundRect(x - size * 0.46, baseY - trunkH * 0.72, trunkW * 0.78, trunkH * 0.36, trunkW * 0.4);
    ctx.roundRect(x - size * 0.46, baseY - trunkH * 0.45, size * 0.42, trunkW * 0.7, trunkW * 0.35);
    ctx.roundRect(x + size * 0.28, baseY - trunkH * 0.85, trunkW * 0.78, trunkH * 0.42, trunkW * 0.4);
    ctx.roundRect(x + trunkW * 0.2, baseY - trunkH * 0.52, size * 0.34, trunkW * 0.7, trunkW * 0.35);
    ctx.fill();
  }

  private drawWaterAndRail(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    layer: RailLayer,
    scrollOffset: number,
  ): void {
    const railBaseY = RAIL_Y_BY_LAYER[layer] * h;
    const waveTopY = railBaseY + [18, 22, 26][layer]!;
    const waveAmp = [6, 8, 10][layer]!;
    const waveLength = [66, 84, 106][layer]!;
    const waterHeight = [30, 38, 48][layer]!;

    const fillColors: readonly [string, string, string] = ['#1f6f78', '#22828a', '#1b6d7c'];
    const highlightColors: readonly [string, string, string] = ['#6cc5cc', '#88dce0', '#a8ecf0'];

    const phasePx = scrollOffset * waveLength * 4;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(-waveLength, waveTopY + waterHeight);
    for (let x = -waveLength; x <= w + waveLength; x += 12) {
      const y = waveTopY + Math.sin(((x + phasePx) / waveLength) * Math.PI * 2) * waveAmp;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w + waveLength, waveTopY + waterHeight);
    ctx.closePath();
    ctx.fillStyle = fillColors[layer];
    ctx.fill();

    // Painted white-cyan foam wave rim
    ctx.beginPath();
    for (let x = -waveLength; x <= w + waveLength; x += 12) {
      const y = waveTopY + Math.sin(((x + phasePx) / waveLength) * Math.PI * 2) * waveAmp;
      if (x === -waveLength) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.strokeStyle = highlightColors[layer];
    ctx.lineWidth = layer === 2 ? 3.5 : 2.5;
    ctx.stroke();

    // Wooden rail timber fascia beneath the water strip
    const beamY = waveTopY + waterHeight * 0.56;
    const beamH = [14, 18, 24][layer]!;
    const woodGrad = ctx.createLinearGradient(0, beamY, 0, beamY + beamH);
    woodGrad.addColorStop(0, layer === 0 ? '#6e4226' : layer === 1 ? '#7d4a2a' : '#8c5330');
    woodGrad.addColorStop(1, '#3d2212');
    ctx.fillStyle = woodGrad;
    ctx.fillRect(0, beamY, w, beamH);

    ctx.strokeStyle = '#241208';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, beamY);
    ctx.lineTo(w, beamY);
    ctx.moveTo(0, beamY + beamH);
    ctx.lineTo(w, beamY + beamH);
    ctx.stroke();

    // Scrolling brass rail rivets to reinforce parallax speed cues
    const rivetSpacing = [72, 92, 118][layer]!;
    const rivetShift = ((scrollOffset * rivetSpacing * 4) % rivetSpacing + rivetSpacing) % rivetSpacing;
    ctx.fillStyle = '#c49a52';
    for (let rx = -rivetShift; rx < w + rivetSpacing; rx += rivetSpacing) {
      ctx.beginPath();
      ctx.arc(rx, beamY + beamH * 0.5, layer === 2 ? 3.2 : 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawRailDucks(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    ducks: ReadonlyArray<DuckEntity>,
    layer: RailLayer,
  ): void {
    for (const duck of ducks) {
      if (duck.kind !== 'bandit' && duck.layer === layer) {
        this.drawDuck(ctx, w, h, duck);
      }
    }
  }

  private drawBanditDucks(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    ducks: ReadonlyArray<DuckEntity>,
  ): void {
    for (const duck of ducks) {
      if (duck.kind === 'bandit') {
        this.drawDuck(ctx, w, h, duck);
      }
    }
  }

  private drawDuck(ctx: CanvasRenderingContext2D, w: number, h: number, duck: DuckEntity): void {
    const cx = duck.x * w;
    const cy = duck.y * h;
    const unit = Math.min(w, h) * 0.055 * duck.scale;

    ctx.save();
    ctx.translate(cx, cy);

    // Draw wooden target hinge rod underneath the duck
    ctx.fillStyle = '#5c3a21';
    ctx.fillRect(-unit * 0.12, unit * 0.45, unit * 0.24, unit * 0.9);

    // Backward hinge flip animation on hit
    if (duck.hit) {
      const hingeY = unit * 0.55;
      const flipCos = Math.max(0.05, Math.cos(duck.hitFlipProgress * Math.PI * 0.52));
      ctx.translate(0, hingeY);
      ctx.scale(1, flipCos);
      ctx.translate(0, -hingeY);
      ctx.globalAlpha = Math.max(0.2, 1 - duck.hitFlipProgress * 0.65);
    }

    ctx.scale(duck.facing, 1);

    const isGolden = duck.kind === 'golden';
    const isBandit = duck.kind === 'bandit';

    // Body fill palette
    let bodyFill: string | CanvasGradient;
    if (isGolden) {
      const goldGrad = ctx.createLinearGradient(-unit, -unit, unit, unit);
      goldGrad.addColorStop(0, '#fff7b2');
      goldGrad.addColorStop(0.4, '#ffd700');
      goldGrad.addColorStop(0.75, '#f0a500');
      goldGrad.addColorStop(1, '#b86e00');
      bodyFill = goldGrad;
    } else if (isBandit) {
      bodyFill = '#f4c531';
    } else {
      const yellowGrad = ctx.createLinearGradient(0, -unit, 0, unit * 0.6);
      yellowGrad.addColorStop(0, '#ffe44d');
      yellowGrad.addColorStop(0.65, '#ffca18');
      yellowGrad.addColorStop(1, '#e09900');
      bodyFill = yellowGrad;
    }

    // Subtle dark silhouette outline so targets pop cleanly against sunset wood
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = isGolden ? '#704400' : '#4a2c0a';
    ctx.lineWidth = Math.max(1.8, unit * 0.065);

    // Rubber duck body & upturned tail
    ctx.fillStyle = bodyFill;
    ctx.beginPath();
    ctx.moveTo(-unit * 0.88, -unit * 0.14);
    ctx.quadraticCurveTo(-unit * 0.72, unit * 0.56, 0, unit * 0.56);
    ctx.quadraticCurveTo(unit * 0.86, unit * 0.56, unit * 0.78, unit * 0.04);
    ctx.quadraticCurveTo(unit * 0.72, -unit * 0.24, unit * 0.34, -unit * 0.24);
    ctx.quadraticCurveTo(-unit * 0.35, -unit * 0.18, -unit * 0.64, -unit * 0.34);
    ctx.quadraticCurveTo(-unit * 0.84, -unit * 0.44, -unit * 0.88, -unit * 0.14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Sculpted wing & carnival bullseye medallion on flank
    ctx.fillStyle = isGolden ? '#ffe97f' : '#f5b800';
    ctx.beginPath();
    ctx.ellipse(-unit * 0.08, unit * 0.14, unit * 0.42, unit * 0.23, -0.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Mini shooting-gallery bullseye painted on the wing
    const bullX = -unit * 0.05;
    const bullY = unit * 0.14;
    const bullR = unit * 0.15;
    ctx.fillStyle = '#fff8eb';
    ctx.beginPath();
    ctx.arc(bullX, bullY, bullR, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = isGolden ? '#b5179e' : '#d62828';
    ctx.beginPath();
    ctx.arc(bullX, bullY, bullR * 0.56, 0, Math.PI * 2);
    ctx.fill();

    // Round rubber duck head
    const headX = unit * 0.34;
    const headY = -unit * 0.46;
    const headR = unit * 0.38;
    ctx.fillStyle = bodyFill;
    ctx.beginPath();
    ctx.arc(headX, headY, headR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Glossy rubber highlight on forehead
    ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.beginPath();
    ctx.ellipse(headX - headR * 0.25, headY - headR * 0.35, headR * 0.3, headR * 0.14, -0.5, 0, Math.PI * 2);
    ctx.fill();

    // Duck bill
    ctx.fillStyle = isGolden ? '#ff9f1c' : '#ff6d1f';
    ctx.beginPath();
    ctx.moveTo(headX + headR * 0.72, headY - headR * 0.14);
    ctx.quadraticCurveTo(headX + headR * 1.65, headY - headR * 0.06, headX + headR * 1.56, headY + headR * 0.24);
    ctx.quadraticCurveTo(headX + headR * 1.2, headY + headR * 0.44, headX + headR * 0.68, headY + headR * 0.28);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Eye
    const eyeX = headX + headR * 0.28;
    const eyeY = headY - headR * 0.12;
    ctx.fillStyle = '#1b1410';
    ctx.beginPath();
    ctx.arc(eyeX, eyeY, headR * 0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(eyeX + headR * 0.05, eyeY - headR * 0.06, headR * 0.065, 0, Math.PI * 2);
    ctx.fill();

    // Golden Duck gleaming star crest
    if (isGolden) {
      ctx.fillStyle = '#fff9d6';
      ctx.strokeStyle = '#996500';
      ctx.lineWidth = 1.4;
      this.drawStar(ctx, headX - headR * 0.05, headY - headR * 1.05, 5, headR * 0.42, headR * 0.2);
      ctx.fill();
      ctx.stroke();
    }

    // Bandit Duck outlaw cowboy hat + crimson bandana + scowl
    if (isBandit) {
      // Narrowed bandit eyebrow
      ctx.strokeStyle = '#2b1608';
      ctx.lineWidth = Math.max(2, unit * 0.08);
      ctx.beginPath();
      ctx.moveTo(eyeX - headR * 0.28, eyeY - headR * 0.28);
      ctx.lineTo(eyeX + headR * 0.26, eyeY - headR * 0.12);
      ctx.stroke();

      // Red outlaw bandana wrapped over lower face & neck
      ctx.fillStyle = '#c1121f';
      ctx.strokeStyle = '#5c070c';
      ctx.lineWidth = Math.max(1.5, unit * 0.055);
      ctx.beginPath();
      ctx.moveTo(headX - headR * 0.88, headY + headR * 0.08);
      ctx.lineTo(headX + headR * 0.95, headY + headR * 0.05);
      ctx.lineTo(headX + headR * 0.45, headY + headR * 0.98);
      ctx.lineTo(headX - headR * 0.48, headY + headR * 0.72);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // White bandana dot pattern
      ctx.fillStyle = 'rgba(255, 245, 235, 0.85)';
      ctx.beginPath();
      ctx.arc(headX + headR * 0.15, headY + headR * 0.36, headR * 0.075, 0, Math.PI * 2);
      ctx.arc(headX + headR * 0.44, headY + headR * 0.48, headR * 0.065, 0, Math.PI * 2);
      ctx.arc(headX - headR * 0.14, headY + headR * 0.46, headR * 0.06, 0, Math.PI * 2);
      ctx.fill();

      // Wide-brimmed Wild West cowboy hat
      ctx.save();
      ctx.translate(headX - headR * 0.04, headY - headR * 0.78);
      ctx.rotate(-0.14);

      // Hat crown
      ctx.fillStyle = '#4a2511';
      ctx.strokeStyle = '#241005';
      ctx.lineWidth = Math.max(1.8, unit * 0.06);
      ctx.beginPath();
      ctx.moveTo(-headR * 0.72, 0);
      ctx.quadraticCurveTo(-headR * 0.62, -headR * 0.92, -headR * 0.18, -headR * 0.74);
      ctx.quadraticCurveTo(0, -headR * 0.62, headR * 0.2, -headR * 0.78);
      ctx.quadraticCurveTo(headR * 0.62, -headR * 0.92, headR * 0.68, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Gold hatband
      ctx.fillStyle = '#e9b44c';
      ctx.fillRect(-headR * 0.66, -headR * 0.18, headR * 1.32, headR * 0.16);

      // Curved hat brim
      ctx.fillStyle = '#5e3017';
      ctx.beginPath();
      ctx.ellipse(0, 0, headR * 1.38, headR * 0.22, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  private drawCoverProps(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    props: ReadonlyArray<CoverProp>,
  ): void {
    const baseSize = Math.min(w, h) * 0.115;

    for (const prop of props) {
      const cx = prop.x * w;
      const topY = prop.y * h - baseSize * 0.2;

      if (prop.kind === 'crate') {
        const cw = baseSize * 1.06;
        const ch = baseSize * 0.94;
        const left = cx - cw * 0.5;

        ctx.save();
        // Crate timber fill
        const grad = ctx.createLinearGradient(left, topY, left, topY + ch);
        grad.addColorStop(0, '#b0743f');
        grad.addColorStop(1, '#6f421e');
        ctx.fillStyle = grad;
        ctx.fillRect(left, topY, cw, ch);

        // Horizontal plank lines
        ctx.strokeStyle = '#3b210e';
        ctx.lineWidth = 2;
        ctx.strokeRect(left, topY, cw, ch);
        ctx.beginPath();
        ctx.moveTo(left, topY + ch * 0.33);
        ctx.lineTo(left + cw, topY + ch * 0.33);
        ctx.moveTo(left, topY + ch * 0.66);
        ctx.lineTo(left + cw, topY + ch * 0.66);
        ctx.stroke();

        // Outer frame & diagonal brace
        ctx.strokeStyle = '#8b5528';
        ctx.lineWidth = baseSize * 0.12;
        ctx.strokeRect(left + baseSize * 0.06, topY + baseSize * 0.06, cw - baseSize * 0.12, ch - baseSize * 0.12);
        ctx.beginPath();
        ctx.moveTo(left + baseSize * 0.1, topY + baseSize * 0.1);
        ctx.lineTo(left + cw - baseSize * 0.1, topY + ch - baseSize * 0.1);
        ctx.stroke();

        // Stenciled western label
        ctx.fillStyle = 'rgba(42, 20, 8, 0.72)';
        ctx.font = `900 ${Math.round(baseSize * 0.22)}px Georgia, serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('TNT', cx, topY + ch * 0.52);
        ctx.restore();
      } else {
        // Wooden whiskey barrel
        const bw = baseSize * 0.92;
        const bh = baseSize * 0.98;
        ctx.save();
        const bGrad = ctx.createLinearGradient(cx - bw * 0.5, topY, cx + bw * 0.5, topY);
        bGrad.addColorStop(0, '#5a3118');
        bGrad.addColorStop(0.35, '#995c30');
        bGrad.addColorStop(0.7, '#7c4521');
        bGrad.addColorStop(1, '#442310');

        ctx.fillStyle = bGrad;
        ctx.strokeStyle = '#261208';
        ctx.lineWidth = 2.2;

        ctx.beginPath();
        ctx.moveTo(cx - bw * 0.4, topY);
        ctx.quadraticCurveTo(cx - bw * 0.56, topY + bh * 0.5, cx - bw * 0.4, topY + bh);
        ctx.lineTo(cx + bw * 0.4, topY + bh);
        ctx.quadraticCurveTo(cx + bw * 0.56, topY + bh * 0.5, cx + bw * 0.4, topY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Stave lines
        ctx.strokeStyle = 'rgba(34, 15, 6, 0.45)';
        ctx.lineWidth = 1.4;
        for (const frac of [-0.22, 0, 0.22]) {
          ctx.beginPath();
          ctx.moveTo(cx + bw * frac, topY + 2);
          ctx.quadraticCurveTo(cx + bw * frac * 1.25, topY + bh * 0.5, cx + bw * frac, topY + bh - 2);
          ctx.stroke();
        }

        // Iron barrel hoops
        ctx.fillStyle = '#343a40';
        ctx.fillRect(cx - bw * 0.47, topY + bh * 0.17, bw * 0.94, bh * 0.1);
        ctx.fillRect(cx - bw * 0.49, topY + bh * 0.68, bw * 0.98, bh * 0.1);
        ctx.restore();
      }
    }
  }

  private drawBoothFrame(ctx: CanvasRenderingContext2D, w: number, h: number, elapsedMs: number): void {
    const postW = Math.max(20, w * 0.036);
    const headerH = Math.max(58, h * 0.115);

    // Side weathered timber columns
    const drawPost = (x: number) => {
      const grad = ctx.createLinearGradient(x, 0, x + postW, 0);
      grad.addColorStop(0, '#3b1f10');
      grad.addColorStop(0.45, '#6b3b1e');
      grad.addColorStop(1, '#2b150a');
      ctx.fillStyle = grad;
      ctx.fillRect(x, 0, postW, h * 0.82);
      ctx.strokeStyle = '#1b0d06';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, 0, postW, h * 0.82);
    };

    drawPost(0);
    drawPost(w - postW);

    // Striped carnival awning scallops under the top fascia
    const stripeCount = 18;
    const stripeW = w / stripeCount;
    const scallopY = headerH;
    const scallopH = Math.max(12, h * 0.022);
    for (let i = 0; i < stripeCount; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? '#a8201a' : '#f4e4c1';
      ctx.beginPath();
      ctx.moveTo(i * stripeW, scallopY - 2);
      ctx.lineTo((i + 1) * stripeW, scallopY - 2);
      ctx.lineTo((i + 1) * stripeW, scallopY + scallopH * 0.45);
      ctx.arc(i * stripeW + stripeW * 0.5, scallopY + scallopH * 0.45, stripeW * 0.5, 0, Math.PI, false);
      ctx.closePath();
      ctx.fill();
    }

    // Top timber marquee board
    const marqueeGrad = ctx.createLinearGradient(0, 0, 0, headerH);
    marqueeGrad.addColorStop(0, '#4f2814');
    marqueeGrad.addColorStop(0.5, '#6f3b1e');
    marqueeGrad.addColorStop(1, '#34190c');
    ctx.fillStyle = marqueeGrad;
    ctx.fillRect(0, 0, w, headerH);

    // Recessed gold trim border
    ctx.strokeStyle = '#d4a24c';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(postW * 0.6, 8, w - postW * 1.2, headerH - 16);

    // Chasing warm carnival marquee bulbs
    const bulbCount = Math.max(12, Math.floor(w / 62));
    const bulbStep = (w - postW * 2) / bulbCount;
    const activePhase = Math.floor(elapsedMs / 280) % 2;
    for (let i = 0; i <= bulbCount; i += 1) {
      const bx = postW + i * bulbStep;
      const by = headerH - 10;
      const lit = i % 2 === activePhase;
      if (lit) {
        ctx.fillStyle = 'rgba(255, 224, 120, 0.35)';
        ctx.beginPath();
        ctx.arc(bx, by, 9, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = lit ? '#fff3b0' : '#7f5e2c';
      ctx.beginPath();
      ctx.arc(bx, by, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Centered Wild West title sign
    const signFontSize = Math.max(20, Math.min(36, Math.round(headerH * 0.48)));
    ctx.save();
    ctx.font = `900 ${signFontSize}px "Rockwell", "Georgia", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#1f0e06';
    ctx.fillText('★  QUACK DRAW  ★', w * 0.5 + 2, headerH * 0.44 + 2);
    ctx.fillStyle = '#f6d57a';
    ctx.fillText('★  QUACK DRAW  ★', w * 0.5, headerH * 0.44);
    ctx.restore();
  }

  private drawMuzzleFlashes(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    flashes: ReadonlyArray<MuzzleFlash>,
  ): void {
    for (const flash of flashes) {
      const progress = flash.ageMs / flash.lifeMs;
      const alpha = Math.max(0, 1 - progress);
      const r = flash.radius * Math.min(w, h) * (0.85 + progress * 0.65);
      const cx = flash.x * w;
      const cy = flash.y * h;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(flash.rotation);
      ctx.globalAlpha = alpha;

      const glow = ctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r * 2.1);
      glow.addColorStop(0, 'rgba(255, 252, 224, 0.95)');
      glow.addColorStop(0.4, 'rgba(255, 179, 54, 0.72)');
      glow.addColorStop(1, 'rgba(255, 92, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, r * 2.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#fff9db';
      this.drawStar(ctx, 0, 0, 8, r * 1.15, r * 0.42);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawParticles(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    particles: ReadonlyArray<Particle>,
  ): void {
    for (const p of particles) {
      const px = p.x * w;
      const py = p.y * h;
      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.translate(px, py);
      ctx.rotate(p.rotation);

      if (p.kind === 'smoke') {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, p.radius, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'feather') {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.radius * 1.5, p.radius * 0.55, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'wood') {
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.radius, -p.radius * 0.4, p.radius * 2, p.radius * 0.8);
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }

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
      const px = popup.x * w;
      const py = popup.y * h;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(px, py);
      ctx.scale(popup.scale * popScale, popup.scale * popScale);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const mainSize = Math.max(18, Math.round(Math.min(w, h) * 0.036));
      ctx.font = `900 ${mainSize}px "Rockwell", "Georgia", serif`;
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = '#221006';
      ctx.strokeText(popup.text, 0, 0);
      ctx.fillStyle = popup.color;
      ctx.fillText(popup.text, 0, 0);

      if (popup.subtext) {
        const subSize = Math.max(12, Math.round(mainSize * 0.56));
        ctx.font = `800 ${subSize}px system-ui, -apple-system, sans-serif`;
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = '#1b0b04';
        ctx.strokeText(popup.subtext, 0, mainSize * 0.82);
        ctx.fillStyle = '#ffe066';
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
      const accent = hand.id === 'right' ? '#ffd166' : '#4ecdc4';
      const x = hand.aimX * w;
      const y = hand.aimY * h;
      const lx = hand.lookbackAimX * w;
      const ly = hand.lookbackAimY * h;

      // Subtle lookback ghost marker makes time-machine aim visible during calibration.
      if (Math.hypot(x - lx, y - ly) > 7) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(lx, ly);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.arc(lx, ly, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const recoilExpand = hand.muzzleFlashRemainingMs > 0 ? 9 : 0;
      const radius = 21 + recoilExpand;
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
      ctx.globalAlpha = hand.isGunPose ? 0.96 : 0.42;

      // Outer brass sight shadow
      ctx.strokeStyle = 'rgba(20, 10, 4, 0.72)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.stroke();

      // Main ring
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 2.6;
      if (hand.badge === 'EMPTY' || hand.badge === 'NO GUN') {
        ctx.setLineDash([6, 5]);
      }
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Reload sweep arc
      if (hand.badge === 'RELOAD') {
        ctx.strokeStyle = '#90e0ef';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(0, 0, radius + 6, -Math.PI * 0.5, -Math.PI * 0.5 + hand.reloadProgress * Math.PI * 2);
        ctx.stroke();
      }

      // Crosshair notches
      const notchIn = radius * 0.45;
      const notchOut = radius + 8;
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 2.4;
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

      // Center bead
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, 2.8, 0, Math.PI * 2);
      ctx.fill();

      // Hand label when Akimbo dual-wielding
      if (activeHands.length > 1) {
        ctx.font = '800 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = ringColor;
        ctx.fillText(hand.id === 'right' ? 'R' : 'L', 0, radius + 19);
      }

      ctx.restore();
    }

    // Optional Mouse Practice crosshair when webcam is unavailable
    if (options.mouseFallbackActive && options.mouseAim && activeHands.length === 0) {
      const mx = options.mouseAim.x * w;
      const my = options.mouseAim.y * h;
      ctx.save();
      ctx.translate(mx, my);
      ctx.strokeStyle = 'rgba(20, 10, 4, 0.72)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawBottomHud(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    game: GameSnapshot,
    tracking: TrackingFrame,
  ): void {
    const counterY = h * 0.805;
    const counterH = h - counterY;

    // Worn wooden shooting counter deck
    const ledgeGrad = ctx.createLinearGradient(0, counterY, 0, h);
    ledgeGrad.addColorStop(0, '#7c4724');
    ledgeGrad.addColorStop(0.16, '#5a3117');
    ledgeGrad.addColorStop(1, '#2b1509');
    ctx.fillStyle = ledgeGrad;
    ctx.fillRect(0, counterY, w, counterH);

    // Counter beveled rim
    ctx.fillStyle = '#9c5d31';
    ctx.fillRect(0, counterY, w, 6);
    ctx.fillStyle = '#210f06';
    ctx.fillRect(0, counterY + 6, w, 2);

    // Center Score & Streak Multiplier wooden-and-brass plaque
    const plaqueW = Math.min(340, w * 0.36);
    const plaqueH = Math.min(104, counterH * 0.82);
    const plaqueX = (w - plaqueW) * 0.5;
    const plaqueY = counterY + (counterH - plaqueH) * 0.52;

    ctx.save();
    ctx.fillStyle = '#241209';
    ctx.strokeStyle = '#d4a24c';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(plaqueX, plaqueY, plaqueW, plaqueH, 10);
    ctx.fill();
    ctx.stroke();

    // Score label & value
    const multiplier = getComboMultiplier(game.combo);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = '#bfa07a';
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.fillText('SCORE', w * 0.5 - plaqueW * 0.22, plaqueY + plaqueH * 0.26);

    const scoreFont = Math.max(22, Math.min(34, Math.round(plaqueH * 0.36)));
    ctx.fillStyle = '#fff3d1';
    ctx.font = `900 ${scoreFont}px "Rockwell", "Georgia", serif`;
    ctx.fillText(game.score.toLocaleString(), w * 0.5 - plaqueW * 0.22, plaqueY + plaqueH * 0.62);

    // Vertical divider
    ctx.strokeStyle = 'rgba(212, 162, 76, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(w * 0.5 + plaqueW * 0.06, plaqueY + 12);
    ctx.lineTo(w * 0.5 + plaqueW * 0.06, plaqueY + plaqueH - 12);
    ctx.stroke();

    // Streak multiplier readout
    const streakCenterX = w * 0.5 + plaqueW * 0.28;
    ctx.fillStyle = '#bfa07a';
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.fillText('STREAK', streakCenterX, plaqueY + plaqueH * 0.24);

    ctx.fillStyle = multiplier >= 3 ? '#ff9f1c' : multiplier >= 2 ? '#ffd166' : '#e6ccb2';
    ctx.font = `900 ${Math.round(scoreFont * 0.92)}px "Rockwell", "Georgia", serif`;
    ctx.fillText(`x${multiplier}`, streakCenterX, plaqueY + plaqueH * 0.56);

    const accuracy =
      game.shotsFired > 0 ? Math.round((game.hits / game.shotsFired) * 100) : 100;
    ctx.fillStyle = '#c8b6a6';
    ctx.font = '600 10.5px system-ui, sans-serif';
    ctx.fillText(
      game.combo >= 2 ? `${game.combo} HIT STREAK` : `BEST ${game.bestScore.toLocaleString()} · ${accuracy}%`,
      streakCenterX,
      plaqueY + plaqueH * 0.84,
    );
    ctx.restore();

    // Revolver cylinders per active hand (always render right cylinder as primary reference)
    const rightActive = tracking.hands.right.active;
    const leftActive = tracking.hands.left.active;
    const cylinderRadius = Math.max(28, Math.min(44, counterH * 0.34));
    const cylinderY = counterY + counterH * 0.54;

    if (leftActive) {
      const leftX = Math.max(cylinderRadius + 70, plaqueX - cylinderRadius - 72);
      this.drawRevolverCylinder(ctx, leftX, cylinderY, cylinderRadius, tracking.hands.left, 'LEFT');
    }

    const rightHandToDraw = rightActive || !leftActive ? tracking.hands.right : null;
    if (rightHandToDraw) {
      const rightX = Math.min(w - cylinderRadius - 70, plaqueX + plaqueW + cylinderRadius + 72);
      this.drawRevolverCylinder(ctx, rightX, cylinderY, cylinderRadius, rightHandToDraw, 'RIGHT');
    }
  }

  private drawRevolverCylinder(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    hand: HandStateSnapshot,
    label: string,
  ): void {
    ctx.save();

    // Drop shadow behind cylinder
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.arc(cx + 3, cy + 4, radius + 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(hand.cylinderAngleRad);

    // Gunmetal steel body
    const steelGrad = ctx.createRadialGradient(-radius * 0.25, -radius * 0.25, radius * 0.1, 0, 0, radius);
    steelGrad.addColorStop(0, '#7c848c');
    steelGrad.addColorStop(0.65, '#464d54');
    steelGrad.addColorStop(1, '#23272b');
    ctx.fillStyle = steelGrad;
    ctx.strokeStyle = '#15181b';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Subtle outer cylinder flutes between chambers
    ctx.fillStyle = '#2d3238';
    for (let i = 0; i < 6; i += 1) {
      const fluteAngle = (i * Math.PI) / 3 + Math.PI / 6;
      const fx = Math.cos(fluteAngle) * (radius * 0.96);
      const fy = Math.sin(fluteAngle) * (radius * 0.96);
      ctx.beginPath();
      ctx.arc(fx, fy, radius * 0.13, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6 revolver chambers
    const chamberOrbit = radius * 0.57;
    const chamberR = radius * 0.23;
    for (let i = 0; i < hand.maxAmmo; i += 1) {
      const angle = -Math.PI * 0.5 + (i * Math.PI * 2) / hand.maxAmmo;
      const hx = Math.cos(angle) * chamberOrbit;
      const hy = Math.sin(angle) * chamberOrbit;
      const loaded = i < hand.ammo;

      // Chamber bore
      ctx.fillStyle = '#121518';
      ctx.beginPath();
      ctx.arc(hx, hy, chamberR, 0, Math.PI * 2);
      ctx.fill();

      if (loaded) {
        // Gleaming brass cartridge head
        const brassGrad = ctx.createRadialGradient(hx - 2, hy - 2, 1, hx, hy, chamberR);
        brassGrad.addColorStop(0, '#fff1a8');
        brassGrad.addColorStop(0.6, '#d9a441');
        brassGrad.addColorStop(1, '#8c5e16');
        ctx.fillStyle = brassGrad;
        ctx.beginPath();
        ctx.arc(hx, hy, chamberR * 0.86, 0, Math.PI * 2);
        ctx.fill();

        // Copper primer cap
        ctx.fillStyle = '#c97a40';
        ctx.beginPath();
        ctx.arc(hx, hy, chamberR * 0.34, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Spent dark steel rim
        ctx.strokeStyle = '#5c646d';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(hx, hy, chamberR * 0.78, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Central steel ejector star
    ctx.fillStyle = '#9aa3ad';
    ctx.strokeStyle = '#1c2024';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();

    // Top chamber indicator triangle
    ctx.fillStyle = hand.badge === 'EMPTY' ? '#ff4d6d' : '#ffd166';
    ctx.beginPath();
    ctx.moveTo(cx, cy - radius - 3);
    ctx.lineTo(cx - 5, cy - radius - 11);
    ctx.lineTo(cx + 5, cy - radius - 11);
    ctx.closePath();
    ctx.fill();

    // Side status caption beside cylinder
    const isLeftSlot = label === 'LEFT';
    const textX = isLeftSlot ? cx - radius - 12 : cx + radius + 12;
    ctx.textAlign = isLeftSlot ? 'right' : 'left';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = '#f3dfc1';
    ctx.font = '800 11px system-ui, sans-serif';
    ctx.fillText(label, textX, cy - 16);

    ctx.fillStyle = hand.ammo === 0 ? '#ff758f' : '#ffe8a3';
    ctx.font = '900 16px "Rockwell", "Georgia", serif';
    ctx.fillText(`${hand.ammo}/${hand.maxAmmo}`, textX, cy + 2);

    const badgeStyle = BADGE_COLORS[hand.badge];
    ctx.fillStyle = badgeStyle.fg;
    ctx.font = '800 10px system-ui, sans-serif';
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

    // Outer Wild West wooden viewfinder frame
    ctx.fillStyle = 'rgba(24, 13, 7, 0.88)';
    ctx.strokeStyle = '#c89b52';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(pipX - 4, pipY - 4, pipW + 8, pipH + 30, 10);
    ctx.fill();
    ctx.stroke();

    // Clip webcam video viewport
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(pipX, pipY, pipW, pipH, 6);
    ctx.clip();

    const video = options.videoElement;
    if (video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      // Draw horizontally mirrored webcam feed to match mirrored aim coordinates.
      ctx.save();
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
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        options.mouseFallbackActive ? 'MOUSE PRACTICE MODE' : 'WEBCAM OFFLINE',
        pipX + pipW * 0.5,
        pipY + pipH * 0.5,
      );
    }

    // Subtle dashed aim-box showing the active camera region mapped by aimSensitivity.
    if (options.aimSensitivity > 1.02) {
      const boxW = pipW / options.aimSensitivity;
      const boxH = pipH / options.aimSensitivity;
      const boxX = pipX + (pipW - boxW) * 0.5;
      const boxY = pipY + (pipH - boxH) * 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 224, 102, 0.32)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.2;
      ctx.strokeRect(boxX, boxY, boxW, boxH);
      ctx.restore();
    }

    // Draw MediaPipe hand skeletons + thumb reload vector inside PiP
    for (const slotId of ['right', 'left'] as const) {
      const hand = tracking.hands[slotId];
      if (!hand.active || hand.landmarks.length === 0) {
        continue;
      }

      const boneColor = slotId === 'right' ? '#ffd166' : '#4ecdc4';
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

      // Highlight thumb reload vector (MCP 2 -> TIP 4) so tilt angle is immediately visible.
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

      // Joint dots
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < hand.landmarks.length; i += 1) {
        const pt = hand.landmarks[i];
        if (!pt) {
          continue;
        }
        ctx.beginPath();
        ctx.arc(pipX + pt.x * pipW, pipY + pt.y * pipH, i === 8 ? 3.2 : 1.8, 0, Math.PI * 2);
        ctx.fill();
      }

      // Reticle overlay on raw mirrored index fingertip inside PiP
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

    // Footer bar inside PiP frame: live state badge + tracking FPS / Akimbo indicator
    const footerY = pipY + pipH + 13;
    const badgeKey: HandBadgeState | 'NO HAND' =
      tracking.telemetry.primaryBadge === 'IDLE' ? 'NO HAND' : tracking.telemetry.primaryBadge;
    const badgeStyle = BADGE_COLORS[badgeKey];

    // Badge pill
    const pillW = 68;
    const pillH = 18;
    ctx.fillStyle = badgeStyle.bg;
    ctx.strokeStyle = badgeStyle.border;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(pipX + 2, footerY - pillH * 0.5, pillW, pillH, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = badgeStyle.fg;
    ctx.font = '800 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeKey, pipX + 2 + pillW * 0.5, footerY + 0.5);

    // Right side: Akimbo indicator or FPS
    ctx.textAlign = 'right';
    ctx.fillStyle = tracking.telemetry.activeHands === 2 ? '#72efdd' : '#cbb9a4';
    ctx.font = '700 10px ui-monospace, SFMono-Regular, monospace';
    const rightLabel =
      tracking.telemetry.activeHands === 2
        ? `AKIMBO · ${tracking.telemetry.fps} FPS`
        : `${tracking.telemetry.fps} CV FPS`;
    ctx.fillText(rightLabel, pipX + pipW - 2, footerY + 0.5);

    ctx.restore();
  }

  private drawStar(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    spikes: number,
    outerRadius: number,
    innerRadius: number,
  ): void {
    let rot = (Math.PI / 2) * 3;
    const step = Math.PI / spikes;
    ctx.beginPath();
    ctx.moveTo(cx, cy - outerRadius);
    for (let i = 0; i < spikes; i += 1) {
      ctx.lineTo(cx + Math.cos(rot) * outerRadius, cy + Math.sin(rot) * outerRadius);
      rot += step;
      ctx.lineTo(cx + Math.cos(rot) * innerRadius, cy + Math.sin(rot) * innerRadius);
      rot += step;
    }
    ctx.closePath();
  }
}
