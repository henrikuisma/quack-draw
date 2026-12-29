import { describe, expect, it } from 'vitest';
import { AimRingBuffer, HandGestureProcessor, OneEuroFilter } from './HandTracker';
import {
  DEFAULT_TUNING_CONFIG,
  type HandSlotId,
  type Point2D,
  type TuningConfig,
} from '../types';

interface SyntheticHandOptions {
  slotId?: HandSlotId;
  tipX: number;
  tipY: number;
  handScale?: number;
  /** Thumb tilt angle in degrees from straight up (0° = straight up, 90° = sideways horizontal). */
  thumbRollDeg?: number;
  indexExtended?: boolean;
  middleExtended?: boolean;
  thumbUp?: boolean;
  openPalm?: boolean;
  palmFacingCamera?: boolean;
}

/**
 * Generates anatomically consistent un-mirrored 2D landmarks for unit tests.
 */
function makeHandLandmarks(opts: SyntheticHandOptions): Point2D[] {
  const slotId = opts.slotId ?? 'right';
  const scale = opts.handScale ?? 0.2;
  const thumbUp = opts.thumbUp ?? true;
  const thumbRollDeg = opts.thumbRollDeg ?? (thumbUp ? 0 : 140);
  const thumbRollRad = (thumbRollDeg * Math.PI) / 180;
  const indexExt = opts.indexExtended ?? true;
  const middleExt = opts.middleExtended ?? true;
  const openPalm = opts.openPalm ?? false;
  const palmFacingCamera = opts.palmFacingCamera ?? false;

  // Un-mirrored camera coordinates (HandGestureProcessor mirrors X via 1 - x).
  const rawTipX = 1 - opts.tipX;
  const rawTipY = opts.tipY;

  const backDir = slotId === 'right' ? 1 : -1;
  const lateralDir = palmFacingCamera ? -backDir : backDir;

  const wristX = rawTipX - lateralDir * scale * 1.1;
  const wristY = rawTipY + scale * 1.25;
  const middleMcpX = wristX + lateralDir * scale * 0.55;
  const middleMcpY = wristY - scale * 0.835;

  const palmLen = scale * 0.48;
  const indexMcpX = middleMcpX;
  const indexMcpY = middleMcpY - palmLen * 0.2;
  const pinkyMcpX = indexMcpX;
  const pinkyMcpY = indexMcpY + palmLen;

  const landmarks: Point2D[] = Array.from({ length: 21 }, () => ({
    x: wristX,
    y: wristY,
  }));

  landmarks[0] = { x: wristX, y: wristY };

  // Thumb (2 -> 3 -> 4) tilted by thumbRollRad from straight vertical up (0, -1).
  const thumbMcpX = indexMcpX - lateralDir * scale * 0.12;
  const thumbMcpY = indexMcpY + scale * 0.05;
  const thumbLen = scale * 0.45;
  const thumbDx = Math.sin(thumbRollRad) * thumbLen;
  const thumbDy = -Math.cos(thumbRollRad) * thumbLen;

  landmarks[2] = { x: thumbMcpX, y: thumbMcpY };
  landmarks[3] = { x: thumbMcpX + thumbDx * 0.52, y: thumbMcpY + thumbDy * 0.52 };
  landmarks[4] = { x: thumbMcpX + thumbDx, y: thumbMcpY + thumbDy };

  // Index (5 -> 6 -> 8): pointing forward/upward from indexMcp toward rawTip
  landmarks[5] = { x: indexMcpX, y: indexMcpY };
  landmarks[6] = {
    x: indexExt ? (indexMcpX + rawTipX) * 0.5 : indexMcpX + lateralDir * scale * 0.2,
    y: indexExt ? (indexMcpY + rawTipY) * 0.5 : indexMcpY - scale * 0.1,
  };
  landmarks[8] = {
    x: indexExt ? rawTipX : wristX + lateralDir * scale * 0.2,
    y: indexExt ? rawTipY : indexMcpY + scale * 0.18,
  };

  // Middle (9 -> 10 -> 12): parallel to index barrel when extended
  const middleTipX = rawTipX + lateralDir * scale * 0.06;
  const middleTipY = rawTipY + scale * 0.08;
  landmarks[9] = { x: middleMcpX, y: middleMcpY };
  landmarks[10] = {
    x: middleExt ? (middleMcpX + middleTipX) * 0.5 : middleMcpX + lateralDir * scale * 0.2,
    y: middleExt ? (middleMcpY + middleTipY) * 0.5 : middleMcpY - scale * 0.08,
  };
  landmarks[12] = {
    x: middleExt ? middleTipX : wristX + lateralDir * scale * 0.2,
    y: middleExt ? middleTipY : middleMcpY + scale * 0.2,
  };

  // Ring (13 -> 14 -> 16)
  const ringMcpX = (middleMcpX + pinkyMcpX) * 0.5;
  const ringMcpY = (middleMcpY + pinkyMcpY) * 0.5;
  landmarks[13] = { x: ringMcpX, y: ringMcpY };
  landmarks[14] = {
    x: ringMcpX + lateralDir * scale * 0.1,
    y: openPalm ? ringMcpY - scale * 0.3 : ringMcpY - scale * 0.06,
  };
  landmarks[16] = {
    x: openPalm ? ringMcpX + lateralDir * scale * 0.22 : wristX + lateralDir * scale * 0.12,
    y: openPalm ? ringMcpY - scale * 0.62 : ringMcpY + scale * 0.1,
  };

  // Pinky (17 -> 18 -> 20)
  landmarks[17] = { x: pinkyMcpX, y: pinkyMcpY };
  landmarks[18] = {
    x: pinkyMcpX + lateralDir * scale * 0.08,
    y: openPalm ? pinkyMcpY - scale * 0.28 : pinkyMcpY - scale * 0.05,
  };
  landmarks[20] = {
    x: openPalm ? pinkyMcpX + lateralDir * scale * 0.18 : wristX + lateralDir * scale * 0.1,
    y: openPalm ? pinkyMcpY - scale * 0.55 : pinkyMcpY + scale * 0.08,
  };

  return landmarks;
}

