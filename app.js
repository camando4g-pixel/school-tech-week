import {
  AutoProcessor,
  CLIPVisionModelWithProjection,
  RawImage,
  env,
} from "./vendor/transformers.js";
import { getProfile } from "./device.js";

const { createClient } = window.supabase;

/* ------------------------------------------------------------------ *
 * setup
 * ------------------------------------------------------------------ */

const profile = getProfile();
const MODEL_ID = "Xenova/mobileclip_s0";

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = new URL("./models/", import.meta.url).href;
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = new URL("./ort/", import.meta.url).href;
env.backends.onnx.wasm.numThreads =
  self.crossOriginIsolated && profile.tier !== "low"
    ? Math.max(1, Math.min(4, Math.floor((profile.cores || 4) / 2)))
    : 1;

const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.FOUNDIT_CONFIG || {};
const configured = !!(SUPABASE_URL && SUPABASE_ANON_KEY);
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const el = (id) => document.getElementById(id);
const setText = (id, text, isError = false) => {
  const node = el(id);
  if (!node) return;
  node.textContent = text;
  node.classList.toggle("err", isError);
};

/* ------------------------------------------------------------------ *
 * model
 * ------------------------------------------------------------------ */

let modelPromise = null;
let labelsPromise = null;
let modelReady = false;

function setProgress(pct, label) {
  const bar = el("modelbar");
  bar.hidden = false;
  el("modelbarFill").style.width = `${Math.max(2, Math.min(100, pct))}%`;
  if (label) el("tier").textContent = label;
}

function finishProgress() {
  el("modelbarFill").style.width = "100%";
  setTimeout(() => {
    el("modelbar").hidden = true;
    el("modelbarFill").style.width = "0%";
    el("tier").textContent = `auto · ${profile.tier}`;
  }, 420);
}

async function loadModel() {
  if (modelPromise) return modelPromise;

  modelPromise = (async () => {
    const started = performance.now();
    setProgress(3, "loading ai…");

    const processor = await AutoProcessor.from_pretrained(MODEL_ID);

    const model = await CLIPVisionModelWithProjection.from_pretrained(MODEL_ID, {
      dtype: "fp16",
      device: "wasm",
      progress_callback: (p) => {
        if (p.status === "progress" && p.total) {
          const pct = (p.loaded / p.total) * 100;
          const mb = (p.loaded / 1e6).toFixed(1);
          const total = (p.total / 1e6).toFixed(1);
          setProgress(pct, `ai ${mb}/${total} mb`);
        }
      },
    });

    modelReady = true;
    finishProgress();
    if (profile.tier !== "low") {
      console.info(`FoundIt: model ready in ${Math.round(performance.now() - started)}ms`);
    }
    return { processor, model };
  })().catch((err) => {
    modelPromise = null;
    el("modelbar").hidden = true;
    el("tier").textContent = `auto · ${profile.tier}`;
    throw err;
  });

  return modelPromise;
}

async function loadLabels() {
  if (!labelsPromise) {
    labelsPromise = fetch("./labels.json?v=1")
      .then((r) => {
        if (!r.ok) throw new Error("labels.json missing");
        return r.json();
      })
      .then((data) => data.labels || []);
  }
  return labelsPromise;
}

async function embed(blob) {
  const { processor, model } = await loadModel();
  const image = await RawImage.fromBlob(blob);
  const inputs = await processor(image);
  const output = await model(inputs);
  const vec = Array.from(output.image_embeds.data);
  let sum = 0;
  for (const v of vec) sum += v * v;
  const norm = Math.sqrt(sum) || 1;
  return vec.map((v) => v / norm);
}

function classify(vec, labels) {
  const scored = labels.map((entry) => {
    let dot = 0;
    const e = entry.embedding;
    for (let i = 0; i < e.length; i++) dot += e[i] * vec[i];
    return { label: entry.label, category: entry.category, score: dot };
  });

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 3);

  // softmax over the leading candidates so the % is readable
  const temp = 0.05;
  const exps = top.map((t) => Math.exp(t.score / temp));
  const total = exps.reduce((a, b) => a + b, 0) || 1;

  return top.map((t, i) => ({
    label: t.label,
    category: t.category,
    confidence: exps[i] / total,
  }));
}

/* ------------------------------------------------------------------ *
 * image prep
 * ------------------------------------------------------------------ */

const COLOR_NAMES = [
  [0, "red"], [18, "orange"], [42, "yellow"], [70, "green"],
  [160, "teal"], [200, "blue"], [250, "purple"], [290, "pink"], [330, "red"],
];

