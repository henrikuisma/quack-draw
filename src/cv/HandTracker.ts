import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandLandmarkerResult, Landmark, NormalizedLandmark } from '@mediapipe/tasks-vision';
import {
  DEFAULT_TUNING_CONFIG,
  type AimSample,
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
const AIM_BUFFER_WINDOW_MS = 250;
const HAND_ABSENCE_GRACE_MS = 220;
const FILTER_RESET_GAP_MS = 320;
const MIN_HAND_SCALE = 0.03;

/** Landmark indices in MediaPipe's 21-point hand skeleton. */
const LM_WRIST = 0;
const LM_INDEX_MCP = 5;
const LM_INDEX_PIP = 6;
const LM_INDEX_TIP = 8;
const LM_MIDDLE_MCP = 9;
const LM_PINKY_MCP = 17;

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

    const adaptiveCutoff = Math.max(0.05, minCutoffHz) + Math.max(0, beta) * Math.abs(filteredDerivative);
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

  /**
   * Keeps one anchor sample just prior to cutoffMs so interpolation remains
   * exact across the entire 250ms lookback window.
   */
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

export interface DetectedHandInput {
  landmarks: ReadonlyArray<Point2D>;
  worldLandmarks?: ReadonlyArray<Point3D>;
}

/**
 * Per-hand CV state machine encapsulating mirrored coordinate mapping,
 * One-Euro smoothing, 250ms lookback buffer, scale-normalized recoil detection
 * with downward-return hysteresis, and wrist-roll reload detection.
 */
export class HandGestureProcessor {
  public readonly id: HandSlotId;
  private readonly filterX = new OneEuroFilter(1.0);
  private readonly filterY = new OneEuroFilter(1.0);
  private readonly aimBuffer = new AimRingBuffer(64);

  private active = false;
  private lastSeenMs = -Infinity;
  private lastSampleMs = -Infinity;
  private prevRawTipY: number | null = null;
  private smoothedHandScale = 0.2;

  private aimX = 0.5;
  private aimY = 0.5;
  private lookbackAimX = 0.5;
  private lookbackAimY = 0.5;
  private mirroredLandmarks: Point2D[] = [];
  private indexExtended = false;
  private upwardVelocity = 0;
  private rollAngleDeg = 0;
  private lastShotVelocity = 0;

  private ammo = MAX_AMMO;
  private recoilArmed = true;
  private rollArmed = true;
  private shotCooldownUntilMs = 0;
  private downwardBounceGuardUntilMs = 0;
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

  public updateDetected(
    input: DetectedHandInput,
    timestampMs: number,
    aspectRatio: number,
    config: TuningConfig,
  ): { shot: ShotEvent | null; reload: ReloadEvent | null } {
    const dtTickMs = this.lastUpdateTickMs > 0 ? Math.max(0, Math.min(100, timestampMs - this.lastUpdateTickMs)) : 16;
    this.lastUpdateTickMs = timestampMs;

    const wasLongAbsent = timestampMs - this.lastSeenMs > FILTER_RESET_GAP_MS;
    if (wasLongAbsent) {
      this.filterX.reset();
      this.filterY.reset();
      this.aimBuffer.clear();
      this.prevRawTipY = null;
      this.upwardVelocity = 0;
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
    const rawScale = Math.hypot(
      (middleMcp.x - wrist.x) * aspectRatio,
      middleMcp.y - wrist.y,
    );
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

    // Evaluate finger-gun posture (3D world landmarks handle straight-at-camera foreshortening).
    this.indexExtended = computeIndexExtended(mirrored, input.worldLandmarks, aspectRatio);

    // Compute hand roll angle from palm vector (index MCP -> pinky MCP) relative to upright pose.
    const palmDx = (pinkyMcp.x - indexMcp.x) * aspectRatio;
    const palmDy = pinkyMcp.y - indexMcp.y;
    if (Math.hypot(palmDx, palmDy) >= 0.015) {
      const rawRollDeg = Math.abs((Math.atan2(palmDx, palmDy) * 180) / Math.PI);
      this.rollAngleDeg = wasLongAbsent
        ? rawRollDeg
        : this.rollAngleDeg * 0.3 + rawRollDeg * 0.7;
    }

    // Compute scale-normalized upward vertical velocity (-dy in screen space).
    const dtSampleMs = timestampMs - this.lastSampleMs;
    if (this.prevRawTipY !== null && dtSampleMs >= 6 && dtSampleMs <= 160) {
      const dtSec = dtSampleMs / 1000;
      const dy = indexTip.y - this.prevRawTipY;
      this.upwardVelocity = (-dy / dtSec) / this.smoothedHandScale;
    } else if (dtSampleMs > 160) {
      this.upwardVelocity = 0;
    }
    this.prevRawTipY = indexTip.y;
    this.lastSampleMs = timestampMs;

    // 1. Check wrist-roll reload first so rolling to reload never causes a stray shot.
    let reloadEvent: ReloadEvent | null = null;
    const reloadRearmDeg = Math.max(15, config.reloadRollAngleDeg - 15);
    if (this.rollAngleDeg < reloadRearmDeg) {
      this.rollArmed = true;
    }

    if (
      this.ammo < MAX_AMMO &&
      this.rollArmed &&
      timestampMs >= this.reloadLockUntilMs &&
      this.rollAngleDeg >= config.reloadRollAngleDeg
    ) {
      this.ammo = MAX_AMMO;
      this.rollArmed = false;
      this.recoilArmed = false;
      this.reloadStartMs = timestampMs;
      this.reloadLockUntilMs = timestampMs + RELOAD_LOCK_MS;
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
        timestampMs + 70,
      );
    }

    if (!this.recoilArmed && this.upwardVelocity <= config.recoilThreshold * 0.25) {
      this.recoilArmed = true;
    }

    // 3. Evaluate recoil flick shot using lookback aim position.
    let shotEvent: ShotEvent | null = null;
    const isReloadLocked = timestampMs < this.reloadLockUntilMs;
    const isApproachingReloadTilt =
      this.ammo < MAX_AMMO && this.rollAngleDeg >= Math.max(25, config.reloadRollAngleDeg - 8);

    if (
      this.recoilArmed &&
      this.indexExtended &&
      !isReloadLocked &&
      !isApproachingReloadTilt &&
      timestampMs >= this.shotCooldownUntilMs &&
      timestampMs >= this.downwardBounceGuardUntilMs &&
      this.upwardVelocity >= config.recoilThreshold
    ) {
      this.recoilArmed = false;
      this.shotCooldownUntilMs = timestampMs + config.shotCooldownMs;
      this.recoilBadgeUntilMs = timestampMs + Math.min(config.shotCooldownMs, 180);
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
    const dtTickMs = this.lastUpdateTickMs > 0 ? Math.max(0, Math.min(100, timestampMs - this.lastUpdateTickMs)) : 16;
    this.lastUpdateTickMs = timestampMs;

    this.upwardVelocity *= 0.7;
    if (Math.abs(this.upwardVelocity) < 0.05) {
      this.upwardVelocity = 0;
    }

    if (timestampMs - this.lastSeenMs > HAND_ABSENCE_GRACE_MS) {
      this.active = false;
      this.mirroredLandmarks = [];
      this.prevRawTipY = null;
    }

    this.advanceAnimations(dtTickMs);
  }

  public tickVisuals(timestampMs: number): void {
    const dtTickMs = this.lastUpdateTickMs > 0 ? Math.max(0, Math.min(100, timestampMs - this.lastUpdateTickMs)) : 16;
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
      indexExtended: this.indexExtended,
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
            this.smoothedFps = this.smoothedFps === 0 ? instFps : this.smoothedFps * 0.85 + instFps * 0.15;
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

    // Pick the primary hand for telemetry bars (prefer right hand, or whichever is active/faster).
    const primary = pickPrimaryTelemetryHand(rightSnap, leftSnap);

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

  /**
   * Maps up to 2 detected MediaPipe hands onto stable 'right' and 'left' slots,
   * using handedness labels first and wrist proximity to resolve rare label collisions.
   */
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

    // Both hands reported identical handedness on this frame; match via previous wrist positions.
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

    // Default spatial tie-breaker: rightmost mirrored hand is 'right'.
    const x0 = wrist0 ? 1 - wrist0.x : 0.5;
    const x1 = wrist1 ? 1 - wrist1.x : 0.5;
    if (x0 >= x1) {
      return { right: makeInput(0), left: makeInput(1) };
    }
    return { right: makeInput(1), left: makeInput(0) };
  }
}

async function loadVisionFileset(): Promise<Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>> {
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

function computeIndexExtended(
  mirrored2D: ReadonlyArray<Point2D>,
  world3D: ReadonlyArray<Point3D> | undefined,
  aspectRatio: number,
): boolean {
  if (world3D && world3D.length > LM_INDEX_TIP) {
    const w0 = world3D[LM_WRIST];
    const w5 = world3D[LM_INDEX_MCP];
    const w6 = world3D[LM_INDEX_PIP];
    const w8 = world3D[LM_INDEX_TIP];
    if (w0 && w5 && w6 && w8) {
      const tipDist = dist3D(w0, w8);
      const pipDist = dist3D(w0, w6);
      const v1x = w6.x - w5.x;
      const v1y = w6.y - w5.y;
      const v1z = w6.z - w5.z;
      const v2x = w8.x - w6.x;
      const v2y = w8.y - w6.y;
      const v2z = w8.z - w6.z;
      const mag1 = Math.hypot(v1x, v1y, v1z);
      const mag2 = Math.hypot(v2x, v2y, v2z);
      const cosAngle = mag1 > 1e-5 && mag2 > 1e-5 ? (v1x * v2x + v1y * v2y + v1z * v2z) / (mag1 * mag2) : 0;
      return tipDist > pipDist * 1.06 && cosAngle > 0.2;
    }
  }

  const p0 = mirrored2D[LM_WRIST];
  const p5 = mirrored2D[LM_INDEX_MCP];
  const p6 = mirrored2D[LM_INDEX_PIP];
  const p8 = mirrored2D[LM_INDEX_TIP];
  if (!p0 || !p5 || !p6 || !p8) {
    return false;
  }

  const tipDist = Math.hypot((p8.x - p0.x) * aspectRatio, p8.y - p0.y);
  const pipDist = Math.hypot((p6.x - p0.x) * aspectRatio, p6.y - p0.y);
  const v1x = (p6.x - p5.x) * aspectRatio;
  const v1y = p6.y - p5.y;
  const v2x = (p8.x - p6.x) * aspectRatio;
  const v2y = p8.y - p6.y;
  const mag1 = Math.hypot(v1x, v1y);
  const mag2 = Math.hypot(v2x, v2y);
  const cosAngle = mag1 > 1e-5 && mag2 > 1e-5 ? (v1x * v2x + v1y * v2y) / (mag1 * mag2) : 0;
  return tipDist > pipDist * 1.06 && cosAngle > 0.15;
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

function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(a: Point3D, b: Point3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}
