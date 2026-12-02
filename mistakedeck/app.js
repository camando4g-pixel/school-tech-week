const KEY = "mistakedeck.v1";
const DAY = 86400000;

const $ = (s) => document.querySelector(s);
const setStatus = (t) => { $("#status").textContent = t; };

const load = () => {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
};
const save = (cards) => localStorage.setItem(KEY, JSON.stringify(cards));

function newCard(q, a, subject) {
  return {
    id: crypto.randomUUID(),
    q, a,
    subject: subject || "General",
    ease: 2.5,
    reps: 0,
    interval: 0,
    due: Date.now(),
    lapses: 0,
    created: Date.now()
  };
}

// SM-2. quality: 1 = again, 3 = hard, 4 = good, 5 = easy
function schedule(card, quality) {
  if (quality < 3) {
    card.reps = 0;
    card.interval = 1;
    card.lapses += 1;
  } else {
    if (card.reps === 0) card.interval = 1;
    else if (card.reps === 1) card.interval = 6;
    else card.interval = Math.round(card.interval * card.ease);
    card.reps += 1;
  }
  card.ease = Math.max(1.3, card.ease + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));
  card.due = Date.now() + card.interval * DAY;
  return card;
}

const dueNow = () => load().filter((c) => c.due <= Date.now()).sort((a, b) => a.due - b.due);

let current = null;
let revealed = false;

function renderReview() {
  const box = $("#review");
  const due = dueNow();
  if (!due.length) {
    box.innerHTML = `<p class="empty">Nothing due. ${load().length ? "Come back later." : "Add your first card."}</p>`;
    setStatus("");
    return;
  }
  current = due[0];
  revealed = false;
  box.innerHTML = `
    <p class="muted">${due.length} due · ${current.subject}</p>
    <div class="qa">
      <div class="q">${escapeHtml(current.q)}</div>
      <div class="a" id="answer" hidden>${escapeHtml(current.a)}</div>
      <button class="primary" id="reveal">Show answer</button>
      <div class="ratings" id="ratings" hidden>
        <button data-q="1">Again</button>
        <button data-q="3">Hard</button>
        <button data-q="4">Good</button>
        <button data-q="5">Easy</button>
      </div>
    </div>`;
  $("#reveal").onclick = () => {
    revealed = true;
    $("#answer").hidden = false;
    $("#ratings").hidden = false;
    $("#reveal").hidden = true;
  };
  $("#ratings").querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      const cards = load();
      const idx = cards.findIndex((c) => c.id === current.id);
      if (idx >= 0) cards[idx] = schedule(cards[idx], Number(b.dataset.q));
      save(cards);
      setStatus(`Next review in ${cards[idx]?.interval ?? 1}d`);
      renderReview();
    };
  });
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

function renderStats() {
  const cards = load();
  const due = dueNow().length;
  const lapses = cards.reduce((s, c) => s + (c.lapses || 0), 0);
  const bySubject = {};
  for (const c of cards) bySubject[c.subject] = (bySubject[c.subject] || 0) + 1;
  $("#stats").innerHTML = `
    <div class="stat"><div class="n">${cards.length}</div><span class="muted">cards</span></div>
    <div class="stat"><div class="n">${due}</div><span class="muted">due now</span></div>
    <div class="stat"><div class="n">${lapses}</div><span class="muted">total lapses</span></div>
    <div class="stat"><div class="n">${Object.keys(bySubject).length}</div><span class="muted">subjects</span></div>`;
}

$("#add-form").onsubmit = (e) => {
  e.preventDefault();
  const q = $("#q").value.trim();
  const a = $("#a").value.trim();
  if (!q || !a) return;
  const cards = load();
  cards.push(newCard(q, a, $("#subject").value.trim()));
  save(cards);
  e.target.reset();
  setStatus("Card added ✓");
  renderStats();
};

document.querySelectorAll("[data-tab]").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll("[data-pane]").forEach((p) =>
      p.classList.toggle("active", p.dataset.pane === btn.dataset.tab)
    );
    if (btn.dataset.tab === "review") renderReview();
    if (btn.dataset.tab === "stats") renderStats();
  };
});

renderReview();
renderStats();