function colorName(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const light = (max + min) / 2 / 255;
  const sat = max === min ? 0 : (max - min) / (255 - Math.abs(max + min - 255) || 1);

  if (sat < 0.14) {
    if (light > 0.86) return "white";
    if (light < 0.16) return "black";
    return "grey";
  }

  let hue;
  const d = max - min;
  if (max === r) hue = ((g - b) / d) % 6;
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;

  for (let i = COLOR_NAMES.length - 1; i >= 0; i--) {
    if (hue >= COLOR_NAMES[i][0]) return COLOR_NAMES[i][1];
  }
  return "red";
}

async function prepare(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    // HEIC / odd formats: fall back to whatever the browser can decode
    const url = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("That image format isn't supported here."));
      i.src = url;
    });
    bitmap = img;
    URL.revokeObjectURL(url);
  }

  const w = bitmap.width || 0;
  const h = bitmap.height || 0;
  const max = profile.tier === "low" ? 1024 : 1400;
  const scale = Math.min(1, max / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, cw, ch);
  if (bitmap.close) bitmap.close();

  let color = null;
  try {
    // sample the middle of the frame and ignore bright/dark background pixels
    const x0 = Math.floor(cw * 0.15);
    const y0 = Math.floor(ch * 0.15);
    const x1 = Math.ceil(cw * 0.85);
    const y1 = Math.ceil(ch * 0.85);
    const { data } = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < data.length; i += 16) {
      const pr = data[i], pg = data[i + 1], pb = data[i + 2];
      const max = Math.max(pr, pg, pb);
      const min = Math.min(pr, pg, pb);
      const light = (max + min) / 510;
      if (light > 0.9 || light < 0.08) continue;
      r += pr; g += pg; b += pb; n++;
    }
    if (n > 20) color = colorName(r / n, g / n, b / n);
  } catch { /* tainted canvas, ignore */ }

  const blob = await new Promise((resolve) =>
    canvas.toBlob((out) => resolve(out || file), "image/jpeg", 0.86)
  );

  return { blob, color, url: URL.createObjectURL(blob) };
}

/* ------------------------------------------------------------------ *
 * data
 * ------------------------------------------------------------------ */

function makeClaimCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

async function saveItem({ blob, embedding, label, category, confidence, color, note, location, dropoff }) {
  const path = `${uuid()}.jpg`;
  const { error: upErr } = await sb.storage
    .from("foundit")
    .upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
  if (upErr) throw upErr;

  const { data: pub } = sb.storage.from("foundit").getPublicUrl(path);

  const { error } = await sb.from("foundit_items").insert({
    photo_url: pub.publicUrl,
    embedding: JSON.stringify(embedding),
    note: note || null,
    location: location || null,
    dropoff: dropoff || "Admin office",
    label: label || null,
    category: category || null,
    color: color || null,
    label_confidence: confidence ?? null,
    claim_code: makeClaimCode(),
  });
  if (error) throw error;
  return pub.publicUrl;
}

async function searchItems(embedding) {
  const { data, error } = await sb.rpc("match_foundit", {
    query_embedding: JSON.stringify(embedding),
    match_count: 8,
  });
  if (error) throw error;
  return data || [];
}

async function loadGallery() {
  const { data, error } = await sb
    .from("foundit_items")
    .select("id, photo_url, note, location, dropoff, found_on, status, label, category, color, created_at")
    .order("created_at", { ascending: false })
    .limit(150);
  if (error) throw error;
  return data || [];
}

