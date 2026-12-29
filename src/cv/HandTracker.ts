import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandLandmarkerResult, Landmark, NormalizedLandmark } from '@mediapipe/tasks-vision';
import {
  DEFAULT_TUNING_CONFIG,
  type AimSample,
  type GunPoseStatus,
  type HandBadgeState,
  type HandSlotId,
  type HandStateSnapshot,
  type Point2D,
  type Point3D,
  type ReloadEvent,
  type ShotEvent,
  type TrackingFrame,
  type TuningConfig,
} from '../types';

const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const LOCAL_WASM_PATH = '/mediapipe-wasm';
const MAX_AMMO = 6;
const RELOAD_LOCK_MS = 400;
const RELOAD_HOLD_MS = 55;
const RELOAD_SUPPRESS_AFTER_SHOT_MS = 240;
const ROLL_SHOOT_GUARD_MS = 130;
const POST_RELOAD_UPRIGHT_SETTLE_MS = 110;
const ROLL_RATE_GUARD_DEG_PER_SEC = 280;
const ROLL_RATE_MIN_ANGLE_DEG = 38;
const GUN_POSE_GRACE_MS = 180;
const AIM_BUFFER_WINDOW_MS = 250;
const RAW_TIP_WINDOW_MS = 120;
const MIN_VELOCITY_DT_MS = 18;
const TARGET_HIGH_FPS_WINDOW_MS = 34;
const MIN_RECOIL_DISPLACEMENT_SCALES = 0.04;
const HAND_ABSENCE_GRACE_MS = 220;
const FILTER_RESET_GAP_MS = 320;
const MIN_HAND_SCALE = 0.03;
const PEAK_HOLD_MS = 1400;

/** Landmark indices in MediaPipe's 21-point hand skeleton. */
const LM_WRIST = 0;
const LM_THUMB_MCP = 2;
const LM_THUMB_IP = 3;
const LM_THUMB_TIP = 4;
const LM_INDEX_MCP = 5;
const LM_INDEX_PIP = 6;
const LM_INDEX_TIP = 8;
const LM_MIDDLE_MCP = 9;
const LM_MIDDLE_PIP = 10;
const LM_MIDDLE_TIP = 12;
const LM_RING_MCP = 13;
const LM_RING_PIP = 14;
const LM_RING_TIP = 16;
const LM_PINKY_MCP = 17;
const LM_PINKY_PIP = 18;
const LM_PINKY_TIP = 20;

const EMPTY_GUN_POSE: GunPoseStatus = {
  indexExtended: false,
  middleExtended: false,
  thumbUp: false,
  gripCurled: false,
  sidewaysBackFacing: false,
  isGunPose: false,
  isReadyPose: false,
};

/** Skeleton bone pairs for PiP webcam debug rendering. */
export const HAND_SKELETON_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export type HandTrackerErrorCode = 'camera-denied' | 'camera-unavailable' | 'mediapipe-failed';

export class HandTrackerError extends Error {
  public readonly code: HandTrackerErrorCode;

  public constructor(code: HandTrackerErrorCode, message: string) {
    super(message);
    this.name = 'HandTrackerError';
    this.code = code;
  }
}

/**
 * 1€ (One-Euro) adaptive low-pass filter (Casiez et al., CHI 2012).
 * Smooths micro-jitter when the hand is steady while raising cutoff frequency
 * proportionally to speed so rapid target snaps remain immediate.
 */
export class OneEuroFilter {
  private prevTimestampMs: number | null = null;
  private prevRawValue = 0;
  private prevFilteredValue = 0;
  private prevFilteredDerivative = 0;
  private readonly derivativeCutoffHz: number;

  public constructor(derivativeCutoffHz = 1.0) {
    this.derivativeCutoffHz = derivativeCutoffHz;
  }

  public reset(): void {
    this.prevTimestampMs = null;
    this.prevRawValue = 0;
    this.prevFilteredValue = 0;
    this.prevFilteredDerivative = 0;
  }

  public filter(value: number, timestampMs: number, minCutoffHz: number, beta: number): number {
    if (this.prevTimestampMs === null) {
      this.prevTimestampMs = timestampMs;
      this.prevRawValue = value;
      this.prevFilteredValue = value;
      this.prevFilteredDerivative = 0;
      return value;
    }

    const dtSec = (timestampMs - this.prevTimestampMs) / 1000;
    if (dtSec <= 0.0001) {
      return this.prevFilteredValue;
    }

    const rawDerivative = (value - this.prevRawValue) / dtSec;
    const dAlpha = OneEuroFilter.smoothingFactor(dtSec, this.derivativeCutoffHz);
    const filteredDerivative =
      dAlpha * rawDerivative + (1 - dAlpha) * this.prevFilteredDerivative;

    const adaptiveCutoff =
      Math.max(0.05, minCutoffHz) + Math.max(0, beta) * Math.abs(filteredDerivative);
    const alpha = OneEuroFilter.smoothingFactor(dtSec, adaptiveCutoff);
    const filteredValue = alpha * value + (1 - alpha) * this.prevFilteredValue;

    this.prevTimestampMs = timestampMs;
    this.prevRawValue = value;
    this.prevFilteredValue = filteredValue;
    this.prevFilteredDerivative = filteredDerivative;
    return filteredValue;
  }

  private static smoothingFactor(dtSec: number, cutoffHz: number): number {
    const tau = 1 / (2 * Math.PI * cutoffHz);
    return 1 / (1 + tau / dtSec);
  }
}

/**
 * Fixed-capacity ring buffer storing the trailing 250ms of aim samples.
 * Supports sub-frame linear interpolation for "time-machine" lookback aiming
 * so upward recoil flicks resolve against the steady pre-flick aim coordinate.
 */
export class AimRingBuffer {
  private readonly capacity: number;
  private readonly buffer: AimSample[];
  private head = 0;
  private count = 0;

  public constructor(capacity = 64) {
    this.capacity = capacity;
    this.buffer = new Array<AimSample>(capacity);
  }

  public clear(): void {
    this.head = 0;
    this.count = 0;
  }

