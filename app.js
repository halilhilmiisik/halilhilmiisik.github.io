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
  if (