/* owner side: a claim carries proof, not just a code */
async function createClaim(item, { name, contact, note }) {
  const { data, error } = await sb.rpc("create_claim", {
    p_item_id: item.id,
    p_name: name,
    p_contact: contact,
    p_note: note,
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error("The office did not return a reference.");
  return row;
}

async function lookupClaim(code) {
  const { data, error } = await sb.rpc("claim_lookup", { p_code: code });
  if (error) throw error;
  return (Array.isArray(data) ? data[0] : data) || null;
}

/* staff side: every call re-checks the PIN on the server */
async function staffCheckPin(pin) {
  const { data, error } = await sb.rpc("staff_check_pin", { p_pin: pin });
  if (error) throw error;
  return data === true;
}

async function staffListClaims(pin) {
  const { data, error } = await sb.rpc("staff_list_claims", { p_pin: pin });
  if (error) throw error;
  return data || [];
}

async function staffListItems(pin) {
  const { data, error } = await sb.rpc("staff_list_items", { p_pin: pin });
  if (error) throw error;
  return data || [];
}

async function staffClaimAction(pin, claimId, action) {
  const { error } = await sb.rpc("staff_claim_action", {
    p_pin: pin,
    p_claim_id: claimId,
    p_action: action,
  });
  if (error) throw error;
}

async function staffItemAction(pin, itemId, action) {
  const { error } = await sb.rpc("staff_item_action", {
    p_pin: pin,
    p_item_id: itemId,
    p_action: action,
  });
  if (error) throw error;
}

/* ------------------------------------------------------------------ *
 * ui helpers
 * ------------------------------------------------------------------ */

let toastTimer = null;
function toast(message) {
  const node = el("toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.hidden = true), 4200);
}

function timeAgo(value) {
  if (!value) return "";
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return "";
  const days = Math.floor((Date.now() - then) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 35) return `${Math.floor(days / 7)} wk ago`;
  return `${Math.floor(days / 30)} mo ago`;
}

function makeCard(item, { score = null, onClaim = null } = {}) {
  const card = document.createElement("article");
  card.className = "card";

  const img = document.createElement("img");
  img.src = item.photo_url;
  img.alt = item.label || "Found item";
  img.loading = "lazy";
  img.decoding = "async";
  card.appendChild(img);

  const body = document.createElement("div");
  body.className = "body";

  if (score != null) {
    const pct = document.createElement("span");
    pct.className = "pct";
    pct.textContent = `${Math.round(score * 100)}% match`;
    body.appendChild(pct);
  }

  const title = document.createElement("span");
  title.className = "label";
  title.textContent = item.label || item.note || "Found item";
  body.appendChild(title);

  const metaBits = [];
  if (item.location) metaBits.push(`Found: ${item.location}`);
  if (item.color) metaBits.push(item.color);
  if (item.created_at) metaBits.push(timeAgo(item.created_at));

  const meta = document.createElement("span");
  meta.className = "meta";
  meta.textContent = metaBits.join(" · ");
  body.appendChild(meta);

  if (item.note && item.note !== item.label) {
    const note = document.createElement("span");
    note.className = "meta";
    note.textContent = item.note;
    body.appendChild(note);
  }

  if (item.dropoff && item.status !== "collected") {
    const collect = document.createElement("span");
    collect.className = "meta";
    collect.textContent = `Collect at ${item.dropoff}`;
    body.appendChild(collect);
  }

  if (item.status === "collected") {
    const badge = document.createElement("span");
    badge.className = "claimed";
    badge.textContent = "Collected";
    body.appendChild(badge);
  } else if (item.status === "claimed") {
    const badge = document.createElement("span");
    badge.className = "claimed";
    badge.textContent = "Reserved for owner";
    body.appendChild(badge);
  } else if (onClaim) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "claim";
    btn.textContent = "That's mine";
    btn.addEventListener("click", () => onClaim(item));
    body.appendChild(btn);
  }

  card.appendChild(body);
  return card;
}

/* ------------------------------------------------------------------ *
 * camera
 * ------------------------------------------------------------------ */

let stream = null;
let camTarget = "add";
let camFacing = "environment";
let camSwitching = false;
let camSession = 0;

const handheld = profile.handheld;

function camSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

function stopStream() {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  el("cam").srcObject = null;
}

async function startStream(facing, session) {
  stopStream();

  const video = { width: { ideal: 1280 }, height: { ideal: 960 } };
  if (handheld) video.facingMode = { ideal: facing };

  const next = await navigator.mediaDevices.getUserMedia({ audio: false, video });

  // The modal was closed (or reopened) while the camera was starting.
  if (session !== camSession) {
    next.getTracks().forEach((t) => t.stop());
    return false;
  }

  stream = next;

  const elVideo = el("cam");
  elVideo.srcObject = next;
  elVideo.classList.toggle("mirror", handheld && facing === "user");
  await elVideo.play();
  if (session !== camSession) return false;
  camFacing = facing;
  return true;
}

async function updateCamSwitch() {
  const btn = el("camSwitch");
  if (!handheld) {
    btn.hidden = true;
    return;
  }

  btn.hidden = false;
  btn.textContent = camFacing === "environment" ? "Switch to front" : "Switch to back";

  try {
    const devices = await navigator.mediaDevices.enumerateDevices?.();
    const cams = (devices || []).filter((d) => d.kind === "videoinput");
    if (cams.length === 1) btn.hidden = true; // single-camera phone
  } catch { /* keep the switch visible if enumeration is unavailable */ }
}

async function openCam(target) {
  if (!camSupported()) {
    toast("Camera needs HTTPS — use the photo picker instead.");
    return;
  }
  camTarget = target;
  camFacing = "environment";
  const session = ++camSession;
  el("camModal").hidden = false;

  try {
    const started = await startStream(camFacing, session);
    if (started) updateCamSwitch();
  } catch (err) {
    if (session !== camSession) return;
    closeCam();
    if (err.name === "NotAllowedError") toast("Camera blocked — allow it in your browser settings.");
    else if (err.name === "NotFoundError") toast("No camera found — use the photo picker.");
    else toast(`Camera error: ${err.message}`);
  }
}

async function switchCam() {
  if (!handheld || camSwitching) return;

  const btn = el("camSwitch");
  const session = camSession;
  const previous = camFacing;
  const next = previous === "environment" ? "user" : "environment";

  camSwitching = true;
  btn.disabled = true;
  btn.textContent = "Switching…";

  try {
    await startStream(next, session);
  } catch {
    if (session !== camSession) return;
    try {
      await startStream(previous, session);
      toast("Couldn't switch camera on this device.");
    } catch {
      closeCam();
      toast("Couldn't switch camera on this device.");
    }
  } finally {
    camSwitching = false;
    btn.disabled = false;
    if (session === camSession) updateCamSwitch();
  }
}

function closeCam() {
  camSession++;
  stopStream();
  el("camSwitch").hidden = true;
  el("camModal").hidden = true;
}

async function capturePhoto() {
  const video = el("cam");
  if (!video.videoWidth) return;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.9));
  const target = camTarget;
  closeCam();
  if (!blob) return;
  const file = new File([blob], "camera.jpg", { type: "image/jpeg" });
  if (target === "search") handleSearchFile(file);
  else handleAddFile(file);
}

