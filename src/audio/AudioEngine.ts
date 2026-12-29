/**
 * Procedural Web Audio API synthesizer for all Wild West gallery sound effects.
 * Generates zero-asset audio buffers and synthesis graphs in real time.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterGain: GainNode | null = null;
  private muted = false;

  /**
   * Initializes or resumes the AudioContext. Must be invoked from a user gesture
   * (such as clicking the "Start Gallery" button) to satisfy browser autoplay rules.
   */
  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        return;
      }
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.72;
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this.createWhiteNoiseBuffer(this.ctx, 1.0);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.72, this.ctx.currentTime, 0.015);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  /**
   * Synthesizes a punchy Wild West revolver crack:
   * bandpass-filtered white noise burst layered with a rapid low-frequency thump.
   */
  public playGunshot(): void {
    const ready = this.getReadyContext();
    if (!ready) {
      return;
    }
    const { ctx, master, noise } = ready;
    const now = ctx.currentTime;

    // 1. Explosive bandpass-filtered noise burst (gunpowder crack)
    const noiseSource = ctx.createBufferSource();
    noiseSource.buffer = noise;

    const bandpass = ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.setValueAtTime(1450, now);
    bandpass.frequency.exponentialRampToValueAtTime(420, now + 0.14);
    bandpass.Q.value = 0.85;

    const highShelf = ctx.createBiquadFilter();
    highShelf.type = 'highshelf';
    highShelf.frequency.value = 2200;
    highShelf.gain.value = 5;

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.001, now);
    noiseGain.gain.linearRampToValueAtTime(0.95, now + 0.004);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);

    noiseSource.connect(bandpass);
    bandpass.connect(highShelf);
    highShelf.connect(noiseGain);
    noiseGain.connect(master);

    noiseSource.start(now);
    noiseSource.stop(now + 0.22);

    // 2. Rapid low-frequency pitch drop (chamber kick / barrel punch)
    const punchOsc = ctx.createOscillator();
    punchOsc.type = 'triangle';
    punchOsc.frequency.setValueAtTime(210, now);
    punchOsc.frequency.exponentialRampToValueAtTime(38, now + 0.11);

    const punchGain = ctx.createGain();
    punchGain.gain.setValueAtTime(0.85, now);
    punchGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

    punchOsc.connect(punchGain);
    punchGain.connect(master);

    punchOsc.start(now);
    punchOsc.stop(now + 0.14);
  }

  /**
   * Synthesizes a dry-fire empty chamber click: crisp high-frequency metallic transient.
   */
  public playEmptyClick(): void {
    const ready = this.getReadyContext();
    if (!ready) {
      return;
    }
    const { ctx, master, noise } = ready;
    const now = ctx.currentTime;

    // Metallic hammer strike ping
    const pingOsc = ctx.createOscillator();
    pingOsc.type = 'square';
    pingOsc.frequency.setValueAtTime(3100, now);
    pingOsc.frequency.exponentialRampToValueAtTime(1400, now + 0.025);

    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 1800;

    const pingGain = ctx.createGain();
    pingGain.gain.setValueAtTime(0.32, now);
    pingGain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);

    pingOsc.connect(highpass);
    highpass.connect(pingGain);
    pingGain.connect(master);

    pingOsc.start(now);
    pingOsc.stop(now + 0.038);

    // Crisp transient tick
    const tickNoise = ctx.createBufferSource();
    tickNoise.buffer = noise;

    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 4600;
    band.Q.value = 3.2;

    const tickGain = ctx.createGain();
    tickGain.gain.setValueAtTime(0.45, now);
    tickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);

    tickNoise.connect(band);
    band.connect(tickGain);
    tickGain.connect(master);

    tickNoise.start(now);
    tickNoise.stop(now + 0.022);
  }

  /**
   * Synthesizes 6 staggered mechanical ratchet clicks simulating a spinning
   * revolver cylinder locking back into battery.
   */
  public playReload(): void {
    const ready = this.getReadyContext();
    if (!ready) {
      return;
    }
    const { ctx, master, noise } = ready;
    const baseTime = ctx.currentTime;
    const chamberCount = 6;

    for (let i = 0; i < chamberCount; i += 1) {
      // Slightly decelerating spacing to mimic cylinder inertia
      const t = baseTime + i * 0.044 + i * i * 0.0038;
      const pitch = 2150 + i * 165;

      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(pitch, t);
      osc.frequency.exponentialRampToValueAtTime(pitch * 0.45, t + 0.022);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.28, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.026);

      osc.connect(gain);
      gain.connect(master);
      osc.start(t);
      osc.stop(t + 0.03);

      const clickNoise = ctx.createBufferSource();
      clickNoise.buffer = noise;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 3600 + i * 180;
      bp.Q.value = 4.0;

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.24, t);
      nGain.gain.exponentialRampToValueAtTime(0.001, t + 0.015);

      clickNoise.connect(bp);
      bp.connect(nGain);
      nGain.connect(master);
      clickNoise.start(t);
      clickNoise.stop(t + 0.018);
    }

    // Final solid latch thud as the cylinder locks in place
    const lockTime = baseTime + 0.34;
    const latchOsc = ctx.createOscillator();
    latchOsc.type = 'sine';
    latchOsc.frequency.setValueAtTime(420, lockTime);
    latchOsc.frequency.exponentialRampToValueAtTime(120, lockTime + 0.045);

    const latchGain = ctx.createGain();
    latchGain.gain.setValueAtTime(0.36, lockTime);
    latchGain.gain.exponentialRampToValueAtTime(0.001, lockTime + 0.05);

    latchOsc.connect(latchGain);
    latchGain.connect(master);
    latchOsc.start(lockTime);
    latchOsc.stop(lockTime + 0.055);
  }

  /**
   * Synthesizes a carnival rubber duck hit: frequency-modulated squeak chirp
   * layered with a short wooden gallery target knock.
   */
  public playDuckHit(isGolden = false): void {
    const ready = this.getReadyContext();
    if (!ready) {
      return;
    }
    const { ctx, master } = ready;
    const now = ctx.currentTime;
    const pitchBoost = isGolden ? 1.28 : 1.0;

    // 1. Rubber duck squeak (FM-modulated triangle chirp)
    const carrier = ctx.createOscillator();
    carrier.type = 'triangle';
    carrier.frequency.setValueAtTime(760 * pitchBoost, now);
    carrier.frequency.exponentialRampToValueAtTime(1480 * pitchBoost, now + 0.055);
    carrier.frequency.exponentialRampToValueAtTime(980 * pitchBoost, now + 0.145);

    const modulator = ctx.createOscillator();
    modulator.type = 'sine';
    modulator.frequency.setValueAtTime(46, now);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(95 * pitchBoost, now);

    const squeakFilter = ctx.createBiquadFilter();
    squeakFilter.type = 'bandpass';
    squeakFilter.frequency.setValueAtTime(1350 * pitchBoost, now);
    squeakFilter.Q.value = 1.6;

    const squeakGain = ctx.createGain();
    squeakGain.gain.setValueAtTime(0.001, now);
    squeakGain.gain.linearRampToValueAtTime(0.46, now + 0.014);
    squeakGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    modulator.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(squeakFilter);
    squeakFilter.connect(squeakGain);
    squeakGain.connect(master);

    carrier.start(now);
    modulator.start(now);
    carrier.stop(now + 0.17);
    modulator.stop(now + 0.17);

    // 2. Short woody target knock (duck flipping down on wooden rail)
    const woodOsc = ctx.createOscillator();
    woodOsc.type = 'sine';
    woodOsc.frequency.setValueAtTime(310, now);
    woodOsc.frequency.exponentialRampToValueAtTime(125, now + 0.055);

    const woodGain = ctx.createGain();
    woodGain.gain.setValueAtTime(0.52, now);
    woodGain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);

    woodOsc.connect(woodGain);
    woodGain.connect(master);

    woodOsc.start(now);
    woodOsc.stop(now + 0.07);

    // Bonus bright chime for Fast Golden Duck hits
    if (isGolden) {
      const chime = ctx.createOscillator();
      chime.type = 'sine';
      chime.frequency.setValueAtTime(1760, now + 0.02);
      chime.frequency.setValueAtTime(2349, now + 0.09);

      const chimeGain = ctx.createGain();
      chimeGain.gain.setValueAtTime(0.24, now + 0.02);
      chimeGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

      chime.connect(chimeGain);
      chimeGain.connect(master);
      chime.start(now + 0.02);
      chime.stop(now + 0.26);
    }
  }

  private getReadyContext(): { ctx: AudioContext; master: GainNode; noise: AudioBuffer } | null {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) {
      return null;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return {
      ctx: this.ctx,
      master: this.masterGain,
      noise: this.noiseBuffer,
    };
  }

  private createWhiteNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleCount = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      channel[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }
}
