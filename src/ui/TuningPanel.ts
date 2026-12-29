import {
  DEFAULT_TUNING_CONFIG,
  type TrackingTelemetry,
  type TuningConfig,
} from '../types';

const TUNING_STORAGE_KEY = 'quack-draw-tuning-v3';
const VELOCITY_METER_MAX = 22;
const ROLL_METER_MAX = 110;

interface SliderSpec {
  key: keyof TuningConfig;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
}

const SLIDER_SPECS: ReadonlyArray<SliderSpec> = [
  {
    key: 'aimSensitivity',
    label: 'Aim Sensitivity',
    min: 1.0,
    max: 3.0,
    step: 0.05,
    format: (v) => `${v.toFixed(2)}x`,
  },
  {
    key: 'recoilThreshold',
    label: 'Recoil Threshold',
    min: 2.0,
    max: 22.0,
    step: 0.2,
    format: (v) => `${v.toFixed(1)} h/s`,
  },
  {
    key: 'aimLookbackMs',
    label: 'Aim Lookback',
    min: 0,
    max: 150,
    step: 5,
    format: (v) => `${Math.round(v)} ms`,
  },
  {
    key: 'shotCooldownMs',
    label: 'Shot Cooldown',
    min: 100,
    max: 500,
    step: 10,
    format: (v) => `${Math.round(v)} ms`,
  },
  {
    key: 'oneEuroMinCutoff',
    label: 'One-Euro Min Cutoff',
    min: 0.2,
    max: 5.0,
    step: 0.1,
    format: (v) => `${v.toFixed(1)} Hz`,
  },
  {
    key: 'oneEuroBeta',
    label: 'One-Euro Beta',
    min: 0.0,
    max: 20.0,
    step: 0.2,
    format: (v) => v.toFixed(1),
  },
  {
    key: 'reloadRollAngleDeg',
    label: 'Reload Thumb Angle',
    min: 35,
    max: 90,
    step: 1,
    format: (v) => `${Math.round(v)}°`,
  },
  {
    key: 'hitboxForgiveness',
    label: 'Hitbox Forgiveness',
    min: 0.8,
    max: 1.6,
    step: 0.05,
    format: (v) => `${v.toFixed(2)}x`,
  },
];

export interface TuningPanelCallbacks {
  onChange: (config: TuningConfig) => void;
  onToggleMute: () => boolean;
  onTogglePause: () => void;
  onResetScore: () => void;
}

/**
 * Collapsible live-tuning HUD overlay for real-time CV threshold calibration
 * and telemetry inspection. Toggleable via the 'D' key or top-right button.
 */
export class TuningPanel {
  private readonly root: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly callbacks: TuningPanelCallbacks;

  private config: TuningConfig;
  private isOpen = true;

  private readonly sliderInputs = new Map<keyof TuningConfig, HTMLInputElement>();
  private readonly valueOutputs = new Map<keyof TuningConfig, HTMLElement>();

  private readonly velReadoutEl: HTMLElement;
  private readonly velBarFillEl: HTMLElement;
  private readonly velPeakMarkerEl: HTMLElement;
  private readonly velThresholdTickEl: HTMLElement;

  private readonly rollReadoutEl: HTMLElement;
  private readonly rollBarFillEl: HTMLElement;
  private readonly rollThresholdTickEl: HTMLElement;

  private readonly fpsReadoutEl: HTMLElement;
  private readonly lastShotReadoutEl: HTMLElement;

