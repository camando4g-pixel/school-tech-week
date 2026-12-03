/* Recommendation engine: turn session numbers into honest signals, issues and tips. */

import { TIPS } from "../tips.js";
import { fmtDur, hash, pseudo, timeWindow } from "./state.js";

export const TIP_MAP = new Map(TIPS.map((t) => [t.id, t]));

const FACT_PRIORITY = [
  "gaze", "blink", "drowsy", "handface", "slouch", "fidget", "tabaway",
  "multiface", "lowlight", "nobreak", "pauses", "long", "short", "lowscore", "highscore"
];

function pctOf(session, key) {
  const d = session.durationMs || 1;
  return ((session.states?.[key] || 0) / d) * 100;
}

function metricPct(session, key, msKey) {
  const d = session.durationMs || 1;
  if (typeof session.metrics?.[key] === "number") return session.metrics[key];
  return ((session.metrics?.[msKey] || 0) / d) * 100;
}

export function buildSignals(session) {
  const duration = session.durationMs || 1;
  const mins = duration / 60000;
  const m = session.metrics || {};
  const signals = {};
  const facts = {};
  const add = (key, fact) => {
    signals[key] = true;
    facts[key] = fact;
  };

  const gazeAway = m.gazeAway || 0;
  const blinkRate = typeof session.blinkRate === "number" ? session.blinkRate : (m.blinkCount || 0) / Math.max(0.1, mins);
  const drowsyPct = pctOf(session, "drowsy");
  const handFace = m.handFace || 0;
  const fidgetPct = metricPct(session, "fidgetPct", "fidgetMs");
  const slouchPct = metricPct(session, "slouchPct", "slouchMs");
  const tabAwayPct = metricPct(session, "tabAwayPct", "tabAwayMs");
  const multiFacePct = metricPct(session, "multiFacePct", "multiFaceMs");
  const lowLightPct = metricPct(session, "lowLightPct", "lowLightMs");
  const score = session.score || 0;

  if (gazeAway >= Math.max(3, mins * 0.45)) {
    add("gaze", `You looked away ${gazeAway} times — about ${Math.round(gazeAway / Math.max(0.1, mins / 60))} an hour.`);
  }
  if (mins >= 1 && blinkRate > 0 && blinkRate < 12) {
    add("blink", `Your blink rate averaged ${Math.round(blinkRate)} per minute; most people blink 15–20 times.`);
  }
  if (drowsyPct >= 5 || (m.yawnCount || 0) >= 2) {
    add("drowsy", `You showed drowsy signs for ${Math.round(drowsyPct)}% of the session.`);
  }
  if (handFace >= 2) {
    add("handface", `Your hands went to your face ${handFace} times.`);
  }
  if (fidgetPct >= 18) {
    add("fidget", `Your hands were moving for ${Math.round(fidgetPct)}% of the session.`);
  }
  if (slouchPct >= 22) {
    add("slouch", `You slouched for ${Math.round(slouchPct)}% of the session.`);
  }
  if (tabAwayPct >= 4) {
    add("tabaway", `You were away from the tab for ${fmtDur(m.tabAwayMs || 0)}.`);
  }
  if (multiFacePct >= 8) {
    add("multiface", `A second face was in frame for ${fmtDur(m.multiFaceMs || 0)}.`);
  }
  if (lowLightPct >= 15) {
    add("lowlight", `The room was dim for ${Math.round(lowLightPct)}% of the session.`);
  }
  if (mins < 15) {
    add("short", `This session was ${fmtDur(duration)} — short blocks are fine, but the pattern is noisier.`);
  }
  if (mins >= 60) {
    add("long", `This was a ${fmtDur(duration)} session, long enough for fatigue to build.`);
  }
  if (score < 60) {
    add("lowscore", `The session score was ${score}/100.`);
  }
  if (score >= 85) {
    add("highscore", `You scored ${score}/100 — a strong session.`);
  }
  if (mins >= 50 && (m.breaks || 0) === 0) {
    add("nobreak", `You studied for ${fmtDur(duration)} without a recorded break.`);
  }
  if ((m.pauses || 0) >= 4) {
    add("pauses", `You paused ${m.pauses} times.`);
  }

  const when = timeWindow(new Date(session.startedAt).getHours());
  add(when, `This session started in the ${when === "night" ? "late evening" : when}.`);

  return { signals, facts };
}

