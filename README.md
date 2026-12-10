# FocusTrace

**Status: usable — standalone site on the `FOCUSTRACE` branch.**

FocusTrace is a private, on-device study coach. It uses the webcam to estimate gaze, blinks, hand-to-face touches, fidgeting, posture and tab switches, then recommends practical fixes from a library of **160 tips** in 10 categories. Nothing is uploaded, and no video or audio is ever stored.

The site lives at the repository root, so it deploys as its own static site and does not affect `FOUNDIT`.

## Quick start

```powershell
# from the FocusTrace site root (the repo root on this branch)
python -m http.server 8080
```

Open <http://localhost:8080/>. Camera access requires `localhost` or HTTPS. If no camera is available, use **Try a demo** — it runs a scripted one-minute session and produces a real summary, tips and history entry.

## Deploy on Netlify

1. **Add new site → Import an existing project**, choose this repository.
2. Set the branch to `FOCUSTRACE`.
3. Build command: leave empty. Publish directory: `.`.
4. Deploy. `netlify.toml` already sets MIME types and cache headers; no environment variables are needed.

The first camera start downloads about **13 MB** (MediaPipe WASM + face model) from the site itself. Hands and posture models load in the background afterwards. Everything is cached, so later visits are fast. A service worker registers automatically on HTTPS.

## Features

- **Session** — open-ended timer with optional 15/25/45/60-minute goals, live focus score, coach line, six live signal tiles, break countdown and session timeline.
- **Detection** — MediaPipe face landmarks and blendshapes (gaze, blink, drowsiness, head turn), hands (hand-to-face, fidgeting), pose (slouch/lean) and browser tab visibility. Face runs every tick, hands every second tick, pose every third tick.
- **Demo mode** — no camera required; drives the full live → summary → history path for testing.
- **Summary** — score, duration, focused percentage, longest streak, timeline, state breakdown, top issues and six personalised tips.
- **Insights** — averages, focused time, best time of day and recurring issues across saved sessions.
- **Tips** — all 160 tips, keyword search and category filters, plus a "For you" row ranked by the latest session.
- **History** — local session list, per-session delete, JSON export and full wipe.
- **Settings** — camera choice, sensitivity, performance, break reminders, optional chime, mirror, overlay, data size and reset.
- **PWA** — manifest, maskable-friendly icons, offline shell and immutable model caching.

## Privacy and data

- Camera frames are analysed in the tab and discarded. The camera track is stopped when a session ends or is paused.
- Only numbers and event counts are stored, in `localStorage`:
  - `ft.settings.v1` — preferences
  - `ft.sessions.v1` — up to 100 session summaries
  - `ft.onboarded.v1` — onboarding flag
- No account, no analytics, no server, no upload. **Export JSON** gives you a copy; **Delete all session data** removes it.

## Detection and scoring

| State | Weight |
|---|---|
| Focused | 100 |
| Distracted | 45 |
| Drowsy | 25 |
| Away | 0 |
| Tab away | 0 |

A slouch subtracts 10 points while focused. The live score uses a 60-second rolling window; the saved score is the duration-weighted average for the whole session. All signals are deliberately described as proxies, not mind-reading.

## Project layout

```
index.html              five screens, onboarding/privacy sheets, live stage, summary
style.css               responsive charcoal / cream / lime design
app.js                  orchestration: session model, loop, demo, camera, UI, storage
tips.js                 160 tips + categories
js/state.js             helpers, storage, settings, weights, thresholds
js/detector.js          vendored MediaPipe camera + analysis + overlay
js/coach.js             signals → issues → ranked recommendations
js/render.js            tips, insights, history, summary rendering
models/                 face, hand, pose-lite .task files (vendored)
vendor/                 MediaPipe vision bundle + SIMD/no-SIMD WASM (vendored)
manifest.webmanifest    PWA metadata
sw.js                   shell + immutable asset caching
netlify.toml            static deploy, MIME and cache headers
```

No runtime CDN is used.

## Browser notes

- Best on Chrome or Edge (desktop and Android). Safari 16.4+ should work but is worth testing on the exact device you plan to use.
- Camera needs a secure context: `https://` or `localhost`.
- MediaPipe prints one harmless `INFO: Created TensorFlow Lite XNNPACK delegate for CPU.` line through `console.error`; it is not an app error.

## What has been tested

- Demo: onboarding → live panel → score/timer/signals → pause/resume → end → summary (score, timeline, states, 4 issues, 6 tips) → saved history → reload persistence.
- Camera path with Chrome's fake media device: vendored WASM and face/hand models load, video and overlay size correctly, no face is detected in the test pattern (state becomes Away), summary and session save still work.
- Tips: 160 rows, search, category filters, For You cards.
- Responsive widths from 320 px to 1440 px with no horizontal overflow.
- No uncaught exceptions or app console errors in any run.

**Still worth a physical check:** a real webcam on the target laptop, a real phone over HTTPS, and the permission-denied / camera-busy flows (the app shows specific toasts for both).
