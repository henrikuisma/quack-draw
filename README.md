# Quack Draw

A browser-based endless 16-bit Wild West Rubber Duck shooting gallery controlled via webcam computer vision.

> **Note:** This project is an **experimental computer vision test demo** built to explore and tune webcam hand-tracking gestures (finger-gun aiming, recoil-flick shooting, and thumb-tilt reloading). There is intentionally **no win condition, game-over state, or fixed objective**—just an endless gallery for testing and dialing in tracking feel.

![Quack Draw Gameplay](./docs/gameplay.gif)

## Controls & Gestures

- **Start (Dual-Hand Ready Check):** Hold both hands sideways (backs of hands toward the camera) with **index + middle fingers extended forward** and **thumb raised up** to start the round. Once started, point naturally toward the screen to aim (single hand or Akimbo dual-wielding).
- **Shoot (Recoil Flick):** Snap your finger-gun upward sharply like revolver recoil. Aim is evaluated via a 250 ms lookback ring buffer (`Aim Lookback`) so the upward kick never throws off your shot.
- **Reload (Thumb Tilt):** Tilt your thumb sideways past the reload angle threshold (default `65°`) to spin and refill the 6-chamber cylinder.
- **Pause:** Press `Esc`, `P`, `Space`, or click **Pause [Esc]**. Targets freeze while the webcam PiP and tuning panel remain live for calibration.
- **Tuning Panel:** Press `D` (or click **Tune [D]**) to toggle live sliders and real-time CV telemetry (`-dy` peak velocity, thumb reload angle, tracking FPS, last shot velocity).
- **Mouse Mode:** Available from the start screen if no webcam is connected (left-click to shoot, right-click or `R` to reload).

## Features

- **Webcam Computer Vision (`@mediapipe/tasks-vision`):** Dual-hand (`Akimbo`) Hand Landmarker tracking in `VIDEO` mode with mirrored coordinates, adjustable `Aim Sensitivity`, adaptive One-Euro Filter smoothing, scale-normalized recoil flick detection (`Recoil Threshold` default `10.0`), 250 ms time-machine lookback aiming, downward-return hysteresis, and thumb-angle reload tracking.
- **16-Bit Pixel Art:** Retro pixel-art rubber ducks (Classic Yellow, Fast Golden, Bandit with cowboy hat & bandana), cover props (crates, barrels, saguaro cacti), rotating steel revolver cylinder & brass cartridges, 5-frame pixel FX (`muzzle`, `duck_hit`, `miss_puff`), and scrolling desert sunset parallax layers.
- **Procedural Web Audio Synthesizer:** Real-time synthesized gunshot crack, dry-fire metallic click, 6-chamber mechanical ratchet reload, and rubber duck squeak + wooden knock (zero external audio files).

## Architecture

- `src/cv/HandTracker.ts` — MediaPipe Hand Landmarker initialization, mirrored & sensitivity-scaled coordinate mapping, One-Euro Filter, 250 ms aim ring buffer, gun-pose validation, recoil flick & thumb-angle reload detection.
- `src/audio/AudioEngine.ts` — Procedural Web Audio API synthesizer.
- `src/game/GameEngine.ts` — Endless wave spawner, forgiving elliptical hit detection, combos, pixel FX bursts, particles, and screen shake.
- `src/render/SpriteAtlas.ts` & `src/render/Renderer.ts` — Nearest-neighbor 16-bit Canvas 2D renderer, scrolling pixel water/rails, rotating revolver HUD, and corner PiP webcam debug viewfinder.
- `src/ui/TuningPanel.ts` — Collapsible live-tuning overlay and real-time telemetry bars.
- `art/specs/` — Editable pixel sprite, FX, and parallax source specs.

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