  public push(x: number, y: number, timestampMs: number): void {
    this.buffer[this.head] = { x, y, timestampMs };
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count += 1;
    }
    this.pruneOlderThan(timestampMs - AIM_BUFFER_WINDOW_MS);
  }

  public sampleAtLookback(nowMs: number, lookbackMs: number): Point2D | null {
    if (this.count === 0) {
      return null;
    }

    const clampedLookback = Math.max(0, Math.min(AIM_BUFFER_WINDOW_MS, lookbackMs));
    const targetTime = nowMs - clampedLookback;
    const newest = this.getChronological(this.count - 1);
    const oldest = this.getChronological(0);

    if (clampedLookback === 0 || targetTime >= newest.timestampMs) {
      return { x: newest.x, y: newest.y };
    }
    if (targetTime <= oldest.timestampMs) {
      return { x: oldest.x, y: oldest.y };
    }

    for (let i = this.count - 1; i > 0; i -= 1) {
      const upper = this.getChronological(i);
      const lower = this.getChronological(i - 1);
      if (lower.timestampMs <= targetTime && targetTime <= upper.timestampMs) {
        const span = upper.timestampMs - lower.timestampMs;
        if (span <= 0.0001) {
          return { x: lower.x, y: lower.y };
        }
        const t = (targetTime - lower.timestampMs) / span;
        return {
          x: lower.x + (upper.x - lower.x) * t,
          y: lower.y + (upper.y - lower.y) * t,
        };
      }
    }

    return { x: oldest.x, y: oldest.y };
  }

  public get length(): number {
    return this.count;
  }

  private getChronological(index: number): AimSample {
    const oldestIndex = (this.head - this.count + this.capacity) % this.capacity;
    const actualIndex = (oldestIndex + index) % this.capacity;
    return this.buffer[actualIndex] as AimSample;
  }

  private pruneOlderThan(cutoffMs: number): void {
    while (this.count > 2) {
      const secondOldest = this.getChronological(1);
      if (secondOldest.timestampMs < cutoffMs) {
        this.count -= 1;
      } else {
        break;
      }
    }
  }
}

interface RawTipSample {
  y: number;
  timestampMs: number;
}

export interface DetectedHandInput {
  landmarks: ReadonlyArray<Point2D>;
  worldLandmarks?: ReadonlyArray<Point3D>;
}

/**
 * Per-hand CV state machine encapsulating mirrored coordinate mapping,
 * strict double-finger gun pose validation, One-Euro smoothing, 250ms lookback buffer,
 * windowed scale-normalized recoil detection, 3D pitch-invariant wrist-roll detection,
 * and mutual exclusion guards so shooting and reloading never cross-trigger.
 */
export class HandGestureProcessor {
  public readonly id: HandSlotId;
  private readonly filterX = new OneEuroFilter(1.0);
  private readonly filterY = new OneEuroFilter(1.0);
  private readonly aimBuffer = new AimRingBuffer(64);
  private readonly rawTipHistory: RawTipSample[] = [];

  private active = false;
  private lastSeenMs = -Infinity;
  private lastSampleMs = -Infinity;
  private smoothedHandScale = 0.2;

  private aimX = 0.5;
  private aimY = 0.5;
  private lookbackAimX = 0.5;
  private lookbackAimY = 0.5;
  private mirroredLandmarks: Point2D[] = [];
  private gunPose: GunPoseStatus = { ...EMPTY_GUN_POSE };
  private lastGunPoseTrueMs = -Infinity;

  private upwardVelocity = 0;
  private upwardDisplacementScales = 0;
  private peakUpwardVelocity = 0;
  private peakUpwardTimestampMs = -Infinity;

  private rollAngleDeg = 0;
  private rollRateDegPerSec = 0;
  private rollAboveThresholdSinceMs: number | null = null;
  private lastShotVelocity = 0;

  private ammo = MAX_AMMO;
  private recoilArmed = true;
  private rollArmed = true;
  private shotCooldownUntilMs = 0;
  private downwardBounceGuardUntilMs = 0;
  private rollShootGuardUntilMs = 0;
  private reloadSuppressUntilMs = 0;
  private awaitingUprightAfterReload = false;
  private reloadStartMs = -Infinity;
  private reloadLockUntilMs = 0;
  private recoilBadgeUntilMs = 0;
  private muzzleFlashRemainingMs = 0;

  private cylinderAngleRad = 0;
  private targetCylinderAngleRad = 0;
  private lastUpdateTickMs = 0;

  public constructor(id: HandSlotId) {
    this.id = id;
  }

  public getLastWrist(): Point2D | null {
    const wrist = this.mirroredLandmarks[LM_WRIST];
    return wrist ? { x: wrist.x, y: wrist.y } : null;
  }

  public isActive(): boolean {
    return this.active;
  }

  public resetCylinder(): void {
    this.ammo = MAX_AMMO;
    this.recoilArmed = true;
    this.rollArmed = true;
    this.shotCooldownUntilMs = 0;
    this.downwardBounceGuardUntilMs = 0;
    this.rollShootGuardUntilMs = 0;
    this.reloadSuppressUntilMs = 0;
    this.awaitingUprightAfterReload = false;
    this.reloadStartMs = -Infinity;
    this.reloadLockUntilMs = 0;
    this.recoilBadgeUntilMs = 0;
    this.rollAboveThresholdSinceMs = null;
  }

  public getPeakUpwardVelocity(nowMs: number): number {
    if (nowMs - this.peakUpwardTimestampMs > PEAK_HOLD_MS) {
      return Math.max(0, this.upwardVelocity);
    }
    return this.peakUpwardVelocity;
  }