/* ------------------------------------------------------------------ *
 * add flow
 * ------------------------------------------------------------------ */

let pending = null;

function renderChips(top) {
  const box = el("labelChips");
  box.innerHTML = "";

  top.forEach((item, index) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip" + (index === 0 ? " on" : "");
    chip.textContent = `${item.label} · ${Math.round(item.confidence * 100)}%`;
    chip.addEventListener("click", () => {
      box.querySelectorAll(".chip").forEach((c) => c.classList.remove("on"));
      chip.classList.add("on");
      el("customLabel").hidden = true;
      el("customLabel").value = "";
      if (pending) {
        pending.label = item.label;
        pending.category = item.category;
        pending.confidence = item.confidence;
      }
    });
    box.appendChild(chip);
  });

  const other = document.createElement("button");
  other.type = "button";
  other.className = "chip";
  other.textContent = "Other…";
  other.addEventListener("click", () => {
    box.querySelectorAll(".chip").forEach((c) => c.classList.remove("on"));
    other.classList.add("on");
    const input = el("customLabel");
    input.hidden = false;
    input.focus();
    if (pending) {
      pending.label = null;
      pending.category = "other";
      pending.confidence = null;
    }
  });
  box.appendChild(other);
}

async function handleAddFile(file) {
  if (!file) return;
  if (!sb) return setText("addStatus", "Supabase isn't configured.", true);

  if (pending) {
    URL.revokeObjectURL(pending.url);
    pending = null;
  }

  el("previewWrap").hidden = false;
  el("save").disabled = true;
  el("customLabel").hidden = true;
  el("customLabel").value = "";
  el("labelChips").innerHTML = "";
  const initialUrl = URL.createObjectURL(file);
  el("preview").src = initialUrl;
  setText("addStatus", "Preparing photo…");

  try {
    const prepared = await prepare(file);
    URL.revokeObjectURL(initialUrl);
    el("preview").src = prepared.url;

    setText("addStatus", modelReady ? "Identifying item…" : "Loading AI model (first time only)…");
    const embedding = await embed(prepared.blob);

    setText("addStatus", "Identifying item…");
    const labels = await loadLabels();
    const top = classify(embedding, labels);

    pending = {
      ...prepared,
      embedding,
      label: top[0]?.label || null,
      category: top[0]?.category || null,
      confidence: top[0]?.confidence ?? null,
    };

    renderChips(top);
    setText("addStatus", "Looks right? Tap a label to change it.");
    el("save").disabled = false;
  } catch (err) {
    console.error(err);
    setText("addStatus", `Error: ${err.message}`, true);
    el("save").disabled = true;
  }
}

