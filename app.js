"use strict";

const STORE = { progress: "dk_progress_v1", settings: "dk_settings_v1", daily: "dk_daily_v1" };
const DAY = 24 * 60 * 60 * 1000;
// Days until the next review per box (Leitner system). Box 0 = still learning.
const INTERVALS = [0, 1, 3, 7, 14, 30, 60, 120, 240];
const RELEARN_MS = 60 * 1000; // a left-swiped card comes back after ~1 minute

const AUDIO_VOICE = "__audio__"; // pre-generated natural audio files in audio/
const SETTINGS_VERSION = 2;
const DEFAULT_SETTINGS = { v: SETTINGS_VERSION, newPerDay: 20, order: "newest", lang: "tr", voiceURI: AUDIO_VOICE, rate: 0.9, autoSpeak: false };

const CHATGPT_PROMPT = `Sen benim Almanca öğretmenimsin. Gönderdiğim Almanca kelime veya cümleyi Türkçe olarak kısa, net ve örneklerle açıkla.
Şu formatı kullan:
1. Anlam: Türkçe karşılığı ve en yaygın kullanım alanı.
2. Gramer: Kelime türüne göre önemli bilgiler:
  - Fiil: Präsens çekimi, Perfekt, Präteritum, Partizip II, ayrılabilirlik ve varsa Passiv.
  - İsim: Artikel ve Plural.
  - Sıfat: Komparativ ve Superlativ.
  - Varsa kullanılan Präposition ve aldığı hâl (Akkusativ/Dativ).
3. Örnekler: Farklı kullanımları göstermek için 3-5 kısa Almanca cümle ve Türkçe çevirileri. Uygunsa farklı şahıslar, zamanlar, Passiv, soru ve olumsuz cümleler kullan.
4. Karıştırılan kelimeler: Varsa benzer kelimeler arasındaki farkı bir cümleyle açıkla.
Kurallar:
- Her zaman kısa ve öz ol. Gereksiz açıklama yapma.
- Basit, günlük ve doğal Almanca örnekler kullan (A2-B2).
- Sadece ilgili gramer bilgilerini ver.
- Yapay veya günlük hayatta kullanılmayan örnekler oluşturma.
- Türkçe açıkla, Almanca örneklerin hemen altına çevirilerini yaz.
- En önemli kullanım farklılıklarına öncelik ver.`;

const $ = (sel) => document.querySelector(sel);
const load = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const today = () => new Date().toLocaleDateString("sv"); // YYYY-MM-DD in local time

let cards = [];
let byId = new Map();
let progress = load(STORE.progress, {});           // id -> {b: box, d: due ms, r: rights, l: lefts}
let settings = { ...DEFAULT_SETTINGS, ...load(STORE.settings, {}) };
if ((settings.v || 1) < SETTINGS_VERSION) settings = { ...settings, v: SETTINGS_VERSION, voiceURI: AUDIO_VOICE };
let daily = load(STORE.daily, { date: today(), newSeen: 0, extra: 0 });
let reviewAhead = false;
let current = null;
let undoStack = [];
let newOrder = [];

function resetDailyIfNeeded() {
  if (daily.date !== today()) daily = { date: today(), newSeen: 0, extra: 0 };
}

function newLeftToday() {
  resetDailyIfNeeded();
  return Math.max(0, settings.newPerDay + daily.extra - daily.newSeen);
}

function buildNewOrder() {
  const fresh = cards.filter((c) => !progress[c.id]).map((c) => c.id);
  if (settings.order === "oldest") fresh.reverse();
  if (settings.order === "random") {
    for (let i = fresh.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [fresh[i], fresh[j]] = [fresh[j], fresh[i]];
    }
  }
  newOrder = fresh;
}

function dueCards(now = Date.now()) {
  return Object.entries(progress)
    .filter(([id, p]) => byId.has(id) && p.d <= now)
    .sort((a, b) => a[1].d - b[1].d)
    .map(([id]) => id);
}

