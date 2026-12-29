import './style.css';
import { AudioEngine } from './audio/AudioEngine';
import { HandTracker, HandTrackerError } from './cv/HandTracker';
import { GameEngine } from './game/GameEngine';
import { Renderer } from './render/Renderer';
import { TuningPanel } from './ui/TuningPanel';
import type { HandStateSnapshot, SessionPhase, TrackingFrame } from './types';

const MOUSE_RELOAD_MS = 400;
const DUAL_GUN_READY_HOLD_MS = 550;

interface MouseRevolverState {
  active: boolean;
  aimX: number;
  aimY: number;
  ammo: number;
  reloadStartMs: number;
  reloadLockUntilMs: number;
  cylinderAngleRad: number;
  targetCylinderAngleRad: number;
  muzzleFlashRemainingMs: number;
}

interface ReadyHandDom {
  card: HTMLElement;
  pill: HTMLElement;
  detected: HTMLElement;
  fingers: HTMLElement;
  thumb: HTMLElement;
  sideways: HTMLElement;
}

function createInitialMouseState(): MouseRevolverState {
  return {
    active: false,
    aimX: 0.5,
    aimY: 0.5,
    ammo: 6,
    reloadStartMs: -Infinity,
    reloadLockUntilMs: 0,
    cylinderAngleRad: 0,
    targetCylinderAngleRad: 0,
    muzzleFlashRemainingMs: 0,
  };
}

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element: #${id}`);
  }
  return el as T;
}

function getReadyHandDom(prefix: 'left' | 'right'): ReadyHandDom {
  return {
    card: requireElement<HTMLElement>(`ready-${prefix}-card`),
    pill: requireElement<HTMLElement>(`ready-${prefix}-pill`),
    detected: requireElement<HTMLElement>(`ready-${prefix}-detected`),
    fingers: requireElement<HTMLElement>(`ready-${prefix}-fingers`),
    thumb: requireElement<HTMLElement>(`ready-${prefix}-thumb`),
    sideways: requireElement<HTMLElement>(`ready-${prefix}-sideways`),
  };
}

function updateReadyHandDom(dom: ReadyHandDom, hand: HandStateSnapshot): void {
  const detected = hand.active;
  const fingersOk = detected && hand.gunPose.indexExtended && hand.gunPose.middleExtended && hand.gunPose.gripCurled;
  const thumbOk = detected && hand.gunPose.thumbUp;
  const sidewaysOk = detected && hand.gunPose.sidewaysBackFacing;
  const ready = detected && hand.gunPose.isReadyPose;

  dom.card.classList.toggle('is-ready', ready);
  dom.pill.textContent = ready ? 'GUN READY' : detected ? 'ADJUST' : 'WAITING';
  dom.detected.classList.toggle('is-pass', detected);
  dom.fingers.classList.toggle('is-pass', fingersOk);
  dom.thumb.classList.toggle('is-pass', thumbOk);
  dom.sideways.classList.toggle('is-pass', sidewaysOk);
}

