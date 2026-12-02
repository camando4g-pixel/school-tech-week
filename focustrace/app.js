import { FaceLandmarker, FilesetResolver } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.12/vision_bundle.mjs";

const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.12/wasm";
const MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const video = document.querySelector("#cam");
const canvas = document.querySelector("#graph");
const ctx = canvas.getContext("2d");
const scoreEl = document.querySelector("#score");
const timerEl = document.querySelector("#timer");
const startBtn = document.querySelector("#start");
const statusEl = document.querySelector("#status");

let landmarker = null;
let stream = null;
let running = false;
let startedAt = 0;
let samples = [];
let raf = 0;
let timerId = 0;
let lastDetect = 0;

const fmt = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

async function start() {
  startBtn.disabled = true;
  statusEl.textContent = "Loading face model…";
  try {
    if (!landmarker) {
      const fileset = await FilesetResolver.forVisionTasks(WASM);
      landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL },
        runningMode: "VIDEO",
        numFaces: 1
      });
    }

    statusEl.textContent = "Starting camera…";
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480 },
      audio: false
    });
    video.srcObject = stream;
    await video.play();

    samples = [];
    startedAt = performance.now();
    lastDetect = 0;
    running = true;
    startBtn.textContent = "Stop";
    startBtn.disabled = false;
    statusEl.textContent = "Recording";

    raf = requestAnimationFrame(loop);
    timerId = setInterval(() => {
      if (running) timerEl.textContent = fmt(performance.now() - startedAt);
    }, 500);
  } catch (err) {
    console.error(err);
    statusEl.textContent = "Error: " + err.message;
    startBtn.disabled = false;
  }
}

function stop() {
  running = false;
  cancelAnimationFrame(raf);
  clearInterval(timerId);
  if (stream) stream.getTracks().forEach((t) => t.stop());
  statusEl.textContent = "Session ended";
  startBtn.textContent = "Start again";
  startBtn.disabled = false;
  scoreEl.textContent = score() + "%";
  draw();
}

function score() {
  if (!samples.length) return 0;
  const focused = samples.filter((s) => s.focused).length;
  return Math.round((focused / samples.length) * 100);
}

function loop(now) {
  if (!running) return;

  if (now - lastDetect > 350 && video.readyState >= 2) {
    lastDetect = now;
    let focused = false;
    try {
      const res = landmarker.detectForVideo(video, now);
      const visible = document.visibilityState === "visible";
      if (res.faceLandmarks && res.faceLandmarks.length && visible) {
        const lm = res.faceLandmarks[0];
        const nose = lm[1];
        const left = lm[33];
        const right = lm[263];
        const top = lm[10];
        const chin = lm[152];

        const eyeMid = (left.x + right.x) / 2;
        const eyeDist = Math.abs(right.x - left.x) || 1;
        const yaw = (nose.x - eyeMid) / eyeDist;

        const faceH = Math.abs(chin.y - top.y) || 1;
        const pitch = (nose.y - (top.y + chin.y) / 2) / faceH;

        focused = Math.abs(yaw) < 0.35 && Math.abs(pitch) < 0.45;
      }
    } catch {
      focused = false;
    }

    samples.push({ t: now - startedAt, focused });
    scoreEl.textContent = score() + "%";
    draw();
  }

  raf = requestAnimationFrame(loop);
}

function draw() {
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = "#1f2a37";
  ctx.lineWidth = 1;
  for (let y = 0; y <= h; y += h / 4) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  if (!samples.length) return;

  const total = Math.max(1, samples[samples.length - 1].t);
  const barW = Math.max(2, w / samples.length);

  samples.forEach((s, i) => {
    const x = (s.t / total) * (w - barW);
    ctx.fillStyle = s.focused ? "#3fb950" : "#f85149";
    ctx.fillRect(x, 8, barW, h - 16);
  });
}

startBtn.onclick = () => (running ? stop() : start());

window.addEventListener("beforeunload", () => {
  if (stream) stream.getTracks().forEach((t) => t.stop());
});