  public constructor(mountContainer: HTMLElement, callbacks: TuningPanelCallbacks) {
    this.callbacks = callbacks;
    this.config = loadStoredConfig();

    this.root = document.createElement('aside');
    this.root.className = 'tuning-overlay';
    this.root.setAttribute('aria-label', 'Live CV and Game Feel Tuning Panel');

    // Top-right action toolbar
    const toolbar = document.createElement('div');
    toolbar.className = 'tuning-toolbar';

    this.pauseBtn = document.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'hud-chip-btn';
    this.pauseBtn.textContent = 'Pause [Esc]';
    this.pauseBtn.hidden = true;
    this.pauseBtn.addEventListener('click', () => {
      this.callbacks.onTogglePause();
    });

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'hud-chip-btn';
    this.muteBtn.textContent = 'SFX: ON';
    this.muteBtn.addEventListener('click', () => {
      const muted = this.callbacks.onToggleMute();
      this.muteBtn.textContent = muted ? 'SFX: OFF' : 'SFX: ON';
      this.muteBtn.classList.toggle('is-muted', muted);
    });

    const resetScoreBtn = document.createElement('button');
    resetScoreBtn.type = 'button';
    resetScoreBtn.className = 'hud-chip-btn';
    resetScoreBtn.textContent = 'Reset Score';
    resetScoreBtn.addEventListener('click', () => {
      this.callbacks.onResetScore();
    });

    this.toggleBtn = document.createElement('button');
    this.toggleBtn.type = 'button';
    this.toggleBtn.className = 'hud-chip-btn hud-chip-btn--accent';
    this.toggleBtn.addEventListener('click', () => {
      this.setOpen(!this.isOpen);
    });

    toolbar.append(this.pauseBtn, this.muteBtn, resetScoreBtn, this.toggleBtn);
    this.root.append(toolbar);

    // Collapsible tuning drawer
    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'tuning-drawer';

    // Telemetry section with threshold ticks
    const telemetrySection = document.createElement('section');
    telemetrySection.className = 'tuning-section';

    const telemetryHeading = document.createElement('div');
    telemetryHeading.className = 'tuning-section-title';
    telemetryHeading.textContent = 'LIVE CV TELEMETRY';
    telemetrySection.append(telemetryHeading);

    const velMeter = this.createTelemetryMeter('Upward Velocity (-dy)', true);
    this.velReadoutEl = velMeter.readout;
    this.velBarFillEl = velMeter.fill;
    this.velPeakMarkerEl = velMeter.peak!;
    this.velThresholdTickEl = velMeter.tick;
    telemetrySection.append(velMeter.container);

    const rollMeter = this.createTelemetryMeter('Thumb Reload Angle', false);
    this.rollReadoutEl = rollMeter.readout;
    this.rollBarFillEl = rollMeter.fill;
    this.rollThresholdTickEl = rollMeter.tick;
    telemetrySection.append(rollMeter.container);

    const statRow = document.createElement('div');
    statRow.className = 'telemetry-stat-grid';

    const fpsCard = this.createStatTile('Tracking FPS', '0');
    this.fpsReadoutEl = fpsCard.valueEl;

    const lastShotCard = this.createStatTile('Last Shot Vel', '--');
    this.lastShotReadoutEl = lastShotCard.valueEl;

    statRow.append(fpsCard.container, lastShotCard.container);
    telemetrySection.append(statRow);

    // Sliders section
    const sliderSection = document.createElement('section');
    sliderSection.className = 'tuning-section';

    const sliderHeading = document.createElement('div');
    sliderHeading.className = 'tuning-section-title';
    sliderHeading.textContent = 'GESTURE & FEEL PARAMETERS';
    sliderSection.append(sliderHeading);

    for (const spec of SLIDER_SPECS) {
      const row = document.createElement('label');
      row.className = 'tuning-slider-row';

      const header = document.createElement('div');
      header.className = 'tuning-slider-header';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'tuning-slider-label';
      nameSpan.textContent = spec.label;

      const valSpan = document.createElement('span');
      valSpan.className = 'tuning-slider-value';
      valSpan.textContent = spec.format(this.config[spec.key]);

      header.append(nameSpan, valSpan);

      const input = document.createElement('input');
      input.type = 'range';
      input.className = 'tuning-range';
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = String(spec.step);
      input.value = String(this.config[spec.key]);

      input.addEventListener('input', () => {
        const numeric = Number.parseFloat(input.value);
        if (!Number.isFinite(numeric)) {
          return;
        }
        this.config = {
          ...this.config,
          [spec.key]: numeric,
        };
        valSpan.textContent = spec.format(numeric);
        this.updateThresholdTicks();
        saveStoredConfig(this.config);
        this.callbacks.onChange(this.getConfig());
      });

      this.sliderInputs.set(spec.key, input);
      this.valueOutputs.set(spec.key, valSpan);

      row.append(header, input);
      sliderSection.append(row);
    }

    // Footer with Reset Defaults button
    const footer = document.createElement('div');
    footer.className = 'tuning-footer';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'tuning-reset-btn';
    resetBtn.textContent = 'Reset Defaults';
    resetBtn.addEventListener('click', () => {
      this.resetDefaults();
    });

    const shortcutHint = document.createElement('span');
    shortcutHint.className = 'tuning-hint';
    shortcutHint.textContent = 'Press D to toggle';

    footer.append(shortcutHint, resetBtn);

    this.bodyEl.append(telemetrySection, sliderSection, footer);
    this.root.append(this.bodyEl);
    mountContainer.append(this.root);

    this.updateThresholdTicks();
    this.setOpen(true);

    window.addEventListener('keydown', this.handleKeyDown);
  }

