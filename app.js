/* FocusTrace orchestration: session lifecycle, scoring, demo mode, UI wiring. */

import { TIPS } from "./tips.js";
import {
  $, $$, clamp, fmtClock, fmtDur, whenLabel, scoreColor,
  loadSettings, saveSettings, loadSessions, saveSessions, K, WEIGHTS, STATE_META
} from "./js/state.js";
import { createDetector } from "./js/detector.js";
import { buildIssues, recommend, generalTips } from "./js/coach.js";
import {
  renderForYou, renderFilterChips, renderTipLibrary, renderInsights,
  renderHistory, renderSummary
} from "./js/render.js";

/* ── globals ─────────────────────────────────────────── */
let settings = loadSettings();
let sessions = loadSessions();
if (!Array.isArray(sessions)) sessions = [];

let session = null;
let running = false;
let paused = false;
let demoMode = false;
let rafId = 0;
let lastTickAt = 0;
let interval = 130;
let tickCount = 0;
let rolling = [];
let startToken = 0;
let hiddenAt = 0;
let pendingStart = null;
let tipCat = "all";
let tipQuery = "";
let toastTimer = 0;
let lastCoach = "";
let lastCoachAt = 0;
let lastCoachState = "";
let lastFrame = 0;
let lastSessionMode = "camera";

const cam = $("#cam");
const overlay = $("#overlay");
const detector = createDetector({
  video: cam,
  canvas: overlay,
  getSettings: () => settings,
  onStatus: (text) => {
    if (!demoMode) setModel(text);
  }
});

/* ── session model ───────────────────────────────────── */
function newSession(mode) {
  const goal = mode === "demo" ? 0 : Number($("#goalSel").value) || 0;
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    startedAt: new Date().toISOString(),
    endedAt: "",
    mode,
    goalMin: goal,
    durationMs: 0,
    scoreNum: 0,
    scoreDen: 0,
    score: 0,
    liveScore: 0,
    states: { focused: 0, distracted: 0, drowsy: 0, away: 0, tabaway: 0 },
    streakMs: 0,
    longestStreak: 0,
    timeline: [],
    bucket: {},
    bucketTotal: 0,
    metrics: {
      gazeAway: 0, handFace: 0, blinkCount: 0, yawnCount: 0,
      slouchMs: 0, fidgetMs: 0, multiFaceMs: 0, lowLightMs: 0, closedMs: 0,
      tabAwayMs: 0, tabSwitches: 0, awayCount: 0, pauses: 0, breaks: 0
    },
    prevState: null,
    currentState: "focused",
    lastBreakAt: 0,
    lastMilestone: 0,
    pausedAt: 0,
    goalHit: false
  };
}

/* ── scoring / accounting ────────────────────────────── */
function syncMetrics() {
  if (!session || demoMode) return;
  const m = detector.metrics;
  for (const key of Object.keys(m)) session.metrics[key] = m[key];
}

function flushBucket() {
  if (!session || session.bucketTotal <= 0) return;
  let best = "focused";
  let max = 0;
  for (const [key, value] of Object.entries(session.bucket)) {
    if (value > max) {
      max = value;
      best = key;
    }
  }
  session.timeline.push({ t: Math.round(session.durationMs), state: best });
  session.bucket = {};
  session.bucketTotal = 0;
}

function account(state, dt) {
  if (!session || !state || dt <= 0) return;
  if (session.prevState && session.prevState !== state) flushBucket();
  session.currentState = state;
  session.durationMs += dt;
  session.states[state] = (session.states[state] || 0) + dt;

  if (state === "away" && session.prevState !== "away") session.metrics.awayCount++;
  if (state === "focused") {
    session.streakMs += dt;
    session.longestStreak = Math.max(session.longestStreak, session.streakMs);
  } else {
    session.streakMs = 0;
  }

  let weight = WEIGHTS[state] ?? 0;
  if (detector.flags.slouching && state === "focused") weight = Math.max(10, weight - 10);
  session.scoreNum += weight * dt;
  session.scoreDen += dt;

  const now = performance.now();
  rolling.push({ t: now, w: weight, dt });
  const cutoff = now - 60000;
  while (rolling.length && rolling[0].t < cutoff) rolling.shift();
  let num = 0;
  let den = 0;
  for (const r of rolling) {
    num += r.w * r.dt;
    den += r.dt;
  }
  session.liveScore = den ? num / den : 0;

  session.bucket[state] = (session.bucket[state] || 0) + dt;
  session.bucketTotal += dt;
  if (session.bucketTotal >= 10000) flushBucket();
  session.prevState = state;

  if (session.goalMin && !session.goalHit && session.durationMs >= session.goalMin * 60000) {
    session.goalHit = true;
    toast("Goal reached. Finish the thought, then take a real break.", 6000);
    chime();
  }

  if (settings.breakMin > 0 && session.durationMs - session.lastBreakAt >= settings.breakMin * 60000) {
    session.lastBreakAt = session.durationMs;
    session.metrics.breaks++;
    toast("Break time. Stand up, look far away, and come back in five.", 7000);
    chime();
  }
}

