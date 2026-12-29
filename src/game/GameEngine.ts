import type { AudioEngine } from '../audio/AudioEngine';
import {
  DEFAULT_TUNING_CONFIG,
  type CoverProp,
  type DuckEntity,
  type DuckKind,
  type FloatingPopup,
  type FxBurst,
  type GameSnapshot,
  type MuzzleFlash,
  type Particle,
  type RailLayer,
  type ReloadEvent,
  type ShotEvent,
  type TuningConfig,
} from '../types';

const BEST_SCORE_STORAGE_KEY = 'quack-draw-best-score';

/** Normalized Y coordinates for the three depth-layered water/rail tracks. */
export const RAIL_Y_BY_LAYER: readonly [number, number, number] = [0.375, 0.505, 0.655];

/** Foreground crates and whiskey barrels that Bandit Ducks pop up behind. */
const COVER_PROPS: readonly CoverProp[] = [
  { slotIndex: 0, x: 0.21, y: 0.635, kind: 'crate' },
  { slotIndex: 1, x: 0.41, y: 0.635, kind: 'barrel' },
  { slotIndex: 2, x: 0.60, y: 0.635, kind: 'crate' },
  { slotIndex: 3, x: 0.79, y: 0.635, kind: 'barrel' },
];

const HIT_FLIP_DURATION_MS = 380;

export interface ShotResolution {
  hit: boolean;
  duckKind?: DuckKind;
  pointsAwarded: number;
  combo: number;
}

/**
 * Endless Wild West duck shooting gallery simulation.
 * Manages multi-rail target waves, Bandit popups, forgiving elliptical hit detection,
 * combo multipliers, particles, muzzle flashes, and screen shake.
 */
export class GameEngine {
  private readonly audio: AudioEngine;
  private config: TuningConfig = { ...DEFAULT_TUNING_CONFIG };

  private ducks: DuckEntity[] = [];
  private particles: Particle[] = [];
  private muzzleFlashes: MuzzleFlash[] = [];
  private fxBursts: FxBurst[] = [];
  private popups: FloatingPopup[] = [];

  private nextDuckId = 1;
  private nextPopupId = 1;

  private score = 0;
  private bestScore = 0;
  private combo = 0;
  private maxCombo = 0;
  private hits = 0;
  private shotsFired = 0;
  private elapsedMs = 0;

  private shakeMagnitude = 0;
  private shakeOffsetX = 0;
  private shakeOffsetY = 0;

  private classicSpawnTimerMs = 500;
  private goldenSpawnTimerMs = 3600;
  private banditSpawnTimerMs = 2200;

  private railScrollOffsets: [number, number, number] = [0, 0, 0];

  public constructor(audio: AudioEngine) {
    this.audio = audio;
    this.bestScore = loadStoredBestScore();
    this.seedInitialGallery();
  }

  public setConfig(config: TuningConfig): void {
    this.config = { ...config };
  }

  public resetSession(): void {
    this.ducks = [];
    this.particles = [];
    this.muzzleFlashes = [];
    this.fxBursts = [];
    this.popups = [];
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.hits = 0;
    this.shotsFired = 0;
    this.elapsedMs = 0;
    this.shakeMagnitude = 0;
    this.shakeOffsetX = 0;
    this.shakeOffsetY = 0;
    this.classicSpawnTimerMs = 600;
    this.goldenSpawnTimerMs = 3200;
    this.banditSpawnTimerMs = 2000;
    this.seedInitialGallery();
  }

  /**
   * Advances simulation timers, scrolling rails, duck motion, bandit popups,
   * particles, popups, and screen shake decay.
   */
  public update(dtMs: number): void {
    const clampedDtMs = Math.max(0, Math.min(50, dtMs));
    const dtSec = clampedDtMs / 1000;
    this.elapsedMs += clampedDtMs;

    // Parallax water/rail scrolling speeds (back -> front)
    this.railScrollOffsets[0] = (this.railScrollOffsets[0] - dtSec * 0.08 + 1) % 1;
    this.railScrollOffsets[1] = (this.railScrollOffsets[1] + dtSec * 0.13) % 1;
    this.railScrollOffsets[2] = (this.railScrollOffsets[2] - dtSec * 0.19 + 1) % 1;

    this.updateSpawners(clampedDtMs);
    this.updateDucks(clampedDtMs, dtSec);
    this.updateParticles(clampedDtMs, dtSec);
    this.updateMuzzleFlashes(clampedDtMs);
    this.updateFxBursts(clampedDtMs);
    this.updatePopups(clampedDtMs);
    this.updateScreenShake(clampedDtMs);
  }