function pickNext() {
  const now = Date.now();
  const due = dueCards(now);
  // Mix: show a new card every 4th card while reviews are due, so reviews come first but new words keep flowing.
  const reviewedSinceNew = undoStack.length % 4;
  const nextNew = newLeftToday() > 0 ? newOrder.find((id) => !progress[id]) : undefined;
  if (due.length && (!nextNew || reviewedSinceNew !== 3)) return due[0];
  if (nextNew) return nextNew;
  if (reviewAhead) {
    const upcoming = Object.entries(progress)
      .filter(([id]) => byId.has(id))
      .sort((a, b) => a[1].d - b[1].d)[0];
    if (upcoming) return upcoming[0];
  }
  // Left-swiped cards waiting for their 1-minute delay: show them rather than ending the session.
  const learning = Object.entries(progress)
    .filter(([id, p]) => byId.has(id) && p.b === 0)
    .sort((a, b) => a[1].d - b[1].d)[0];
  return learning ? learning[0] : null;
}

function answer(known) {
  if (!current) return;
  const id = current.id;
  const before = progress[id] ? { ...progress[id] } : null;
  const isNew = !before;
  undoStack.push({ id, before, isNew });
  if (undoStack.length > 50) undoStack.shift();

  const p = progress[id] || { b: 0, d: 0, r: 0, l: 0 };
  const now = Date.now();
  if (known) {
    p.b = Math.min(p.b + 1, INTERVALS.length - 1);
    p.d = now + INTERVALS[p.b] * DAY;
    p.r++;
  } else {
    p.b = 0;
    p.d = now + RELEARN_MS;
    p.l++;
  }
  progress[id] = p;
  if (isNew) daily.newSeen++;
  persist();
}

function undo() {
  if (listening) return;
  const last = undoStack.pop();
  if (!last) return;
  if (last.before) progress[last.id] = last.before;
  else delete progress[last.id];
  if (last.isNew) daily.newSeen = Math.max(0, daily.newSeen - 1);
  persist();
  showCard(last.id);
}

function persist() {
  save(STORE.progress, progress);
  save(STORE.daily, daily);
  updateStats();
}

function updateStats() {
  const due = dueCards().length;
  const learned = Object.values(progress).filter((p) => p.b > 0).length;
  $("#stat-due").textContent = due;
  $("#stat-new").textContent = Math.min(newLeftToday(), newOrder.filter((id) => !progress[id]).length);
  $("#stat-learned").textContent = learned;
  $("#stat-total").textContent = cards.length;
  $("#btn-undo").disabled = undoStack.length === 0;
}

/* ---------- ChatGPT export / deep-link ---------- */

function fallbackCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    document.execCommand("copy");
    toast("Prompt kopyalandı! ChatGPT açılıyor...");
  } catch {
    toast("Kopyalanamadı, manuel açılıyor...");
  }
  document.body.removeChild(ta);
}

function askChatGPT() {
  if (!current) return toast("No card selected");

  const textToCopy = `${current.w}\n\n${CHATGPT_PROMPT}`;

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(textToCopy).then(() => {
      toast("Prompt kopyalandı! ChatGPT açılıyor...");
    }).catch(() => {
      fallbackCopy(textToCopy);
    });
  } else {
    fallbackCopy(textToCopy);
  }

  const url = `https://chatgpt.com/?q=${encodeURIComponent(textToCopy)}`;
  window.open(url, "_blank", "noopener,noreferrer");
}

/* ---------- Text to speech (Web Speech API: free, built into the browser) ---------- */

let voices = [];
function loadVoices() {
  voices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("de"));
  // Prefer high quality voices; iOS marks them in the voiceURI (e.g. "...premium.de-DE.Anna").
  // Apple's novelty voices (Grandma, Rocko, ...) go last.
  const rank = (v) => {
    const id = `${v.name} ${v.voiceURI}`;
    if (/premium/i.test(id)) return 0;
    if (/enhanced|neural|natural|google/i.test(id)) return 1;
    if (/anna|helena|petra|katja|martin|markus|yannick/i.test(id)) return 2;
    if (/eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|bells|bubbles|jester|organ|whisper|zarvox|trinoids|cellos|bahh|boing|albert|bad news|good news|superstar|wobble/i.test(id)) return 4;
    return 3;
  };
  voices.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const sel = $("#set-voice");
  sel.innerHTML = `<option value="${AUDIO_VOICE}">Natural voice (recorded audio)</option>` +
    voices.map((v) => {
      const q = /premium/i.test(v.voiceURI) ? " ★★" : /enhanced/i.test(v.voiceURI) ? " ★" : "";
      return `<option value="${v.voiceURI}">Browser: ${v.name}${q} (${v.lang})</option>`;
    }).join("");
  if ([...sel.options].some((o) => o.value === settings.voiceURI)) sel.value = settings.voiceURI;
}