describe('OneEuroFilter', () => {
  it('suppresses small jitter while tracking rapid movement responsively', () => {
    const filter = new OneEuroFilter(1.0);
    let t = 0;

    const outputs: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const jittered = 0.5 + (i % 2 === 0 ? 0.01 : -0.01);
      outputs.push(filter.filter(jittered, t, 1.4, 6.0));
      t += 16;
    }
    const maxDeviation = Math.max(...outputs.slice(4).map((v) => Math.abs(v - 0.5)));
    expect(maxDeviation).toBeLessThan(0.005);

    const jumped = filter.filter(0.85, t, 1.4, 6.0);
    expect(jumped).toBeGreaterThan(0.68);
  });
});

describe('AimRingBuffer', () => {
  it('interpolates aim coordinates accurately at lookbackMs in the past', () => {
    const buffer = new AimRingBuffer(32);
    buffer.push(0.2, 0.5, 100);
    buffer.push(0.4, 0.5, 150);
    buffer.push(0.6, 0.3, 200);

    const sample = buffer.sampleAtLookback(200, 70);
    expect(sample).not.toBeNull();
    expect(sample!.x).toBeCloseTo(0.32, 3);
    expect(sample!.y).toBeCloseTo(0.5, 3);
  });
});

describe('HandGestureProcessor', () => {
  const config: TuningConfig = { ...DEFAULT_TUNING_CONFIG };

  it('scales aim movement around screen center according to aimSensitivity', () => {
    const processor = new HandGestureProcessor('right');
    const customConfig: TuningConfig = { ...config, aimSensitivity: 1.65 };

    // Mirrored tip at (0.7, 0.3) -> 0.5 + 0.2 * 1.65 = 0.83, 0.5 - 0.2 * 1.65 = 0.17.
    processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.7, tipY: 0.3 }) },
      0,
      1.0,
      customConfig,
    );
    const snap = processor.getSnapshot(0);
    expect(snap.aimX).toBeCloseTo(0.83, 2);
    expect(snap.aimY).toBeCloseTo(0.17, 2);
  });

  it('requires index + middle extended, thumb up, and curled grip to count as a gun pose', () => {
    const right = new HandGestureProcessor('right');

    right.updateDetected(
      { landmarks: makeHandLandmarks({ slotId: 'right', tipX: 0.6, tipY: 0.5 }) },
      0,
      1.0,
      config,
    );
    const validSnap = right.getSnapshot(0);
    expect(validSnap.isGunPose).toBe(true);
    expect(validSnap.gunPose.isReadyPose).toBe(true);
    expect(validSnap.badge).toBe('READY');

    // Missing middle finger extension -> NO GUN
    right.updateDetected(
      { landmarks: makeHandLandmarks({ slotId: 'right', tipX: 0.6, tipY: 0.5, middleExtended: false }) },
      30,
      1.0,
      config,
    );
    expect(right.getSnapshot(30).isGunPose).toBe(false);
    expect(right.getSnapshot(30).badge).toBe('NO GUN');

    // Thumb tilted down -> NO GUN
    right.updateDetected(
      { landmarks: makeHandLandmarks({ slotId: 'right', tipX: 0.6, tipY: 0.5, thumbUp: false }) },
      60,
      1.0,
      config,
    );
    expect(right.getSnapshot(60).isGunPose).toBe(false);

    // Open 5-finger palm -> NO GUN
    right.updateDetected(
      { landmarks: makeHandLandmarks({ slotId: 'right', tipX: 0.6, tipY: 0.5, openPalm: true }) },
      90,
      1.0,
      config,
    );
    expect(right.getSnapshot(90).isGunPose).toBe(false);

    // Palm facing camera fails sideways back-of-hand Ready Check
    right.updateDetected(
      { landmarks: makeHandLandmarks({ slotId: 'right', tipX: 0.6, tipY: 0.5, palmFacingCamera: true }) },
      120,
      1.0,
      config,
    );
    expect(right.getSnapshot(120).gunPose.sidewaysBackFacing).toBe(false);
    expect(right.getSnapshot(120).gunPose.isReadyPose).toBe(false);
  });

  it('fires on upward recoil flick using time-machine lookback aim and never triggers reload while thumb is upright', () => {
    const processor = new HandGestureProcessor('right');
    const unitSensConfig: TuningConfig = { ...config, aimSensitivity: 1.0 };
    let t = 0;

    for (let i = 0; i < 6; i += 1) {
      const res = processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.6, tipY: 0.6, thumbRollDeg: 8 }) },
        t,
        1.0,
        unitSensConfig,
      );
      expect(res.shot).toBeNull();
      expect(res.reload).toBeNull();
      t += 30;
    }

    // Sharp upward recoil kick with upright thumb: shoots cleanly, roll angle stays ~8°, never reloads.
    const kick = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.6, tipY: 0.52, thumbRollDeg: 10 }) },
      t,
      1.0,
      unitSensConfig,
    );

    expect(kick.shot).not.toBeNull();
    expect(kick.reload).toBeNull();
    expect(kick.shot!.dryFire).toBe(false);
    expect(kick.shot!.aimY).toBeCloseTo(0.6, 2);
    expect(processor.getSnapshot(t).rollAngleDeg).toBeLessThan(15);
    expect(processor.getSnapshot(t).ammo).toBe(5);
  });

  it('fires reliably when aiming at the screen with slight thumb tilt and minor jitter', () => {
    const processor = new HandGestureProcessor('right');
    let t = 0;

    for (let i = 0; i < 5; i += 1) {
      processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.55, tipY: 0.6, thumbRollDeg: 22 }) },
        t,
        1.0,
        config,
      );
      t += 30;
    }

    const flick = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.55, tipY: 0.52, thumbRollDeg: 26 }) },
      t,
      1.0,
      config,
    );
    expect(flick.shot).not.toBeNull();
    expect(flick.reload).toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(5);
  });

  it('never fires when thumb is tilting sideways toward reload', () => {
    const processor = new HandGestureProcessor('right');
    let t = 0;

    for (let i = 0; i < 5; i += 1) {
      processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.6, thumbRollDeg: 15 }) },
        t,
        1.0,
        config,
      );
      t += 30;
    }

    // Tilting thumb sideways past 55° while fingertip moves up must NOT fire.
    const twistFrame = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.52, thumbRollDeg: 75 }) },
      t,
      1.0,
      config,
    );
    expect(twistFrame.shot).toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(6);
  });

  it('prevents double-firing on cooldown and downward return bounce', () => {
    const processor = new HandGestureProcessor('right');
    const fastCooldown: TuningConfig = { ...config, shotCooldownMs: 120 };
    let t = 0;

    for (let i = 0; i < 4; i += 1) {
      processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.6 }) },
        t,
        1.0,
        fastCooldown,
      );
      t += 30;
    }

    const first = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51 }) },
      t,
      1.0,
      fastCooldown,
    );
    expect(first.shot).not.toBeNull();
    t += 30;

    const sustained = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.43 }) },
      t,
      1.0,
      fastCooldown,
    );
    expect(sustained.shot).toBeNull();
    t += 120;

    processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.62 }) },
      t,
      1.0,
      fastCooldown,
    );
    t += 30;

    const rebound = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.53 }) },
      t,
      1.0,
      fastCooldown,
    );
    expect(rebound.shot).toBeNull();
  });

  it('reloads when thumb tilts sideways past threshold and locks shooting until upright return', () => {
    const processor = new HandGestureProcessor('right');
    let t = 0;

    // Fire one round so ammo becomes 5/6.
    for (let i = 0; i < 4; i += 1) {
      processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.6, thumbRollDeg: 5 }) },
        t,
        1.0,
        config,
      );
      t += 30;
    }
    const shot = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, thumbRollDeg: 5 }) },
      t,
      1.0,
      config,
    );
    expect(shot.shot).not.toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(5);

    // Wait past post-shot reload suppression (240ms).
    t += 300;

    // Tilt thumb sideways past 65° and hold >= 55ms across consecutive frames.
    processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, thumbRollDeg: 85 }) },
      t,
      1.0,
      config,
    );
    t += 30;
    processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, thumbRollDeg: 88 }) },
      t,
      1.0,
      config,
    );
    t += 30;
    const preHoldFrame = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, thumbRollDeg: 88 }) },
      t,
      1.0,
      config,
    );
    expect(preHoldFrame.reload).toBeNull();
    t += 30;
    const reloadFrame = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, thumbRollDeg: 88 }) },
      t,
      1.0,
      config,
    );

    expect(reloadFrame.reload).not.toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(6);
    expect(processor.getSnapshot(t).badge).toBe('RELOAD');

    // Flick while still within 400ms lock must not fire.
    t += 200;
    const lockedShot = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.42, thumbRollDeg: 5 }) },
      t,
      1.0,
      config,
    );
    expect(lockedShot.shot).toBeNull();

    // Twisting thumb back upright right after lock ends is guarded briefly.
    t += 250;
    const returnShot = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.34, thumbRollDeg: 8 }) },
      t,
      1.0,
      config,
    );
    expect(returnShot.shot).toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(6);
  });

  it('ignores upward flicks when not holding a valid gun pose', () => {
    const processor = new HandGestureProcessor('left');
    let t = 0;

    for (let i = 0; i < 4; i += 1) {
      processor.updateDetected(
        { landmarks: makeHandLandmarks({ slotId: 'left', tipX: 0.4, tipY: 0.6, indexExtended: false }) },
        t,
        1.0,
        config,
      );
      t += 30;
    }

    const fistFlick = processor.updateDetected(
      { landmarks: makeHandLandmarks({ slotId: 'left', tipX: 0.4, tipY: 0.5, indexExtended: false }) },
      t,
      1.0,
      config,
    );
    expect(fistFlick.shot).toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(6);
  });
});
