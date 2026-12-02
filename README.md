# School Tech Week

Three demos, one repo.

| Folder | Project | What it does | Backend |
|---|---|---|---|
| `foundit/` | **FoundIt** | Photo-search the school lost & found | Supabase (shared) |
| `mistakedeck/` | **MistakeDeck** | Wrong answers on a forgetting curve | localStorage |
| `focustrace/` | **FocusTrace** | Webcam focus session tracker | none (local) |

Open `index.html` to get the hub page.

## Run locally

Camera and ES modules need `http://`, not `file://`.

```powershell
npx serve .
# or, if you have Python:
python -m http.server 8080
```

Then open http://localhost:3000 (or :8080).

## FoundIt + Supabase (5 min)

1. Create a free project at https://supabase.com
2. **SQL Editor** → paste `supabase/schema.sql` → **Run**
3. **Project Settings → API** → copy the **Project URL** and the **anon public** key
4. Paste them into `foundit/config.js`

The `anon` key is public by design. **Never** put the `service_role` key in the frontend or the repo.

Then: Add found item → upload a photo. Search → upload a photo, get ranked matches.

## Build order

1. **FoundIt** — needs Supabase setup, so start it first. Flagship demo.
2. **MistakeDeck** — zero dependencies, fastest win.
3. **FocusTrace** — riskiest live (lighting/angles). Record a backup video.

## Deploy

Free static hosting: GitHub Pages, Netlify, or Cloudflare Pages. Point it at the repo root.