// One reusable element: iOS only allows playback on an element that was first started by a tap.
const player = new Audio();
player.preload = "auto";

function speak(text, el, audioFile) {
  if (!text) return;
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  player.pause();
  if (settings.voiceURI === AUDIO_VOICE && audioFile) {
    player.src = `audio/${audioFile}.mp3`;
    player.playbackRate = Number(settings.rate);
    if (el) {
      el.classList.add("speaking");
      player.onended = player.onerror = player.onpause = () => el.classList.remove("speaking");
    }
    player.play().catch(() => {
      el?.classList.remove("speaking");
      speakTTS(text, el); // e.g. file missing: fall back to the browser voice
    });
    return;
  }
  speakTTS(text, el);
}

function speakTTS(text, el) {
  if (!("speechSynthesis" in window)) return toast("Speech is not supported in this browser");
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "de-DE";
  u.rate = Number(settings.rate);
  const voice = voices.find((v) => v.voiceURI === settings.voiceURI) || voices[0];  // Kerstin selected -> best browser voice
  if (voice) u.voice = voice;
  if (el) {
    el.classList.add("speaking");
    u.onend = u.onerror = () => el.classList.remove("speaking");
  }
  speechSynthesis.speak(u);
}

/* ---------- Listening mode: plays word + sentence, then the next card. Never touches progress/stats. ---------- */

let listening = false;
let listenToken = 0;
let stopClip = null;   // resolves the clip that is currently playing (used to stop quickly)
let wakeLock = null;

async function acquireWakeLock() {
  try {
    if (!("wakeLock" in navigator)) return;
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => { wakeLock = null; });
  } catch { /* not supported or denied: screen may turn off */ }
}

function releaseWakeLock() {
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
}