  public updateDetected(
    input: DetectedHandInput,
    timestampMs: number,
    aspectRatio: number,
    config: TuningConfig,
  ): { shot: ShotEvent | null; reload: ReloadEvent | null } {
    const dtTickMs =
      this.lastUpdateTickMs > 0 ? Math.max(0, Math.min(100, timestampMs - this.lastUpdateTickMs)) : 16;
    this.lastUpdateTickMs = timestampMs;

    const wasLongAbsent = timestampMs - this.lastSeenMs > FILTER_RESET_GAP_MS;
    if (wasLongAbsent) {
      this.filterX.reset();
      this.filterY.reset();
      this.aimBuffer.clear();
      this.rawTipHistory.length = 0;
      this.upwardVelocity = 0;
      this.upwardDisplacementScales = 0;
      this.rollRateDegPerSec = 0;
      this.rollAboveThresholdSinceMs = null;
    }

    this.active = true;
    this.lastSeenMs = timestampMs;

    // Mirror X coordinates so moving right moves the crosshair right naturally.
    const mirrored: Point2D[] = input.landmarks.map((lm) => ({
      x: clamp01(1 - lm.x),
      y: clamp01(lm.y),
    }));
    this.mirroredLandmarks = mirrored;

    const wrist = mirrored[LM_WRIST];
    const indexMcp = mirrored[LM_INDEX_MCP];
    const indexTip = mirrored[LM_INDEX_TIP];
    const middleMcp = mirrored[LM_MIDDLE_MCP];
    const pinkyMcp = mirrored[LM_PINKY_MCP];

    if (!wrist || !indexMcp || !indexTip || !middleMcp || !pinkyMcp) {
      return { shot: null, reload: null };
    }

    // Aspect-corrected wrist -> middle-MCP length normalizes velocity across webcam distances.
    const rawScale = Math.hypot((middleMcp.x - wrist.x) * aspectRatio, middleMcp.y - wrist.y);
    const clampedScale = Math.max(MIN_HAND_SCALE, rawScale);
    this.smoothedHandScale = wasLongAbsent
      ? clampedScale
      : this.smoothedHandScale * 0.65 + clampedScale * 0.35;

    // Smooth index fingertip aiming via One-Euro Filter and record in 250ms ring buffer.
    this.aimX = clamp01(
      this.filterX.filter(indexTip.x, timestampMs, config.oneEuroMinCutoff, config.oneEuroBeta),
    );
    this.aimY = clamp01(
      this.filterY.filter(indexTip.y, timestampMs, config.oneEuroMinCutoff, config.oneEuroBeta),
    );
    this.aimBuffer.push(this.aimX, this.aimY, timestampMs);

    const lookbackPoint = this.aimBuffer.sampleAtLookback(timestampMs, config.aimLookbackMs);
    if (lookbackPoint) {
      this.lookbackAimX = lookbackPoint.x;
      this.lookbackAimY = lookbackPoint.y;
    } else {
      this.lookbackAimX = this.aimX;
      this.lookbackAimY = this.aimY;
    }

    // Compute pitch-invariant true wrist roll angle (3D when worldLandmarks are available).
    const prevRoll = this.rollAngleDeg;
    const rawRollDeg = computeTrueRollAngleDeg(
      mirrored,
      input.worldLandmarks,
      aspectRatio,
      this.rollAngleDeg,
    );
    this.rollAngleDeg = wasLongAbsent ? rawRollDeg : this.rollAngleDeg * 0.35 + rawRollDeg * 0.65;

    const dtSampleMs = timestampMs - this.lastSampleMs;
    if (!wasLongAbsent && dtSampleMs >= 6 && dtSampleMs <= 160) {
      this.rollRateDegPerSec = ((this.rollAngleDeg - prevRoll) / (dtSampleMs / 1000));
    } else {
      this.rollRateDegPerSec = 0;
    }

    // Evaluate strict finger-gun pose: index & middle extended, thumb up, grip curled.
    this.gunPose = evaluateGunPose(
      this.id,
      input.landmarks,
      mirrored,
      input.worldLandmarks,
      aspectRatio,
      this.smoothedHandScale,
      this.rollAngleDeg,
    );
    if (this.gunPose.isGunPose) {
      this.lastGunPoseTrueMs = timestampMs;
    }
    const effectiveGunPose =
      this.gunPose.isGunPose ||
      (timestampMs - this.lastGunPoseTrueMs <= GUN_POSE_GRACE_MS &&
        this.rollAngleDeg < Math.max(48, config.reloadRollAngleDeg - 8));

    // Compute scale-normalized upward velocity (-dy) without attenuating crisp 30fps recoil flicks.
    this.pushRawTipSample(indexTip.y, timestampMs);
    const velMeasure = this.measureWindowedUpwardVelocity(timestampMs, this.smoothedHandScale);
    this.upwardVelocity = velMeasure.velocity;
    this.upwardDisplacementScales = velMeasure.displacementScales;
    this.lastSampleMs = timestampMs;

    if (
      this.upwardVelocity > this.peakUpwardVelocity ||
      timestampMs - this.peakUpwardTimestampMs > PEAK_HOLD_MS
    ) {
      this.peakUpwardVelocity = Math.max(0, this.upwardVelocity);
      this.peakUpwardTimestampMs = timestampMs;
    }

    // Mutual-exclusion guard: suppress shooting only when actively rolling into the reload zone
    // (or already tilted near reload angle), never during natural upright aiming toward the screen.
    const reloadGuardAngle = Math.max(45, config.reloadRollAngleDeg - 8);
    const activelyRollingToReload =
      this.rollRateDegPerSec >= ROLL_RATE_GUARD_DEG_PER_SEC &&
      this.rollAngleDeg >= ROLL_RATE_MIN_ANGLE_DEG;
    if (activelyRollingToReload || this.rollAngleDeg >= reloadGuardAngle) {
      this.rollShootGuardUntilMs = Math.max(
        this.rollShootGuardUntilMs,
        timestampMs + ROLL_SHOOT_GUARD_MS,
      );
    }

    // After a reload completes, wait until the wrist returns below the reload threshold before firing.
    if (this.awaitingUprightAfterReload && timestampMs >= this.reloadLockUntilMs) {
      const uprightThreshold = Math.max(42, config.reloadRollAngleDeg - 12);
      if (this.rollAngleDeg <= uprightThreshold) {
        this.awaitingUprightAfterReload = false;
        this.rollShootGuardUntilMs = Math.max(
          this.rollShootGuardUntilMs,
          timestampMs + POST_RELOAD_UPRIGHT_SETTLE_MS,
        );
      }
    }

    // 1. Evaluate wrist-roll reload with hold confirmation and post-shot suppression.
    let reloadEvent: ReloadEvent | null = null;
    const reloadRearmDeg = Math.max(15, config.reloadRollAngleDeg - 15);
    if (this.rollAngleDeg < reloadRearmDeg) {
      this.rollArmed = true;
    }

    const meetsReloadAngle =
      this.rollAngleDeg >= config.reloadRollAngleDeg &&
      this.upwardVelocity < config.recoilThreshold * 0.75;

    if (meetsReloadAngle) {
      if (this.rollAboveThresholdSinceMs === null) {
        this.rollAboveThresholdSinceMs = timestampMs;
      }
    } else {
      this.rollAboveThresholdSinceMs = null;
    }

    const heldLongEnough =
      this.rollAboveThresholdSinceMs !== null &&
      timestampMs - this.rollAboveThresholdSinceMs >= RELOAD_HOLD_MS;

    if (
      this.ammo < MAX_AMMO &&
      this.rollArmed &&
      heldLongEnough &&
      timestampMs >= this.reloadLockUntilMs &&
      timestampMs >= this.reloadSuppressUntilMs
    ) {
      this.ammo = MAX_AMMO;
      this.rollArmed = false;
      this.recoilArmed = false;
      this.rollAboveThresholdSinceMs = null;
      this.reloadStartMs = timestampMs;
      this.reloadLockUntilMs = timestampMs + RELOAD_LOCK_MS;
      this.awaitingUprightAfterReload = true;
      this.targetCylinderAngleRad += Math.PI * 2;
      reloadEvent = {
        handId: this.id,
        rollAngleDeg: this.rollAngleDeg,
        timestampMs,
      };
    }

    // 2. Downward-return hysteresis prevents rebound spikes from double-firing.
    if (this.upwardVelocity < -1.8) {
      this.downwardBounceGuardUntilMs = Math.max(
        this.downwardBounceGuardUntilMs,
        timestampMs + 75,
      );
    }

    if (!this.recoilArmed && this.upwardVelocity <= config.recoilThreshold * 0.25) {
      this.recoilArmed = true;
    }

    // 3. Evaluate recoil flick shot using time-machine lookback aim.
    let shotEvent: ShotEvent | null = null;
    const isReloadLocked = timestampMs < this.reloadLockUntilMs || this.awaitingUprightAfterReload;
    const isRollGuarded = timestampMs < this.rollShootGuardUntilMs;

    if (
      this.recoilArmed &&
      effectiveGunPose &&
      !isReloadLocked &&
      !isRollGuarded &&
      timestampMs >= this.shotCooldownUntilMs &&
      timestampMs >= this.downwardBounceGuardUntilMs &&
      this.upwardVelocity >= config.recoilThreshold &&
      this.upwardDisplacementScales >= MIN_RECOIL_DISPLACEMENT_SCALES
    ) {
      this.recoilArmed = false;
      this.shotCooldownUntilMs = timestampMs + config.shotCooldownMs;
      this.recoilBadgeUntilMs = timestampMs + Math.min(config.shotCooldownMs, 180);
      this.reloadSuppressUntilMs = timestampMs + RELOAD_SUPPRESS_AFTER_SHOT_MS;
      this.rollAboveThresholdSinceMs = null;
      this.lastShotVelocity = this.upwardVelocity;

      const dryFire = this.ammo <= 0;
      if (!dryFire) {
        this.ammo -= 1;
        this.targetCylinderAngleRad += Math.PI / 3;
        this.muzzleFlashRemainingMs = 110;
      }

      shotEvent = {
        handId: this.id,
        aimX: this.lookbackAimX,
        aimY: this.lookbackAimY,
        velocity: this.upwardVelocity,
        timestampMs,
        dryFire,
      };
    }

    this.advanceAnimations(dtTickMs);
    return { shot: shotEvent, reload: reloadEvent };
  }

