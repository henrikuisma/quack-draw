import './style.css';
import { AudioEngine } from './audio/AudioEngine';
import { HandTracker, HandTrackerError } from './cv/HandTracker';
import { GameEngine } from './game/GameEngine';
import { Renderer } from './render/Renderer';
import { TuningPanel } from './ui/TuningPanel';
import type { HandStateSnapshot, TrackingFrame } from './types';

const MOUSE_RELOAD_MS = 400;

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

function bootstrap(): void {
  const appRoot = requireElement<HTMLDivElement>('app');
  const canvas = requireElement<HTMLCanvasElement>('gallery-canvas');
  const overlayModal = requireElement<HTMLDivElement>('overlay-modal');
  const startView = requireElement<HTMLDivElement>('modal-start-view');
  const loadingView = requireElement<HTMLDivElement>('modal-loading-view');
  const errorView = requireElement<HTMLDivElement>('modal-error-view');
  const loadingStatusText = requireElement<HTMLParagraphElement>('loading-status-text');
  const errorMessageText = requireElement<HTMLParagraphElement>('error-message-text');

  const startGalleryBtn = requireElement<HTMLButtonElement>('start-gallery-btn');
  const mouseFallbackBtn = requireElement<HTMLButtonElement>('mouse-fallback-btn');
  const retryWebcamBtn = requireElement<HTMLButtonElement>('retry-webcam-btn');
  const errorMouseBtn = requireElement<HTMLButtonElement>('error-mouse-btn');

  const audio = new AudioEngine();
  const tracker = new HandTracker();
  const game = new GameEngine(audio);
  const renderer = new Renderer(canvas);
  const mouseState = createInitialMouseState();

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
    onResetScore() {
      game.resetSession();
    },
  });

  // Synchronize initial persisted tuning configuration into CV and game modules.
  const initialConfig = tuningPanel.getConfig();
  tracker.setConfig(initialConfig);
  game.setConfig(initialConfig);

  let started = false;
  let lastFrameMs = performance.now();

  const showModalState = (mode: 'start' | 'loading' | 'error' | 'hidden'): void => {
    overlayModal.hidden = mode === 'hidden';
    startView.hidden = mode !== 'start';
    loadingView.hidden = mode !== 'loading';
    errorView.hidden = mode !== 'error';
  };

  const launchWebcamSession = async (): Promise<void> => {
    audio.unlock();
    mouseState.active = false;
    showModalState('loading');
    loadingStatusText.textContent = 'Requesting webcam access...';

    try {
      await tracker.initialize((status) => {
        loadingStatusText.textContent = status;
      });
      started = true;
      showModalState('hidden');
    } catch (error) {
      const message =
        error instanceof HandTrackerError
          ? error.message
          : 'Unexpected error while starting hand tracking.';
      errorMessageText.textContent = message;
      showModalState('error');
    }
  };

  const launchMousePractice = (): void => {
    audio.unlock();
    tracker.dispose();
    mouseState.active = true;
    mouseState.ammo = 6;
    started = true;
    showModalState('hidden');
  };

  startGalleryBtn.addEventListener('click', () => {
    void launchWebcamSession();
  });
  retryWebcamBtn.addEventListener('click', () => {
    void launchWebcamSession();
  });
  mouseFallbackBtn.addEventListener('click', launchMousePractice);
  errorMouseBtn.addEventListener('click', launchMousePractice);

  // Mouse Practice controls (click to shoot, right-click or R to reload)
  const triggerMouseReload = (nowMs: number): void => {
    if (!mouseState.active || !started) {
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
    if (!mouseState.active || !started) {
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
    if (mouseState.active && event.key.toLowerCase() === 'r') {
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

    if (started && !mouseState.active) {
      for (const reload of trackingFrame.reloads) {
        game.handleReload(reload);
      }
      for (const shot of trackingFrame.shots) {
        game.handleShot(shot);
      }
    } else if (mouseState.active) {
      trackingFrame = applyMouseStateToFrame(trackingFrame, mouseState, nowMs, dtMs);
    }

    game.update(dtMs);
    renderer.render(game.getSnapshot(), trackingFrame, {
      videoElement: tracker.getVideoElement(),
      mouseFallbackActive: mouseState.active,
      mouseAim: mouseState.active ? { x: mouseState.aimX, y: mouseState.aimY } : null,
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
