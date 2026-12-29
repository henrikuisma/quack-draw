import { describe, expect, it } from 'vitest';
import { AimRingBuffer, HandGestureProcessor, OneEuroFilter } from './HandTracker';
import { DEFAULT_TUNING_CONFIG, type Point2D, type TuningConfig } from '../types';

function makeHandLandmarks(opts: {
  tipX: number;
  tipY: number;
  handScale?: number;
  rollDeg?: number;
  indexExtended?: boolean;
}): Point2D[] {
  const scale = opts.handScale ?? 0.2;
  const rollRad = ((opts.rollDeg ?? 0) * Math.PI) / 180;
  const extended = opts.indexExtended ?? true;

  // Un-mirrored camera coordinates (HandGestureProcessor mirrors X via 1 - x).
  const rawTipX = 1 - opts.tipX;
  const rawTipY = opts.tipY;

  const wristX = rawTipX;
  const wristY = rawTipY + scale * 1.4;
  const middleMcpX = wristX;
  const middleMcpY = wristY - scale;

  // Palm vector (5 -> 17) rotated by rollRad from straight downward (0, +1).
  const palmLen = scale * 0.45;
  const indexMcpX = wristX;
  const indexMcpY = rawTipY + scale * 0.68;
  const pinkyMcpX = indexMcpX + Math.sin(rollRad) * palmLen;
  const pinkyMcpY = indexMcpY + Math.cos(rollRad) * palmLen;

  const pipX = rawTipX;
  const pipY = extended ? rawTipY + scale * 0.34 : rawTipY - scale * 0.2;

  const landmarks: Point2D[] = Array.from({ length: 21 }, () => ({
    x: wristX,
    y: wristY,
  }));

  landmarks[0] = { x: wristX, y: wristY };
  landmarks[5] = { x: indexMcpX, y: indexMcpY };
  landmarks[6] = { x: pipX, y: pipY };
  landmarks[8] = { x: rawTipX, y: rawTipY };
  landmarks[9] = { x: middleMcpX, y: middleMcpY };
  landmarks[17] = { x: pinkyMcpX, y: pinkyMcpY };
  return landmarks;
}

describe('OneEuroFilter', () => {
  it('suppresses small jitter while tracking rapid movement responsively', () => {
    const filter = new OneEuroFilter(1.0);
    let t = 0;

    // Small steady-state oscillation around 0.5 should be heavily smoothed.
    const outputs: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const jittered = 0.5 + (i % 2 === 0 ? 0.01 : -0.01);
      outputs.push(filter.filter(jittered, t, 1.4, 6.0));
      t += 16;
    }
    const maxDeviation = Math.max(...outputs.slice(4).map((v) => Math.abs(v - 0.5)));
    expect(maxDeviation).toBeLessThan(0.005);

    // Sudden fast jump should converge quickly thanks to beta.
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

    // 70ms before t=200 is t=130 (60% between t=100 and t=150).
    const sample = buffer.sampleAtLookback(200, 70);
    expect(sample).not.toBeNull();
    expect(sample!.x).toBeCloseTo(0.32, 3);
    expect(sample!.y).toBeCloseTo(0.5, 3);
  });
});

describe('HandGestureProcessor', () => {
  const config: TuningConfig = { ...DEFAULT_TUNING_CONFIG };

  it('fires on upward recoil flick using time-machine lookback aim and decrements ammo', () => {
    const processor = new HandGestureProcessor('right');
    let t = 0;

    // Hold steady aim at (0.6, 0.6) for 150ms.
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

    // Sudden sharp upward recoil kick (-dy = 0.06 over 30ms with scale 0.2 => 10 h/s > 6.5).
    const kick = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.6, tipY: 0.54 }) },
      t,
      1.0,
      config,
    );

    expect(kick.shot).not.toBeNull();
    expect(kick.shot!.dryFire).toBe(false);
    // Lookback aim must remain anchored near pre-flick y = 0.60, not y = 0.54.
    expect(kick.shot!.aimY).toBeCloseTo(0.6, 2);
    expect(processor.getSnapshot(t).ammo).toBe(5);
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

    // Frame 1: upward flick fires.
    const first = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.53 }) },
      t,
      1.0,
      fastCooldown,
    );
    expect(first.shot).not.toBeNull();
    t += 30;

    // Frame 2: continued upward motion must not re-fire.
    const sustained = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.46 }) },
      t,
      1.0,
      fastCooldown,
    );
    expect(sustained.shot).toBeNull();
    t += 120;

    // Sharp downward return activates downward-bounce guard.
    processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.62 }) },
      t,
      1.0,
      fastCooldown,
    );
    t += 30;

    // Immediate upward rebound right after downward snap is blocked by bounce hysteresis.
    const rebound = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.55 }) },
      t,
      1.0,
      fastCooldown,
    );
    expect(rebound.shot).toBeNull();
  });

  it('reloads on wrist roll past threshold and locks shooting for 400ms', () => {
    const processor = new HandGestureProcessor('right');
    let t = 0;

    // Establish aim and fire one round so ammo < 6.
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
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.53, rollDeg: 5 }) },
      t,
      1.0,
      config,
    );
    expect(shot.shot).not.toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(5);
    t += 300;

    // Roll wrist past 65° across two frames so EMA crosses threshold.
    processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.53, rollDeg: 85 }) },
      t,
      1.0,
      config,
    );
    t += 30;
    const reloadFrame = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.53, rollDeg: 88 }) },
      t,
      1.0,
      config,
    );

    expect(reloadFrame.reload).not.toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(6);
    expect(processor.getSnapshot(t).badge).toBe('RELOAD');

    // Attempted recoil flick within 400ms lock must be ignored.
    t += 150;
    const lockedShot = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.5, tipY: 0.44, rollDeg: 5 }) },
      t,
      1.0,
      config,
    );
    expect(lockedShot.shot).toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(6);
  });

  it('ignores upward flicks when the index finger is not extended', () => {
    const processor = new HandGestureProcessor('left');
    let t = 0;

    for (let i = 0; i < 4; i += 1) {
      processor.updateDetected(
        { landmarks: makeHandLandmarks({ tipX: 0.4, tipY: 0.6, indexExtended: false }) },
        t,
        1.0,
        config,
      );
      t += 30;
    }

    const fistFlick = processor.updateDetected(
      { landmarks: makeHandLandmarks({ tipX: 0.4, tipY: 0.52, indexExtended: false }) },
      t,
      1.0,
      config,
    );
    expect(fistFlick.shot).toBeNull();
    expect(processor.getSnapshot(t).ammo).toBe(6);
  });
});