  public getConfig(): TuningConfig {
    return { ...this.config };
  }

  public setOpen(open: boolean): void {
    this.isOpen = open;
    this.bodyEl.hidden = !open;
    this.toggleBtn.textContent = open ? 'Hide Tune [D]' : 'Tune [D]';
  }

  public resetDefaults(): void {
    this.config = { ...DEFAULT_TUNING_CONFIG };
    for (const spec of SLIDER_SPECS) {
      const input = this.sliderInputs.get(spec.key);
      const output = this.valueOutputs.get(spec.key);
      const value = this.config[spec.key];
      if (input) {
        input.value = String(value);
      }
      if (output) {
        output.textContent = spec.format(value);
      }
    }
    this.updateThresholdTicks();
    saveStoredConfig(this.config);
    this.callbacks.onChange(this.getConfig());
  }

  public setPauseControls(visible: boolean, paused: boolean): void {
    this.pauseBtn.hidden = !visible;
    this.pauseBtn.textContent = paused ? 'Resume [Esc]' : 'Pause [Esc]';
    this.pauseBtn.classList.toggle('is-paused', paused);
  }

  public updateTelemetry(telemetry: TrackingTelemetry): void {
    const upward = Math.max(0, telemetry.primaryUpwardVelocity);
    const velPct = Math.min(100, (upward / VELOCITY_METER_MAX) * 100);
    const peakPct = Math.min(100, (Math.max(0, telemetry.primaryPeakVelocity) / VELOCITY_METER_MAX) * 100);
    this.velReadoutEl.textContent = `${telemetry.primaryUpwardVelocity.toFixed(1)} (pk ${telemetry.primaryPeakVelocity.toFixed(1)})`;
    this.velBarFillEl.style.width = `${velPct.toFixed(1)}%`;
    this.velBarFillEl.classList.toggle(
      'is-triggered',
      telemetry.primaryUpwardVelocity >= this.config.recoilThreshold,
    );
    this.velPeakMarkerEl.style.left = `${peakPct.toFixed(1)}%`;
    this.velPeakMarkerEl.style.opacity = telemetry.primaryPeakVelocity > 0.3 ? '1' : '0';

    const rollPct = Math.min(100, (telemetry.primaryRollAngleDeg / ROLL_METER_MAX) * 100);
    this.rollReadoutEl.textContent = `${Math.round(telemetry.primaryRollAngleDeg)}°`;
    this.rollBarFillEl.style.width = `${rollPct.toFixed(1)}%`;
    this.rollBarFillEl.classList.toggle(
      'is-triggered',
      telemetry.primaryRollAngleDeg >= this.config.reloadRollAngleDeg,
    );

    this.fpsReadoutEl.textContent = `${telemetry.fps}`;
    this.lastShotReadoutEl.textContent =
      telemetry.lastShotVelocity > 0 ? `${telemetry.lastShotVelocity.toFixed(1)} h/s` : '--';
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    this.root.remove();
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      if (event.key.toLowerCase() !== 'd') {
        return;
      }
    }
    if (event.key.toLowerCase() === 'd' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      this.setOpen(!this.isOpen);
    }
  };

  private updateThresholdTicks(): void {
    const velTickPct = Math.min(100, (this.config.recoilThreshold / VELOCITY_METER_MAX) * 100);
    this.velThresholdTickEl.style.left = `${velTickPct.toFixed(1)}%`;

    const rollTickPct = Math.min(100, (this.config.reloadRollAngleDeg / ROLL_METER_MAX) * 100);
    this.rollThresholdTickEl.style.left = `${rollTickPct.toFixed(1)}%`;
  }

  private createTelemetryMeter(
    label: string,
    includePeakMarker: boolean,
  ): {
    container: HTMLElement;
    readout: HTMLElement;
    fill: HTMLElement;
    peak?: HTMLElement;
    tick: HTMLElement;
  } {
    const container = document.createElement('div');
    container.className = 'telemetry-meter';

    const header = document.createElement('div');
    header.className = 'telemetry-meter-header';

    const labelEl = document.createElement('span');
    labelEl.textContent = label;

    const readout = document.createElement('span');
    readout.className = 'telemetry-mono';
    readout.textContent = '0';

    header.append(labelEl, readout);

    const track = document.createElement('div');
    track.className = 'telemetry-bar-track';

    const fill = document.createElement('div');
    fill.className = 'telemetry-bar-fill';

    let peak: HTMLElement | undefined;
    if (includePeakMarker) {
      peak = document.createElement('div');
      peak.className = 'telemetry-bar-peak';
    }

    const tick = document.createElement('div');
    tick.className = 'telemetry-bar-tick';

    if (peak) {
      track.append(fill, peak, tick);
    } else {
      track.append(fill, tick);
    }
    container.append(header, track);

    return { container, readout, fill, peak, tick };
  }

  private createStatTile(label: string, initialValue: string): {
    container: HTMLElement;
    valueEl: HTMLElement;
  } {
    const container = document.createElement('div');
    container.className = 'telemetry-stat-tile';

    const labelEl = document.createElement('span');
    labelEl.className = 'telemetry-stat-label';
    labelEl.textContent = label;

    const valueEl = document.createElement('span');
    valueEl.className = 'telemetry-stat-value telemetry-mono';
    valueEl.textContent = initialValue;

    container.append(labelEl, valueEl);
    return { container, valueEl };
  }
}

