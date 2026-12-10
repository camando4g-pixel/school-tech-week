# FocusTrace — engineering notes

Branch: `FOCUSTRACE` — standalone static site at the repository root.
Status: **usable and deployable.** `app.js` is implemented, PWA assets exist, and the main flows have been exercised in a real browser.

See [README.md](./README.md) for setup, deployment and privacy. This file records how the app is put together and what to do next.

---

## 1. Architecture

```
index.html ── style.css
     │
     └── app.js  (orchestration)
           ├── js/state.js    helpers, settings, storage, weights, thresholds
           ├── js/detector.js MediaPipe camera + analysis + canvas overlay
           ├── js/coach.js    signals → issues → recommendations
           ├── js/render.js   tips / insights / history / summary DOM
           └── tips.js        160 tagged tips
```

Everything is local. There is no build step, bundler, framework or runtime CDN. Models and WASM are vendored under `models/` and `vendor/`.

### Vendored MediaPipe

- `vendor/vision_bundle.mjs` (MediaPipe Tasks Vision 0.10.12)
- `vendor/wasm/vision_wasm_internal.{js,wasm}` (SIMD)
- `vendor/wasm/vision_wasm_nosimd_internal.{js,wasm}`
- `models/face_landmarker.task` (~3.8 MB)
- `models/hand_landmarker.task` (~7.8 MB)
- `models/pose_landmarker_lite.task` (~5.8 MB)

First camera start loads the runtime WASM and face model (about 13 MB). Hands and pose load in the background after the live panel appears.

---

## 2. Session lifecycle

1. **Start** — `requestStart("camera")`. If onboarding has not been acknowledged, the sheet opens first; then the camera is opened and the face model loaded. A start token cancels a session that is ended while models are still loading.
2. **Live loop** — `requestAnimationFrame` at a target interval of 80 ms (best), 130 ms (balanced) or 220 ms (saver). The interval adapts upward if a frame takes too long. Each tick calls `detector.analyse(now, dt)`, copies detector metrics, then accounts the returned state.
3. **Accounting** — adds `dt` to duration and the state total, updates the cumulative score, the 60-second rolling live score, focused streak, 10-second timeline bucket, break reminders, goal toast and slouch penalty. A tab-hidden gap is added to `durationMs`, `states.tabaway`, `metrics.tabAwayMs` and the score denominator with weight 0.
4. **Pause** — cancels the loop, stops the camera (demo: just freezes), shows the paused banner. Resume restarts the loop; camera sessions reopen the device.
5. **Finish** — stops loop and camera, flushes the timeline bucket, computes rate/percentage metrics, builds issues and six ranked tips, saves the summary, renders the summary sheet, refreshes insights/history/For You and returns to idle. Sessions under 2 seconds are discarded with a toast.
6. **Demo** — same lifecycle without a camera. A scripted phase list drives states and metric events; the stage shows a simulated panel instead of video.

### Scoring

| State | Weight |
|---|---|
| focused | 100 |
| distracted | 45 |
| drowsy | 25 |
| away | 0 |
| tabaway | 0 |

Slouch subtracts 10 while focused. Saved score = `scoreNum / scoreDen`; the live score uses the last 60 seconds.

### State precedence

The detector resolves face visibility, drowsiness, gaze/head direction, multi-face, then hands, then posture into one of the five states. Hands, posture and light are supporting signals rather than separate states.

---

## 3. Storage schema

`localStorage` keys:

- `ft.settings.v1` — `cameraId`, `sensitivity` (`relaxed|balanced|strict`), `quality` (`best|balanced|saver`), `breakMin`, `sound`, `mirror`, `overlay`, `goal`.
- `ft.sessions.v1` — array of up to 100 summaries. Each has `id`, timestamps, `mode`, `goalMin`, `durationMs`, `score`, `states`, `streak`/`longestStreak`, `timeline` (state segments, with 10-second checkpoints), `metrics` (counts, ms and percentages), `issues`, and `tips` (`{ id, why }` references into `tips.js`).
- `ft.onboarded.v1` — `"1"` after onboarding.

No frames, images, audio or free text are stored. Export produces a JSON file; delete-all clears the sessions key.

---

## 4. Personalisation

`js/coach.js` derives signals from state percentages and metric counts:

- gaze left screen, low blink rate, drowsy signs / yawns
- hand-to-face touches, fidgeting, slouching
- tab away, multiple faces, dim room, no break, short/long session, frequent pauses

`buildIssues` ranks up to four issues. `recommend` scores tips by matching tags, category fit and the current issue set, then limits diversity to at most two tips per category. `generalTips` supplies six sensible defaults before the first session.

To add a tip: append an object to `TIPS` in `tips.js` with `id`, `cat` (one of `CATEGORIES`), `title`, `body` and `tags`. Use tags already used by the signals above so the tip can be selected.

---

## 5. Deploy

`netlify.toml` publishes the root with no build command and sets:

- `X-Content-Type-Options`, `Referrer-Policy`, camera-only `Permissions-Policy`
- `application/wasm` for `.wasm`
- `text/javascript` for `.mjs`
- immutable caching for `/models/*` and `/vendor/*`
- no-cache for HTML and `sw.js`

The service worker only registers on HTTPS. If you change shell files later, bump `ft-shell-v1` / `ft-assets-v1` in `sw.js` so returning visitors get the new version.

---

## 6. Verified

Browser-driven checks (Chrome, local server):

- boot, onboarding once, 160 tips, 6 For You cards
- demo start → timer/score/signal tiles/coach line/timeline update → pause freezes timer → resume continues
- end → summary with score, practical duration, focused %, timeline, state breakdown, issues, 6 tips → saved
- views: tips, insights, history, settings; search (20 posture matches); category filter (15 eye tips)
- reload → session persists, history and insights update; onboarding no longer reopens
- widths 320/360/390/768/1024/1440 with no horizontal overflow
- fake-camera run: WASM + face/hands models load, video 1280×720, overlay matches, no face → Away, summary saves
- no uncaught exceptions or app console errors

---

## 7. Known limits and good next steps

- **Real-device check still recommended.** Verify the target laptop webcam, permission denial, camera-busy, and one modern phone over HTTPS. Safari/WebKit performance is the main unknown.
- **First load size.** ~13 MB before the first session. Acceptable on broadband and cached afterwards, but a "preload models" control or a smaller face-only first run would help slow connections.
- **Gaze is a proxy.** It uses head pose plus eye blendshapes, not iris tracking. Keep the honest wording in the UI.
- **No import.** Export exists; importing a JSON backup would be a small addition.
- **Tab-away only covers a hidden tab**, not a blurred window or another app in front of the user.
- **Single user.** Multi-face is flagged as a signal but people are not tracked individually.
- **PWA cache versions are manual** (see §5).
- Ideas: per-tip "done" state, weekly goal, calibration step, session notes, richer weekly chart, keyboard shortcuts, and a reduced-motion summary animation.