// The browser drops the wake lock when the tab is hidden; take it again when we are back.
document.addEventListener("visibilitychange", () => {
  if (listening && document.visibilityState === "visible" && !wakeLock) acquireWakeLock();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Plays one clip and resolves when it has finished (or was stopped).
function playClip(text, el, audioFile) {
  return new Promise((resolve) => {
    if (!text) return resolve();
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    player.pause();
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      stopClip = null;
      el?.classList.remove("speaking");
      player.onended = player.onerror = null;
      resolve();
    };
    stopClip = done;
    el?.classList.add("speaking");
    const viaTTS = () => {
      if (!("speechSynthesis" in window)) return done();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "de-DE";
      u.rate = Number(settings.rate);
      const voice = voices.find((v) => v.voiceURI === settings.voiceURI) || voices[0];
      if (voice) u.voice = voice;
      u.onend = u.onerror = done;
      speechSynthesis.speak(u);
    };
    if (settings.voiceURI === AUDIO_VOICE && audioFile) {
      player.src = `audio/${audioFile}.mp3`;
      player.playbackRate = Number(settings.rate);
      player.onended = player.onerror = done;
      player.play().catch(viaTTS);
    } else {
      viaTTS();
    }
  });
}

function startListening() {
  if (listening || !cards.length) return;
  listening = true;
  const token = ++listenToken;
  document.body.classList.add("listening");
  acquireWakeLock();
  listenLoop(token);
}

function stopListening() {
  if (!listening) return;
  listening = false;
  listenToken++;
  stopClip?.();
  player.pause();
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  releaseWakeLock();
  document.body.classList.remove("listening");
  showCard(pickNext());
}

async function listenLoop(token) {
  const stale = () => token !== listenToken;
  // Due cards first, then new ones, then everything else. Nothing here changes progress.
  const queue = [...new Set([...dueCards(), ...newOrder.filter((id) => !progress[id]), ...cards.map((c) => c.id)])];
  for (const id of queue) {
    if (stale()) return;
    const c = byId.get(id);
    showCard(id, true);
    const el = $("#deck .card");
    await playClip(spokenWord(c.w), el.querySelector(".front .word"), c.aw);
    if (stale()) return;
    await sleep(500);
    if (stale()) return;
    await playClip(c.s, el.querySelector(".front .sentence"), c.as);
    if (stale()) return;
    el.classList.add("flipped"); // show the translation for a moment
    await sleep(1800);
  }
  if (!stale()) stopListening();
}

/* ---------- Rendering & swipe ---------- */

function showCard(id, silent = false) {
  const deck = $("#deck");
  deck.innerHTML = "";
  current = id ? byId.get(id) : null;
  $("#done").hidden = !!current;
  document.querySelectorAll(".swipe-btn").forEach((b) => (b.disabled = !current));
  const gptBtn = $("#btn-chatgpt");
  if (gptBtn) gptBtn.disabled = !current;
  updateStats();
  if (!current) return;

  const c = current;
  const el = $("#card-tpl").content.firstElementChild.cloneNode(true);
  const front = el.querySelector(".front");
  const back = el.querySelector(".back");
  front.querySelector(".type").textContent = c.t || "";
  front.querySelector(".level").textContent = progress[c.id] ? `box ${progress[c.id].b}` : (c.lv ? `${c.lv} · new` : "new");
  front.querySelector(".word").textContent = c.w;
  front.querySelector(".plural").textContent = c.pl ? `Pl. ${c.pl}` : "";
  front.querySelector(".sentence").textContent = c.s || "";
  back.querySelector(".word").textContent = c.w;
  back.querySelector(".sentence").textContent = c.s || "";

  const meaning = back.querySelector(".meaning");
  const translation = back.querySelector(".translation");
  const main = settings.lang === "en" ? c.en : c.tr || c.en;
  meaning.textContent = main || "";
  translation.textContent = settings.lang === "en" ? c.se || "" : c.st || c.se || "";
  if (settings.lang === "both") {
    meaning.insertAdjacentHTML("beforeend", `<span class="en"></span>`);
    meaning.querySelector(".en").textContent = c.en || "";
    translation.insertAdjacentHTML("beforeend", `<span class="en"></span>`);
    translation.querySelector(".en").textContent = c.se || "";
  }

  el.querySelectorAll(".speak").forEach((s) => {
    s.addEventListener("click", (e) => {
      e.stopPropagation();
      if (listening) return;
      const isWord = s.classList.contains("word");
      speak(isWord ? spokenWord(c.w) : c.s, s, isWord ? c.aw : c.as);
    });
  });
  attachSwipe(el);
  deck.appendChild(el);
  if (settings.autoSpeak && !silent) speak(spokenWord(c.w), null, c.aw);
}

// Drop grammar hints like "(+A)" or "(mit +D)" so the voice reads only the German words.
const spokenWord = (w) => w.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();

function flip() {
  const el = $("#deck .card");
  if (el) el.classList.toggle("flipped");
}

function attachSwipe(el) {
  let startX = 0, startY = 0, dx = 0, dragging = false, moved = false;
  const know = el.querySelector(".badge.know");
  const learn = el.querySelector(".badge.learn");

  el.addEventListener("pointerdown", (e) => {
    if (listening) return; // cards just play in listening mode
    if (e.target.closest(".speak")) return;
    dragging = true; moved = false; dx = 0;
    startX = e.clientX; startY = e.clientY;
    el.setPointerCapture(e.pointerId);
    el.classList.add("dragging");
  });
  el.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
    el.style.transform = `translate(${dx}px, ${dy * 0.3}px) rotate(${dx / 18}deg)`;
    know.style.opacity = Math.max(0, Math.min(1, dx / 100));
    learn.style.opacity = Math.max(0, Math.min(1, -dx / 100));
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove("dragging");
    if (Math.abs(dx) > 100) return swipe(dx > 0);
    el.style.transform = "";
    know.style.opacity = learn.style.opacity = 0;
    if (!moved) flip();
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

function swipe(known) {
  if (listening) return;
  const el = $("#deck .card");
  if (!el || !current) return;
  el.querySelector(known ? ".badge.know" : ".badge.learn").style.opacity = 1;
  el.style.transform = `translate(${known ? 150 : -150}vw, 0) rotate(${known ? 30 : -30}deg)`;
  answer(known);
  setTimeout(() => showCard(pickNext()), 220);
}

function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2200);
}

