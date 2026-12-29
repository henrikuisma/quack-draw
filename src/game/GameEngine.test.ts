import { describe, expect, it, vi } from 'vitest';
import type { AudioEngine } from '../audio/AudioEngine';
import { GameEngine, getComboMultiplier } from './GameEngine';
import { DEFAULT_TUNING_CONFIG, type DuckEntity } from '../types';

function createMockAudio(): AudioEngine {
  return {
    unlock: vi.fn(),
    setMuted: vi.fn(),
    isMuted: vi.fn(() => false),
    playGunshot: vi.fn(),
    playEmptyClick: vi.fn(),
    playReload: vi.fn(),
    playDuckHit: vi.fn(),
  } as unknown as AudioEngine;
}

function makeTestDuck(overrides: Partial<DuckEntity> = {}): DuckEntity {
  return {
    id: 999,
    kind: 'classic',
    layer: 2,
    x: 0.5,
    y: 0.5,
    baseY: 0.5,
    vx: 0,
    facing: 1,
    scale: 1,
    hitRadiusX: 0.05,
    hitRadiusY: 0.05,
    points: 100,
    bobPhase: 0,
    popupTimerMs: 0,
    popupDurationMs: 0,
    popupAmount: 1,
    coverSlotIndex: -1,
    hit: false,
    hitTimerMs: 0,
    hitFlipProgress: 0,
    ...overrides,
  };
}

describe('GameEngine', () => {
  it('respects hitboxForgiveness multiplier when resolving edge shots', () => {
    const audio = createMockAudio();
    const engine = new GameEngine(audio);
    engine.addDuckForTest(makeTestDuck({ x: 0.5, y: 0.5, hitRadiusX: 0.05, hitRadiusY: 0.05 }));

    // Offset 0.055 misses at 1.0x forgiveness.
    engine.setConfig({ ...DEFAULT_TUNING_CONFIG, hitboxForgiveness: 1.0 });
    const miss = engine.handleShot({
      handId: 'right',
      aimX: 0.555,
      aimY: 0.5,
      velocity: 10,
      timestampMs: 100,
      dryFire: false,
    });
    expect(miss.hit).toBe(false);

    // Same offset hits at 1.2x forgiveness (0.05 * 1.2 = 0.06 > 0.055).
    engine.setConfig({ ...DEFAULT_TUNING_CONFIG, hitboxForgiveness: 1.2 });
    const hit = engine.handleShot({
      handId: 'right',
      aimX: 0.555,
      aimY: 0.5,
      velocity: 10,
      timestampMs: 350,
      dryFire: false,
    });
    expect(hit.hit).toBe(true);
    expect(hit.pointsAwarded).toBe(100);
    expect(audio.playDuckHit).toHaveBeenCalledWith(false);
  });

  it('plays empty click without counting a fired shot or breaking combo on dry fire', () => {
    const audio = createMockAudio();
    const engine = new GameEngine(audio);
    engine.addDuckForTest(makeTestDuck({ id: 1001, x: 0.4, y: 0.4 }));

    engine.handleShot({
      handId: 'right',
      aimX: 0.4,
      aimY: 0.4,
      velocity: 11,
      timestampMs: 100,
      dryFire: false,
    });
    expect(engine.getSnapshot().combo).toBe(1);

    const dry = engine.handleShot({
      handId: 'right',
      aimX: 0.1,
      aimY: 0.1,
      velocity: 11,
      timestampMs: 350,
      dryFire: true,
    });
    expect(dry.hit).toBe(false);
    expect(audio.playEmptyClick).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().combo).toBe(1);
    expect(engine.getSnapshot().shotsFired).toBe(1);
  });

  it('scales streak multipliers cleanly across consecutive hits', () => {
    expect(getComboMultiplier(0)).toBe(1);
    expect(getComboMultiplier(1)).toBe(1);
    expect(getComboMultiplier(4)).toBe(2);
    expect(getComboMultiplier(7)).toBe(3);
    expect(getComboMultiplier(10)).toBe(4);
    expect(getComboMultiplier(15)).toBe(5);
  });
});
