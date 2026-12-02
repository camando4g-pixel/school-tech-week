# School Tech Week

Three demos, one repo.

| Folder | Project | What it does | Backend |
|---|---|---|---|
| `foundit/` | **FoundIt** | Photo-search the school lost & found | Supabase (shared) |
| `mistakedeck/` | **MistakeDeck** | Wrong answers on a forgetting curve | localStorage |
| `focustrace/` | **FocusTrace** | Webcam focus/posture session tracker | none (local) |

## Run locally

Any static server works — camera and ES modules need `http://`, not `file://`.

```powershell
npx serve .
# or
python -m http.server 8080
```

## Supabase

1. Create a free project at supabase.com
2. SQL Editor → paste `supabase/schema.sql` → Run
3. Copy your Project URL + `anon` public key into `foundit/config.js`

Never commit the `service_role` key.