function bootstrap(): void {
  const appRoot = requireElement<HTMLDivElement>('app');
  const canvas = requireElement<HTMLCanvasElement>('gallery-canvas');
  const overlayModal = requireElement<HTMLDivElement>('overlay-modal');
  const startView = requireElement<HTMLDivElement>('modal-start-view');
  const loadingView = requireElement<HTMLDivElement>('modal-loading-view');
  const errorView = requireElement<HTMLDivElement>('modal-error-view');
  const loadingStatusText = requireElement<HTMLParagraphElement>('loading-status-text');
  const errorMessageText = requireElement<HTMLParagraphElement>('error-message-text');

  const readyCheckOverlay = requireElement<HTMLDivElement>('ready-check-overlay');
  const readyLockText = requireElement<HTMLSpanElement>('ready-lock-text');
  const readyLockPct = requireElement<HTMLSpanElement>('ready-lock-pct');
  const readyLockFill = requireElement<HTMLDivElement>('ready-lock-fill');
  const readyLeftDom = getReadyHandDom('left');
  const readyRightDom = getReadyHandDom('right');

  const pauseOverlay = requireElement<HTMLDivElement>('pause-overlay');
  const resumeGalleryBtn = requireElement<HTMLButtonElement>('resume-gallery-btn');
  const pauseRecheckBtn = requireElement<HTMLButtonElement>('pause-recheck-btn');
  const pauseResetBtn = requireElement<HTMLButtonElement>('pause-reset-btn');

  const startGalleryBtn = requireElement<HTMLButtonElement>('start-gallery-btn');
  const mouseFallbackBtn = requireElement<HTMLButtonElement>('mouse-fallback-btn');
  const retryWebcamBtn = requireElement<HTMLButtonElement>('retry-webcam-btn');
  const errorMouseBtn = requireElement<HTMLButtonElement>('error-mouse-btn');

  const audio = new AudioEngine();
  const tracker = new HandTracker();
  const game = new GameEngine(audio);
  const renderer = new Renderer(canvas);
  const mouseState = createInitialMouseState();

  let phase: SessionPhase = 'menu';
  let dualGunHoldMs = 0;
  let lastFrameMs = performance.now();

  const setPhase = (nextPhase: SessionPhase): void => {
    phase = nextPhase;

    const showModal = phase === 'menu' || phase === 'loading' || phase === 'error';
    overlayModal.hidden = !showModal;
    startView.hidden = phase !== 'menu';
    loadingView.hidden = phase !== 'loading';
    errorView.hidden = phase !== 'error';

    readyCheckOverlay.hidden = phase !== 'ready-check';
    pauseOverlay.hidden = phase !== 'paused';

    const canPause = phase === 'playing' || phase === 'paused';
    tuningPanel.setPauseControls(canPause, phase === 'paused');
    pauseRecheckBtn.hidden = mouseState.active;

    if (phase === 'ready-check') {
      dualGunHoldMs = 0;
    }
  };

  const togglePause = (): void => {
    if (phase === 'playing') {
      setPhase('paused');
    } else if (phase === 'paused') {
      setPhase('playing');
    }
  };

  const tuningPanel = new TuningPanel(appRoot, {
    onChange(nextConfig) {
      tracker.setConfig(nextConfig);
      game.setConfig(nextConfig);
    },
    onToggleMute() {
      const nextMuted = !audio.isMuted();
      audio.setMuted(nextMuted);
      return nextMuted;
    },
    onTogglePause: togglePause,
    onResetScore() {
      game.resetSession();
      tracker.resetCylinders();
      mouseState.ammo = 6;
    },
  });

  // Synchronize initial persisted tuning configuration into CV and game modules.
  const initialConfig = tuningPanel.getConfig();
  tracker.setConfig(initialConfig);
  game.setConfig(initialConfig);
  setPhase('menu');

  const launchWebcamSession = async (): Promise<void> => {
    audio.unlock();
    mouseState.active = false;
    setPhase('loading');
    loadingStatusText.textContent = 'Requesting webcam access...';

    try {
      await tracker.initialize((status) => {
        loadingStatusText.textContent = status;
      });
      game.resetSession();
      setPhase('ready-check');
    } catch (error) {
      const message =
        error instanceof HandTrackerError
          ? error.message
          : 'Unexpected error while starting hand tracking.';
      errorMessageText.textContent = message;
      setPhase('error');
    }
  };

  const launchMousePractice = (): void => {
    audio.unlock();
    tracker.dispose();
    mouseState.active = true;
    mouseState.ammo = 6;
    game.resetSession();
    setPhase('playing');
  };

  startGalleryBtn.addEventListener('click', () => {
    void launchWebcamSession();
  });
  retryWebcamBtn.addEventListener('click', () => {
    void launchWebcamSession();
  });
  mouseFallbackBtn.addEventListener('click', launchMousePractice);
  errorMouseBtn.addEventListener('click', launchMousePractice);

  resumeGalleryBtn.addEventListener('click', () => {
    setPhase('playing');
  });
  pauseRecheckBtn.addEventListener('click', () => {
    if (!mouseState.active) {
      setPhase('ready-check');
    }
  });
  pauseResetBtn.addEventListener('click', () => {
    game.resetSession();
    setPhase('playing');
  });

  // Mouse Practice controls (click to shoot, right-click or R to reload)
  const triggerMouseReload = (nowMs: number): void => {
    if (!mouseState.active || phase !== 'playing') {
      return;
    }
    if (mouseState.ammo >= 6 || nowMs < mouseState.reloadLockUntilMs) {
      return;
    }
    mouseState.ammo = 6;
    mouseState.reloadStartMs = nowMs;
    mouseState.reloadLockUntilMs = nowMs + MOUSE_RELOAD_MS;
    mouseState.targetCylinderAngleRad += Math.PI * 2;
    game.handleReload({
      handId: 'right',
      rollAngleDeg: 90,
      timestampMs: nowMs,
    });
  };

  canvas.addEventListener('pointermove', (event) => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    mouseState.aimX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    mouseState.aimY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
  });

  canvas.addEventListener('pointerdown', (event) => {
    if (!mouseState.active || phase !== 'playing') {
      return;
    }
    const nowMs = performance.now();
    if (event.button === 2) {
      triggerMouseReload(nowMs);
      return;
    }
    if (event.button !== 0 || nowMs < mouseState.reloadLockUntilMs) {
      return;
    }

    const dryFire = mouseState.ammo <= 0;
    if (!dryFire) {
      mouseState.ammo -= 1;
      mouseState.targetCylinderAngleRad += Math.PI / 3;
      mouseState.muzzleFlashRemainingMs = 110;
    }

    game.handleShot({
      handId: 'right',
      aimX: mouseState.aimX,
      aimY: mouseState.aimY,
      velocity: 10,
      timestampMs: nowMs,
      dryFire,
    });
  });

  canvas.addEventListener('contextmenu', (event) => {
    if (mouseState.active) {
      event.preventDefault();
    }
  });

  window.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    const target = event.target as HTMLElement | null;
    const isRangeInput = target?.tagName === 'INPUT';

    if (
      (key === 'escape' || key === 'p' || (event.code === 'Space' && !isRangeInput)) &&
      (phase === 'playing' || phase === 'paused')
    ) {
      event.preventDefault();
      togglePause();
      return;
    }

    if (mouseState.active && phase === 'playing' && key === 'r') {
      triggerMouseReload(performance.now());
    }
  });

  window.addEventListener('resize', () => {
    renderer.resize();
  });

  const frameLoop = (nowMs: number): void => {
    const dtMs = Math.max(0, Math.min(50, nowMs - lastFrameMs));
    lastFrameMs = nowMs;

    let trackingFrame = tracker.processFrame(nowMs);

    if (phase === 'ready-check') {
      const left = trackingFrame.hands.left;
      const right = trackingFrame.hands.right;
      updateReadyHandDom(readyLeftDom, left);
      updateReadyHandDom(readyRightDom, right);

      const bothReady = left.active && right.active && left.gunPose.isReadyPose && right.gunPose.isReadyPose;
      if (bothReady) {
        dualGunHoldMs = Math.min(DUAL_GUN_READY_HOLD_MS, dualGunHoldMs + dtMs);
        readyLockText.textContent = 'Both guns locked — hold steady!';
      } else {
        dualGunHoldMs = Math.max(0, dualGunHoldMs - dtMs * 2.2);
        readyLockText.textContent =
          left.active && right.active
            ? 'Adjust fingers & hold backs of hands sideways...'
            : 'Raise both hands in finger-gun pose...';
      }

      const pct = Math.round((dualGunHoldMs / DUAL_GUN_READY_HOLD_MS) * 100);
      readyLockPct.textContent = `${pct}%`;
      readyLockFill.style.width = `${pct}%`;

      if (dualGunHoldMs >= DUAL_GUN_READY_HOLD_MS) {
        audio.playReload();
        tracker.resetCylinders();
        game.resetSession();
        setPhase('playing');
      }
    } else if (phase === 'playing' && !mouseState.active) {
      for (const reload of trackingFrame.reloads) {
        game.handleReload(reload);
      }
      for (const shot of trackingFrame.shots) {
        game.handleShot(shot);
      }
    } else if (mouseState.active) {
      trackingFrame = applyMouseStateToFrame(
        trackingFrame,
        mouseState,
        nowMs,
        phase === 'playing' ? dtMs : 0,
      );
    }

    // Freeze world simulation when paused; allow lively gallery ambience on menu & during active play.
    if (phase === 'playing' || phase === 'menu' || phase === 'loading') {
      game.update(dtMs);
    }

    renderer.render(game.getSnapshot(), trackingFrame, {
      videoElement: tracker.getVideoElement(),
      mouseFallbackActive: mouseState.active,
      mouseAim: mouseState.active ? { x: mouseState.aimX, y: mouseState.aimY } : null,
      aimSensitivity: tuningPanel.getConfig().aimSensitivity,
    });

    tuningPanel.updateTelemetry(trackingFrame.telemetry);
    window.requestAnimationFrame(frameLoop);
  };

  window.requestAnimationFrame(frameLoop);
}