/* ---------- Settings, export/import ---------- */

function openSettings() {
  stopListening();
  $("#set-new").value = settings.newPerDay;
  $("#set-order").value = settings.order;
  $("#set-lang").value = settings.lang;
  $("#set-rate").value = settings.rate;
  $("#set-autospeak").checked = settings.autoSpeak;
  loadVoices();
  $("#settings").showModal();
}

function saveSettings() {
  const orderChanged = settings.order !== $("#set-order").value;
  settings = {
    v: SETTINGS_VERSION,
    newPerDay: Math.max(0, parseInt($("#set-new").value, 10) || 0),
    order: $("#set-order").value,
    lang: $("#set-lang").value,
    voiceURI: $("#set-voice").value,
    rate: Number($("#set-rate").value),
    autoSpeak: $("#set-autospeak").checked,
  };
  save(STORE.settings, settings);
  if (orderChanged) buildNewOrder();
  showCard(current?.id || pickNext());
}

function exportProgress() {
  const data = { app: "deutsch-karten", exported: new Date().toISOString(), progress, settings, daily };
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `karten-progress-${today()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function importProgress(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data.progress || typeof data.progress !== "object") throw new Error("invalid file");
    progress = data.progress;
    if (data.settings) settings = { ...DEFAULT_SETTINGS, ...data.settings, v: SETTINGS_VERSION };
    save(STORE.settings, settings);
    persist();
    buildNewOrder();
    showCard(pickNext());
    toast(`Imported progress for ${Object.keys(progress).length} cards`);
  } catch (e) {
    toast("Could not import: " + e.message);
  }
}

/* ---------- Init ---------- */

async function init() {
  const res = await fetch("cards.json?v=a1834b05b3", { cache: "no-cache" });
  cards = await res.json();
  byId = new Map(cards.map((c) => [c.id, c]));
  buildNewOrder();

  if ("speechSynthesis" in window) {
    loadVoices();
    speechSynthesis.onvoiceschanged = loadVoices;
  }

  $("#btn-chatgpt").onclick = askChatGPT;
  $("#btn-left").onclick = () => swipe(false);
  $("#btn-right").onclick = () => swipe(true);
  $("#btn-flip").onclick = flip;
  $("#btn-undo").onclick = undo;
  $("#btn-listen").onclick = startListening;
  $("#btn-stop").onclick = stopListening;
  $("#btn-settings").onclick = openSettings;
  $("#settings").addEventListener("close", saveSettings);
  $("#btn-more-new").onclick = () => { daily.extra += 10; persist(); showCard(pickNext()); };
  $("#btn-review-ahead").onclick = () => { reviewAhead = true; showCard(pickNext()); };
  $("#btn-export").onclick = exportProgress;
  $("#btn-import").onclick = () => $("#import-file").click();
  $("#import-file").onchange = (e) => e.target.files[0] && importProgress(e.target.files[0]);
  $("#btn-reset").onclick = () => {
    if (!confirm("Delete all learning progress on this device?")) return;
    progress = {};
    daily = { date: today(), newSeen: 0, extra: 0 };
    undoStack = [];
    persist();
    buildNewOrder();
    $("#settings").close();
  };

  document.addEventListener("keydown", (e) => {
    if ($("#settings").open) return;
    if (listening) {
      if (e.key === "Escape" || e.key.toLowerCase() === "l" || e.key === " ") { e.preventDefault(); stopListening(); }
      return;
    }
    if (e.key === "ArrowRight") swipe(true);
    else if (e.key === "ArrowLeft") swipe(false);
    else if (e.key === " " || e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); flip(); }
    else if (e.key.toLowerCase() === "u") undo();
    else if (e.key.toLowerCase() === "l") startListening();
    else if (e.key.toLowerCase() === "g" && current) askChatGPT();
    else if (e.key.toLowerCase() === "s" && current) speak(current.s, null, current.as);
  });

  showCard(pickNext());
}

init().catch((e) => {
  $("#done").hidden = false;
  $("#done").innerHTML = `<h2>Could not load cards.json</h2><p>${e.message}</p>`;
});[cite: 2]
