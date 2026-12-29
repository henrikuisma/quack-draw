import { describe, expect, it } from 'vitest';
import { AimRingBuffer, HandGestureProcessor, OneEuroFilter } from './HandTracker';
import {
  DEFAULT_TUNING_CONFIG,
  type HandSlotId,
  type Point2D,
  type Point3D,
  type TuningConfig,
} from '../types';

interface SyntheticHandOptions {
  slotId?: HandSlotId;
  tipX: number;
  tipY: number;
  handScale?: number;
  rollDeg?: number;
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
  const rollRad = ((opts.rollDeg ?? 0) * Math.PI) / 180;
  const indexExt = opts.indexExtended ?? true;
  const middleExt = opts.middleExtended ?? true;
  const thumbUp = opts.thumbUp ?? true;
  const openPalm = opts.openPalm ?? false;
  const palmFacingCamera = opts.palmFacingCamera ?? false;

  // Un-mirrored camera coordinates (HandGestureProcessor mirrors X via 1 - x).
  const rawTipX = 1 - opts.tipX;
  const rawTipY = opts.tipY;

  // Place wrist laterally offset so back-of-hand vs palm-facing orientation has realistic cross product.
  // For right hand sideways pointing toward center with back of hand toward camera:
  // wrist is to camera's left (smaller x) and knuckles are to camera's right (larger x).
  const backDir = slotId === 'right' ? 1 : -1;
  const lateralDir = palmFacingCamera ? -backDir : backDir;

  const wristX = rawTipX - lateralDir * scale * 1.1;
  const wristY = rawTipY + scale * 1.25;
  const middleMcpX = wristX + lateralDir * scale * 0.55;
  const middleMcpY = wristY - scale * 0.835;

  // Palm vector (5 -> 17) rotated by rollRad from straight downward (0, +1).
  const palmLen = scale * 0.48;
  const indexMcpX = middleMcpX;
  const indexMcpY = middleMcpY - palmLen * 0.2;
  const pinkyMcpX = indexMcpX + Math.sin(rollRad) * palmLen;
  const pinkyMcpY = indexMcpY + Math.cos(rollRad) * palmLen;

  const landmarks: Point2D[] = Array.from({ length: 21 }, () => ({
    x: wristX,
    y: wristY,
  }));

  landmarks[0] = { x: wristX, y: wristY };

  // Thumb (2 -> 3 -> 4)
  landmarks[2] = { x: indexMcpX - lateralDir * scale * 0.12, y: indexMcpY + scale * 0.05 };
  landmarks[3] = {
    x: indexMcpX - lateralDir * scale * 0.1,
    y: thumbUp ? indexMcpY - scale * 0.18 : indexMcpY + scale * 0.2,
  };
  landmarks[4] = {
    x: indexMcpX - lateralDir * scale * 0.08,
    y: thumbUp ? indexMcpY - scale * 0.42 : indexMcpY + scale * 0.32,
  };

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

  it('requires index + middle extended, thumb up, and curled grip to count as a gun pose', () => {
    const right = new HandGestureProcessor('right');

    // Valid double-finger gun pose sideways with back of hand toward camera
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

    // Missing thumb up -> NO GUN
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

  it('fires on upward recoil flick using time-machine lookback aim and decrements ammo', () => {
    const processor = new HandGestureProcessor('right');
    let t = 0;

    for (let i = 0; i < 6; i += 1) {
      const res = processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.6, tipY: 0.6 }) },
        t,
        1.0,
        config,
      );
      expect(res.shot).toBeNull();
      t += 30;
    }

