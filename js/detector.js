/* MediaPipe detector: camera, face, hands, posture, light, overlay. */

import { clamp, THRESHOLDS } from "./state.js";

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17]
];

const POSE_CONNECTIONS = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [7, 11], [8, 12], [7, 8], [11, 13], [12, 14]
];

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function createDetector({ video, canvas, getSettings, onStatus }) {
  let vision = null;
  let fileset = null;
  let face = null;
  let hand = null;
  let pose = null;
  let handTried = false;
  let poseTried = false;
  let stream = null;
  let tick = 0;
  let lastFaceLm = null;
  let lastHandsLm = [];
  let lastPoseLm = null;
  let prevHandCenters = [];
  let lastGazeEvent = 0;
  let lastHandEvent = 0;
  let lastBrightness = 0;

  const metrics = {
    gazeAway: 0,
    handFace: 0,
    blinkCount: 0,
    yawnCount: 0,
    slouchMs: 0,
    fidgetMs: 0,
    multiFaceMs: 0,
    lowLightMs: 0,
    closedMs: 0
  };

  const flags = {
    faceVisible: false,
    lastFaceSeen: 0,
    gazeOff: false,
    headOff: false,
    drowsyNow: false,
    drowsyUntil: 0,
    handNear: false,
    handsVisible: 0,
    fidgetNow: false,
    slouching: false,
    slouchScore: 0,
    lowLight: false,
    lightLevel: 128,
    multiFace: false,
    closedSince: 0,
    yawnStart: 0,
    lastYawnAt: 0,
    wasDrift: false,
    wasHandNear: false,
    lastState: "focused",
    faceBox: null,
    gazeHS: 0,
    yawS: 0,
    noseS: 0
  };

  const brightCanvas = document.createElement("canvas");
  brightCanvas.width = 64;
  brightCanvas.height = 48;
  const brightCtx = brightCanvas.getContext("2d", { willReadFrequently: true });

  async function make(cls, opts) {
    const { modelPath, ...rest } = opts;
    const base = { ...rest, runningMode: "VIDEO" };
    try {
      return await cls.createFromOptions(fileset, {
        ...base,
        baseOptions: { modelAssetPath: modelPath, delegate: "GPU" }
      });
    } catch (err) {
      console.warn("[FocusTrace] GPU delegate unavailable, falling back to CPU", err);
      return await cls.createFromOptions(fileset, {
        ...base,
        baseOptions: { modelAssetPath: modelPath, delegate: "CPU" }
      });
    }
  }

  async function loadFace() {
    if (face) return;
    onStatus?.("Loading vision engine…");
    if (!vision) {
      vision = await import("../vendor/vision_bundle.mjs");
      const wasm = new URL("../vendor/wasm", import.meta.url).href.replace(/\/$/, "");
      fileset = await vision.FilesetResolver.forVisionTasks(wasm);
    }
    onStatus?.("Loading face model…");
    face = await make(vision.FaceLandmarker, {
      modelPath: new URL("../models/face_landmarker.task", import.meta.url).href,
      numFaces: 2,
      outputFaceBlendshapes: true
    });
    onStatus?.("Face model ready");
  }

  async function loadAux() {
    if (!hand && !handTried) {
      handTried = true;
      try {
        onStatus?.("Loading hand model…");
        hand = await make(vision.HandLandmarker, {
          modelPath: new URL("../models/hand_landmarker.task", import.meta.url).href,
          numHands: 2
        });
      } catch (err) {
        console.warn("[FocusTrace] hand model failed", err);
      }
    }
    if (!pose && !poseTried && !hand) {
      poseTried = true;
      try {
        onStatus?.("Loading posture model…");
        pose = await make(vision.PoseLandmarker, {
          modelPath: new URL("../models/pose_landmarker_lite.task", import.meta.url).href,
          numPoses: 1
        });
      } catch (err) {
        console.warn("[FocusTrace] pose model failed", err);
      }
    }
    onStatus?.(statusText());
  }

  function statusText() {
    const parts = ["face"];
    if (hand) parts.push("hands");
    if (pose) parts.push("posture");
    return `Tracking · ${parts.join(" + ")}`;
  }

  async function openCamera(deviceId) {
    closeCamera();
    const videoConstraints = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      facingMode: "user"
    };
    if (deviceId) videoConstraints.deviceId = { ideal: deviceId };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });
    } catch (err) {
      if (deviceId) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { width: { ideal: 1280 }, height: { ideal: 720 } }
        });
      } else {
        throw err;
      }
    }
    video.srcObject = stream;
    try {
      await video.play();
    } catch {}
    await new Promise((resolve) => {
      if (video.videoWidth) return resolve();
      const done = () => {
        video.removeEventListener("loadedmetadata", done);
        resolve();
      };
      video.addEventListener("loadedmetadata", done);
      setTimeout(resolve, 1500);
    });
    if (canvas && video.videoWidth) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
    return stream;
  }

  function closeCamera() {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    try {
      video.srcObject = null;
    } catch {}
  }

  function reset() {
    for (const key of Object.keys(metrics)) metrics[key] = 0;
    flags.faceVisible = false;
    flags.lastFaceSeen = 0;
    flags.gazeOff = false;
    flags.headOff = false;
    flags.drowsyNow = false;
    flags.drowsyUntil = 0;
    flags.handNear = false;
    flags.handsVisible = 0;
    flags.fidgetNow = false;
    flags.slouching = false;
    flags.slouchScore = 0;
    flags.lowLight = false;
    flags.lightLevel = 128;
    flags.multiFace = false;
    flags.closedSince = 0;
    flags.yawnStart = 0;
    flags.lastYawnAt = 0;
    flags.wasDrift = false;
    flags.wasHandNear = false;
    flags.lastState = "focused";
    flags.faceBox = null;
    flags.gazeHS = 0;
    flags.yawS = 0;
    flags.noseS = 0;
    lastFaceLm = null;
    lastHandsLm = [];
    lastPoseLm = null;
    prevHandCenters = [];
    lastGazeEvent = 0;
    lastHandEvent = 0;
    lastBrightness = 0;
    tick = 0;
  }

  function analyse(now, dt) {
    const settings = getSettings();
    const T = THRESHOLDS[settings.sensitivity] || THRESHOLDS.balanced;
    tick++;

    if (!face) return flags.lastState;

    let faceRes;
    try {
      faceRes = face.detectForVideo(video, now);
    } catch (err) {
      console.warn("[FocusTrace] face frame skipped", err);
      return flags.lastState;
    }

    const faces = faceRes.faceLandmarks || [];
    flags.multiFace = faces.length > 1;
    if (flags.multiFace) metrics.multiFaceMs += dt;

    if (!faces.length) {
      flags.faceVisible = false;
      flags.gazeOff = true;
      lastFaceLm = null;
      drawOverlay();
      return decide(now);
    }

    flags.faceVisible = true;
    flags.lastFaceSeen = now;
    const lm = faces[0];
    lastFaceLm = lm;

    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    for (let i = 0; i < lm.length; i += 3) {
      const p = lm[i];
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    flags.faceBox = { minX, minY, maxX, maxY };

    const categories = faceRes.faceBlendshapes?.[0]?.categories || [];
    const bs = new Map(categories.map((c) => [c.categoryName, c.score || 0]));
    const g = (name) => bs.get(name) || 0;

    /* ── gaze and head ─────────────────────────────── */
    const eyeL = lm[33];
    const eyeR = lm[263];
    const nose = lm[1];
    const chin = lm[152];
    const forehead = lm[10];
    const eyeMidX = (eyeL.x + eyeR.x) / 2;
    const eyeMidY = (eyeL.y + eyeR.y) / 2;
    const faceW = Math.max(1e-4, dist(eyeL, eyeR));
    const faceH = Math.max(1e-4, dist(forehead, chin));
    const yaw = (nose.x - eyeMidX) / faceW;
    const noseDrop = (nose.y - eyeMidY) / faceH;

    flags.yawS = flags.yawS * 0.72 + yaw * 0.28;
    flags.noseS = flags.noseS * 0.78 + noseDrop * 0.22;

    const gazeH = (g("eyeLookOutLeft") + g("eyeLookInRight") - g("eyeLookInLeft") - g("eyeLookOutRight")) / 2;
    const gazeV =
      (g("eyeLookDownLeft") + g("eyeLookDownRight") - g("eyeLookUpLeft") - g("eyeLookUpRight")) / 2;
    flags.gazeHS = flags.gazeHS * 0.62 + gazeH * 0.38;

    flags.gazeOff = Math.abs(flags.gazeHS) > T.gazeH || gazeV > T.gazeV;
    flags.headOff = Math.abs(flags.yawS) > T.yaw || flags.noseS > T.noseDown || flags.noseS < T.noseUp;

    const drift = flags.gazeOff || flags.headOff;
    if (drift) {
      if (!flags.wasDrift && now - lastGazeEvent > 1500) {
        metrics.gazeAway++;
        lastGazeEvent = now;
      }
      flags.wasDrift = true;
    } else {
      flags.wasDrift = false;
    }

    /* ── blink and drowsiness ──────────────────────── */
    let closed;
    if (bs.size) {
      closed = (g("eyeBlinkLeft") + g("eyeBlinkRight")) / 2 > T.blink;
    } else {
      const earL = Math.abs(lm[159].y - lm[145].y) / Math.max(1e-4, Math.abs(lm[33].x - lm[133].x));
      const earR = Math.abs(lm[386].y - lm[374].y) / Math.max(1e-4, Math.abs(lm[362].x - lm[263].x));
      closed = (earL + earR) / 2 < 0.12;
    }

    if (closed) {
      if (!flags.closedSince) flags.closedSince = now;
      metrics.closedMs += dt;
    } else if (flags.closedSince) {
      const held = now - flags.closedSince;
      if (held > 55 && held < 720) metrics.blinkCount++;
      flags.closedSince = 0;
    }
    const closedLong = !!flags.closedSince && now - flags.closedSince > 1100;

    const yawning = g("jawOpen") > 0.42;
    if (yawning) {
      if (!flags.yawnStart) flags.yawnStart = now;
      if (now - flags.yawnStart > 450 && now - flags.lastYawnAt > 5000) {
        metrics.yawnCount++;
        flags.lastYawnAt = now;
        flags.drowsyUntil = now + 4000;
      }
    } else {
      flags.yawnStart = 0;
    }
    flags.drowsyNow = closedLong || now < flags.drowsyUntil;

    /* ── hands ─────────────────────────────────────── */
    if (hand && tick % 2 === 0) {
      let handRes;
      try {
        handRes = hand.detectForVideo(video, now + 0.05);
      } catch (err) {
        handRes = null;
      }
      const hands = handRes?.landmarks || [];
      flags.handsVisible = hands.length;
      lastHandsLm = hands;

      let near = false;
      const bx = flags.faceBox;
      for (const h of hands) {
        for (const idx of [4, 8, 12, 16, 20]) {
          const p = h[idx];
          if (!p) continue;
          if (bx && p.x > bx.minX - 0.05 && p.x < bx.maxX + 0.05 && p.y > bx.minY - 0.05 && p.y < bx.maxY + 0.06) {
            near = true;
          }
          const fd = Math.min(dist(p, lm[1]), dist(p, lm[234]), dist(p, lm[454]));
          if (fd < faceW * 0.9) near = true;
        }
      }
      flags.handNear = near;
      if (near && !flags.wasHandNear && now - lastHandEvent > 5000) {
        metrics.handFace++;
        lastHandEvent = now;
      }
      flags.wasHandNear = near;

      const centers = hands.map((h) => ({ x: (h[0].x + h[9].x) / 2, y: (h[0].y + h[9].y) / 2 }));
      let moved = 0;
      if (centers.length && prevHandCenters.length) {
        const count = Math.min(centers.length, prevHandCenters.length);
        for (let i = 0; i < count; i++) moved += dist(centers[i], prevHandCenters[i]);
      }
      const speed = moved / Math.max(0.05, dt / 1000);
      flags.fidgetNow = speed > 0.55;
      if (flags.fidgetNow) metrics.fidgetMs += dt;
      prevHandCenters = centers;
    } else if (tick % 2 !== 0) {
      flags.fidgetNow = false;
    }

    /* ── posture ───────────────────────────────────── */
    if (pose && tick % 3 === 0) {
      let poseRes;
      try {
        poseRes = pose.detectForVideo(video, now + 0.1);
      } catch {
        poseRes = null;
      }
      const pl = poseRes?.landmarks?.[0];
      lastPoseLm = pl || null;
      if (pl && (pl[11]?.visibility ?? 0) > 0.5 && (pl[12]?.visibility ?? 0) > 0.5) {
        const shW = Math.max(1e-4, dist(pl[11], pl[12]));
        const slope = Math.abs(pl[11].y - pl[12].y) / shW;
        const earMid = { x: (pl[7].x + pl[8].x) / 2, y: (pl[7].y + pl[8].y) / 2 };
        const shMid = { x: (pl[11].x + pl[12].x) / 2, y: (pl[11].y + pl[12].y) / 2 };
        const hipMid = { x: (pl[23].x + pl[24].x) / 2, y: (pl[23].y + pl[24].y) / 2 };
        const neck = dist(earMid, shMid) / shW;
        const torso = Math.max(1e-4, dist(shMid, hipMid));
        const lean = Math.abs(shMid.x - hipMid.x) / torso;
        const headOffset = Math.abs(earMid.x - shMid.x) / shW;

        let raw = 0;
        if (slope > 0.10) raw++;
        if (neck < 0.40) raw++;
        if (lean > 0.14) raw++;
        if (headOffset > 0.22) raw++;
        flags.slouchScore = flags.slouchScore * 0.8 + raw * 0.2;
      } else {
        flags.slouchScore *= 0.9;
      }
      flags.slouching = flags.slouchScore > T.slouch;
    }
    if (flags.slouching) metrics.slouchMs += dt;

    /* ── room light ────────────────────────────────── */
    if (now - lastBrightness > 1000 && video.videoWidth) {
      lastBrightness = now;
      try {
        brightCtx.drawImage(video, 0, 0, 64, 48);
        const data = brightCtx.getImageData(0, 0, 64, 48).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) {
          sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        }
        flags.lightLevel = sum / (64 * 48);
        flags.lowLight = flags.lightLevel < 42;
      } catch {}
      if (flags.lowLight) metrics.lowLightMs += 1000;
    }

    drawOverlay();
    return decide(now);
  }

  function decide(now) {
    let state = "focused";
    if (now - flags.lastFaceSeen > 2500) state = "away";
    else if (flags.drowsyNow) state = "drowsy";
    else if (flags.gazeOff || flags.headOff || flags.handNear || flags.multiFace) state = "distracted";
    flags.lastState = state;
    return state;
  }

  function drawOverlay() {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    if (!w || !h) return;
    ctx.clearRect(0, 0, w, h);
    if (!getSettings().overlay) return;

    const unit = Math.max(1.4, w / 420);

    if (lastFaceLm) {
      const lm = lastFaceLm;
      ctx.strokeStyle = "rgba(212, 255, 63, 0.9)";
      ctx.fillStyle = "rgba(212, 255, 63, 0.95)";
      ctx.lineWidth = unit;
      if (flags.faceBox) {
        const b = flags.faceBox;
        ctx.strokeRect(b.minX * w, b.minY * h, (b.maxX - b.minX) * w, (b.maxY - b.minY) * h);
      }
      for (const idx of [33, 263, 1]) {
        const p = lm[idx];
        if (!p) continue;
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, unit * 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      if (lm[13] && lm[14]) {
        ctx.moveTo(lm[13].x * w, lm[13].y * h);
        ctx.lineTo(lm[14].x * w, lm[14].y * h);
        ctx.stroke();
      }
    }

    if (lastHandsLm && lastHandsLm.length) {
      ctx.strokeStyle = "rgba(95, 168, 255, 0.78)";
      ctx.fillStyle = "rgba(95, 168, 255, 0.9)";
      ctx.lineWidth = unit * 0.9;
      for (const hand of lastHandsLm) {
        for (const [a, b] of HAND_CONNECTIONS) {
          const p = hand[a];
          const q = hand[b];
          if (!p || !q) continue;
          ctx.beginPath();
          ctx.moveTo(p.x * w, p.y * h);
          ctx.lineTo(q.x * w, q.y * h);
          ctx.stroke();
        }
        for (const p of hand) {
          ctx.beginPath();
          ctx.arc(p.x * w, p.y * h, unit * 0.85, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    if (lastPoseLm) {
      ctx.strokeStyle = "rgba(255, 194, 102, 0.75)";
      ctx.lineWidth = unit * 1.2;
      for (const [a, b] of POSE_CONNECTIONS) {
        const p = lastPoseLm[a];
        const q = lastPoseLm[b];
        if (!p || !q) continue;
        ctx.beginPath();
        ctx.moveTo(p.x * w, p.y * h);
        ctx.lineTo(q.x * w, q.y * h);
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(255, 194, 102, 0.9)";
      for (const idx of [7, 8, 11, 12, 23, 24]) {
        const p = lastPoseLm[idx];
        if (!p) continue;
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, unit * 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  return {
    loadFace,
    loadAux,
    openCamera,
    closeCamera,
    analyse,
    reset,
    drawOverlay,
    metrics,
    flags,
    get faceReady() {
      return !!face;
    },
    get cameraActive() {
      return !!stream;
    },
    get statusText() {
      return statusText();
    }
  };
}