async function submitItem() {
  if (!pending) return;
  const btn = el("save");
  btn.disabled = true;
  btn.textContent = "Saving…";
  setText("addStatus", "Uploading…");

  const custom = el("customLabel").value.trim();
  const label = custom || pending.label;
  const category = custom ? "other" : pending.category;

  try {
    await saveItem({
      blob: pending.blob,
      embedding: pending.embedding,
      label,
      category,
      confidence: custom ? null : pending.confidence,
      color: pending.color,
      note: el("note").value.trim(),
      location: el("loc").value.trim(),
      dropoff: el("dropoff").value,
    });

    URL.revokeObjectURL(pending.url);
    pending = null;

    el("previewWrap").hidden = true;
    el("preview").removeAttribute("src");
    el("labelChips").innerHTML = "";
    el("note").value = "";
    el("loc").value = "";
    el("dropoff").value = "Admin office";
    el("customLabel").value = "";
    el("customLabel").hidden = true;

    setText("addStatus", "Saved ✓");
    toast("Saved to lost & found");
    galleryDirty = true;
  } catch (err) {
    console.error(err);
    setText("addStatus", `Error: ${err.message}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Save to lost & found";
  }
}

/* ------------------------------------------------------------------ *
 * search flow
 * ------------------------------------------------------------------ */

async function handleSearchFile(file) {
  if (!file) return;
  if (!sb) return setText("searchStatus", "Supabase isn't configured.", true);

  el("results").innerHTML = "";
  setText("searchStatus", "Preparing photo…");

  try {
    const prepared = await prepare(file);
    setText("searchStatus", modelReady ? "Searching…" : "Loading AI model (first time only)…");

    const embedding = await embed(prepared.blob);
    setText("searchStatus", "Searching…");

    const results = await searchItems(embedding);
    URL.revokeObjectURL(prepared.url);

    const box = el("results");
    box.innerHTML = "";

    if (!results.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "Nothing handed in yet. Check back soon.";
      box.appendChild(empty);
      setText("searchStatus", "No items in lost & found yet");
      return;
    }

    const best = results[0]?.similarity ?? 0;
    for (const item of results) {
      box.appendChild(makeCard(item, { score: item.similarity, onClaim: openClaim }));
    }

    setText(
      "searchStatus",
      best < 0.5
        ? "Closest items — none look like an exact match"
        : `${results.length} possible match${results.length === 1 ? "" : "es"}`
    );

    // bring the ranked results into view (they sit below the hero)
    el("results").scrollIntoView({ behavior: profile.reducedMotion ? "auto" : "smooth", block: "start" });
  } catch (err) {
    console.error(err);
    setText("searchStatus", `Error: ${err.message}`, true);
  }
}

/* ------------------------------------------------------------------ *
 * browse
 * ------------------------------------------------------------------ */

let galleryItems = [];
let galleryDirty = true;
let activeCategory = "all";

function renderFilters() {
  const box = el("filters");
  box.innerHTML = "";

  const cats = ["all", ...new Set(galleryItems.map((i) => i.category).filter(Boolean))];

  for (const cat of cats) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip" + (cat === activeCategory ? " on" : "");
    chip.textContent = cat === "all" ? "Everything" : cat;
    chip.addEventListener("click", () => {
      activeCategory = cat;
      renderFilters();
      renderGallery();
    });
    box.appendChild(chip);
  }
}

function renderGallery() {
  const box = el("gallery");
  box.innerHTML = "";

  const items =
    activeCategory === "all"
      ? galleryItems
      : galleryItems.filter((i) => i.category === activeCategory);

  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "Nothing here yet. Add the first found item.";
    box.appendChild(empty);
    return;
  }

  for (const item of items) {
    box.appendChild(makeCard(item, { onClaim: openClaim }));
  }
}

async function refreshGallery(force = false) {
  if (!galleryDirty && !force) return;
  const box = el("gallery");
  box.innerHTML = '<p class="empty">Loading…</p>';

  try {
    galleryItems = await loadGallery();
    galleryDirty = false;
    renderFilters();
    renderGallery();
  } catch (err) {
    box.innerHTML = "";
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = `Couldn't load items: ${err.message}`;
    box.appendChild(p);
  }
}

/* ------------------------------------------------------------------ *
 * claim sheet + tracker
 * ------------------------------------------------------------------ */

let claimTarget = null;

function openClaim(item) {
  claimTarget = item;
  el("claimFormBody").hidden = false;
  el("claimSuccess").hidden = true;
  el("claimName").value = "";
  el("claimContact").value = "";
  el("claimNote").value = "";
  setText("claimStatus", "");

  const box = el("claimItem");
  box.innerHTML = "";

  const img = document.createElement("img");
  img.src = item.photo_url;
  img.alt = "";

  const info = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = item.label || item.note || "Found item";
  const meta = document.createElement("span");
  meta.className = "meta";
  meta.textContent = [
    item.location ? `Found at ${item.location}` : "",
    item.dropoff ? `At ${item.dropoff}` : "",
  ].filter(Boolean).join(" · ");
  info.append(title, meta);
  box.append(img, info);

  el("claimModal").hidden = false;
  setTimeout(() => el("claimName").focus(), 80);
}

function closeClaim() {
  if (el("claimModal").hidden) return;
  el("claimModal").hidden = true;
  claimTarget = null;
  if (galleryDirty) refreshGallery(true);
}

async function submitClaim() {
  if (!claimTarget) return;

  const item = claimTarget;
  const name = el("claimName").value.trim();
  const contact = el("claimContact").value.trim();
  const note = el("claimNote").value.trim();

  if (name.length < 2) return setText("claimStatus", "Add your name.", true);
  if (contact.length < 5) return setText("claimStatus", "Add a phone number or email.", true);
  if (note.length < 10) return setText("claimStatus", "Describe a detail staff can check (at least 10 characters).", true);

  const btn = el("claimSubmit");
  btn.disabled = true;
  btn.textContent = "Sending…";
  setText("claimStatus", "Sending to the office…");

  try {
    const row = await createClaim(item, { name, contact, note });
    el("claimCode").textContent = row.claim_code || "------";
    el("claimDropoff").textContent = row.dropoff || item.dropoff || "Admin office";
    el("claimFormBody").hidden = true;
    el("claimSuccess").hidden = false;
    galleryDirty = true;
  } catch (err) {
    console.error(err);
    setText("claimStatus", err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Send claim to the office";
  }
}

const CLAIM_STATES = {
  pending: "Waiting for staff to check it.",
  verified: "Verified — bring your ID to the office to collect it.",
  collected: "Collected. All done!",
  rejected: "Not approved. Ask at the office if you think that's wrong.",
};

async function trackClaim() {
  const code = el("trackCode").value.trim();
  if (!code) return setText("trackStatus", "Enter the reference from your claim.", true);

  setText("trackStatus", "Checking…");
  try {
    const row = await lookupClaim(code);
    if (!row) {
      setText("trackStatus", "No claim found with that reference.", true);
      return;
    }
    const state = CLAIM_STATES[row.claim_status] || row.claim_status;
    setText(
      "trackStatus",
      `${row.item_label || "Item"} — ${state} Collect at ${row.dropoff || "the office"}.`
    );
  } catch (err) {
    setText("trackStatus", err.message, true);
  }
}

/* ------------------------------------------------------------------ *
 * staff desk
 * ------------------------------------------------------------------ */

let staffPin = "";
let staffClaimsData = [];
let staffItemsData = [];
let staffFilter = "pending";

const STAFF_FILTERS = [
  ["pending", "Pending"],
  ["verified", "Verified"],
  ["collected", "Collected"],
  ["all", "All"],
];

function handleStaffError(err) {
  const message = err?.message || "Something went wrong.";
  if (/pin/i.test(message)) {
    staffPin = "";
    el("staffDesk").hidden = true;
    el("staffLock").hidden = false;
    setText("staffStatus", "That PIN didn't work.", true);
    toast("Staff desk locked");
  } else {
    toast(message);
  }
}

async function unlockStaff() {
  const pin = el("staffPin").value.trim();
  if (!pin) return setText("staffStatus", "Enter the staff PIN.", true);

  const btn = el("staffUnlock");
  btn.disabled = true;
  btn.textContent = "Checking…";
  setText("staffStatus", "");

  try {
    if (!(await staffCheckPin(pin))) {
      setText("staffStatus", "That PIN didn't work.", true);
      return;
    }
    staffPin = pin;
    el("staffPin").value = "";
    el("staffLock").hidden = true;
    el("staffDesk").hidden = false;
    staffFilter = "pending";
    await loadStaff();
  } catch (err) {
    setText("staffStatus", err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Unlock desk";
  }
}

function lockStaff() {
  staffPin = "";
  staffClaimsData = [];
  staffItemsData = [];
  el("staffDesk").hidden = true;
  el("staffLock").hidden = false;
  el("staffClaims").innerHTML = "";
  el("staffItems").innerHTML = "";
  el("staffStats").innerHTML = "";
  el("staffFilters").innerHTML = "";
  setText("staffStatus", "");
}

async function loadStaff() {
  if (!staffPin) return;

  const box = el("staffClaims");
  box.innerHTML = '<p class="empty">Loading claims…</p>';

  try {
    const [claims, items] = await Promise.all([
      staffListClaims(staffPin),
      staffListItems(staffPin),
    ]);
    staffClaimsData = claims;
    staffItemsData = items;
    renderStaffStats();
    renderStaffFilters();
    renderStaffClaims();
    renderStaffItems();
  } catch (err) {
    box.innerHTML = "";
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = `Couldn't load the desk: ${err.message}`;
    box.appendChild(p);
    handleStaffError(err);
  }
}

function renderStaffStats() {
  const box = el("staffStats");
  box.innerHTML = "";

  for (const [status, label] of [
    ["pending", "Pending"],
    ["verified", "Verified"],
    ["collected", "Collected"],
  ]) {
    const count = staffClaimsData.filter((c) => c.claim_status === status).length;
    const stat = document.createElement("div");
    stat.className = "stat";
    const b = document.createElement("b");
    b.textContent = String(count);
    const small = document.createElement("small");
    small.textContent = label;
    stat.append(b, small);
    box.appendChild(stat);
  }
}

function renderStaffFilters() {
  const box = el("staffFilters");
  box.innerHTML = "";

  for (const [value, label] of STAFF_FILTERS) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip" + (value === staffFilter ? " on" : "");
    chip.textContent = label;
    chip.addEventListener("click", () => {
      staffFilter = value;
      renderStaffFilters();
      renderStaffClaims();
    });
    box.appendChild(chip);
  }
}

function staffClaimCard(claim) {
  const card = document.createElement("article");
  card.className = "staff-claim";
  card.dataset.status = claim.claim_status;

  const img = document.createElement("img");
  img.src = claim.item_photo;
  img.alt = claim.item_label || "Found item";
  img.loading = "lazy";

  const info = document.createElement("div");
  info.className = "info";

  const headline = document.createElement("div");
  headline.className = "staff-headline";
  const title = document.createElement("strong");
  title.textContent = claim.item_label || "Found item";
  const tag = document.createElement("span");
  tag.className = `tag ${claim.claim_status}`;
  tag.textContent = claim.claim_status;
  headline.append(title, tag);

  const itemMeta = document.createElement("div");
  itemMeta.className = "staff-meta";
  itemMeta.textContent = [
    claim.item_location ? `Found: ${claim.item_location}` : "",
    `Drop-off: ${claim.item_dropoff}`,
    `Item code ${claim.item_code || "—"}`,
  ].filter(Boolean).join(" · ");

  const person = document.createElement("div");
  person.className = "staff-meta";
  person.textContent = `${claim.claimant_name} · ${claim.claimant_contact}`;

  const ref = document.createElement("div");
  ref.className = "staff-meta";
  ref.innerHTML = `Claim ref <span class="code"></span> · ${timeAgo(claim.created_at)}`;
  ref.querySelector(".code").textContent = claim.claim_code;

  const proof = document.createElement("div");
  proof.className = "proof";
  proof.textContent = claim.claimant_note;

  info.append(headline, itemMeta, person, ref, proof);

  const actions = document.createElement("div");
  actions.className = "actions";

  const addAction = (label, action, { solid = false, confirmText = null } = {}) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "claim" + (solid ? " solid" : "");
    btn.textContent = label;
    btn.addEventListener("click", async () => {
      if (confirmText && !window.confirm(confirmText)) return;
      const original = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Working…";
      try {
        await staffClaimAction(staffPin, claim.claim_id, action);
        toast(
          action === "collect"
            ? "Item marked collected"
            : action === "verify"
              ? "Claim verified"
              : "Claim rejected"
        );
        await loadStaff();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = original;
        handleStaffError(err);
      }
    });
    actions.appendChild(btn);
  };

  if (claim.claim_status === "pending") {
    addAction("Verify", "verify", { solid: true });
    addAction("Hand over", "collect", {
      confirmText: `Hand this item over now? This closes every other open claim on it.`,
    });
    addAction("Not theirs", "reject", { confirmText: "Reject this claim?" });
  } else if (claim.claim_status === "verified") {
    addAction("Mark collected", "collect", {
      solid: true,
      confirmText: "Mark this item as collected and close the other claims?",
    });
    addAction("Not theirs", "reject", { confirmText: "Reject this verified claim?" });
  }

  card.append(img, info, actions);
  return card;
}

function renderStaffClaims() {
  const box = el("staffClaims");
  box.innerHTML = "";

  const rows = staffClaimsData.filter((claim) =>
    staffFilter === "all" ? true : claim.claim_status === staffFilter
  );

  if (!rows.length) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent =
      staffFilter === "all"
        ? "No claims yet."
        : `No ${staffFilter} claims right now.`;
    box.appendChild(p);
    return;
  }

  for (const claim of rows) box.appendChild(staffClaimCard(claim));
}