  public updateAbsent(timestampMs: number): void {
    const dtTickMs =
      this.lastUpdateTickMs > 0 ? Math.max(0, Math.min(100, timestampMs - this.lastUpdateTickMs)) : 16;
    this.lastUpdateTickMs = timestampMs;

    this.upwardVelocity *= 0.7;
    if (Math.abs(this.upwardVelocity) < 0.05) {
      this.upwardVelocity = 0;
    }

    if (timestampMs - this.lastSeenMs > HAND_ABSENCE_GRACE_MS) {
      this.active = false;
      this.mirroredLandmarks = [];
      this.rawTipHistory.length = 0;
      this.rollAboveThresholdSinceMs = null;
      this.gunPose = { ...EMPTY_GUN_POSE };
    }

    this.advanceAnimations(dtTickMs);
  }

  public tickVisuals(timestampMs: number): void {
    const dtTickMs =
      this.lastUpdateTickMs > 0 ? Math.max(0, Math.min(100, timestampMs - this.lastUpdateTickMs)) : 16;
    this.lastUpdateTickMs = timestampMs;
    this.advanceAnimations(dtTickMs);
  }

  public getSnapshot(timestampMs: number): HandStateSnapshot {
    const isReloading = timestampMs < this.reloadLockUntilMs;
    const reloadProgress = isReloading
      ? clamp01((timestampMs - this.reloadStartMs) / RELOAD_LOCK_MS)
      : 0;

    let badge: HandBadgeState;
    if (isReloading) {
      badge = 'RELOAD';
    } else if (timestampMs < this.recoilBadgeUntilMs) {
      badge = 'RECOIL';
    } else if (this.ammo === 0) {
      badge = 'EMPTY';
    } else if (!this.gunPose.isGunPose) {
      badge = 'NO GUN';
    } else {
      badge = 'READY';
    }

    return {
      id: this.id,
      active: this.active,
      aimX: this.aimX,
      aimY: this.aimY,
      lookbackAimX: this.lookbackAimX,
      lookbackAimY: this.lookbackAimY,
      landmarks: this.mirroredLandmarks,
      handScale: this.smoothedHandScale,
      indexExtended: this.gunPose.indexExtended,
      isGunPose: this.gunPose.isGunPose,
      gunPose: { ...this.gunPose },
      upwardVelocity: this.upwardVelocity,
      rollAngleDeg: this.rollAngleDeg,
      lastShotVelocity: this.lastShotVelocity,
      ammo: this.ammo,
      maxAmmo: MAX_AMMO,
      badge,
      reloadProgress,
      cylinderAngleRad: this.cylinderAngleRad,
      muzzleFlashRemainingMs: this.muzzleFlashRemainingMs,
    };
  }