  /**
   * Resolves a revolver shot at the time-machine lookback coordinate.
   */
  public handleShot(shot: ShotEvent): ShotResolution {
    if (shot.dryFire) {
      this.audio.playEmptyClick();
      this.spawnPopup(
        shot.aimX,
        Math.max(0.18, shot.aimY - 0.04),
        'CLICK!',
        'ROLL WRIST TO RELOAD',
        '#f4d35e',
        0.92,
      );
      return { hit: false, pointsAwarded: 0, combo: this.combo };
    }

    this.shotsFired += 1;
    this.audio.playGunshot();
    this.addScreenShake(0.011);
    this.spawnShotEffects(shot.aimX, shot.aimY);

    const target = this.findHitTarget(shot.aimX, shot.aimY, this.config.hitboxForgiveness);
    if (!target) {
      this.combo = 0;
      this.spawnMissDust(shot.aimX, shot.aimY);
      return { hit: false, pointsAwarded: 0, combo: 0 };
    }

    target.hit = true;
    target.hitTimerMs = 0;
    target.hitFlipProgress = 0;

    this.hits += 1;
    this.combo += 1;
    if (this.combo > this.maxCombo) {
      this.maxCombo = this.combo;
    }

    const multiplier = getComboMultiplier(this.combo);
    const pointsAwarded = target.points * multiplier;
    this.score += pointsAwarded;
    if (this.score > this.bestScore) {
      this.bestScore = this.score;
      saveStoredBestScore(this.bestScore);
    }

    this.audio.playDuckHit(target.kind === 'golden');
    this.addScreenShake(target.kind === 'golden' ? 0.016 : 0.008);
    this.spawnHitBurst(target);

    const popupColor =
      target.kind === 'golden'
        ? '#ffe066'
        : target.kind === 'bandit'
          ? '#ff7b54'
          : '#fff3b0';

    const subtext = this.combo >= 2 ? `x${this.combo} COMBO!` : undefined;
    this.spawnPopup(
      target.x,
      target.y - 0.045,
      `+${pointsAwarded}`,
      subtext,
      popupColor,
      target.kind === 'golden' ? 1.28 : 1.05,
    );

    return {
      hit: true,
      duckKind: target.kind,
      pointsAwarded,
      combo: this.combo,
    };
  }

  public handleReload(reload: ReloadEvent): void {
    this.audio.playReload();
    const popupX = reload.handId === 'left' ? 0.28 : 0.72;
    this.spawnPopup(popupX, 0.74, 'RELOADED!', '6 ROUNDS READY', '#9ef01a', 0.96);
  }

  /**
   * Exposed for deterministic testing and inspection of current simulation state.
   */
  public getSnapshot(): GameSnapshot {
    return {
      score: this.score,
      bestScore: this.bestScore,
      combo: this.combo,
      maxCombo: this.maxCombo,
      hits: this.hits,
      shotsFired: this.shotsFired,
      elapsedMs: this.elapsedMs,
      shakeOffsetX: this.shakeOffsetX,
      shakeOffsetY: this.shakeOffsetY,
      ducks: this.ducks,
      coverProps: [...COVER_PROPS],
      particles: this.particles,
      muzzleFlashes: this.muzzleFlashes,
      fxBursts: this.fxBursts,
      popups: this.popups,
      railScrollOffsets: [...this.railScrollOffsets] as [number, number, number],
    };
  }

  /**
   * Injects a specific duck entity (used by tests to verify hitbox forgiveness).
   */
  public addDuckForTest(duck: DuckEntity): void {
    this.ducks.push(duck);
  }