/* ── analysis loop ───────────────────────────────────── */
function baseInterval() {
  return settings.quality === "best" ? 80 : settings.quality === "saver" ? 220 : 130;
}

function adapt(spent) {
  const base = baseInterval();
  if (spent > interval * 0.85) interval = Math.min(340, interval + 20);
  else if (interval > base) interval = Math.max(base, interval - 6);
}

function loop() {
  if (!running || paused) return;
  rafId = requestAnimationFrame(loop);
  const now = performance.now();
  if (demoMode) {
    demoTick(now);
    return;
  }
  if (!cam.videoWidth || cam.readyState < 2) return;
  if (now - lastTickAt < interval) return;
  const dt = Math.min(400, now - lastTickAt);
  lastTickAt = now;
  tickCount++;

  const t0 = performance.now();
  let state = "focused";
  try {
    state = detector.analyse(now, dt);
  } catch (err) {
    console.warn("[FocusTrace] analysis frame skipped", err);
  }
  syncMetrics();
  account(state, dt);
  updateLive(state);
  adapt(performance.now() - t0);
}

function startLoop() {
  cancelAnimationFrame(rafId);
  lastTickAt = performance.now();
  rafId = requestAnimationFrame(loop);
}

/* ── demo mode ───────────────────────────────────────── */
const DEMO_PHASES = [
  ["focused", 7000], ["distracted", 3000], ["focused", 8000],
  ["drowsy", 2500], ["focused", 7000], ["tabaway", 2000],
  ["focused", 6000], ["away", 2000]
];
const DEMO_TOTAL = DEMO_PHASES.reduce((a, p) => a + p[1], 0);

function demoStateAt(t) {
  let pos = t % DEMO_TOTAL;
  for (const [state, ms] of DEMO_PHASES) {
    if (pos < ms) return state;
    pos -= ms;
  }
  return "focused";
}

function demoTick(now) {
  if (!session) return;
  if (now - lastTickAt < 120) return;
  const dt = Math.min(400, now - lastTickAt);
  lastTickAt = now;

  const state = demoStateAt(session.durationMs);
  const f = detector.flags;
  f.faceVisible = state !== "away";
  f.gazeOff = state === "distracted";
  f.headOff = state === "distracted" && session.durationMs % 6000 < 3000;
  f.handNear = state === "distracted" && Math.floor(session.durationMs / 3000) % 2 === 0;
  f.drowsyNow = state === "drowsy";
  f.handsVisible = state === "away" ? 0 : state === "focused" ? 2 : 1;
  f.fidgetNow = state === "focused" && session.durationMs % 9000 < 1800;
  f.slouching = state === "focused" && session.durationMs % 24000 > 15000;
  f.lowLight = false;
  f.lightLevel = 138;
  f.multiFace = false;

  if (state === "distracted" && Math.random() < 0.1) session.metrics.gazeAway++;
  if (state === "distracted" && Math.random() < 0.02) session.metrics.handFace++;
  if (state === "drowsy" && Math.random() < 0.02) session.metrics.yawnCount++;
  if (Math.random() < 0.03) session.metrics.blinkCount++;
  if (f.slouching) session.metrics.slouchMs += dt;
  if (f.fidgetNow) session.metrics.fidgetMs += dt;

  account(state, dt);
  updateLive(state);
  if (session.durationMs >= 60000) finishSession();
}

