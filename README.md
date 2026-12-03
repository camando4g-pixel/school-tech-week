# FocusTrace

**Work in progress — do not deploy this branch yet.**

FocusTrace is a private, on-device study coach. It uses the webcam to estimate gaze, blinks, hand-to-face touches, fidgeting, posture and tab switches, then gives practical tips from a library of 160. Nothing is uploaded and no video is stored.

The complete build plan, current status and the remaining `app.js` instructions are in [PLAN.md](./PLAN.md).

## What is here

- `index.html`, `style.css` — five-screen app shell and responsive design
- `tips.js` — 160 tagged tips in 10 categories
- `js/state.js` — storage, settings, scoring constants
- `js/detector.js` — vendored MediaPipe face/hand/pose pipeline
- `js/coach.js` — signals, issues and recommendation engine
- `js/render.js` — tips, insights, history and summary rendering
- `models/`, `vendor/` — local models and WASM (no CDN)

## Missing

`app.js` — the orchestration file described in PLAN.md §3. Until it exists the page has no behaviour.

## Run locally

```powershell
python -m http.server 8080
```

Open http://localhost:8080/ . Camera access needs `localhost` or HTTPS.

## Privacy

Camera frames are analysed in the tab and discarded. Only scores, counts and event times are saved in `localStorage`. No account, no server, no upload.