  private seedInitialGallery(): void {
    this.spawnRailDuck('classic', 2, 0.26);
    this.spawnRailDuck('classic', 2, 0.72);
    this.spawnRailDuck('classic', 1, 0.35);
    this.spawnRailDuck('classic', 1, 0.78);
    this.spawnRailDuck('classic', 0, 0.54);
  }

  private updateSpawners(dtMs: number): void {
    this.classicSpawnTimerMs -= dtMs;
    if (this.classicSpawnTimerMs <= 0) {
      const activeClassic = this.ducks.filter((d) => d.kind === 'classic' && !d.hit).length;
      if (activeClassic < 7) {
        const layers: RailLayer[] = [2, 1, 2, 1, 0];
        const chosenLayer = layers[Math.floor(Math.random() * layers.length)] ?? 1;
        if (this.canSpawnOnRail(chosenLayer)) {
          this.spawnRailDuck('classic', chosenLayer);
        }
      }
      this.classicSpawnTimerMs = 950 + Math.random() * 850;
    }

    this.goldenSpawnTimerMs -= dtMs;
    if (this.goldenSpawnTimerMs <= 0) {
      const activeGolden = this.ducks.filter((d) => d.kind === 'golden' && !d.hit).length;
      if (activeGolden === 0) {
        this.spawnRailDuck('golden', 0);
      }
      this.goldenSpawnTimerMs = 4200 + Math.random() * 3200;
    }

    this.banditSpawnTimerMs -= dtMs;
    if (this.banditSpawnTimerMs <= 0) {
      const activeBandits = this.ducks.filter((d) => d.kind === 'bandit' && !d.hit);
      if (activeBandits.length < 2) {
        const occupiedSlots = new Set(activeBandits.map((d) => d.coverSlotIndex));
        const freeProps = COVER_PROPS.filter((p) => !occupiedSlots.has(p.slotIndex));
        const chosenProp = freeProps[Math.floor(Math.random() * freeProps.length)];
        if (chosenProp) {
          this.spawnBanditDuck(chosenProp);
        }
      }
      this.banditSpawnTimerMs = 2600 + Math.random() * 2100;
    }
  }

  private canSpawnOnRail(layer: RailLayer): boolean {
    const spawnX = layer === 1 ? -0.08 : 1.08;
    for (const duck of this.ducks) {
      if (duck.layer === layer && duck.kind !== 'bandit' && Math.abs(duck.x - spawnX) < 0.16) {
        return false;
      }
    }
    return true;
  }

  private spawnRailDuck(kind: 'classic' | 'golden', layer: RailLayer, overrideX?: number): void {
    const movingRight = layer === 1;
    const facing: 1 | -1 = movingRight ? 1 : -1;
    const startX = overrideX ?? (movingRight ? -0.08 : 1.08);
    const baseY = RAIL_Y_BY_LAYER[layer];

    if (kind === 'golden') {
      const speed = 0.37 + Math.random() * 0.09;
      this.ducks.push({
        id: this.nextDuckId++,
        kind: 'golden',
        layer: 0,
        x: startX,
        y: baseY,
        baseY,
        vx: facing * speed,
        facing,
        scale: 0.66,
        hitRadiusX: 0.031,
        hitRadiusY: 0.038,
        points: 500,
        bobPhase: Math.random() * Math.PI * 2,
        popupTimerMs: 0,
        popupDurationMs: 0,
        popupAmount: 1,
        coverSlotIndex: -1,
        hit: false,
        hitTimerMs: 0,
        hitFlipProgress: 0,
      });
      return;
    }

    const scaleByLayer: readonly [number, number, number] = [0.68, 0.86, 1.04];
    const speedByLayer: readonly [number, number, number] = [0.13, 0.165, 0.2];
    const scale = scaleByLayer[layer];
    const speed = speedByLayer[layer] * (0.9 + Math.random() * 0.24);

    this.ducks.push({
      id: this.nextDuckId++,
      kind: 'classic',
      layer,
      x: startX,
      y: baseY,
      baseY,
      vx: facing * speed,
      facing,
      scale,
      hitRadiusX: 0.044 * scale,
      hitRadiusY: 0.052 * scale,
      points: 100,
      bobPhase: Math.random() * Math.PI * 2,
      popupTimerMs: 0,
      popupDurationMs: 0,
      popupAmount: 1,
      coverSlotIndex: -1,
      hit: false,
      hitTimerMs: 0,
      hitFlipProgress: 0,
    });
  }

