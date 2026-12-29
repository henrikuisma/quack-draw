export type HandSlotId = 'left' | 'right';

export type HandBadgeState = 'READY' | 'RECOIL' | 'RELOAD' | 'EMPTY' | 'NO GUN';

export type SessionPhase = 'menu' | 'loading' | 'error' | 'ready-check' | 'playing' | 'paused';

export interface GunPoseStatus {
  indexExtended: boolean;
  middleExtended: boolean;
  thumbUp: boolean;
  gripCurled: boolean;
  sidewaysBackFacing: boolean;
  /** True when index & middle fingers extend forward, thumb is up, and grip fingers are curled. */
  isGunPose: boolean;
  /** True when isGunPose holds and the hand is oriented upright sideways / back-of-hand toward camera. */
  isReadyPose: boolean;
}

export type DuckKind = 'classic' | 'golden' | 'bandit';

export type RailLayer = 0 | 1 | 2;

export interface Point2D {
  x: number;
  y: number;
}

export interface Point3D extends Point2D {
  z: number;
}

export interface AimSample {
  x: number;
  y: number;
  timestampMs: number;
}

export interface TuningConfig {
  /** Multiplier scaling hand movement around screen center for faster aiming reach. */
  aimSensitivity: number;
  /** Minimum normalized upward velocity (hand-scales/sec) to fire a shot. */
  recoilThreshold: number;
  /** Milliseconds to rewind aim position when a recoil flick triggers. */
  aimLookbackMs: number;
  /** Minimum interval in milliseconds between consecutive shots per hand. */
  shotCooldownMs: number;
  /** One-Euro filter minimum cutoff frequency (Hz) when aim is steady. */
  oneEuroMinCutoff: number;
  /** One-Euro filter speed coefficient controlling responsiveness to fast moves. */
  oneEuroBeta: number;
  /** Thumb tilt angle in degrees from straight up to trigger a reload. */
  reloadRollAngleDeg: number;
  /** Multiplier applied to duck hitboxes for arcade shot generosity. */
  hitboxForgiveness: number;
}

export const DEFAULT_TUNING_CONFIG: TuningConfig = {
  aimSensitivity: 1.65,
  recoilThreshold: 10.0,
  aimLookbackMs: 70,
  shotCooldownMs: 220,
  oneEuroMinCutoff: 1.4,
  oneEuroBeta: 6.0,
  reloadRollAngleDeg: 65,
  hitboxForgiveness: 1.2,
};

export interface ShotEvent {
  handId: HandSlotId;
  /** Mirrored normalized aim coordinates evaluated at lookbackMs in the past. */
  aimX: number;
  aimY: number;
  velocity: number;
  timestampMs: number;
  dryFire: boolean;
}

export interface ReloadEvent {
  handId: HandSlotId;
  rollAngleDeg: number;
  timestampMs: number;
}

export interface HandStateSnapshot {
  id: HandSlotId;
  active: boolean;
  /** Current smoothed aim coordinate in mirrored normalized [0..1] space. */
  aimX: number;
  aimY: number;
  /** Buffered aim coordinate from lookbackMs ago for visual/tuning feedback. */
  lookbackAimX: number;
  lookbackAimY: number;
  /** Mirrored normalized 21 hand landmarks for PiP skeleton rendering. */
  landmarks: Point2D[];
  handScale: number;
  indexExtended: boolean;
  isGunPose: boolean;
  gunPose: GunPoseStatus;
  /** Normalized upward vertical velocity in hand-scales/sec (positive = upward). */
  upwardVelocity: number;
  /** Absolute wrist roll angle in degrees from upright revolver orientation. */
  rollAngleDeg: number;
  lastShotVelocity: number;
  ammo: number;
  maxAmmo: number;
  badge: HandBadgeState;
  /** Normalized [0..1] progress through the reload lock/animation. */
  reloadProgress: number;
  /** Visual cylinder rotation in radians for the revolver HUD. */
  cylinderAngleRad: number;
  muzzleFlashRemainingMs: number;
}

export interface TrackingTelemetry {
  fps: number;
  activeHands: number;
  primaryUpwardVelocity: number;
  primaryPeakVelocity: number;
  primaryRollAngleDeg: number;
  lastShotVelocity: number;
  primaryBadge: HandBadgeState | 'IDLE';
}

export interface TrackingFrame {
  timestampMs: number;
  hands: Record<HandSlotId, HandStateSnapshot>;
  shots: ShotEvent[];
  reloads: ReloadEvent[];
  telemetry: TrackingTelemetry;
}

export interface DuckEntity {
  id: number;
  kind: DuckKind;
  layer: RailLayer;
  /** Normalized horizontal coordinate [0..1], slightly outside bounds during spawn/despawn. */
  x: number;
  /** Normalized vertical coordinate [0..1] along the rail or behind cover. */
  y: number;
  /** Base Y anchor for bobbing or bandit popup motion. */
  baseY: number;
  /** Normalized horizontal velocity in screen widths/sec. */
  vx: number;
  /** Facing direction: 1 = moving right, -1 = moving left. */
  facing: 1 | -1;
  /** Visual scale relative to base duck size. */
  scale: number;
  /** Hitbox half-width and half-height in normalized coordinates before forgiveness. */
  hitRadiusX: number;
  hitRadiusY: number;
  points: number;
  bobPhase: number;
  /** Bandit popup lifecycle fields. */
  popupTimerMs: number;
  popupDurationMs: number;
  popupAmount: number;
  coverSlotIndex: number;
  /** Hit animation state (flips backward on wooden hinge). */
  hit: boolean;
  hitTimerMs: number;
  hitFlipProgress: number;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  ageMs: number;
  lifeMs: number;
  color: string;
  kind: 'smoke' | 'spark' | 'feather' | 'wood';
  rotation: number;
  rotationSpeed: number;
}

export interface MuzzleFlash {
  x: number;
  y: number;
  ageMs: number;
  lifeMs: number;
  radius: number;
  rotation: number;
}

export interface FxBurst {
  kind: 'muzzle' | 'duck_hit' | 'miss_puff';
  x: number;
  y: number;
  ageMs: number;
  durationMs: number;
  scale: number;
}

export interface FloatingPopup {
  id: number;
  x: number;
  y: number;
  text: string;
  subtext?: string;
  color: string;
  ageMs: number;
  lifeMs: number;
  scale: number;
}

export interface CoverProp {
  slotIndex: number;
  x: number;
  y: number;
  kind: 'crate' | 'barrel';
}

export interface GameSnapshot {
  score: number;
  bestScore: number;
  combo: number;
  maxCombo: number;
  hits: number;
  shotsFired: number;
  elapsedMs: number;
  shakeOffsetX: number;
  shakeOffsetY: number;
  ducks: DuckEntity[];
  coverProps: CoverProp[];
  particles: Particle[];
  muzzleFlashes: MuzzleFlash[];
  fxBursts: FxBurst[];
  popups: FloatingPopup[];
  railScrollOffsets: [number, number, number];
}
