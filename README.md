# Quack Draw

Browser-based endless Wild West Rubber Duck arcade shooting gallery controlled via webcam computer vision.

## Features

- **Webcam Computer Vision (`@mediapipe/tasks-vision`)**: Dual-hand (`Akimbo`) Hand Landmarker tracking with mirrored coordinates, adaptive One-Euro Filter smoothing, scale-normalized recoil flick detection, 250ms time-machine lookback aiming, downward-return hysteresis, and wrist-roll revolver reloading.
- **Zero External Media Assets**: All Wild West booth architecture, 3 parallax scrolling water/rail layers, rubber ducks (Classic Yellow, Fast Golden, Bandit with cowboy hat & bandana), muzzle flashes, particles, revolver cylinders, and PiP debug viewfinder are procedurally drawn on HTML5 Canvas 2D.
- **Procedural Web Audio Synthesizer**: Real-time gunshot crack, dry-fire metallic click, 6-chamber mechanical ratchet reload, and rubber duck squeak + wooden target knock.
- **Live Tuning & Debug Panel (`D`)**: Adjust recoil threshold, aim lookback, shot cooldown, One-Euro `Min Cutoff` & `Beta`, reload roll angle, and hitbox forgiveness while viewing real-time velocity, roll angle, FPS, and last-shot telemetry.

## Architecture

- `src/cv/HandTracker.ts` — MediaPipe Hand Landmarker initialization, mirrored mapping, One-Euro Filter, 250ms aim ring buffer, recoil flick & wrist-roll reload detection.
- `src/audio/AudioEngine.ts` — Procedural Web Audio API synthesizer.
- `src/game/GameEngine.ts` — Endless wave spawner, forgiving elliptical hit detection, combos, particles, and screen shake.
- `src/render/Renderer.ts` — Wild West carnival shooting gallery Canvas 2D renderer, revolver HUD, and corner PiP debug view.
- `src/ui/TuningPanel.ts` — Collapsible live-tuning overlay and telemetry readouts.

## Development

```bash
npm install
npm run dev
```

## Build & Test

```bash
npm run test
npm run build
```