function renderStaffItems() {
  const box = el("staffItems");
  box.innerHTML = "";

  if (!staffItemsData.length) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = "No items yet.";
    box.appendChild(p);
    return;
  }

  for (const item of staffItemsData) {
    const row = document.createElement("article");
    row.className = "item-row";

    const img = document.createElement("img");
    img.src = item.photo_url;
    img.alt = item.label || "Found item";
    img.loading = "lazy";

    const info = document.createElement("div");
    info.className = "info";

    const headline = document.createElement("div");
    headline.className = "staff-headline";
    const title = document.createElement("strong");
    title.textContent = item.label || "Found item";
    const tag = document.createElement("span");
    tag.className = `tag ${item.status}`;
    tag.textContent = item.status;
    headline.append(title, tag);

    const meta = document.createElement("div");
    meta.className = "staff-meta";
    meta.textContent = [
      item.location ? `Found: ${item.location}` : "",
      `Drop-off: ${item.dropoff}`,
      `Item code ${item.claim_code || "—"}`,
    ].filter(Boolean).join(" · ");

    const claimMeta = document.createElement("div");
    claimMeta.className = "staff-meta";
    claimMeta.textContent = `${item.active_claims} open claim${Number(item.active_claims) === 1 ? "" : "s"} · ${item.total_claims} total`;

    info.append(headline, meta, claimMeta);

    const actions = document.createElement("div");
    actions.className = "actions";

    const addAction = (label, action, confirmText) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "claim";
      btn.textContent = label;
      btn.addEventListener("click", async () => {
        if (confirmText && !window.confirm(confirmText)) return;
        btn.disabled = true;
        btn.textContent = "Working…";
        try {
          await staffItemAction(staffPin, item.id, action);
          toast(action === "collect" ? "Item marked collected" : "Item returned to the shelf");
          await loadStaff();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = label;
          handleStaffError(err);
        }
      });
      actions.appendChild(btn);
    };

    if (item.status !== "collected") {
      addAction("Mark collected", "collect", "Mark this item collected and close open claims?");
    }
    if (item.status !== "unclaimed") {
      addAction("Return to shelf", "return", "Put this item back in the lost & found and reject open claims?");
    }

    row.append(img, info, actions);
    box.appendChild(row);
  }
}

