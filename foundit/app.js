import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2";

env.allowLocalModels = false;
env.useBrowserCache = true;

const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.FOUNDIT_CONFIG;
const configured = SUPABASE_URL && !SUPABASE_URL.includes("YOURPROJECT");
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const $ = (s) => document.querySelector(s);
const setStatus = (t) => { $("#status").textContent = t; };

if (!configured) {
  setStatus("⚠ Add your Supabase URL + anon key in foundit/config.js");
}

/* ---------- CLIP embeddings ---------- */

let extractorPromise = null;

function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = pipeline("image-feature-extraction", "Xenova/clip-vit-base-patch32", {
      progress_callback: (p) => {
        if (p.status === "progress" && p.progress) {
          setStatus(`Downloading model… ${Math.round(p.progress)}%`);
        }
      }
    });
  }
  return extractorPromise;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function embedFile(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const extractor = await getExtractor();
    const output = await extractor(img);
    const vec = Array.from(output.data);
    const norm = Math.sqrt(vec.reduce((s, x) => s + x * x, 0)) || 1;
    return vec.map((x) => x / norm);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ---------- Supabase ---------- */

async function addItem(file, note, location) {
  const embedding = await embedFile(file);
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
  const path = `${crypto.randomUUID()}.${ext}`;

  const { error: upErr } = await sb.storage
    .from("foundit")
    .upload(path, file, { contentType: file.type || "image/jpeg" });
  if (upErr) throw upErr;

  const { data: pub } = sb.storage.from("foundit").getPublicUrl(path);

  const { error } = await sb.from("foundit_items").insert({
    photo_url: pub.publicUrl,
    embedding: JSON.stringify(embedding),
    note: note || null,
    location: location || null
  });
  if (error) throw error;
  return pub.publicUrl;
}

async function search(file, count = 6) {
  const embedding = await embedFile(file);
  const { data, error } = await sb.rpc("match_foundit", {
    query_embedding: JSON.stringify(embedding),
    match_count: count
  });
  if (error) throw error;
  return data || [];
}

async function loadGallery() {
  const { data, error } = await sb
    .from("foundit_items")
    .select("id, photo_url, note, location, found_on, status")
    .order("created_at", { ascending: false })
    .limit(60);
  if (error) throw error;
  return data || [];
}

async function claim(id) {
  const { error } = await sb.from("foundit_items").update({ status: "claimed" }).eq("id", id);
  if (error) throw error;
}

/* ---------- UI ---------- */

function card(item, score) {
  const el = document.createElement("article");
  el.className = "card";
  el.innerHTML = `
    <img src="${item.photo_url}" alt="" loading="lazy">
    <div class="card-body">
      ${score != null ? `<span class="score">${Math.round(score * 100)}% match</span>` : ""}
      <strong>${item.note || "Unlabelled item"}</strong>
      <span class="muted">${item.location || "Unknown location"}${item.found_on ? " · " + item.found_on : ""}</span>
      ${item.status === "claimed" ? '<span class="badge">Claimed</span>' : ""}
    </div>`;
  return el;
}

function renderResults(items) {
  const box = $("#results");
  box.innerHTML = "";
  if (!items.length) {
    box.innerHTML = '<p class="empty">No matches yet. Add some found items first.</p>';
    return;
  }
  for (const it of items) {
    const el = card(it, it.similarity);
    const btn = document.createElement("button");
    btn.className = "claim";
    btn.textContent = "That's mine";
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await claim(it.id);
        btn.textContent = "Claimed ✓";
        setStatus("Claimed — take the code to the office");
      } catch (err) {
        btn.disabled = false;
        setStatus("Error: " + err.message);
      }
    };
    el.querySelector(".card-body").appendChild(btn);
    box.appendChild(el);
  }
}

async function refreshGallery() {
  const box = $("#gallery");
  box.innerHTML = '<p class="empty">Loading…</p>';
  try {
    const items = await loadGallery();
    box.innerHTML = "";
    if (!items.length) {
      box.innerHTML = '<p class="empty">Nothing yet. Add the first found item.</p>';
      return;
    }
    for (const it of items) box.appendChild(card(it, null));
  } catch (err) {
    box.innerHTML = `<p class="empty">Couldn't load: ${err.message}</p>`;
  }
}

document.querySelectorAll("[data-tab]").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll("[data-pane]").forEach((p) =>
      p.classList.toggle("active", p.dataset.pane === btn.dataset.tab)
    );
    if (btn.dataset.tab === "browse") refreshGallery();
  };
});

$("#add-form").onsubmit = async (e) => {
  e.preventDefault();
  if (!sb) return setStatus("Configure Supabase first.");
  const file = $("#add-file").files[0];
  if (!file) return;
  try {
    setStatus("Embedding + uploading…");
    await addItem(file, $("#add-note").value.trim(), $("#add-loc").value.trim());
    e.target.reset();
    setStatus("Added ✓");
    refreshGallery();
  } catch (err) {
    console.error(err);
    setStatus("Error: " + err.message);
  }
};

$("#search-file").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (!sb) return setStatus("Configure Supabase first.");
  try {
    setStatus("Loading model + searching…");
    const results = await search(file);
    renderResults(results);
    setStatus(`${results.length} match${results.length === 1 ? "" : "es"}`);
  } catch (err) {
    console.error(err);
    setStatus("Error: " + err.message);
  }
};

if (sb) refreshGallery();