  private spawnBanditDuck(prop: CoverProp): void {
    const hiddenY = prop.y + 0.055;
    this.ducks.push({
      id: this.nextDuckId++,
      kind: 'bandit',
      layer: 1,
      x: prop.x,
      y: hiddenY,
      baseY: prop.y,
      vx: 0,
      facing: prop.slotIndex < 2 ? 1 : -1,
      scale: 0.92,
      hitRadiusX: 0.044,
      hitRadiusY: 0.056,
      points: 250,
      bobPhase: Math.random() * Math.PI * 2,
      popupTimerMs: 0,
      popupDurationMs: 2250 + Math.random() * 800,
      popupAmount: 0,
      coverSlotIndex: prop.slotIndex,
      hit: false,
      hitTimerMs: 0,
      hitFlipProgress: 0,
    });
  }

  private updateDucks(dtMs: number, dtSec: number): void {
    const survivors: DuckEntity[] = [];

    for (const duck of this.ducks) {
      if (duck.hit) {
        duck.hitTimerMs += dtMs;
        duck.hitFlipProgress = Math.min(1, duck.hitTimerMs / HIT_FLIP_DURATION_MS);
        // Drift slightly along rail while flipping down onto its wooden hinge
        duck.x += duck.vx * dtSec * 0.25;
        if (duck.hitTimerMs < HIT_FLIP_DURATION_MS) {
          survivors.push(duck);
        }
        continue;
      }

      if (duck.kind === 'bandit') {
        duck.popupTimerMs += dtMs;
        const riseMs = 300;
        const fallMs = 320;
        const holdEndMs = duck.popupDurationMs - fallMs;

        if (duck.popupTimerMs >= duck.popupDurationMs) {
          continue;
        }
        if (duck.popupTimerMs < riseMs) {
          const t = duck.popupTimerMs / riseMs;
          duck.popupAmount = easeOutBack(t);
        } else if (duck.popupTimerMs < holdEndMs) {
          duck.popupAmount = 1;
        } else {
          const t = (duck.popupTimerMs - holdEndMs) / fallMs;
          duck.popupAmount = Math.max(0, 1 - t * t);
        }

        const riseOffset = 0.095 * duck.popupAmount;
        duck.y = duck.baseY + 0.045 - riseOffset;
        survivors.push(duck);
        continue;
      }

      duck.x += duck.vx * dtSec;
      duck.bobPhase += dtSec * (duck.kind === 'golden' ? 8.5 : 4.2);
      duck.y = duck.baseY + Math.sin(duck.bobPhase) * (duck.kind === 'golden' ? 0.008 : 0.011);

      // Emit occasional sparkling trail behind Fast Golden Ducks
      if (duck.kind === 'golden' && Math.random() < dtSec * 22) {
        this.particles.push({
          x: duck.x - duck.facing * 0.025,
          y: duck.y + (Math.random() - 0.5) * 0.025,
          vx: -duck.vx * 0.15 + (Math.random() - 0.5) * 0.02,
          vy: -0.02 - Math.random() * 0.03,
          radius: 2 + Math.random() * 2.5,
          alpha: 0.9,
          ageMs: 0,
          lifeMs: 260 + Math.random() * 140,
          color: '#ffe066',
          kind: 'spark',
          rotation: Math.random() * Math.PI * 2,
          rotationSpeed: 5,
        });
      }

      if (duck.x >= -0.14 && duck.x <= 1.14) {
        survivors.push(duck);
      }
    }

    this.ducks = survivors;
  }

