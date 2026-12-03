# School Tech Week

Three browser demos, one repo, no paid APIs.

| Folder | Project | What it does | Backend |
|---|---|---|---|
| `foundit/` | **FoundIt** | Photo-search the school lost & found + auto-identifies 149 object types | Supabase (shared) |
| `mistakedeck/` | **MistakeDeck** | Wrong answers on a forgetting curve (SM-2) | localStorage |
| `focustrace/` | **FocusTrace** | Webcam focus session tracker | none — runs on-device |

Open `index.html` for the hub page.

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/camando4g-pixel/school-tech-week)

One click does the whole deploy: Netlify clones this repo, reads `netlify.toml`, and publishes the root as a static site. No build command, no environment variables, no Supabase setup — the project URL and publishable key are already in `foundit/config.js`.

---

## FoundIt — how it works

1. **Add** a photo → MobileCLIP (on-device) turns it into a 512-number fingerprint and guesses the object (`water bottle · 38%`, `sports bottle · 35%`, `flask · 27%`). You can correct the label with one tap.
2. The photo goes to Supabase Storage, the fingerprint to a Postgres `vector(512)` column.
3. **Search** with a photo → cosine similarity search (`match_foundit`) ranks everything handed in.
4. **That's mine** → item is claimed and you get a 4-character claim code for the office.

### Model & download

- Vision model: **MobileCLIP-S0 fp16, 21.8 MB** (`foundit/models/`, vendored — no HuggingFace download at runtime).
- Runtime: ONNX Runtime WASM (`foundit/ort/`, vendored).
- Labels: 149 object types × 3 prompt templates, precomputed once into `foundit/labels.json` (634 KB).
- First visit starts the model download as soon as the page loads (mid/high tier), and the service worker + immutable cache headers make every later visit **0 MB** for the model.
- The ONNX runtime is 21 MB raw but Netlify serves it Brotli-compressed (~4 MB). The fp16 vision model is 22 MB and barely compresses, which is why it is cached hard instead of shrunk further — int8/q8 quantisation destroys the CLIP alignment (a bottle turns into “house keys”).

> Why fp16 and not int8? The quantized MobileCLIP vision encoder loses alignment with the text space (it labelled a bottle "house keys"). fp16 is identical in accuracy to fp32 at half the size.

### Adaptive device tiers

`foundit/device.js` reads CPU cores, device memory, network type, Save-Data and WebGPU, then sets `low / mid / high`:

| Tier | Behaviour |
|---|---|
| `low` | no background preload, 1024 px uploads, single WASM thread |
| `mid` | preloads the model when idle, 1400 px uploads |
| `high` | same, plus more WASM threads when cross-origin isolated |

The tier is shown in the header and adjusts automatically — no setting to pick.

### Camera

- `Use webcam` uses `getUserMedia` with the rear camera preferred, and falls back cleanly if permission is denied or no camera exists.
- The photo picker also opens the native camera on phones.
- Camera requires **HTTPS** (or `localhost`). Netlify gives you HTTPS automatically.

---

## Run locally

ES modules and the camera need `http://`, not `file://`.

```powershell
python -m http.server 8080
```

Then open <http://localhost:8080>.

---

## FoundIt + Supabase (5 min, already done for this repo)

1. Create a free project at <https://supabase.com>.
2. **SQL Editor** → paste `supabase/schema.sql` → **Run**.
3. **Project Settings → API** → copy the **Project URL** and **publishable / anon key**.
4. Paste them into `foundit/config.js`.

The publishable key is public by design. **Never** put the `service_role` / secret key in the frontend or the repo.

> If the table was created before the `label / category / color / claim_code` columns, just re-run `supabase/schema.sql` — every statement is idempotent.

---

## Deploy to Netlify

The repo is a plain static site — no build step, no env vars, no functions.

**Option A — one-click deploy (recommended)**

Click the **Deploy to Netlify** button at the top of this README. Netlify clones the repo, applies `netlify.toml`, and publishes it. HTTPS, caching headers and the service worker are all automatic.

**Option B — connect GitHub manually**

Netlify → **Add new site → Import an existing project** → pick this repo. Leave the build command empty and the publish directory as `.` (both already set in `netlify.toml`).

**Option C — drag & drop**

Drag the repo folder onto <https://app.netlify.com/drop>. This works, but Netlify warns that files over 10 MB can stall a browser upload, and the vision model is 22 MB. If the drag-and-drop deploy hangs, use Option A instead. Exclude `.git` if you use this route.

`netlify.toml` sets long-lived immutable caching for `/foundit/models/*` and `/foundit/ort/*`, and revalidation for app code so updates land immediately. Netlify automatically Brotli-compresses the 21 MB ONNX WASM runtime on the wire; the model itself is already fp16 and does not compress much.

---

## Repo map

```
index.html                 hub page
netlify.toml               static deploy + cache headers
shared/app.css             shared styling for MistakeDeck / FocusTrace
foundit/
  index.html               app shell
  app.js                   model, auto-ID, search, claim, webcam
  device.js                adaptive tier detection
  style.css                3-colour UI (ink / surface / lime)
  config.js                Supabase URL + publishable key
  labels.json              149 precomputed label embeddings
  vendor/                  transformers.js + supabase-js (no CDN at runtime)
  models/…/vision_model_fp16.onnx
  ort/…                    ONNX Runtime WASM
  sw.js                    offline shell + model cache
  manifest.webmanifest     installable PWA
supabase/schema.sql        table, vector index, RPC, RLS, grants, bucket
tools/generate-labels.html one-off script that regenerated labels.json
```

## Regenerating labels

`tools/generate-labels.html` (serve the repo, open it in a browser) downloads the MobileCLIP text encoder once, embeds every label, and downloads a fresh `labels.json`. Replace `foundit/labels.json` with it, then bump the version query (`labels.json?v=1`) in `foundit/app.js` and the `SHELL` list in `foundit/sw.js` so browsers and the service worker fetch the new file.