  private pushRawTipSample(y: number, timestampMs: number): void {
    this.rawTipHistory.push({ y, timestampMs });
    while (
      this.rawTipHistory.length > 2 &&
      timestampMs - (this.rawTipHistory[1]?.timestampMs ?? timestampMs) > RAW_TIP_WINDOW_MS
    ) {
      this.rawTipHistory.shift();
    }
  }

  /**
   * Computes scale-normalized upward velocity. Uses direct frame-to-frame delta at ~30fps
   * so sharp recoil spikes are never smoothed down, and aggregates ~34ms at 60fps+ to
   * keep sensitivity identical across webcam frame rates.
   */
  private measureWindowedUpwardVelocity(
    timestampMs: number,
    handScale: number,
  ): { velocity: number; displacementScales: number } {
    if (this.rawTipHistory.length < 2) {
      return { velocity: 0, displacementScales: 0 };
    }

    const latest = this.rawTipHistory[this.rawTipHistory.length - 1] as RawTipSample;
    const prev = this.rawTipHistory[this.rawTipHistory.length - 2] as RawTipSample;
    const prevDtMs = timestampMs - prev.timestampMs;

    let reference: RawTipSample | null = null;
    if (prevDtMs >= MIN_VELOCITY_DT_MS && prevDtMs <= 140) {
      reference = prev;
    } else if (prevDtMs < MIN_VELOCITY_DT_MS) {
      let bestDeltaError = Infinity;
      for (let i = this.rawTipHistory.length - 2; i >= 0; i -= 1) {
        const candidate = this.rawTipHistory[i] as RawTipSample;
        const dtMs = timestampMs - candidate.timestampMs;
        if (dtMs < MIN_VELOCITY_DT_MS || dtMs > 120) {
          continue;
        }
        const err = Math.abs(dtMs - TARGET_HIGH_FPS_WINDOW_MS);
        if (err < bestDeltaError) {
          bestDeltaError = err;
          reference = candidate;
        }
      }
    }

    if (!reference) {
      return { velocity: 0, displacementScales: 0 };
    }

    const dtSec = (timestampMs - reference.timestampMs) / 1000;
    const upwardDeltaY = reference.y - latest.y;
    const displacementScales = upwardDeltaY / handScale;
    const velocity = displacementScales / dtSec;
    return { velocity, displacementScales };
  }

  private advanceAnimations(dtMs: number): void {
    this.muzzleFlashRemainingMs = Math.max(0, this.muzzleFlashRemainingMs - dtMs);
    const lerpFactor = 1 - Math.exp(-dtMs * 0.022);
    this.cylinderAngleRad += (this.targetCylinderAngleRad - this.cylinderAngleRad) * lerpFactor;
  }
}

/**
 * Manages webcam capture, MediaPipe Hand Landmarker lifecycle, dual-hand
 * slot matching (Akimbo), and frame-level telemetry.
 */
