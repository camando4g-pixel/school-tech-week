# FoundIt — School Lost & Found

Photo-search your school's lost and found. Everything runs in the browser: MobileCLIP turns a photo into a fingerprint, Supabase stores it, and a photo search ranks the items handed in.

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/camando4g-pixel/school-tech-week&branch=FOUNDIT)

This branch (`FOUNDIT`) contains only FoundIt and publishes the app at the site root. The `main` branch also holds the MistakeDeck and FocusTrace demos.

---

## How it works

1. **Add** a photo. MobileCLIP (on-device) turns it into a 512-number fingerprint and guesses the object (`water bottle 38%`, `sports bottle 35%`, `flask 27%`). You can correct the label with one tap.
2. Pick **where it was found** and the **drop-off point** (Admin office, Front desk, Library desk, Security office, Staff room). The photo goes to Supabase Storage, the fingerprint to a Postgres `vector(512)` column.
3. **Search** with a photo. Cosine similarity search (`match_foundit`) ranks everything handed in.
4. **That's mine** opens a claim form: name, contact, and a detail only the owner would know. The owner gets a 6-character reference to bring to the office — the reference alone cannot collect the item.
5. **Staff → Staff desk** (PIN) shows every claim with the item photo, the drop-off point, the claimant's contact and their proof. Staff press **Verify**, then **Mark collected** when the person arrives with ID. The item leaves search and the other claims on it close automatically.

### Model & download

- Vision model: **MobileCLIP-S0 fp16, 21.8 MB** (`models/`, vendored — no HuggingFace download at runtime).
- Runtime: ONNX Runtime WASM (`ort/`, vendored).
- Labels: 149 object types × 3 prompt templates, precomputed once into `labels.json` (634 KB).
- First visit starts the model download as soon as the page loads (mid/high tier), and the service worker + immutable cache headers make every later visit **0 MB** for the model.
- The ONNX runtime is 21 MB raw but Netlify serves it Brotli-compressed (~4 MB). The fp16 vision model is 22 MB and barely compresses, which is why it is cached hard instead of shrunk further — int8/q8 quantisation destroys the CLIP alignment (a bottle turns into "house keys").

> Why fp16 and not int8? The quantized MobileCLIP vision encoder loses alignment with the text space (it labelled a bottle "house keys"). fp16 is identical in accuracy to fp32 at half the size.

### Adaptive device tiers

`device.js` reads CPU cores, device memory, network type, Save-Data and WebGPU, then sets `low / mid / high`:

| Tier | Behaviour |
|---|---|
| `low` | no background preload, 1024 px uploads, single WASM thread |
| `mid` | preloads the model when idle, 1400 px uploads |
| `high` | same, plus more WASM threads when cross-origin isolated |

The tier is shown in the header and adjusts automatically — no setting to pick.

### Camera

- `Use camera` opens the device camera. On phones the rear camera is used first, and **Switch to front / Switch to back** flips between the two. On laptops it uses the default built-in camera and the switch stays hidden.
- The photo picker also opens the native camera on phones.
- Camera requires **HTTPS** (or `localhost`). Netlify gives you HTTPS automatically.

### Claims & the staff desk

The owner never changes an item's status directly. They file a claim with:

- their name and a phone/email,
- a description of a detail staff can check (sticker, scratch, contents),
- the generated **claim reference**.

The **Staff** tab asks for a PIN (server-checked with `staff_check_pin`, not stored in the browser code). The desk shows pending claims with the item photo, office item code, drop-off point, claimant details and proof. From there staff can **Verify**, **Hand over**, **Mark collected** or **Not theirs**. Collecting an item closes every other claim on it. A **Track a claim** box on the Search tab lets an owner check a reference without exposing other people's claims.

The default PIN is **`2468`**. Change it once, in Supabase → SQL Editor:

```sql
select public.set_staff_pin('your-new-pin');
```

`set_staff_pin` is not granted to the public API, so it only works from the SQL editor. The staff functions and the claims/settings tables are otherwise closed to the anon key; the claims table is never readable from the browser.

---

## Run locally

ES modules and the camera need `http://`, not `file://`.

```powershell
python -m http.server 8080
```

Then open <http://localhost:8080>.

---

## Supabase (already configured)

The project URL and publishable key are in `config.js`, and the database is live. To rebuild it from scratch:

1. Create a free project at <https://supabase.com>.
2. **SQL Editor** → paste `supabase/schema.sql` → **Run**.
3. **Project Settings → API** → copy the **Project URL** and **publishable / anon key**.
4. Paste them into `config.js`.

The publishable key is public by design. **Never** put the `service_role` / secret key in the frontend or the repo.

> If your database predates `label / category / color / claim_code / dropoff`, or you are adding the claim flow, re-run `supabase/schema.sql` — every statement is idempotent. It creates `foundit_claims`, `foundit_settings`, the staff/search RPCs and the staff PIN, and closes claims to the anon key.

---

## Deploy to Netlify

The branch is a plain static site — no build step, no env vars, no functions.

**Option A — one-click deploy (recommended)**

Click the **Deploy to Netlify** button at the top of this README. It clones this repo, uses the `FOUNDIT` branch, applies `netlify.toml`, and publishes the app at the site root. HTTPS, caching headers and the service worker are automatic.

**Option B — connect GitHub manually**

Netlify → **Add new site → Import an existing project** → pick this repo → choose the **`FOUNDIT`** branch as the production branch. Leave the build command empty and the publish directory as `.` (both already set in `netlify.toml`).

**Option C — drag & drop**

Drag this folder onto <https://app.netlify.com/drop>. This works, but Netlify warns that files over 10 MB can stall a browser upload, and the vision model is 22 MB. If the drag-and-drop deploy hangs, use Option A instead. Exclude `.git` if you use this route.

`netlify.toml` sets long-lived immutable caching for `/models/*` and `/ort/*`, and revalidation for app code so updates land immediately. Netlify automatically Brotli-compresses the 21 MB ONNX WASM runtime on the wire; the model itself is already fp16 and does not compress much.

---

## Repo map

```
index.html               app shell + claim sheet + staff desk
app.js                   model, auto-ID, search, claims, staff, camera
device.js                adaptive tier detection
style.css                3-colour UI (ink / surface / lime)
config.js                Supabase URL + publishable key
labels.json              149 precomputed label embeddings
vendor/                  transformers.js + supabase-js (no CDN at runtime)
models/…/vision_model_fp16.onnx
ort/…                    ONNX Runtime WASM
sw.js                    offline shell + model cache
manifest.webmanifest     installable PWA
netlify.toml             static deploy + cache headers
supabase/schema.sql      items, claims, staff PIN, RPCs, RLS, grants, bucket
tools/generate-labels.html  one-off script that regenerated labels.json
```

## Regenerating labels

`tools/generate-labels.html` (serve the repo, open it in a browser) downloads the MobileCLIP text encoder once, embeds every label, and downloads a fresh `labels.json`. Replace `labels.json` with it, then bump the version query (`labels.json?v=1`) in `app.js` and the `SHELL` list in `sw.js` so browsers and the service worker fetch the new file.