function addDemoScreen() {
  const stage = $("#stage");
  if (!stage || stage.querySelector(".demo-screen")) return;
  stage.classList.add("demo");
  const el = document.createElement("div");
  el.className = "demo-screen";
  el.innerHTML = `<div class="demo-pulse"><i></i><i></i><i></i><i></i></div>
    <strong>Simulated session</strong>
    <span>No camera. This is a scripted demo — press End session to see the summary.</span>`;
  stage.prepend(el);
}

function removeDemoScreen() {
  const stage = $("#stage");
  stage?.querySelector(".demo-screen")?.remove();
  stage?.classList.remove("demo");
}

/* ── live UI ─────────────────────────────────────────── */
const STATE_CLASS = { focused: "focus", distracted: "dist", drowsy: "drowsy", away: "away", tabaway: "tab" };

function setModel(text) {
  const el = $("#modelState");
  if (el) el.textContent = text;
}

function tile(sel, big, sub, cls = "") {
  const el = $(sel);
  if (!el) return;
  const b = el.querySelector("b");
  const em = el.querySelector("em");
  if (b) b.textContent = big;
  if (em) em.textContent = sub;
  el.className = `metric ${cls}`.trim();
}

function coachFor(state) {
  if (state === "focused") {
    const minutes = Math.floor(session.streakMs / 60000);
    if (minutes > 0 && minutes % 5 === 0 && session.lastMilestone !== minutes) {
      session.lastMilestone = minutes;
      return `${minutes} focused minutes in a row. Keep the next step small.`;
    }
    if (detector.flags.slouching) return "Still focused — sit tall and drop your shoulders.";
    return "Locked in. Let the timer do the remembering.";
  }
  if (state === "distracted") {
    if (detector.flags.handNear) return "Hands away from your face — that is often the phone reflex.";
    if (detector.flags.headOff) return "Head turned. Resettle and find your place on the page.";
    return "Eyes off screen. Bring them back to the next line, not the whole page.";
  }
  if (state === "drowsy") return "Eyes closing. Stand up, roll your shoulders, take five slow breaths.";
  if (state === "away") return "No face in frame. Are you still there, or is this a good moment for a real break?";
  if (state === "tabaway") return "You left the tab. The timer is still counting this as away time.";
  return "Settle in. I’ll stay quiet unless something needs attention.";
}