  private findHitTarget(aimX: number, aimY: number, forgiveness: number): DuckEntity | null {
    // Evaluate frontmost targets first so depth priority feels physically accurate.
    const candidates = this.ducks
      .filter((d) => !d.hit && (d.kind !== 'bandit' || d.popupAmount >= 0.35))
      .sort((a, b) => getHitSortPriority(b) - getHitSortPriority(a));

    let bestDuck: DuckEntity | null = null;
    let bestNormDistSq = Infinity;

    for (const duck of candidates) {
      const rx = duck.hitRadiusX * forgiveness;
      const ry = duck.hitRadiusY * forgiveness;
      const nx = (aimX - duck.x) / rx;
      const ny = (aimY - duck.y) / ry;
      const distSq = nx * nx + ny * ny;

      if (distSq <= 1) {
        // Prefer front layer immediately; tie-break within same priority by proximity to center.
        if (
          !bestDuck ||
          getHitSortPriority(duck) > getHitSortPriority(bestDuck) ||
          (getHitSortPriority(duck) === getHitSortPriority(bestDuck) && distSq < bestNormDistSq)
        ) {
          bestDuck = duck;
          bestNormDistSq = distSq;
        }
      }
    }

    return bestDuck;
  }

  private spawnShotEffects(x: number, y: number): void {
    this.muzzleFlashes.push({
      x,
      y,
      ageMs: 0,
      lifeMs: 110,
      radius: 0.042,
      rotation: Math.random() * Math.PI * 2,
    });

    this.fxBursts.push({
      kind: 'muzzle',
      x,
      y,
      ageMs: 0,
      durationMs: 250,
      scale: 1.0,
    });

    // Dissipating gunpowder smoke puffs at the exact shot coordinate
    for (let i = 0; i < 8; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.02 + Math.random() * 0.065;
      this.particles.push({
        x: x + (Math.random() - 0.5) * 0.012,
        y: y + (Math.random() - 0.5) * 0.012,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.035,
        radius: 6 + Math.random() * 10,
        alpha: 0.58,
        ageMs: 0,
        lifeMs: 360 + Math.random() * 260,
        color: i % 2 === 0 ? '#d8cfc2' : '#9c9286',
        kind: 'smoke',
        rotation: Math.random() * Math.PI * 2,
        rotationSpeed: (Math.random() - 0.5) * 2.5,
      });
    }

    // Hot orange muzzle sparks
    for (let i = 0; i < 6; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.14 + Math.random() * 0.22;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        radius: 2 + Math.random() * 2.2,
        alpha: 1,
        ageMs: 0,
        lifeMs: 160 + Math.random() * 120,
        color: i % 2 === 0 ? '#ffd166' : '#ff8c42',
        kind: 'spark',
        rotation: angle,
        rotationSpeed: 0,
      });
    }
  }

  private spawnHitBurst(duck: DuckEntity): void {
    this.fxBursts.push({
      kind: 'duck_hit',
      x: duck.x,
      y: duck.y,
      ageMs: 0,
      durationMs: 300,
      scale: duck.kind === 'golden' ? 1.25 : 1.05,
    });

    const featherColor =
      duck.kind === 'golden'
        ? '#ffd700'
        : duck.kind === 'bandit'
          ? '#e63946'
          : '#ffda29';

    for (let i = 0; i < 11; i += 1) {
      const angle = -Math.PI * 0.9 + Math.random() * Math.PI * 0.8;
      const speed = 0.08 + Math.random() * 0.19;
      this.particles.push({
        x: duck.x + (Math.random() - 0.5) * 0.025,
        y: duck.y + (Math.random() - 0.5) * 0.02,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.05,
        radius: 4 + Math.random() * 4.5,
        alpha: 1,
        ageMs: 0,
        lifeMs: 420 + Math.random() * 280,
        color: i % 4 === 0 ? '#ffffff' : featherColor,
        kind: 'feather',
        rotation: Math.random() * Math.PI * 2,
        rotationSpeed: (Math.random() - 0.5) * 9,
      });
    }
  }

  private spawnMissDust(x: number, y: number): void {
    this.fxBursts.push({
      kind: 'miss_puff',
      x,
      y,
      ageMs: 0,
      durationMs: 250,
      scale: 0.9,
    });

    for (let i = 0; i < 5; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.04 + Math.random() * 0.08;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.02,
        radius: 2.5 + Math.random() * 3,
        alpha: 0.85,
        ageMs: 0,
        lifeMs: 260 + Math.random() * 140,
        color: '#b08968',
        kind: 'wood',
        rotation: Math.random() * Math.PI * 2,
        rotationSpeed: (Math.random() - 0.5) * 8,
      });
    }
  }

  private spawnPopup(
    x: number,
    y: number,
    text: string,
    subtext: string | undefined,
    color: string,
    scale: number,
  ): void {
    this.popups.push({
      id: this.nextPopupId++,
      x: Math.max(0.08, Math.min(0.92, x)),
      y: Math.max(0.14, Math.min(0.82, y)),
      text,
      subtext,
      color,
      ageMs: 0,
      lifeMs: 850,
      scale,
    });
  }

  private updateParticles(dtMs: number, dtSec: number): void {
    const alive: Particle[] = [];
    for (const p of this.particles) {
      p.ageMs += dtMs;
      if (p.ageMs >= p.lifeMs) {
        continue;
      }
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.rotation += p.rotationSpeed * dtSec;

      if (p.kind === 'smoke') {
        p.vx *= 0.94;
        p.vy *= 0.94;
        p.vy -= 0.02 * dtSec;
        p.radius += 16 * dtSec;
      } else if (p.kind === 'feather') {
        p.vx *= 0.96;
        p.vy += 0.28 * dtSec;
      } else if (p.kind === 'wood') {
        p.vy += 0.45 * dtSec;
      }

      p.alpha = Math.max(0, 1 - p.ageMs / p.lifeMs);
      alive.push(p);
    }
    this.particles = alive;
  }

  private updateMuzzleFlashes(dtMs: number): void {
    const alive: MuzzleFlash[] = [];
    for (const flash of this.muzzleFlashes) {
      flash.ageMs += dtMs;
      if (flash.ageMs < flash.lifeMs) {
        alive.push(flash);
      }
    }
    this.muzzleFlashes = alive;
  }

  private updateFxBursts(dtMs: number): void {
    const alive: FxBurst[] = [];
    for (const burst of this.fxBursts) {
      burst.ageMs += dtMs;
      if (burst.ageMs < burst.durationMs) {
        alive.push(burst);
      }
    }
    this.fxBursts = alive;
  }

  private updatePopups(dtMs: number): void {
    const alive: FloatingPopup[] = [];
    for (const popup of this.popups) {
      popup.ageMs += dtMs;
      if (popup.ageMs < popup.lifeMs) {
        popup.y -= (dtMs / 1000) * 0.065;
        alive.push(popup);
      }
    }
    this.popups = alive;
  }

  private addScreenShake(amount: number): void {
    this.shakeMagnitude = Math.min(0.022, Math.max(this.shakeMagnitude, amount));
  }

  private updateScreenShake(dtMs: number): void {
    if (this.shakeMagnitude <= 0.0004) {
      this.shakeMagnitude = 0;
      this.shakeOffsetX = 0;
      this.shakeOffsetY = 0;
      return;
    }

    const decay = Math.exp(-dtMs * 0.022);
    this.shakeMagnitude *= decay;
    const angle = Math.random() * Math.PI * 2;
    this.shakeOffsetX = Math.cos(angle) * this.shakeMagnitude;
    this.shakeOffsetY = Math.sin(angle) * this.shakeMagnitude;
  }
}

export function getComboMultiplier(combo: number): number {
  if (combo <= 1) {
    return 1;
  }
  return 1 + Math.min(4, Math.floor((combo - 1) / 3));
}

function getHitSortPriority(duck: DuckEntity): number {
  if (duck.kind === 'bandit') {
    return 2.5;
  }
  return duck.layer;
}

function easeOutBack(t: number): number {
  const c1 = 1.4;
  const c3 = c1 + 1;
  const inv = t - 1;
  return 1 + c3 * inv * inv * inv + c1 * inv * inv;
}

function loadStoredBestScore(): number {
  try {
    const raw = window.localStorage.getItem(BEST_SCORE_STORAGE_KEY);
    const parsed = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function saveStoredBestScore(score: number): void {
  try {
    window.localStorage.setItem(BEST_SCORE_STORAGE_KEY, String(score));
  } catch {
    // Ignore storage quota or private browsing restrictions.
  }
}