/* ------------------------------------------------------------------ *
 * wiring
 * ------------------------------------------------------------------ */

function showView(name) {
  document.querySelectorAll("#seg button").forEach((b) => {
    b.classList.toggle("on", b.dataset.view === name);
  });
  document.querySelectorAll(".view").forEach((v) => {
    v.classList.toggle("on", v.id === `view-${name}`);
  });
  if (name === "browse") refreshGallery();
  if (name === "staff") {
    const unlocked = !!staffPin;
    el("staffLock").hidden = unlocked;
    el("staffDesk").hidden = !unlocked;
    if (unlocked) loadStaff();
  }
  if (name === "search" && !modelReady && profile.preload) loadModel().catch(() => {});
}

document.querySelectorAll("#seg button").forEach((btn) => {
  btn.addEventListener("click", () => showView(btn.dataset.view));
});

/* file pickers */
el("searchFile").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  handleSearchFile(file);
});

el("addFile").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  handleAddFile(file);
});

/* drag & drop */
for (const [dropId, handler] of [
  ["searchDrop", handleSearchFile],
  ["addDrop", handleAddFile],
]) {
  const drop = el(dropId);
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    const file = e.dataTransfer?.files?.[0];
    if (file) handler(file);
  });
}

/* camera */
el("searchCam").addEventListener("click", () => openCam("search"));
el("addCam").addEventListener("click", () => openCam("add"));
el("camCancel").addEventListener("click", closeCam);
el("camSwitch").addEventListener("click", switchCam);
el("camShot").addEventListener("click", capturePhoto);
el("camModal").addEventListener("click", (e) => {
  if (e.target === el("camModal")) closeCam();
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!el("camModal").hidden) closeCam();
  if (!el("claimModal").hidden) closeClaim();
});