function updateLive(state) {
  if (!session) return;
  const now = performance.now();

  const timer = $("#timer");
  if (timer) timer.textContent = fmtClock(session.durationMs);

  const score = Math.round(session.liveScore);
  const shown = session.durationMs > 1200 ? score : "--";
  const scoreVal = $("#scoreVal");
  if (scoreVal) {
    scoreVal.textContent = shown;
    scoreVal.style.color = session.durationMs > 1200 ? scoreColor(score) : "";
  }
  const arc = $("#scoreArc");
  if (arc) {
    arc.style.strokeDashoffset = String(326.7 * (1 - clamp(score / 100, 0, 1)));
    if (session.durationMs > 1200) arc.setAttribute("stroke", scoreColor(score));
  }

  const meta = STATE_META[state] || STATE_META.focused;
  const pill = $("#liveState");
  if (pill) {
    pill.textContent = meta.label;
    pill.className = `pill ${meta.cls}`;
  }

  const goal = session.goalMin * 60000;
  const fill = $("#goalFill");
  if (fill) fill.style.width = goal ? `${Math.min(100, (session.durationMs / goal) * 100)}%` : "0%";
  const caption = $("#goalCaption");
  if (caption) {
    caption.textContent = session.goalMin
      ? `${session.goalMin}-minute goal · ${fmtClock(Math.max(0, goal - session.durationMs))} left`
      : "Open-ended session";
  }

  const f = detector.flags;
  const m = session.metrics;
  const mins = Math.max(1 / 60, session.durationMs / 60000);
  const blink = Math.floor(m.blinkCount / mins);

  if (state === "away" || !f.faceVisible) tile("#mGaze", "No face", "check the frame", "warn");
  else if (f.gazeOff || f.headOff) tile("#mGaze", "Off screen", "look back", "warn");
  else tile("#mGaze", "On screen", "steady", "good");

  if (f.drowsyNow) tile("#mEyes", "Closing", "take a reset", "bad");
  else tile("#mEyes", `${blink}/min`, "blink rate", blink < 12 && mins > 1 ? "warn" : "");

  if (!f.handsVisible) tile("#mHands", "None", "in frame");
  else if (f.handNear) tile("#mHands", "At face", "hands down", "warn");
  else if (f.fidgetNow) tile("#mHands", "Moving", "restless");
  else tile("#mHands", "Still", "settled", "good");

  if (!session || !f.faceVisible) tile("#mPosture", "—", "waiting");
  else if (f.slouching) tile("#mPosture", "Slouching", "sit tall", "warn");
  else tile("#mPosture", "Upright", "shoulders", "good");

  tile("#mTab", document.hidden ? "Away" : "Visible", `${m.tabSwitches} switch${m.tabSwitches === 1 ? "" : "es"}`, document.hidden ? "bad" : "");

  if (f.lowLight) tile("#mLight", "Dim", "add a lamp", "warn");
  else if (f.lightLevel > 225) tile("#mLight", "Bright", "glare", "warn");
  else tile("#mLight", "Good", `${Math.round(f.lightLevel || 0)} luma`, "good");

  const breakEl = $("#liveBreak");
  if (breakEl) {
    if (settings.breakMin <= 0) breakEl.textContent = "Break reminders off";
    else {
      const next = Math.max(0, settings.breakMin * 60000 - (session.durationMs - session.lastBreakAt));
      breakEl.textContent = `Break reminder in ${fmtClock(next)}`;
    }
  }

  if (now - lastFrame > 900) {
    lastFrame = now;
    renderLiveTimeline(state);
    const next = coachFor(state);
    if (next !== lastCoach || state !== lastCoachState) {
      lastCoach = next;
      lastCoachState = state;
      const coach = $("#coachLine");
      if (coach) coach.textContent = next;
    }
  }
}

function renderLiveTimeline(state) {
  const el = $("#timeline");
  if (!el || !session) return;
  const nowT = Math.max(1, session.durationMs);
  const segs = [];
  let prev = 0;
  for (const entry of session.timeline) {
    const end = Math.min(nowT, Math.max(prev, entry.t || 0));
    if (end > prev) segs.push({ state: entry.state, ms: end - prev });
    prev = end;
  }
  if (prev < nowT) segs.push({ state, ms: nowT - prev });

  const merged = [];
  for (const seg of segs) {
    const last = merged[merged.length - 1];
    if (last && last.state === seg.state) last.ms += seg.ms;
    else merged.push({ ...seg });
  }

  const windowMs = Math.min(600000, merged.reduce((sum, seg) => sum + seg.ms, 0) || 1);
  const shown = [];
  let shownMs = 0;
  for (let i = merged.length - 1; i >= 0 && shownMs < windowMs; i--) {
    const take = Math.min(merged[i].ms, windowMs - shownMs);
    shown.unshift({ state: merged[i].state, ms: take });
    shownMs += take;
  }

  el.innerHTML = shown
    .map((seg) => `<i class="s-${STATE_CLASS[seg.state] || "focus"}" style="width:${((seg.ms / (shownMs || 1)) * 100).toFixed(2)}%"></i>`)
    .join("");
}

/* ── lifecycle ───────────────────────────────────────── */
function beginSession(mode) {
  session = newSession(mode);
  demoMode = mode === "demo";
  rolling = [];
  tickCount = 0;
  lastCoach = "";
  lastCoachAt = 0;
  lastCoachState = "";
  lastFrame = 0;
  interval = baseInterval();
}

function showLive() {
  $("#idlePanel").hidden = true;
  $("#livePanel").hidden = false;
  $("#pausedBanner").hidden = true;
  $("#pauseBtn").textContent = "Pause";
  $("#liveState").textContent = "Starting";
  $("#liveState").className = "pill state-paused";
  $("#timer").textContent = "00:00";
  $("#scoreVal").textContent = "--";
  $("#scoreArc").style.strokeDashoffset = "326.7";
  $("#timeline").innerHTML = "";
  $$(".metric").forEach((el) => {
    el.querySelector("b").textContent = "—";
    el.querySelector("em").textContent = "waiting";
    el.className = "metric";
  });
}