export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private lastVideoTime = -1;
  private lastCvFrameMs = 0;
  private smoothedFps = 0;
  private lastGlobalShotVelocity = 0;
  private config: TuningConfig = { ...DEFAULT_TUNING_CONFIG };

  private readonly processors: Record<HandSlotId, HandGestureProcessor> = {
    right: new HandGestureProcessor('right'),
    left: new HandGestureProcessor('left'),
  };

  public setConfig(config: TuningConfig): void {
    this.config = { ...config };
  }

  public getVideoElement(): HTMLVideoElement | null {
    return this.videoElement;
  }

  public isReady(): boolean {
    return this.landmarker !== null && this.videoElement !== null;
  }

  public resetCylinders(): void {
    this.processors.right.resetCylinder();
    this.processors.left.resetCylinder();
  }

  /**
   * Requests webcam access and initializes MediaPipe Hand Landmarker in VIDEO mode.
   */
  public async initialize(onStatus?: (message: string) => void): Promise<void> {
    this.dispose();

    onStatus?.('Requesting webcam access...');
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new HandTrackerError(
        'camera-unavailable',
        'This browser does not expose webcam media devices.',
      );
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: 960 },
          height: { ideal: 540 },
          frameRate: { ideal: 60, min: 24 },
        },
      });
    } catch (error) {
      const domError = error as DOMException | undefined;
      if (domError?.name === 'NotAllowedError' || domError?.name === 'PermissionDeniedError') {
        throw new HandTrackerError(
          'camera-denied',
          'Webcam permission was denied. Allow camera access in your browser to aim with your hands.',
        );
      }
      throw new HandTrackerError(
        'camera-unavailable',
        'No usable webcam was detected. Connect a camera or try Mouse Practice mode.',
      );
    }

    this.stream = stream;
    const video = document.createElement('video');
    video.srcObject = stream;
    video.playsInline = true;
    video.muted = true;
    video.autoplay = true;

    try {
      await video.play();
    } catch {
      this.dispose();
      throw new HandTrackerError(
        'camera-unavailable',
        'Webcam stream could not start playback.',
      );
    }

    this.videoElement = video;

    onStatus?.('Loading MediaPipe vision runtime...');
    try {
      const vision = await loadVisionFileset();
      onStatus?.('Saddling up Hand Landmarker model...');
      this.landmarker = await createHandLandmarkerWithFallback(vision);
    } catch (error) {
      this.dispose();
      const detail = error instanceof Error ? error.message : 'Unknown initialization error';
      throw new HandTrackerError(
        'mediapipe-failed',
        `Hand Landmarker failed to load (${detail}). Check your network connection and retry.`,
      );
    }
  }

  /**
   * Advances hand tracking for the current render frame.
   * MediaPipe inference runs strictly when a fresh video frame arrives so velocity
   * estimates never suffer from duplicate-frame zero-delta artifacts.
   */
  public processFrame(nowMs: number): TrackingFrame {
    const shots: ShotEvent[] = [];
    const reloads: ReloadEvent[] = [];

    const video = this.videoElement;
    const landmarker = this.landmarker;

    if (video && landmarker && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      if (video.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = video.currentTime;

        if (this.lastCvFrameMs > 0) {
          const dt = nowMs - this.lastCvFrameMs;
          if (dt > 0 && dt < 1000) {
            const instFps = 1000 / dt;
            this.smoothedFps =
              this.smoothedFps === 0 ? instFps : this.smoothedFps * 0.85 + instFps * 0.15;
          }
        }
        this.lastCvFrameMs = nowMs;

        const aspectRatio =
          video.videoWidth > 0 && video.videoHeight > 0
            ? video.videoWidth / video.videoHeight
            : 16 / 9;

        const result = landmarker.detectForVideo(video, nowMs);
        const assignments = this.assignHandsToSlots(result);

        for (const slotId of ['right', 'left'] as const) {
          const handInput = assignments[slotId];
          if (handInput) {
            const outcome = this.processors[slotId].updateDetected(
              handInput,
              nowMs,
              aspectRatio,
              this.config,
            );
            if (outcome.shot) {
              this.lastGlobalShotVelocity = outcome.shot.velocity;
              shots.push(outcome.shot);
            }
            if (outcome.reload) {
              reloads.push(outcome.reload);
            }
          } else {
            this.processors[slotId].updateAbsent(nowMs);
          }
        }
      } else {
        this.processors.right.tickVisuals(nowMs);
        this.processors.left.tickVisuals(nowMs);
      }
    } else {
      this.processors.right.updateAbsent(nowMs);
      this.processors.left.updateAbsent(nowMs);
    }

    const rightSnap = this.processors.right.getSnapshot(nowMs);
    const leftSnap = this.processors.left.getSnapshot(nowMs);
    const activeHands = (rightSnap.active ? 1 : 0) + (leftSnap.active ? 1 : 0);

    const primary = pickPrimaryTelemetryHand(rightSnap, leftSnap);
    const primaryPeak = primary ? this.processors[primary.id].getPeakUpwardVelocity(nowMs) : 0;

    return {
      timestampMs: nowMs,
      hands: {
        right: rightSnap,
        left: leftSnap,
      },
      shots,
      reloads,
      telemetry: {
        fps: Math.round(this.smoothedFps),
        activeHands,
        primaryUpwardVelocity: primary ? primary.upwardVelocity : 0,
        primaryPeakVelocity: primaryPeak,
        primaryRollAngleDeg: primary ? primary.rollAngleDeg : 0,
        lastShotVelocity: this.lastGlobalShotVelocity,
        primaryBadge: primary ? primary.badge : 'IDLE',
      },
    };
  }

  public dispose(): void {
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.videoElement) {
      this.videoElement.srcObject = null;
      this.videoElement = null;
    }
    this.lastVideoTime = -1;
    this.lastCvFrameMs = 0;
    this.smoothedFps = 0;
  }

  private assignHandsToSlots(
    result: HandLandmarkerResult,
  ): Partial<Record<HandSlotId, DetectedHandInput>> {
    const count = Math.min(2, result.landmarks.length);
    if (count === 0) {
      return {};
    }

    const makeInput = (index: number): DetectedHandInput => ({
      landmarks: (result.landmarks[index] ?? []) as NormalizedLandmark[],
      worldLandmarks: result.worldLandmarks?.[index] as Landmark[] | undefined,
    });

    const getPreferredSlot = (index: number): HandSlotId => {
      const category = result.handedness?.[index]?.[0]?.categoryName?.toLowerCase();
      return category === 'left' ? 'left' : 'right';
    };

    if (count === 1) {
      const slot = getPreferredSlot(0);
      return { [slot]: makeInput(0) };
    }

    const slot0 = getPreferredSlot(0);
    const slot1 = getPreferredSlot(1);

    if (slot0 !== slot1) {
      return {
        [slot0]: makeInput(0),
        [slot1]: makeInput(1),
      };
    }

    const wrist0 = result.landmarks[0]?.[LM_WRIST];
    const wrist1 = result.landmarks[1]?.[LM_WRIST];
    const prevRight = this.processors.right.getLastWrist();
    const prevLeft = this.processors.left.getLastWrist();

    if (wrist0 && wrist1 && (prevRight || prevLeft)) {
      const m0 = { x: 1 - wrist0.x, y: wrist0.y };
      const m1 = { x: 1 - wrist1.x, y: wrist1.y };
      const costDirect =
        (prevRight ? dist2D(m0, prevRight) : 0) + (prevLeft ? dist2D(m1, prevLeft) : 0);
      const costSwapped =
        (prevRight ? dist2D(m1, prevRight) : 0) + (prevLeft ? dist2D(m0, prevLeft) : 0);

      if (costSwapped < costDirect) {
        return { right: makeInput(1), left: makeInput(0) };
      }
    }

    const x0 = wrist0 ? 1 - wrist0.x : 0.5;
    const x1 = wrist1 ? 1 - wrist1.x : 0.5;
    if (x0 >= x1) {
      return { right: makeInput(0), left: makeInput(1) };
    }
    return { right: makeInput(1), left: makeInput(0) };
  }
}

async function loadVisionFileset(): Promise<
  Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>
> {
  try {
    return await FilesetResolver.forVisionTasks(LOCAL_WASM_PATH);
  } catch {
    return FilesetResolver.forVisionTasks();
  }
}

async function createHandLandmarkerWithFallback(
  vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
): Promise<HandLandmarker> {
  const sharedOptions = {
    runningMode: 'VIDEO' as const,
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  };

  try {
    return await HandLandmarker.createFromOptions(vision, {
      ...sharedOptions,
      baseOptions: {
        modelAssetPath: HAND_MODEL_URL,
        delegate: 'GPU',
      },
    });
  } catch {
    return HandLandmarker.createFromOptions(vision, {
      ...sharedOptions,
      baseOptions: {
        modelAssetPath: HAND_MODEL_URL,
        delegate: 'CPU',
      },
    });
  }
}