function applyMouseStateToFrame(
  baseFrame: TrackingFrame,
  mouse: MouseRevolverState,
  nowMs: number,
  dtMs: number,
): TrackingFrame {
  mouse.muzzleFlashRemainingMs = Math.max(0, mouse.muzzleFlashRemainingMs - dtMs);
  const lerp = 1 - Math.exp(-dtMs * 0.022);
  mouse.cylinderAngleRad += (mouse.targetCylinderAngleRad - mouse.cylinderAngleRad) * lerp;

  const reloading = nowMs < mouse.reloadLockUntilMs;
  const reloadProgress = reloading
    ? Math.max(0, Math.min(1, (nowMs - mouse.reloadStartMs) / MOUSE_RELOAD_MS))
    : 0;

  const badge = reloading
    ? 'RELOAD'
    : mouse.muzzleFlashRemainingMs > 0
      ? 'RECOIL'
      : mouse.ammo === 0
        ? 'EMPTY'
        : 'READY';

  const syntheticRight: HandStateSnapshot = {
    ...baseFrame.hands.right,
    active: false,
    aimX: mouse.aimX,
    aimY: mouse.aimY,
    lookbackAimX: mouse.aimX,
    lookbackAimY: mouse.aimY,
    ammo: mouse.ammo,
    badge,
    reloadProgress,
    cylinderAngleRad: mouse.cylinderAngleRad,
    muzzleFlashRemainingMs: mouse.muzzleFlashRemainingMs,
  };

  return {
    ...baseFrame,
    hands: {
      ...baseFrame.hands,
      right: syntheticRight,
    },
    telemetry: {
      ...baseFrame.telemetry,
      primaryBadge: badge,
    },
  };
}

bootstrap();