/* claim sheet + tracker */
el("claimSubmit").addEventListener("click", submitClaim);
el("claimClose").addEventListener("click", closeClaim);
el("claimDone").addEventListener("click", closeClaim);
el("claimModal").addEventListener("click", (e) => {
  if (e.target === el("claimModal")) closeClaim();
});
el("trackBtn").addEventListener("click", trackClaim);
el("trackCode").addEventListener("keydown", (e) => {
  if (e.key === "Enter") trackClaim();
});

/* staff desk */
el("staffUnlock").addEventListener("click", unlockStaff);
el("staffPin").addEventListener("keydown", (e) => {
  if (e.key === "Enter") unlockStaff();
});
el("staffLockBtn").addEventListener("click", lockStaff);

/* save */
el("save").addEventListener("click", submitItem);
el("customLabel").addEventListener("input", (e) => {
  if (pending) pending.label = e.target.value.trim() || null;
});

/* header tier badge */
el("tier").textContent = `auto · ${profile.tier}`;

/* service worker */
const swReady = (async () => {
  const secure = location.protocol === "https:" || location.hostname === "localhost";
  if (!("serviceWorker" in navigator) || !secure) return;
  try {
    await navigator.serviceWorker.register("./sw.js");
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((r) => setTimeout(r, 2500)),
    ]);
  } catch { /* offline support is optional */ }
})();

/* preload the model immediately on capable devices so the first photo is fast */
if (profile.preload) {
  const start = () => swReady.then(() => loadModel()).catch(() => {});
  if ("requestIdleCallback" in window) requestIdleCallback(start, { timeout: 700 });
  else setTimeout(start, 250);
}

if (sb) refreshGallery(true);
else setText("searchStatus", "Add your Supabase URL + key in config.js", true);
