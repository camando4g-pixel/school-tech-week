// Detects device class and network, then picks how aggressively to load the model.
// Tiers: low (old/low-end phone, slow network) · mid · high (desktop / flagship)

export function getProfile() {
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4; // GB, Chrome-only
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection || {};
  const effectiveType = conn.effectiveType || "4g";
  const saveData = !!conn.saveData;
  const slowNet = saveData || ["slow-2g", "2g", "3g"].includes(effectiveType);
  const webgpu = !!navigator.gpu;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let tier = "mid";
  if (slowNet || (cores <= 4 && mem <= 4)) tier = "low";
  else if (cores >= 8 && mem >= 8 && webgpu) tier = "high";

  const profile = {
    tier,
    cores,
    mem,
    webgpu,
    saveData,
    effectiveType,
    reducedMotion,
    // only preload when it won't wreck a metered/slow connection
    preload: !slowNet && (tier === "high" || tier === "mid"),
    // webgpu is worth it on mid/high; low-end sticks to wasm
    useWebGPU: webgpu && tier !== "low"
  };

  document.documentElement.dataset.tier = tier;
  document.documentElement.dataset.motion = reducedMotion ? "reduced" : "full";
  return profile;
}