export function buildIssues(session) {
  const duration = session.durationMs || 1;
  const mins = duration / 60000;
  const m = session.metrics || {};
  const score = session.score || 0;
  const issues = [];

  const add = (key, label, value, severity) => issues.push({ key, label, value, severity });

  if ((m.gazeAway || 0) >= Math.max(4, mins * 0.5)) {
    add("gaze", "Gaze left the screen", `${m.gazeAway} times`, Math.min(10, 5 + (m.gazeAway || 0) / Math.max(1, mins)));
  }
  if (mins >= 1 && (session.blinkRate || 0) > 0 && session.blinkRate < 12) {
    add("blink", "Blink rate below normal", `${Math.round(session.blinkRate)}/min`, 8);
  }
  if (pctOf(session, "drowsy") >= 6 || (m.yawnCount || 0) >= 2) {
    add("drowsy", "Drowsy signs", `${Math.round(pctOf(session, "drowsy"))}% of time`, 9);
  }
  if ((m.handFace || 0) >= 2) {
    add("handface", "Hands to face", `${m.handFace} times`, 6);
  }
  if (metricPct(session, "fidgetPct", "fidgetMs") >= 18) {
    add("fidget", "Restless hands", `${Math.round(metricPct(session, "fidgetPct", "fidgetMs"))}% of time`, 5);
  }
  if (metricPct(session, "slouchPct", "slouchMs") >= 22) {
    add("slouch", "Slouching", `${Math.round(metricPct(session, "slouchPct", "slouchMs"))}% of time`, 5);
  }
  if (metricPct(session, "tabAwayPct", "tabAwayMs") >= 4) {
    add("tabaway", "Time away from the tab", fmtDur(m.tabAwayMs || 0), 8);
  }
  if (metricPct(session, "multiFacePct", "multiFaceMs") >= 8) {
    add("multiface", "Another person in frame", fmtDur(m.multiFaceMs || 0), 4);
  }
  if (metricPct(session, "lowLightPct", "lowLightMs") >= 15) {
    add("lowlight", "Room was dim", `${Math.round(metricPct(session, "lowLightPct", "lowLightMs"))}% of time`, 4);
  }
  if (mins >= 50 && (m.breaks || 0) === 0) {
    add("nobreak", "No break in a long session", fmtDur(duration), 6);
  }
  if ((m.pauses || 0) >= 4) {
    add("pauses", "Frequent pauses", `${m.pauses} times`, 3);
  }

  issues.sort((a, b) => b.severity - a.severity);
  const negatives = issues.slice(0, 4);

  if (score >= 85) {
    negatives.push({ key: "steady", label: "Steady attention", value: `${score}/100`, severity: 0, tone: "good" });
  } else if (!negatives.length) {
    negatives.push({ key: "none", label: "No strong pattern", value: "balanced", severity: 0, tone: "good" });
  }
  return negatives;
}

export function recommend(session, count = 6) {
  const { signals, facts } = buildSignals(session);
  const seed = hash(session.id || "focus");

  const scored = TIPS.map((tip, index) => {
    let score = 0;
    const matched = [];
    for (const tag of tip.tags) {
      if (signals[tag]) {
        score += 2;
        matched.push(tag);
      }
    }
    if (signals.lowscore && ["focus", "study", "planning", "breaks"].includes(tip.cat)) score += 1.2;
    if (signals.highscore && ["study", "breaks", "energy", "planning"].includes(tip.cat)) score += 0.6;
    if (signals.tabaway && ["focus", "environment", "hands"].includes(tip.cat)) score += 0.8;
    if (signals.short && ["focus", "planning", "study"].includes(tip.cat)) score += 0.6;
    if (signals.long && ["breaks", "posture", "energy"].includes(tip.cat)) score += 0.6;
    if (signals.drowsy && ["energy", "breaks", "eyes"].includes(tip.cat)) score += 0.5;
    return { tip, score, matched, tie: pseudo(seed + index) };
  });

  scored.sort((a, b) => b.score - a.score || a.tie - b.tie);

  const picked = [];
  const catCount = {};
  const chosen = new Set();

  for (const cand of scored) {
    if (picked.length >= count) break;
    const cat = cand.tip.cat;
    if ((catCount[cat] || 0) >= 2) continue;
    if (chosen.has(cand.tip.id)) continue;
    catCount[cat] = (catCount[cat] || 0) + 1;
    chosen.add(cand.tip.id);

    let why = "";
    for (const key of FACT_PRIORITY) {
      if (cand.matched.includes(key) && facts[key]) {
        why = facts[key];
        break;
      }
    }
    if (!why) {
      const matchedFact = cand.matched.find((key) => facts[key] && !["morning", "afternoon", "evening", "night", "lowscore", "highscore"].includes(key));
      why = matchedFact ? facts[matchedFact] : "A good general habit for the next session.";
    }
    picked.push({ ...cand.tip, why });
  }

  if (picked.length < count) {
    for (const tip of TIPS) {
      if (picked.length >= count) break;
      if (chosen.has(tip.id)) continue;
      if ((catCount[tip.cat] || 0) >= 2) continue;
      catCount[tip.cat] = (catCount[tip.cat] || 0) + 1;
      chosen.add(tip.id);
      picked.push({ ...tip, why: "A good general habit for the next session." });
    }
  }
  return picked;
}

export function generalTips(count = 6) {
  const order = ["gaze", "posture", "breaks", "focus", "study", "energy", "environment", "planning"];
  const out = [];
  for (const cat of order) {
    if (out.length >= count) break;
    const tip = TIPS.find((t) => t.cat === cat);
    if (tip) out.push({ ...tip, why: "A good default for any study session." });
  }
  return out;
}

export function tipsFromSession(session) {
  if (!session) return [];
  if (Array.isArray(session.tips) && session.tips.length) {
    return session.tips
      .map((entry) => {
        const tip = TIP_MAP.get(entry.id);
        return tip ? { ...tip, why: entry.why || "" } : null;
      })
      .filter(Boolean);
  }
  return recommend(session, 6);
}

export function aggregateIssues(sessions) {
  const counts = new Map();
  for (const s of sessions) {
    const seen = new Set();
    for (const issue of s.issues || []) {
      if (issue.tone === "good" || seen.has(issue.key)) continue;
      seen.add(issue.key);
      const current = counts.get(issue.key) || { key: issue.key, label: issue.label, count: 0 };
      current.count++;
      counts.set(issue.key, current);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 5);
}

export function bestWindow(sessions) {
  const buckets = {};
  for (const s of sessions) {
    const when = timeWindow(new Date(s.startedAt).getHours());
    if (!buckets[when]) buckets[when] = [];
    buckets[when].push(s.score || 0);
  }
  const rows = Object.entries(buckets).map(([when, scores]) => ({
    when,
    count: scores.length,
    avg: scores.reduce((a, b) => a + b, 0) / scores.length
  }));
  rows.sort((a, b) => b.avg - a.avg || b.count - a.count);
  return rows[0] || null;
}