function showIdle() {
  $("#idlePanel").hidden = false;
  $("#livePanel").hidden = true;
  $("#pausedBanner").hidden = true;
}

async function startCamera() {
  if (running) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    toast("Camera needs localhost or HTTPS. Use the demo to try the app without it.", 8000);
    return;
  }
  const token = ++startToken;
  beginSession("camera");
  showLive();
  setModel("Opening camera…");
  try {
    await detector.openCamera(settings.cameraId);
    if (token !== startToken || !session) return;
    setModel("Loading vision engine…");
    await detector.loadFace();
    if (token !== startToken || !session) return;
    detector.reset();
    running = true;
    paused = false;
    startLoop();
    setModel(detector.statusText);
    detector.loadAux();
    refreshCameras();
    toast("Camera on. Frames are analysed here and never uploaded.", 4500);
  } catch (err) {
    console.error(err);
    if (token !== startToken) return;
    handleCamError(err);
    running = false;
    detector.closeCamera();
    session = null;
    showIdle();
  }
}

function startDemo() {
  if (running) return;
  startToken++;
  beginSession("demo");
  showLive();
  addDemoScreen();
  setModel("Demo mode — no camera");
  running = true;
  paused = false;
  startLoop();
  toast("Demo running. It finishes in one minute, or press End session.", 6000);
}

function pauseSession() {
  if (!running || paused || !session) return;
  paused = true;
  session.metrics.pauses++;
  session.pausedAt = Date.now();
  cancelAnimationFrame(rafId);
  if (!demoMode) detector.closeCamera();
  $("#pauseBtn").textContent = "Resume";
  $("#pausedBanner").hidden = false;
  $("#liveState").textContent = "Paused";
  $("#liveState").className = "pill state-paused";
  setModel(demoMode ? "Paused — demo" : "Paused — camera off");
}

async function resumeSession() {
  if (!running || !paused || !session) return;
  if (!demoMode) {
    setModel("Reopening camera…");
    try {
      await detector.openCamera(settings.cameraId);
    } catch (err) {
      handleCamError(err);
      return;
    }
  }
  paused = false;
  lastTickAt = performance.now();
  startLoop();
  $("#pauseBtn").textContent = "Pause";
  $("#pausedBanner").hidden = true;
  setModel(demoMode ? "Demo mode — no camera" : detector.statusText);
}

function finishSession() {
  if (!session) return;
  startToken++;
  running = false;
  paused = false;
  cancelAnimationFrame(rafId);
  detector.closeCamera();
  removeDemoScreen();
  flushBucket();

  const duration = Math.round(session.durationMs);
  if (duration < 2000) {
    session = null;
    demoMode = false;
    showIdle();
    toast("That was too short to save — try at least a few seconds.", 5000);
    return;
  }

  const s = finalizeSession();
  lastSessionMode = s.mode;
  sessions.unshift(s);
  if (sessions.length > 100) sessions.length = 100;
  if (!saveSessions(sessions)) toast("Could not save — browser storage may be full.", 7000);

  session = null;
  demoMode = false;
  showIdle();
  renderSummary(s);
  openSheet($("#summary"));
  renderForYou(sessions);
  renderInsights(sessions);
  renderHistory(sessions);
  renderSettingsStats();
}

function finalizeSession() {
  const s = session;
  if (s.mode === "demo") demoAugment(s);
  syncMetrics();

  const duration = Math.max(1, Math.round(s.durationMs));
  s.durationMs = duration;
  s.endedAt = new Date().toISOString();

  const accounted = Object.values(s.states).reduce((a, b) => a + b, 0);
  if (accounted < duration) s.states.focused += duration - accounted;

  s.score = s.scoreDen ? Math.round(s.scoreNum / s.scoreDen) : 0;
  s.blinkRate = s.metrics.blinkCount / (duration / 60000);
  s.gazeAwayPerHour = s.metrics.gazeAway / (duration / 3600000);
  s.metrics.slouchPct = (s.metrics.slouchMs / duration) * 100;
  s.metrics.fidgetPct = (s.metrics.fidgetMs / duration) * 100;
  s.metrics.multiFacePct = (s.metrics.multiFaceMs / duration) * 100;
  s.metrics.lowLightPct = (s.metrics.lowLightMs / duration) * 100;
  s.metrics.tabAwayPct = (s.metrics.tabAwayMs / duration) * 100;
  s.issues = buildIssues(s);
  s.tips = recommend(s, 6).map((t) => ({ id: t.id, why: t.why }));
  return s;
}