function loadStoredConfig(): TuningConfig {
  try {
    const raw = window.localStorage.getItem(TUNING_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_TUNING_CONFIG };
    }
    const parsed = JSON.parse(raw) as Partial<TuningConfig>;
    return {
      aimSensitivity: clampRange(parsed.aimSensitivity, 1.0, 3.0, DEFAULT_TUNING_CONFIG.aimSensitivity),
      recoilThreshold: clampRange(parsed.recoilThreshold, 2.0, 22.0, DEFAULT_TUNING_CONFIG.recoilThreshold),
      aimLookbackMs: clampRange(parsed.aimLookbackMs, 0, 150, DEFAULT_TUNING_CONFIG.aimLookbackMs),
      shotCooldownMs: clampRange(parsed.shotCooldownMs, 100, 500, DEFAULT_TUNING_CONFIG.shotCooldownMs),
      oneEuroMinCutoff: clampRange(parsed.oneEuroMinCutoff, 0.2, 5.0, DEFAULT_TUNING_CONFIG.oneEuroMinCutoff),
      oneEuroBeta: clampRange(parsed.oneEuroBeta, 0.0, 20.0, DEFAULT_TUNING_CONFIG.oneEuroBeta),
      reloadRollAngleDeg: clampRange(parsed.reloadRollAngleDeg, 35, 90, DEFAULT_TUNING_CONFIG.reloadRollAngleDeg),
      hitboxForgiveness: clampRange(parsed.hitboxForgiveness, 0.8, 1.6, DEFAULT_TUNING_CONFIG.hitboxForgiveness),
    };
  } catch {
    return { ...DEFAULT_TUNING_CONFIG };
  }
}

function saveStoredConfig(config: TuningConfig): void {
  try {
    window.localStorage.setItem(TUNING_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore private browsing or quota errors.
  }
}

function clampRange(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, value));
}