/**
 * Computes wrist roll invariant to vertical recoil pitch by projecting both the
 * palm vector (index MCP -> pinky MCP) and world-down onto the plane orthogonal
 * to the wrist -> middle-MCP hand axis in 3D world space.
 */
function computeTrueRollAngleDeg(
  mirrored2D: ReadonlyArray<Point2D>,
  world3D: ReadonlyArray<Point3D> | undefined,
  aspectRatio: number,
  fallbackDeg: number,
): number {
  if (world3D && world3D.length > LM_PINKY_MCP) {
    const w0 = world3D[LM_WRIST];
    const w5 = world3D[LM_INDEX_MCP];
    const w9 = world3D[LM_MIDDLE_MCP];
    const w17 = world3D[LM_PINKY_MCP];
    if (w0 && w5 && w9 && w17) {
      const f = normalize3D({ x: w9.x - w0.x, y: w9.y - w0.y, z: w9.z - w0.z });
      const palm = { x: w17.x - w5.x, y: w17.y - w5.y, z: w17.z - w5.z };
      const palmMag = Math.hypot(palm.x, palm.y, palm.z);

      if (f && palmMag > 1e-4) {
        const down: Point3D = { x: 0, y: 1, z: 0 };
        const downDotF = dot3D(down, f);

        if (Math.abs(downDotF) < 0.9) {
          const downPerp = normalize3D({
            x: down.x - f.x * downDotF,
            y: down.y - f.y * downDotF,
            z: down.z - f.z * downDotF,
          });
          const palmDotF = dot3D(palm, f);
          const palmPerp = normalize3D({
            x: palm.x - f.x * palmDotF,
            y: palm.y - f.y * palmDotF,
            z: palm.z - f.z * palmDotF,
          });
          if (downPerp && palmPerp) {
            const cosRoll = Math.max(-1, Math.min(1, dot3D(palmPerp, downPerp)));
            return (Math.acos(cosRoll) * 180) / Math.PI;
          }
        }

        const cosVertical = Math.max(-1, Math.min(1, palm.y / palmMag));
        return (Math.acos(cosVertical) * 180) / Math.PI;
      }
    }
  }

  const indexMcp = mirrored2D[LM_INDEX_MCP];
  const pinkyMcp = mirrored2D[LM_PINKY_MCP];
  if (!indexMcp || !pinkyMcp) {
    return fallbackDeg;
  }

  const palmDx = (pinkyMcp.x - indexMcp.x) * aspectRatio;
  const palmDy = pinkyMcp.y - indexMcp.y;
  if (Math.hypot(palmDx, palmDy) < 0.015) {
    return fallbackDeg;
  }
  return Math.abs((Math.atan2(palmDx, palmDy) * 180) / Math.PI);
}

/**
 * Evaluates whether a hand forms a Wild West double-barrel finger-gun:
 * index + middle fingers extended forward, thumb raised upright, and ring/pinky
 * not splayed into an open palm. Also checks sideways / back-of-hand orientation
 * for the dual-hand Ready Check gate.
 */
function evaluateGunPose(
  slotId: HandSlotId,
  rawUnmirrored2D: ReadonlyArray<Point2D>,
  mirrored2D: ReadonlyArray<Point2D>,
  world3D: ReadonlyArray<Point3D> | undefined,
  aspectRatio: number,
  handScale: number,
  rollAngleDeg: number,
): GunPoseStatus {
  const indexExtended = isFingerExtended(
    LM_INDEX_MCP,
    LM_INDEX_PIP,
    LM_INDEX_TIP,
    mirrored2D,
    world3D,
    aspectRatio,
    0.05,
    1.02,
  );
  const middleExtended = isFingerExtended(
    LM_MIDDLE_MCP,
    LM_MIDDLE_PIP,
    LM_MIDDLE_TIP,
    mirrored2D,
    world3D,
    aspectRatio,
    0.05,
    1.02,
  );
  const thumbUp = isThumbUp(mirrored2D, world3D, aspectRatio, handScale);

  // Reject a flat 5-finger open palm while permitting natural ring-finger sympathetic flex.
  const ringFullyExtended = isFingerExtended(
    LM_RING_MCP,
    LM_RING_PIP,
    LM_RING_TIP,
    mirrored2D,
    world3D,
    aspectRatio,
    0.58,
    1.16,
  );
  const pinkyFullyExtended = isFingerExtended(
    LM_PINKY_MCP,
    LM_PINKY_PIP,
    LM_PINKY_TIP,
    mirrored2D,
    world3D,
    aspectRatio,
    0.58,
    1.16,
  );
  const gripCurled = !(ringFullyExtended && pinkyFullyExtended);

  const backFacingScore = computeBackOfHandScore(slotId, rawUnmirrored2D, world3D, aspectRatio);
  // Sideways / back-of-hand orientation is checked strictly for the dual-hand Ready Check gate;
  // during gameplay, pointing directly at the screen works freely regardless of camera angle.
  const sidewaysBackFacing = backFacingScore >= -0.22 && rollAngleDeg < 48;

  const isGunPose = indexExtended && middleExtended && thumbUp && gripCurled;
  const isReadyPose = isGunPose && sidewaysBackFacing;

  return {
    indexExtended,
    middleExtended,
    thumbUp,
    gripCurled,
    sidewaysBackFacing,
    isGunPose,
    isReadyPose,
  };
}