function demoAugment(s) {
  const duration = Math.max(1, s.durationMs);
  const mins = Math.max(1, duration / 60000);
  const m = s.metrics;
  m.gazeAway = Math.max(m.gazeAway, Math.round(7 * mins));
  m.blinkCount = Math.max(m.blinkCount, Math.round(11 * mins));
  if (s.states.drowsy > 0) m.yawnCount = Math.max(m.yawnCount, 1 + Math.round(mins));
  m.handFace = Math.max(m.handFace, Math.round(4 * mins));
  m.slouchMs = Math.max(m.slouchMs, duration * 0.27);
  m.fidgetMs = Math.max(m.fidgetMs, duration * 0.16);
  m.multiFaceMs = Math.max(m.multiFaceMs, duration * 0.04);
  if (s.states.tabaway > 0) {
    m.tabAwayMs = Math.max(m.tabAwayMs, s.states.tabaway);
    m.tabSwitches = Math.max(m.tabSwitches, 1);
  }
  m.breaks = Math.max(m.breaks, Math.floor(duration / 900000));
}

/* ── camera devices / errors ─────────────────────────── */
async function refreshCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === "videoinput");
    const sel = $("#camSel");
    if (!sel) return;
    const current = settings.cameraId || sel.value;
    sel.innerHTML = `<option value="">Default camera</option>` + cams
      .map((c, i) => `<option value="${c.deviceId}">${c.label || `Camera ${i + 1}`}</option>`)
      .join("");
    if (current && cams.some((c) => c.deviceId === current)) sel.value = current;
  } catch {}
}

function handleCamError(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    toast("Camera blocked. Allow camera access in the address bar, then try again.", 9000);
  } else if (name === "NotFoundError" || name === "OverconstrainedError") {
    toast("No usable camera found. Try the demo instead.", 7000);
  } else if (name === "NotReadableError") {
    toast("The camera is busy in another app. Close it and try again.", 7000);
  } else {
    toast(`Camera error: ${err?.message || name || "unknown"}`, 8000);
  }
}

/* ── toast / chime ───────────────────────────────────── */
function toast(message, ms = 4500) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, ms);
}

function chime() {
  if (!settings.sound) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "sine";
    osc.frequency.value = 660;
    gain.gain.setValueAtTime(0.0001, ac.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, ac.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.5);
    osc.connect(gain).connect(ac.destination);
    osc.start();
    osc.stop(ac.currentTime + 0.55);
    setTimeout(() => ac.close(), 800);
  } catch {}
}

/* ── sheets / views ──────────────────────────────────── */
function openSheet(el) {
  if (!el) return;
  el.hidden = false;
  document.body.style.overflow = "hidden";
  const focusable = el.querySelector("button, input, select");
  if (focusable) setTimeout(() => { try { focusable.focus({ preventScroll: true }); } catch {} }, 40);
}

function closeSheet(el) {
  if (!el) return;
  el.hidden = true;
  if (!$$(".sheet:not([hidden])").length) document.body.style.overflow = "";
}

