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
  const ua = navigator.userAgent;
  const uaMobile = navigator.userAgentData?.mobile;
  const mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
  const noHover = window.matchMedia("(hover: none)").matches;
  const iPad = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  // Phones/tablets get front/back switching. Touch-screen laptops stay desktop.
  const handheld = uaMobile === true || mobileUA || iPad || (coarsePointer && noHover);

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
    handheld,
    // only preload when it won't wreck a metered/slow connection
    preload: !slowNet && (tier === "high" || tier === "mid"),
    // webgpu is worth it on mid/high; low-end sticks to wasm
    useWebGPU: webgpu && tier !== "low"
  };

  document.documentElement.dataset.tier = tier;
  document.documentElement.dataset.motion = reducedMotion ? "reduced" : "full";
  document.documentElement.dataset.handheld = handheld ? "yes" : "no";
  return profile;
}