function isFingerExtended(
  mcpIdx: number,
  pipIdx: number,
  tipIdx: number,
  mirrored2D: ReadonlyArray<Point2D>,
  world3D: ReadonlyArray<Point3D> | undefined,
  aspectRatio: number,
  minCosAngle: number,
  minLengthRatio = 1.05,
): boolean {
  if (world3D && world3D.length > tipIdx) {
    const w0 = world3D[LM_WRIST];
    const wMcp = world3D[mcpIdx];
    const wPip = world3D[pipIdx];
    const wTip = world3D[tipIdx];
    if (w0 && wMcp && wPip && wTip) {
      const tipDist = dist3D(w0, wTip);
      const pipDist = dist3D(w0, wPip);
      const v1 = { x: wPip.x - wMcp.x, y: wPip.y - wMcp.y, z: wPip.z - wMcp.z };
      const v2 = { x: wTip.x - wPip.x, y: wTip.y - wPip.y, z: wTip.z - wPip.z };
      const mag1 = Math.hypot(v1.x, v1.y, v1.z);
      const mag2 = Math.hypot(v2.x, v2.y, v2.z);
      const cosAngle = mag1 > 1e-5 && mag2 > 1e-5 ? dot3D(v1, v2) / (mag1 * mag2) : 0;
      return tipDist > pipDist * minLengthRatio && cosAngle > minCosAngle;
    }
  }

  const p0 = mirrored2D[LM_WRIST];
  const pMcp = mirrored2D[mcpIdx];
  const pPip = mirrored2D[pipIdx];
  const pTip = mirrored2D[tipIdx];
  if (!p0 || !pMcp || !pPip || !pTip) {
    return false;
  }

  const tipDist = Math.hypot((pTip.x - p0.x) * aspectRatio, pTip.y - p0.y);
  const pipDist = Math.hypot((pPip.x - p0.x) * aspectRatio, pPip.y - p0.y);
  const v1x = (pPip.x - pMcp.x) * aspectRatio;
  const v1y = pPip.y - pMcp.y;
  const v2x = (pTip.x - pPip.x) * aspectRatio;
  const v2y = pTip.y - pPip.y;
  const mag1 = Math.hypot(v1x, v1y);
  const mag2 = Math.hypot(v2x, v2y);
  const cosAngle = mag1 > 1e-5 && mag2 > 1e-5 ? (v1x * v2x + v1y * v2y) / (mag1 * mag2) : 0;
  return tipDist > pipDist * minLengthRatio && cosAngle > minCosAngle - 0.05;
}

function isThumbUp(
  mirrored2D: ReadonlyArray<Point2D>,
  world3D: ReadonlyArray<Point3D> | undefined,
  aspectRatio: number,
  handScale: number,
): boolean {
  const mcp = mirrored2D[LM_THUMB_MCP];
  const ip = mirrored2D[LM_THUMB_IP];
  const tip = mirrored2D[LM_THUMB_TIP];
  const indexMcp = mirrored2D[LM_INDEX_MCP];
  if (!mcp || !ip || !tip || !indexMcp) {
    return false;
  }

  // Screen Y decreases upward: works both when pointing straight at the screen and sideways.
  const aboveMcp = tip.y < mcp.y - handScale * 0.06;
  const aboveIp = tip.y < ip.y;
  const notTuckedBelowBarrel = tip.y < indexMcp.y + handScale * 0.16;

  if (!aboveMcp || !aboveIp || !notTuckedBelowBarrel) {
    return false;
  }

  if (world3D && world3D.length > LM_THUMB_TIP) {
    const wMcp = world3D[LM_THUMB_MCP];
    const wIp = world3D[LM_THUMB_IP];
    const wTip = world3D[LM_THUMB_TIP];
    if (wMcp && wIp && wTip) {
      return dist3D(wMcp, wTip) > dist3D(wMcp, wIp) * 1.02;
    }
  }

  const thumbSpan = Math.hypot((tip.x - mcp.x) * aspectRatio, tip.y - mcp.y);
  return thumbSpan > handScale * 0.12;
}

/**
 * Returns a signed score in [-1, 1] where positive values indicate the back of
 * the hand faces the camera, ~0 indicates pure sideways profile aiming into the lens,
 * and strongly negative values indicate the inner palm faces the camera.
 */
function computeBackOfHandScore(
  slotId: HandSlotId,
  rawUnmirrored2D: ReadonlyArray<Point2D>,
  world3D: ReadonlyArray<Point3D> | undefined,
  aspectRatio: number,
): number {
  const sign = slotId === 'right' ? 1 : -1;

  if (world3D && world3D.length > LM_PINKY_MCP) {
    const w0 = world3D[LM_WRIST];
    const w5 = world3D[LM_INDEX_MCP];
    const w17 = world3D[LM_PINKY_MCP];
    if (w0 && w5 && w17) {
      const u = { x: w5.x - w0.x, y: w5.y - w0.y, z: w5.z - w0.z };
      const v = { x: w17.x - w0.x, y: w17.y - w0.y, z: w17.z - w0.z };
      const normal = normalize3D(cross3D(u, v));
      if (normal) {
        return sign * normal.z;
      }
    }
  }

  const p0 = rawUnmirrored2D[LM_WRIST];
  const p5 = rawUnmirrored2D[LM_INDEX_MCP];
  const p17 = rawUnmirrored2D[LM_PINKY_MCP];
  if (!p0 || !p5 || !p17) {
    return 0;
  }

  const ux = (p5.x - p0.x) * aspectRatio;
  const uy = p5.y - p0.y;
  const vx = (p17.x - p0.x) * aspectRatio;
  const vy = p17.y - p0.y;
  const mag = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  if (mag < 1e-5) {
    return 0;
  }
  const crossZ = (ux * vy - uy * vx) / mag;
  return sign * crossZ;
}

function pickPrimaryTelemetryHand(
  right: HandStateSnapshot,
  left: HandStateSnapshot,
): HandStateSnapshot | null {
  if (right.active && left.active) {
    return Math.abs(left.upwardVelocity) > Math.abs(right.upwardVelocity) * 1.25 ? left : right;
  }
  if (right.active) {
    return right;
  }
  if (left.active) {
    return left;
  }
  return null;
}

function dot3D(a: Point3D, b: Point3D): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross3D(a: Point3D, b: Point3D): Point3D {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize3D(v: Point3D): Point3D | null {
  const mag = Math.hypot(v.x, v.y, v.z);
  if (mag < 1e-5) {
    return null;
  }
  return { x: v.x / mag, y: v.y / mag, z: v.z / mag };
}

function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(a: Point3D, b: Point3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}