    // Sharp upward recoil kick over 30ms (-dy = 0.08 / scale 0.2 = 0.4 scales -> ~13.3 h/s).
    const kick = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.6, tipY: 0.52 }) },
      t,
      1.0,
      config,
    );

    expect(kick.shot).not.toBeNull();
    expect(kick.shot!.dryFire).toBe(false);
    expect(kick.shot!.aimY).toBeCloseTo(0.6, 2);
    expect(processor.getSnapshot(t).ammo).toBe(5);
  });

  it('fires reliably when aiming at the screen with natural cant and minor roll jitter during recoil', () => {
    const processor = new HandGestureProcessor('right');
    let t = 0;

    // Natural ergonomic hand tilt (~34°) pointing toward the monitor.
    for (let i = 0; i < 5; i += 1) {
      processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.55, tipY: 0.6, rollDeg: 34 }) },
        t,
        1.0,
        config,
      );
      t += 30;
    }

    // Sharp upward recoil flick accompanied by minor 6° roll jitter (200°/s < 280°/s guard) must STILL fire.
    const flick = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.55, tipY: 0.52, rollDeg: 40 }) },
      t,
      1.0,
      config,
    );
    expect(flick.shot).not.toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(5);
  });

  it('never fires when wrist is actively twisting fast into the reload zone', () => {
    const processor = new HandGestureProcessor('right');
    let t = 0;

    for (let i = 0; i < 5; i += 1) {
      processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.6, rollDeg: 25 }) },
        t,
        1.0,
        config,
      );
      t += 30;
    }

    // Rapid wrist twist well into reload zone (+35° to 60° in 30ms) AND upward fingertip jump must NOT shoot.
    const twistFrame = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.52, rollDeg: 60 }) },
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

  it('reloads after steady wrist roll hold, locks shooting, and prevents accidental shot on upright return', () => {
    const processor = new HandGestureProcessor('right');
    let t = 0;

    // Fire one round so ammo becomes 5/6.
    for (let i = 0; i < 4; i += 1) {
      processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.6, rollDeg: 5 }) },
        t,
        1.0,
        config,
      );
      t += 30;
    }
    const shot = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, rollDeg: 5 }) },
      t,
      1.0,
      config,
    );
    expect(shot.shot).not.toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(5);

    // Wait past post-shot reload suppression (260ms).
    t += 300;

    // Roll wrist past 65° and hold >= 55ms across consecutive frames.
    processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, rollDeg: 85 }) },
      t,
      1.0,
      config,
    );
    t += 30;
    processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, rollDeg: 88 }) },
      t,
      1.0,
      config,
    );
    t += 30;
    const preHoldFrame = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, rollDeg: 88 }) },
      t,
      1.0,
      config,
    );
    expect(preHoldFrame.reload).toBeNull();
    t += 30;
    const reloadFrame = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.51, rollDeg: 88 }) },
      t,
      1.0,
      config,
    );

    expect(reloadFrame.reload).not.toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(6);
    expect(processor.getSnapshot(t).badge).toBe('RELOAD');

    // Flick while still within 450ms lock must not fire.
    t += 200;
    const lockedShot = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.42, rollDeg: 5 }) },
      t,
      1.0,
      config,
    );
    expect(lockedShot.shot).toBeNull();

    // Twisting back upright immediately after lock ends must also be guarded briefly.
    t += 300;
    const returnShot = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.34, rollDeg: 8 }) },
      t,
      1.0,
      config,
    );
    expect(returnShot.shot).toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(6);
  });

  it('keeps 3D true roll near zero during steep upward recoil pitch so shooting never triggers reload', () => {
    const processor = new HandGestureProcessor('right');
    const makePitchedWorld = (pitchDeg: number): Point3D[] => {
      const p = (pitchDeg * Math.PI) / 180;
      const pts: Point3D[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
      // Wrist at origin; hand points forward (-Z) pitched upward (-Y).
      pts[0] = { x: 0, y: 0, z: 0 };
      pts[9] = { x: 0, y: -Math.sin(p) * 0.09, z: -Math.cos(p) * 0.09 };
      // Upright palm vector (5 -> 17) pitches along with hand without rolling sideways.
      pts[5] = { x: 0, y: pts[9].y - Math.cos(p) * 0.03, z: pts[9].z + Math.sin(p) * 0.03 };
      pts[17] = { x: 0, y: pts[9].y + Math.cos(p) * 0.03, z: pts[9].z - Math.sin(p) * 0.03 };
      return pts;
    };

    processor.updateDetected(
      {
        landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.6 }),
        worldLandmarks: makePitchedWorld(50),
      },
      0,
      1.0,
      config,
    );

    expect(processor.getSnapshot(0).rollAngleDeg).toBeLessThan(10);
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