function showView(name) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  $$("#nav button").forEach((b) => {
    const on = b.dataset.view === name;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  if (name === "insights") renderInsights(sessions);
  if (name === "history") renderHistory(sessions);
  if (name === "tips") {
    renderForYou(sessions);
    renderFilterChips(tipCat);
    renderTipLibrary(tipQuery, tipCat);
  }
  if (name === "settings") renderSettingsStats();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/* ── settings ────────────────────────────────────────── */
function applySettingsToUI() {
  $("#sensSel").value = settings.sensitivity;
  $("#qualSel").value = settings.quality;
  $("#breakSel").value = String(settings.breakMin);
  $("#soundChk").checked = !!settings.sound;
  $("#mirrorChk").checked = !!settings.mirror;
  $("#overlayChk").checked = !!settings.overlay;
  $("#goalSel").value = String(settings.goal ?? 25);
}

function applyMirror() {
  cam.classList.toggle("no-mirror", !settings.mirror);
  overlay.classList.toggle("no-mirror", !settings.mirror);
}

function renderSettingsStats() {
  const count = $("#dataCount");
  const size = $("#dataSize");
  if (count) count.textContent = String(sessions.length);
  if (size) {
    let bytes = 0;
    try {
      bytes = new Blob([JSON.stringify(sessions)]).size;
    } catch {}
    size.textContent = bytes > 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
  }
}

/* ── onboarding ──────────────────────────────────────── */
const isOnboarded = () => {
  try {
    return localStorage.getItem(K.onboarded) === "1";
  } catch {
    return false;
  }
};
const markOnboarded = () => {
  try {
    localStorage.setItem(K.onboarded, "1");
  } catch {}
};

function requestStart(kind) {
  if (!isOnboarded()) {
    pendingStart = kind;
    openSheet($("#onboard"));
    return;
  }
  if (kind === "demo") startDemo();
  else startCamera();
}

/* ── bindings ────────────────────────────────────────── */
function bind() {
  document.addEventListener("click", (event) => {
    const viewBtn = event.target.closest("[data-view]");
    if (viewBtn) {
      showView(viewBtn.dataset.view);
      return;
    }
    const catBtn = event.target.closest("[data-cat]");
    if (catBtn) {
      tipCat = catBtn.dataset.cat;
      renderFilterChips(tipCat);
      renderTipLibrary(tipQuery, tipCat);
      return;
    }
    const delBtn = event.target.closest("[data-del]");
    if (delBtn) {
      const id = delBtn.dataset.del;
      sessions = sessions.filter((s) => s.id !== id);
      saveSessions(sessions);
      renderHistory(sessions);
      renderInsights(sessions);
      renderForYou(sessions);
      renderSettingsStats();
      toast("Session deleted.", 3000);
    }
  });

  $("#startBtn").addEventListener("click", () => requestStart("camera"));
  $("#demoBtn").addEventListener("click", () => requestStart("demo"));
  $("#pauseBtn").addEventListener("click", () => (paused ? resumeSession() : pauseSession()));
  $("#stopBtn").addEventListener("click", finishSession);

  $("#privacyBtn").addEventListener("click", () => openSheet($("#privacy")));
  $("#privacyDone").addEventListener("click", () => closeSheet($("#privacy")));
  $("#privacyClose").addEventListener("click", () => closeSheet($("#privacy")));

  $("#onboardStart").addEventListener("click", () => {
    markOnboarded();
    closeSheet($("#onboard"));
    if (pendingStart === "demo") startDemo();
    else if (pendingStart === "camera") startCamera();
    pendingStart = null;
  });
  $("#onboardDemo").addEventListener("click", () => {
    markOnboarded();
    closeSheet($("#onboard"));
    pendingStart = null;
    startDemo();
  });
  $("#onboardClose").addEventListener("click", () => {
    closeSheet($("#onboard"));
    pendingStart = null;
  });

  $("#sumClose").addEventListener("click", () => closeSheet($("#summary")));
  $("#sumAgain").addEventListener("click", () => {
    closeSheet($("#summary"));
    if (lastSessionMode === "demo") startDemo();
    else startCamera();
  });
  $("#sumInsights").addEventListener("click", () => {
    closeSheet($("#summary"));
    showView("insights");
  });

  $("#quickTipBtn").addEventListener("click", () => {
    const f = detector.flags;
    let tag = "focus";
    if (f.drowsyNow) tag = "drowsy";
    else if (f.slouching) tag = "slouch";
    else if (f.handNear) tag = "handface";
    else if (f.gazeOff || f.headOff) tag = "gaze";
    else if (f.fidgetNow) tag = "fidget";
    const tip = TIPS.find((t) => t.tags.includes(tag)) || generalTips(1)[0];
    toast(`${tip.title} — ${tip.body}`, 9000);
  });

  $("#tipSearch").addEventListener("input", (e) => {
    tipQuery = e.target.value;
    renderTipLibrary(tipQuery, tipCat);
  });

  $("#exportBtn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ app: "FocusTrace", exportedAt: new Date().toISOString(), sessions }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `focustrace-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Sessions exported.", 3000);
  });

  $("#clearHistoryBtn").addEventListener("click", () => {
    if (!sessions.length) return toast("There is nothing to clear.", 3000);
    if (!confirm("Delete all saved FocusTrace sessions on this device?")) return;
    sessions = [];
    saveSessions(sessions);
    renderHistory(sessions);
    renderInsights(sessions);
    renderForYou(sessions);
    renderSettingsStats();
    toast("All session data deleted.", 4000);
  });

  $("#wipeBtn").addEventListener("click", () => {
    if (!confirm("Delete all saved sessions? This cannot be undone.")) return;
    sessions = [];
    saveSessions(sessions);
    renderHistory(sessions);
    renderInsights(sessions);
    renderForYou(sessions);
    renderSettingsStats();
    toast("All session data deleted.", 4000);
  });

  $("#resetSettingsBtn").addEventListener("click", () => {
    settings = { ...settings, cameraId: "", sensitivity: "balanced", quality: "balanced", breakMin: 25, sound: false, mirror: true, overlay: true, goal: 25 };
    saveSettings(settings);
    applySettingsToUI();
    applyMirror();
    toast("Settings reset.", 3000);
  });

  $("#soundChk").addEventListener("change", (e) => { settings.sound = e.target.checked; saveSettings(settings); });
  $("#mirrorChk").addEventListener("change", (e) => { settings.mirror = e.target.checked; saveSettings(settings); applyMirror(); });
  $("#overlayChk").addEventListener("change", (e) => { settings.overlay = e.target.checked; saveSettings(settings); });
  $("#sensSel").addEventListener("change", (e) => { settings.sensitivity = e.target.value; saveSettings(settings); });
  $("#qualSel").addEventListener("change", (e) => { settings.quality = e.target.value; saveSettings(settings); interval = baseInterval(); });
  $("#breakSel").addEventListener("change", (e) => { settings.breakMin = Number(e.target.value) || 0; saveSettings(settings); });
  $("#goalSel").addEventListener("change", (e) => { settings.goal = Number(e.target.value) || 0; saveSettings(settings); });
  $("#camSel").addEventListener("change", (e) => { settings.cameraId = e.target.value; saveSettings(settings); });
  $("#camSel").addEventListener("focus", refreshCameras);

  $$(".sheet").forEach((sheet) => {
    sheet.addEventListener("click", (event) => {
      if (event.target === sheet) closeSheet(sheet);
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const open = $$(".sheet:not([hidden])");
    if (open.length) closeSheet(open[open.length - 1]);
  });

  document.addEventListener("visibilitychange", () => {
    if (!running || paused || demoMode || !session) return;
    if (document.hidden) {
      hiddenAt = Date.now();
      return;
    }
    if (!hiddenAt) return;
    const gap = Date.now() - hiddenAt;
    hiddenAt = 0;
    session.durationMs += gap;
    session.states.tabaway += gap;
    session.metrics.tabAwayMs += gap;
    session.metrics.tabSwitches++;
    session.scoreDen += gap;
    rolling.push({ t: performance.now(), w: 0, dt: gap });
    session.bucket.tabaway = (session.bucket.tabaway || 0) + gap;
    session.bucketTotal += gap;
    if (session.bucketTotal >= 10000) flushBucket();
    lastTickAt = performance.now();
    updateLive("tabaway");
  });

  window.addEventListener("beforeunload", () => detector.closeCamera());
}

/* ── init ────────────────────────────────────────────── */
function init() {
  applySettingsToUI();
  applyMirror();
  bind();
  refreshCameras();
  renderFilterChips("all");
  renderTipLibrary("", "all");
  renderForYou(sessions);
  renderInsights(sessions);
  renderHistory(sessions);
  renderSettingsStats();
  showView("session");

  if (!isOnboarded()) setTimeout(() => openSheet($("#onboard")), 450);

  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  window.__ft = {
    startDemo,
    stop: finishSession,
    sessions: () => sessions,
    showView,
    tipsCount: TIPS.length,
    get state() {
      return { running, paused, demoMode, session };
    }
  };
}

init();
