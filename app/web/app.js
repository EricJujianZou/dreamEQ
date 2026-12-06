// Dream: pick a scene, then one near black sleep screen plays one continuous
// audio track, records clips and asks one question that closes the night.
// Everything is stored on the phone.
import { hashString, renderCue, envelope, sleepTrack, rehearsalBed, previewTrack, parseWav, prepareWord } from './sound.js';
import { localScene, localAnalysis, sentences, inline, anchorLine } from './local.js';
import { PRESETS } from './presets.js';
import { putClip, getClip } from './clips.js';
import { startRecorder, canRecord, canDictate } from './recorder.js';
import { KEY, openStore } from './store.js';

const DRAFT = 'dream.draft.v2';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const TITLES = { tonight: 'Tonight', journal: 'Journal' };
const ANSWERS = [['yes', 'Yes'], ['partly', 'Partly'], ['no', 'No']];
const NONE = 'none';
const MAX_CLIP = 120;
const RING = 2 * Math.PI * 80;

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (id, cls = 'ic') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const track = (name, data) => { try { window.umami?.track(name, data); } catch { /* analytics never blocks */ } };
const firstWords = (t, n) => { const w = String(t || '').trim().split(/\s+/).filter(Boolean); return w.slice(0, n).join(' ').replace(/[.,!?;:]+$/, '') + (w.length > n ? '…' : ''); };
const shortDate = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const rowsFor = (text) => Math.min(12, Math.max(2, Math.ceil(String(text).length / 34)));
const autosize = (t) => { t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 2}px`; };

// ---------- storage: everything lives on the phone ----------
// openStore keeps a copy of any saved text this version cannot read in full
// before the first save, and moves the first version's store to this shape.
const opened = openStore(localStorage);
const store = opened.store;
function save() {
  if (!opened.canSave) return false; // the unread data has no copy yet, so it is not overwritten
  try { localStorage.setItem(KEY, JSON.stringify(store)); return true; }
  catch { alert('This phone is out of space, so the last change was not saved.'); return false; }
}
if (opened.from === 'v1') save();
function loadDraft() { try { return JSON.parse(localStorage.getItem(DRAFT)) || {}; } catch { return {}; } }
function saveDraft() {
  try { localStorage.setItem(DRAFT, JSON.stringify({ anchor: ui.draft.anchor, detail: ui.draft.detail })); } catch { /* keep going */ }
}

const sceneById = (id) => PRESETS.find((p) => p.id === id) || store.scenes.find((s) => s.id === id) || null;
const nightById = (id) => store.nights.find((n) => n.id === id) || null;
const selectedScene = () => sceneById(store.selected);
const lastNight = () => store.nights.find((n) => n.sleptAt) || null;
const when = (n) => n.sleptAt || n.createdAt;
const nightText = (n) => [...(n.clips || []).map((c) => c.text), n.typed].map((s) => String(s || '').trim()).filter(Boolean).join('\n');
const hasContent = (n) => Boolean(n.answer || nightText(n) || (n.clips || []).length);

// A night stays open from Start sleep until one answer is tapped, whether that
// is at 3 am or at 8 am. A night nobody answers closes by itself after 20 hours.
function currentNight() { const n = lastNight(); return n && !n.answer && !n.closedAt && Date.now() - n.sleptAt < 20 * HOUR ? n : null; }
function newFreeEntry() {
  const id = uid();
  const n = { id, kind: 'free', createdAt: Date.now(), sleptAt: null, sceneId: null, anchor: '', scene: '', seed: hashString(id), answer: null, clips: [], typed: '', tags: null, evidence: '', title: '', analysis: null };
  store.nights.unshift(n);
  return n;
}

const draft0 = loadDraft();
const ui = {
  tab: 'tonight', building: false, writing: false,
  draft: { anchor: draft0.anchor || '', detail: draft0.detail || '' },
  rehearsing: false, readingIdx: -1, nightView: null, nightState: '', openId: null, dim: false,
  ai: false, aiKey: false, stt: false, sttKey: false, pic: false, picKey: false, rec: null, recNote: '', detailBusy: false,
  analyzing: new Set(), uploading: new Set(), picturing: new Set(), picNote: new Map(), playing: null, deferred: false, saveTried: new Set(),
};

// ---------- server: AI and speech to text, each with a fallback on the phone ----------
async function checkServer() {
  try {
    const r = await fetch('api/health', { headers: passHeader(), cache: 'no-store' });
    const j = await r.json();
    ui.aiKey = Boolean(j.ai);
    ui.sttKey = Boolean(j.stt);
    ui.picKey = Boolean(j.pic);
    ui.ai = Boolean(j.ai && j.pass);
    ui.stt = Boolean(j.stt && j.pass);
    ui.pic = Boolean(j.pic && j.pass);
    ui.capped = Boolean(j.capped);
  } catch { ui.ai = ui.aiKey = ui.stt = ui.sttKey = ui.pic = ui.picKey = ui.capped = false; }
}
// The server asks for a passcode only when DREAM_REQUIRE_PASS is on. A saved
// passcode goes only as a header, and only when it is plain ASCII, so an old or
// odd one cannot make fetch throw.
function passHeader() {
  const p = String(store.settings.pass || '');
  return /^[\x21-\x7e]{1,200}$/.test(p) ? { 'x-dream-pass': p } : {};
}
async function api(route, body) {
  if (!ui.ai) throw new Error('ai off');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const r = await fetch(`api/${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...passHeader() },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!r.ok) throw Object.assign(new Error(`http ${r.status}`), { status: r.status });
    return await r.json();
  } finally { clearTimeout(timer); }
}
async function transcribeBlob(blob, mime) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120000);
  try {
    const r = await fetch('api/transcribe', {
      method: 'POST',
      headers: { 'content-type': String(mime || blob.type || 'audio/mp4').split(';')[0], ...passHeader() },
      body: blob,
      signal: ctrl.signal,
    });
    if (!r.ok) throw Object.assign(new Error(`http ${r.status}`), { status: r.status });
    return await r.json();
  } finally { clearTimeout(timer); }
}

// ---------- the spoken anchor word ----------
const words = new Map(); // scene id -> prepared samples, or the pending load
const toB64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function wordFor(sc) { const w = sc && words.get(sc.id); return w instanceof Float32Array ? w : null; }
function loadWord(sc) {
  if (!sc) return Promise.resolve(null);
  if (words.has(sc.id)) return Promise.resolve(words.get(sc.id));
  const p = (async () => {
    await null; // finish after the pending entry below is set, even when no fetch is needed
    try {
      let bytes;
      if (sc.source === 'preset') {
        const r = await fetch(sc.word);
        if (!r.ok) throw new Error('word');
        bytes = new Uint8Array(await r.arrayBuffer());
      } else if (sc.word) {
        bytes = fromB64(sc.word);
      } else {
        const r = await fetch(`api/word?text=${encodeURIComponent(sc.anchor)}`);
        if (!r.ok) throw new Error('word');
        bytes = new Uint8Array(await r.arrayBuffer());
        const own = store.scenes.find((s) => s.id === sc.id);
        if (own) { own.word = toB64(bytes); save(); } // same word every night, also offline
      }
      const { rate, samples } = parseWav(bytes);
      const w = prepareWord(samples, rate);
      if (!w) throw new Error('silent');
      words.set(sc.id, w);
      if (store.selected === sc.id) schedulePrebuild();
      return w;
    } catch {
      words.delete(sc.id);
      return null;
    }
  })();
  words.set(sc.id, p);
  return p;
}

// ---------- sound ----------
const waves = new Map();
function waveSvg(seed, bins = 40, cls = 'wave') {
  const k = `${seed}:${bins}`;
  if (!waves.has(k)) waves.set(k, envelope(renderCue(seed), bins));
  const env = waves.get(k);
  const h = 44;
  const bars = env.map((e, i) => { const bh = Math.max(3, e * h); return `<rect x="${i * 6}" y="${(h - bh) / 2}" width="3" height="${bh}" rx="1.5"/>`; }).join('');
  return `<svg class="${cls}" viewBox="0 0 ${bins * 6 - 3} ${h}" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>`;
}
const wavUrl = (t) => URL.createObjectURL(new Blob(t.parts, { type: 'audio/wav' }));
function playbackSession() { try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older iOS */ } }
function freeAudio(el) { if (el.src) { const u = el.src; el.pause(); el.removeAttribute('src'); el.load(); if (u.startsWith('blob:')) URL.revokeObjectURL(u); } }
function setThemeColor(c) { document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', c)); }

// One small player for scene previews and recorded clips.
const preview = $('#preview-audio');
const clipUrls = new Map(); // clip id -> object URL, made ahead so a tap can play at once
// Clips the phone storage refused: id -> the row putClip would have kept.
const held = new Map();
const HELD_NOTE = 'This recording is not saved on the phone yet';
const hasAudio = (c) => Boolean(c.audio || held.has(c.id));
// Tries again to keep held clips on the phone. Returns how many are still held.
async function saveHeld(only = null) {
  for (const [id, row] of [...held]) {
    if (only && id !== only) continue;
    try { await putClip(row); } catch { continue; }
    held.delete(id);
    for (const n of store.nights) for (const c of n.clips || []) if (c.id === id) { c.audio = true; c.held = false; }
    save();
  }
  if (!held.size && ui.recNote.startsWith(HELD_NOTE)) ui.recNote = '';
  return held.size;
}
function stopPreview() {
  const keep = preview.dataset.keep === '1';
  const u = preview.getAttribute('src') || '';
  preview.pause();
  if (u) { preview.removeAttribute('src'); preview.load(); }
  if (!keep && u.startsWith('blob:')) URL.revokeObjectURL(u);
  delete preview.dataset.keep;
  ui.playing = null;
}
function previewScene(id) {
  const sc = sceneById(id);
  if (!sc) return;
  stopRehearsal();
  const key = `scene:${id}`;
  const again = ui.playing === key && !preview.paused;
  stopPreview();
  if (!again) {
    playbackSession();
    ui.playing = key;
    preview.src = wavUrl(previewTrack(sc.seed, wordFor(sc)));
    preview.play().catch(() => {});
    track('scene-preview');
  }
  rerender();
}
function warmClips(n) {
  for (const c of n?.clips || []) {
    if (!c.audio || clipUrls.has(c.id)) continue;
    clipUrls.set(c.id, null);
    getClip(c.id).then((row) => { if (row) clipUrls.set(c.id, URL.createObjectURL(row.blob)); else clipUrls.delete(c.id); }).catch(() => clipUrls.delete(c.id));
  }
}
// ---------- dream picture: made only when the user taps, kept on this phone ----------
const picUrls = new Map(); // picture id -> object URL
const spoken = (n) => (n?.clips || []).map((c) => String(c.text || '').trim()).filter(Boolean).join('\n');
function picSrc(n) {
  const id = n.pic?.id;
  if (!id) return '';
  if (!picUrls.has(id)) {
    picUrls.set(id, null);
    getClip(id).then((row) => {
      if (!row) { picUrls.delete(id); return; }
      const url = URL.createObjectURL(row.blob);
      picUrls.set(id, url);
      document.querySelectorAll(`img[data-pic="${CSS.escape(id)}"]`).forEach((img) => { img.src = url; });
    }).catch(() => picUrls.delete(id));
  }
  return picUrls.get(id) || '';
}
function picError(status, code) {
  if (code === 'daily_cap') return 'Limit reached today. Try again tomorrow.';
  if (status === 401) return 'The passcode did not work. Check it in Settings.';
  if (status === 503) return 'Pictures are off right now.';
  if (status === 429) return 'Too many pictures for now. Try again later.';
  if (status === 422) return 'OpenAI would not draw this one. Your words are still here.';
  return 'The picture did not come through. Try again.';
}
async function makePicture(id) {
  const n = nightById(id);
  const text = spoken(n);
  if (!n || !text || !ui.pic || ui.picturing.has(id)) return;
  ui.picturing.add(id);
  ui.picNote.delete(id);
  track('picture-make');
  rerender();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 100000);
  try {
    const r = await fetch('api/picture', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...passHeader() },
      body: JSON.stringify({ text }),
      signal: ctrl.signal,
    });
    if (!r.ok) {
      const code = (await r.json().catch(() => ({}))).error;
      throw Object.assign(new Error(`http ${r.status}`), { status: r.status, code });
    }
    const blob = await r.blob();
    if (blob.size < 500) throw new Error('empty picture');
    const picId = `pic-${n.id}`;
    await putClip({ id: picId, blob, mime: blob.type || 'image/jpeg', sec: 0, at: Date.now() });
    const old = picUrls.get(picId);
    if (old) URL.revokeObjectURL(old);
    picUrls.set(picId, URL.createObjectURL(blob));
    n.pic = { id: picId, at: Date.now() };
    n.card = 'picture';
    save();
    track('picture-made');
  } catch (err) {
    // At the daily cap the button itself says so; the other errors get a note.
    if (err.code === 'daily_cap') { ui.pic = false; ui.capped = true; } else ui.picNote.set(id, picError(err.status, err.code));
    track('picture-failed', { status: err.status || 0 });
    if (err.status === 401 || err.status === 503) checkServer().then(rerender);
  } finally {
    clearTimeout(timer);
    ui.picturing.delete(id);
    rerender();
  }
}
function showCard(id, v) {
  const n = nightById(id);
  if (!n) return;
  n.card = v;
  save();
  if (v === 'words') track('words-card');
  rerender();
}
// The dream as a picture or as a quote of the user's own words, never made on its own.
function cardView(n) {
  const text = spoken(n);
  if (!text) return '';
  const note = ui.picNote.get(n.id);
  const noteLine = note ? `<p class="muted card-note">${esc(note)}</p>` : '';
  if (ui.picturing.has(n.id)) return '<div class="loading dream-card"><div class="track-bar"></div><p>Making the picture</p></div>';
  const limitHit = !ui.pic && ui.capped;
  const makeLink = ui.pic ? `<button class="link" data-act="pic-make" data-id="${n.id}">Make a picture</button>` : limitHit ? '<span class="muted pic-limit">Limit reached today</span>' : '';
  if (n.card === 'picture' && n.pic) {
    const src = picSrc(n);
    return `<div class="dream-card">
      <img class="dream-pic" data-pic="${n.pic.id}"${src ? ` src="${src}"` : ''} alt="A picture made from this dream" width="1024" height="1024">
      <div class="card-links"><button class="link" data-act="card" data-v="words" data-id="${n.id}">Show my words instead</button></div>
    </div>${noteLine}`;
  }
  if (n.card === 'words') {
    return `<div class="dream-card">
      <p class="quote dream-quote">${esc(firstWords(text, 60))}</p>
      ${n.pic || makeLink ? `<div class="card-links">${n.pic ? `<button class="link" data-act="card" data-v="picture" data-id="${n.id}">Show the picture</button>` : makeLink}</div>` : ''}
    </div>${noteLine}`;
  }
  return `<div class="row-actions dream-card">
      ${ui.pic ? `<button class="btn second half" data-act="pic-make" data-id="${n.id}">${icon('image', 'ic sm')} Make a picture</button>` : limitHit ? `<button class="btn second half pic-limit" disabled>${icon('image', 'ic sm')} Limit reached today</button>` : ''}
      <button class="btn second${ui.pic || limitHit ? ' half' : ''}" data-act="card" data-v="words" data-id="${n.id}">${icon('quote', 'ic sm')} Show my words</button>
    </div>${noteLine}`;
}
function playClip(id) {
  stopRehearsal();
  const again = ui.playing === id && !preview.paused;
  stopPreview();
  const url = clipUrls.get(id);
  if (!again && url) {
    playbackSession();
    ui.playing = id;
    preview.dataset.keep = '1';
    preview.src = url;
    preview.play().catch(() => {});
  }
  rerender();
}
preview.addEventListener('ended', () => { stopPreview(); rerender(); });

// Rehearse: the voice reads the scene while the word and sound repeat under it.
const bed = $('#bed-audio');
let rehearsal = 0;
function startRehearsal() {
  const sc = selectedScene();
  if (!sc) return;
  stopPreview();
  const token = ++rehearsal;
  playbackSession();
  bed.src = wavUrl(rehearsalBed(sc.seed, { word: wordFor(sc) }));
  bed.play().catch(() => {});
  ui.rehearsing = true;
  ui.readingIdx = -1;
  const parts = sentences(sc.scene);
  const synth = window.speechSynthesis;
  if (synth && window.SpeechSynthesisUtterance) {
    synth.cancel();
    const voice = pickVoice();
    parts.forEach((s, i) => {
      const u = new SpeechSynthesisUtterance(s);
      u.rate = 0.82;
      u.pitch = 0.95;
      if (voice) { u.voice = voice; u.lang = voice.lang; }
      u.onstart = () => { if (token === rehearsal) highlight(i); };
      if (i === parts.length - 1) u.onend = () => setTimeout(() => { if (token === rehearsal) stopRehearsal(); }, 3500);
      synth.speak(u);
    });
  } else {
    setTimeout(() => { if (token === rehearsal) stopRehearsal(); }, 60000);
  }
  renderTonight();
  track('rehearse');
}
function pickVoice() {
  const voices = window.speechSynthesis?.getVoices() || [];
  const en = voices.filter((v) => /^en/i.test(v.lang));
  return en.find((v) => /samantha|ava|serena|karen|daniel|moira/i.test(v.name)) || en.find((v) => v.localService) || en[0] || null;
}
function highlight(i) {
  ui.readingIdx = i;
  document.querySelectorAll('#scene-text span').forEach((s) => s.classList.toggle('now', Number(s.dataset.i) === i));
}
function stopRehearsal() {
  if (!ui.rehearsing) return;
  rehearsal++;
  try { window.speechSynthesis?.cancel(); } catch { /* none */ }
  freeAudio(bed);
  ui.rehearsing = false;
  ui.readingIdx = -1;
  if (ui.tab === 'tonight') renderTonight();
}

// Start sleep: one WAV in one <audio>. The cue times are inside the file, so
// nothing depends on timers while the phone is locked.
const sleepAudio = $('#sleep-audio');
let sleep = null;
// Pauses the app makes itself when it stops a track. Their pause events come
// later, so the listener skips that many and a new night never shows a false
// "Paused".
let ownPauses = 0;

// The WAV for the picked scene is built after the pick, so the Start tap only
// plays it. A track with other settings is built in the tap as before.
let built = null; // { key, t, url }
const trackKey = (seed, demo, delayMin, word) => `${seed}|${demo ? 1 : 0}|${demo ? 0 : delayMin}|${word ? word.length : 0}`;
function takeTrack(seed, demo, delayMin, word) {
  const key = trackKey(seed, demo, delayMin, word);
  if (built && built.key === key) { const b = built; built = null; return b; }
  const t = sleepTrack(seed, { demo, delayMin, word });
  return { key, t, url: wavUrl(t) };
}
let prebuildTimer = 0;
function schedulePrebuild() {
  clearTimeout(prebuildTimer);
  prebuildTimer = setTimeout(() => {
    const sc = selectedScene();
    if (!sc || sleep || ui.nightView) return;
    const s = store.settings;
    const key = trackKey(sc.seed, s.demo, s.delayMin, wordFor(sc));
    if (built?.key === key) return;
    if (built) URL.revokeObjectURL(built.url);
    built = null;
    built = takeTrack(sc.seed, Boolean(s.demo), s.delayMin, wordFor(sc));
  }, 400);
}

// The track is rebuilt from the night's own seed and settings, so a reload or
// "Play cue now" gets the same file with the same cue times. A night that had
// the spoken word waits for it (loadWord), so the rebuilt cues do not move.
async function trackWord(n) {
  const sc = sceneById(n.sceneId);
  if (!n.word || !sc) return null;
  return wordFor(sc) || (await loadWord(sc)) || null;
}
function loadTrack(n, word = null) {
  stopSleep();
  const b = takeTrack(n.seed, n.demo, n.delayMin, word);
  playbackSession();
  sleepAudio.src = b.url;
  sleep = { nightId: n.id, starts: b.t.starts, duration: b.t.durationSec, demo: n.demo, done: false, paused: false, stopping: false, hold: null, tap: false };
  if ('mediaSession' in navigator && window.MediaMetadata) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: n.anchor, artist: 'Dream', artwork: [{ src: 'icon-512.png', sizes: '512x512', type: 'image/png' }] });
  }
}
// The night clock: t0 is the time at which the track was at 0 s. It is set at
// Start sleep and moved only by "Play cue now". Every resume and every reopen
// puts the track at (now - t0), so cue times still come from the track.
const nightT0 = (n) => n.t0 ?? n.sleptAt;
function setSeek(at) {
  const seek = () => { try { sleepAudio.currentTime = at; } catch { /* it plays on from where it is */ } };
  if (sleepAudio.readyState >= 1) seek();
  else sleepAudio.addEventListener('loadedmetadata', seek, { once: true });
}
// Back in the app during a night with no track (a reload, or iOS closed the
// tab): rebuild it and put it where it would be now. With no tap iOS can
// refuse the play; the screen then says "Tap to resume cues".
let rejoining = null;
async function rejoinNight(n) {
  if (n.kind !== 'night' || (sleep && sleep.nightId === n.id) || rejoining === n.id) return;
  rejoining = n.id;
  try {
    const word = await trackWord(n);
    if (currentNight() !== n || ui.nightView !== n.id || (sleep && sleep.nightId === n.id)) return;
    loadTrack(n, word);
    const pos = Math.max(0, (Date.now() - nightT0(n)) / 1000);
    if (pos >= sleep.duration) { sleep.done = true; renderTrack(); return; }
    sleep.hold = { pos, at: Date.now() };
    resumeSleep();
    renderTrack();
  } finally {
    rejoining = null;
  }
}
function startSleep() {
  const sc = selectedScene();
  if (!sc) return;
  if (ui.rec) stopRec();
  stopRehearsal();
  stopPreview();
  const now = Date.now();
  const word = wordFor(sc);
  const n = {
    id: uid(), kind: 'night', createdAt: now, sleptAt: now, t0: now, demo: Boolean(store.settings.demo), delayMin: store.settings.delayMin,
    sceneId: sc.id, anchor: sc.anchor, scene: sc.scene, seed: sc.seed, word: Boolean(word),
    answer: null, answeredAt: null, closedAt: null, clips: [], typed: '', tags: null, evidence: '', title: '', analysis: null,
  };
  loadTrack(n, word);
  const playing = sleepAudio.play();
  store.nights.unshift(n);
  const own = store.scenes.find((s) => s.id === sc.id);
  if (own) own.usedAt = now;
  save();
  showNightView(n.id);
  if (playing) playing.catch(() => { if (sleep) { sleep.paused = true; tickNight(); } });
  track('sleep-start', { demo: n.demo, delay: n.demo ? 0 : n.delayMin, word: n.word, kind: sc.source === 'preset' ? 'preset' : 'own' });
}
function stopSleep() {
  if (!sleep) return;
  sleep.stopping = true;
  if (!sleepAudio.paused) ownPauses++;
  freeAudio(sleepAudio);
  sleep = null;
}
// Skips the wait: moves the same track to its first cue and the night clock
// with it. No timers.
async function playCueNow() {
  const n = currentNight();
  if (!n || ui.nightView !== n.id) return;
  if (!sleep || sleep.nightId !== n.id) {
    const sc = sceneById(n.sceneId);
    const word = n.word && sc ? wordFor(sc) || (await trackWord(n)) : null;
    if (currentNight() !== n || ui.nightView !== n.id) return;
    loadTrack(n, word);
  }
  const at = Math.max(0, sleep.starts[0] - 0.2);
  sleep.done = false;
  sleep.paused = false;
  sleep.hold = null;
  sleep.tap = false;
  n.t0 = Date.now() - at * 1000;
  save();
  setSeek(at);
  if (sleepAudio.paused) sleepAudio.play().catch(() => { if (sleep) { sleep.paused = true; tickNight(); } });
  track('cue-now', { demo: n.demo });
  renderTrack();
}
sleepAudio.addEventListener('timeupdate', () => tickNight());
sleepAudio.addEventListener('ended', () => {
  if (!sleep) return;
  sleep.done = true;
  track('sleep-done', { demo: sleep.demo });
  tickNight();
});
sleepAudio.addEventListener('pause', () => {
  if (ownPauses) { ownPauses--; return; }
  if (sleep && !sleep.done && !sleep.stopping && !sleepAudio.ended && !sleep.paused) { sleep.paused = true; tickNight(); }
});
// A tap on play, on the screen or the lock screen: the track goes to where the
// night clock says, so a pause does not move the later cues.
function playNow() {
  if (!sleep || ui.rec) return;
  const n = nightById(sleep.nightId);
  if (!sleep.hold && sleepAudio.paused && n) sleep.hold = { pos: Math.max(0, (Date.now() - nightT0(n)) / 1000), at: Date.now() };
  if (sleep.hold) resumeSleep();
  else sleepAudio.play().catch(() => {});
}
// Lock-screen controls: a stray touch on the scrubber or the skip buttons
// does not move the cues.
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch { /* not supported here */ } };
  set('play', playNow);
  set('pause', () => sleepAudio.pause());
  ['seekto', 'seekforward', 'seekbackward', 'previoustrack', 'nexttrack'].forEach((a) => set(a, () => {}));
}
sleepAudio.addEventListener('play', () => {
  if (!sleep) return;
  // The event can arrive after that play was already cut short, so it only
  // counts when the track is still playing.
  if (!ui.rec && !sleepAudio.paused) { sleep.hold = null; sleep.tap = false; }
  if (sleep.paused) sleep.paused = false;
  tickNight();
});

// The app never pauses the track for a recording, but iOS may pause it when
// the microphone opens. holdSleep() notes where the playing track was when a
// recording starts. Every path that ends a recording (a tap, the 120 s limit,
// a locked phone, a refused microphone) calls resumeSleep(), which moves the
// track to where it would be now and plays it. With no tap behind the call iOS
// can refuse the play; the screen then says "Tap to resume cues", and the next
// tap on the sleep screen resumes. Nothing makes a sound to ask for that tap.
function holdSleep() {
  if (!sleep || sleep.done || sleep.hold || sleepAudio.paused) return;
  sleep.hold = { pos: sleepAudio.currentTime || 0, at: Date.now() };
}
function resumeSleep() {
  const s = sleep;
  if (!s || !s.hold || s.done || s.stopping || ui.rec) return;
  if (!sleepAudio.paused) { s.hold = null; return; } // it played on through the recording
  const at = s.hold.pos + (Date.now() - s.hold.at) / 1000;
  if (at >= s.duration) { s.hold = null; s.tap = false; s.done = true; tickNight(); return; }
  setSeek(at); // a track rebuilt on reopen has no length yet, so this can wait for it
  sleepAudio.play().then(
    () => { if (sleep === s) { s.hold = null; s.tap = false; tickNight(); } },
    // Refused, or cut short by a pause before it played. Only a hold that is
    // still there asks for a tap, so the tap always has somewhere to resume to.
    () => { if (sleep === s && s.hold && !s.stopping && sleepAudio.paused) { s.tap = true; tickNight(); } },
  );
}

// ---------- sleep screen: the same near black screen until one answer ----------
function showNightView(id) {
  ui.nightView = id;
  $('#sleep-view').hidden = false;
  setThemeColor('#050506');
  renderNight();
}
function closeNightView() {
  ui.nightView = null;
  ui.nightState = '';
  const v = $('#sleep-view');
  v.hidden = true;
  v.innerHTML = '';
  applyTheme();
}
function closeNight() {
  const recording = Boolean(ui.rec);
  if (recording) stopRec();
  const n = nightById(ui.nightView);
  stopSleep();
  closeNightView();
  if (n && !n.answer) {
    // Closed within 3 minutes with nothing recorded: a mistap, so it is not kept.
    if (!recording && !n.clips.length && Date.now() - n.sleptAt < 3 * MIN) store.nights = store.nights.filter((x) => x !== n);
    else n.closedAt = Date.now();
    save();
  }
  go('tonight');
}
function recButton(act, target, cls, id = '') {
  const on = ui.rec?.target === target;
  const left = on && !ui.rec.starting ? Math.max(0, ui.rec.max - (Date.now() - ui.rec.startedAt) / 1000) : MAX_CLIP;
  return `<button class="${cls}${on ? ' on' : ''}" data-act="${act}" data-id="${id}" aria-label="${on ? 'Stop recording' : 'Record'}" ${ui.rec && !on ? 'disabled' : ''}>
    ${on ? `<svg class="ring" viewBox="0 0 166 166" aria-hidden="true"><circle class="ring-arc" cx="83" cy="83" r="80" stroke-dasharray="${RING}" stroke-dashoffset="${RING * (1 - left / MAX_CLIP)}"/></svg>` : ''}
    ${icon(on ? 'stop' : 'mic')}</button>`;
}
// The track runs on the clock from Start sleep. Nothing here measures sleep.
function trackState(n) {
  if (!sleep || sleep.nightId !== n.id) return 'off';
  if (sleep.done) return 'done';
  if (sleep.tap) return 'tap';
  if (sleep.paused) return 'paused';
  return (sleepAudio.currentTime || 0) < sleep.starts[0] ? 'wait' : 'cues';
}
function stateText(st) {
  if (st === 'wait') return `Cues start at ${clock(Date.now() + (sleep.starts[0] - (sleepAudio.currentTime || 0)) * 1000)}`;
  return { cues: 'Playing cues', done: 'Cues finished', paused: 'Paused', tap: 'Tap to resume cues', off: 'Sound stopped' }[st];
}
function trackView(n) {
  const st = trackState(n);
  const text = stateText(st);
  ui.nightState = `${st}|${text}`;
  // The whole line is the button, so a tap anywhere on it lands on a control.
  const line = st === 'tap'
    ? `<button class="nv-state" id="nv-state" data-state="tap" data-act="sleep-resume"><span class="nv-icon sm">${icon('play', 'ic sm')}</span><span>${esc(text)}</span></button>`
    : `<p class="nv-state" id="nv-state" data-state="${st}">${st === 'paused' ? `<button class="nv-icon sm" data-act="sleep-resume" aria-label="Play">${icon('play', 'ic sm')}</button>` : ''}<span>${esc(text)}</span></p>`;
  return `${line}
    ${st === 'cues' ? '' :`<button class="nv-cue" data-act="cue-now">${icon('play', 'ic xs')}Play cue now</button>`}`;
}
function renderTrack() {
  const el = $('#nv-track');
  const n = ui.nightView && nightById(ui.nightView);
  if (el && n) el.innerHTML = trackView(n);
}
function renderNight() {
  const v = $('#sleep-view');
  const n = ui.nightView && nightById(ui.nightView);
  if (!n) return;
  const frags = n.clips.filter((c) => c.kind === 'night').length;
  v.innerHTML = `<div class="nv-top">
      <button class="nv-icon" data-act="night-close" aria-label="Close">${icon('close')}</button>
    </div>
    <div class="nv-mid">
      <p class="nv-anchor">${esc(n.anchor)}</p>
      <div class="nv-track" id="nv-track">${trackView(n)}</div>
      ${canRecord ? recButton('night-rec', 'night', 'nv-rec', n.id) : ''}
      <div class="nv-dots" aria-label="${frags} saved">${'<i></i>'.repeat(frags)}</div>
      ${ui.recNote && ui.rec === null ? `<p class="nv-note">${esc(ui.recNote)}</p>` : ''}
    </div>
    <div class="nv-ask">${askView(n, false)}</div>`;
}
function tickNight() {
  const n = ui.nightView && nightById(ui.nightView);
  if (!n) return;
  const st = trackState(n);
  if (`${st}|${stateText(st)}` !== ui.nightState) renderTrack();
}

// ---------- recording: the clip is saved on the phone first ----------
async function startRec(target, nightId = null) {
  if (ui.rec || !canRecord) return;
  const rec = { target, nightId, max: MAX_CLIP, startedAt: Date.now(), handle: null, starting: true, base: target === 'detail' ? ui.draft.detail.trim() : '' };
  ui.rec = rec;
  ui.recNote = '';
  holdSleep();
  paintAll();
  try {
    rec.handle = await startRecorder({
      maxSec: MAX_CLIP,
      // Night clips are audio only: the phone's speech recognition can ask for
      // permission or play a start tone, and nothing may wake the user.
      dictate: target !== 'night' && !ui.stt && canDictate,
      onText: (t) => { if (target === 'detail') { const el = $('#b-detail'); if (el) el.value = `${rec.base} ${t}`.trim(); } },
      onLimit: () => { if (ui.rec === rec) stopRec(); },
    });
  } catch (err) {
    if (ui.rec === rec) ui.rec = null;
    ui.recNote = err?.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this site, then try again.' : 'The microphone did not start.';
    resumeSleep(); // the answer to the microphone prompt is not a tap, so this can ask for one
    paintAll();
    return;
  }
  if (ui.rec !== rec) { rec.handle.stop(); resumeSleep(); return; }
  rec.starting = false;
  rec.startedAt = rec.handle.startedAt;
  rec.timer = setInterval(updateRecUi, 200);
  paintAll();
  track('record-start', { target });
}
function updateRecUi() {
  const r = ui.rec;
  if (!r || r.starting) return;
  const left = Math.max(0, r.max - (Date.now() - r.startedAt) / 1000);
  document.querySelectorAll('.ring-arc').forEach((c) => { c.style.strokeDashoffset = String(RING * (1 - left / r.max)); });
}
function stopRec() {
  const rec = ui.rec;
  if (!rec || !rec.handle) return;
  clearInterval(rec.timer);
  const pending = rec.handle.stop(); // switches the audio session back to playback at once
  ui.rec = null;
  const s = sleep;
  const hold = s?.hold;
  // In the same tap when there is one. The 120 s limit and a locked phone have
  // no tap, so iOS may refuse and the screen asks for one.
  resumeSleep();
  paintAll();
  // Once more after the microphone is fully released, in case iOS paused the
  // track again while it closed. Nothing happens when the track is playing.
  // A short wait lets that pause land first.
  pending.then(async (out) => {
    await new Promise((r) => setTimeout(r, 600));
    if (hold && sleep === s && !s.hold && !s.done && sleepAudio.paused) s.hold = hold;
    resumeSleep();
    return keepClip(rec, out);
  }).catch(() => {});
}
async function keepClip(rec, out) {
  if (rec.target === 'detail') { keepDetail(out); return; }
  const id = uid();
  const at = Date.now();
  let audio = false;
  let inMemory = false;
  if (out.blob.size) {
    const row = { id, blob: out.blob, mime: out.mime, sec: out.sec, at };
    try { await putClip(row); audio = true; }
    catch {
      // The phone storage refused the audio (often: out of space). It stays in
      // memory, plays and uploads from there, and Save again tries once more.
      held.set(id, row);
      inMemory = true;
      ui.recNote = `${HELD_NOTE}. It is kept until you close the app.`;
    }
  }
  if (!audio && !inMemory && !out.text) { ui.recNote = 'This phone did not save the recording.'; paintAll(); return; }
  let n = rec.nightId && nightById(rec.nightId);
  if (!n) n = newFreeEntry();
  n.clips.push({ id, kind: rec.target === 'night' ? 'night' : 'note', at, sec: out.sec, mime: out.mime, audio, held: inMemory, text: out.text || '', by: out.text ? 'phone' : '', stt: audio || inMemory ? 'queued' : 'done', tries: 0 });
  save();
  if (audio || inMemory) clipUrls.set(id, URL.createObjectURL(out.blob));
  track('clip-saved', { kind: rec.target, sec: Math.round(out.sec) });
  paintAll();
  runQueue();
  if (n.answer || n.kind === 'free') analyzeNight(n.id);
}
async function keepDetail(out) {
  let text = out.text;
  if (ui.stt && out.blob.size) {
    ui.detailBusy = true;
    renderTonight();
    try { text = (await transcribeBlob(out.blob, out.mime)).text || text; } catch { /* the phone text stays */ }
    ui.detailBusy = false;
  }
  if (text) { ui.draft.detail = `${ui.draft.detail.trim()} ${text}`.trim(); saveDraft(); }
  renderTonight();
}

// Transcription runs in the background, one clip at a time, and retries
// later when an upload fails. The screen never waits for it.
let queueRunning = false;
let queueTimer = 0;
function nextJob() {
  const now = Date.now();
  for (const n of store.nights) for (const c of n.clips || []) if (c.stt === 'queued' && hasAudio(c) && !(c.retryAt > now)) return { n, c };
  return null;
}
async function runQueue() {
  if (queueRunning || !ui.stt) return;
  queueRunning = true;
  try {
    for (let job = nextJob(); job; job = nextJob()) {
      const { n, c } = job;
      ui.uploading.add(c.id);
      paintAll();
      try {
        const row = held.get(c.id) || (await getClip(c.id));
        if (!row) { c.audio = false; c.stt = 'done'; continue; }
        const out = await transcribeBlob(row.blob, c.mime);
        if (c.by !== 'you') { c.text = String(out.text || '').trim(); c.by = 'eleven'; }
        c.stt = 'done';
        track('transcribed', { by: 'elevenlabs' });
      } catch (err) {
        c.tries = (c.tries || 0) + 1;
        c.retryAt = Date.now() + Math.min(10 * MIN, 15000 * 2 ** c.tries);
        if (c.tries >= 6) c.stt = 'failed';
        if (err.status === 401 || err.status === 503) ui.stt = false;
      } finally {
        ui.uploading.delete(c.id);
        save();
        if (c.stt === 'done' && (n.answer || n.kind === 'free')) analyzeNight(n.id);
        paintAll();
      }
      if (!ui.stt) break;
    }
  } finally {
    queueRunning = false;
    scheduleQueue();
  }
}
function scheduleQueue() {
  clearTimeout(queueTimer);
  const times = store.nights.flatMap((n) => (n.clips || []).filter((c) => c.stt === 'queued' && hasAudio(c) && c.retryAt).map((c) => c.retryAt));
  if (times.length && ui.stt) queueTimer = setTimeout(runQueue, Math.max(1000, Math.min(...times) - Date.now()));
}
// Back online or back in the app: waiting clips try again now.
function retryNow() {
  saveHeld();
  for (const n of store.nights) for (const c of n.clips || []) if (c.stt === 'queued') c.retryAt = 0;
  checkServer().then(runQueue);
}
function retryClip(nightId, id) {
  const c = nightById(nightId)?.clips.find((x) => x.id === id);
  if (!c) return;
  c.stt = 'queued';
  c.tries = 0;
  c.retryAt = 0;
  save();
  checkServer().then(runQueue);
}

// ---------- reading the dream: tags and the sentence that names the anchor ----------
async function analyzeNight(id) {
  const n = nightById(id);
  if (!n || n.answer === NONE) return;
  const text = nightText(n);
  if (!text) return;
  const sig = hashString(text);
  if (n.sig === sig || ui.analyzing.has(id)) return;
  ui.analyzing.add(id);
  paintAll();
  let out;
  try {
    out = await api('analyze', { transcript: text, anchor: n.anchor || '', scene: n.scene || '' });
    if (out.evidence && !text.includes(out.evidence)) out.evidence = anchorLine(text, n.anchor, n.scene);
  } catch { out = localAnalysis(text, n.anchor ? n : null); }
  ui.analyzing.delete(id);
  const cur = nightById(id);
  if (!cur) return;
  cur.tags = out.tags;
  cur.evidence = cur.anchor ? out.evidence || '' : '';
  cur.title = out.title || '';
  cur.analysis = out.source;
  cur.sig = sig;
  save();
  paintAll();
  if (hashString(nightText(cur)) !== sig) analyzeNight(id);
}

// ---------- Tonight: one tap on a scene, then Start sleep ----------
function pickScene(id) {
  const sc = sceneById(id);
  if (!sc || store.selected === id) return;
  stopRehearsal();
  store.selected = id;
  save();
  loadWord(sc);
  track('scene-pick', { kind: sc.source === 'preset' ? 'preset' : 'own' });
  renderTonight();
}
async function buildScene() {
  const anchor = ui.draft.anchor.trim();
  const detail = ui.draft.detail.trim();
  if (!anchor && !detail) return;
  ui.writing = true;
  renderTonight();
  const shown = Date.now();
  let out;
  try { out = await api('scene', { anchor, detail }); } catch { out = localScene({ anchor, detail }); }
  const wait = 600 - (Date.now() - shown); // keep the bar up long enough to read
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  ui.building = false;
  ui.draft = { anchor: '', detail: '' };
  saveDraft();
  addScene({ anchor: out.anchor || anchor, scene: out.scene, detail, source: out.source });
  track('scene-built', { source: out.source });
}
function addScene({ anchor, scene, detail = '', source, seed, fromNight = null }) {
  const id = uid();
  const sc = { id, anchor: String(anchor || 'This place').slice(0, 40), scene, detail, source, seed: seed ?? hashString(id), createdAt: Date.now(), usedAt: Date.now(), word: null, fromNight };
  store.scenes.unshift(sc);
  store.selected = id;
  save();
  ui.writing = false;
  loadWord(sc);
  renderTonight();
  return sc;
}
async function dreamAgain(id) {
  const n = nightById(id);
  if (!n) return;
  track('dream-again', { kind: n.sceneId ? 'scene' : 'dream' });
  if (n.sceneId && sceneById(n.sceneId)) {
    store.selected = n.sceneId;
    save();
    loadWord(sceneById(n.sceneId));
    go('tonight');
    return;
  }
  const text = nightText(n);
  if (!text) return;
  go('tonight');
  ui.writing = true;
  renderTonight();
  let out;
  try { out = await api('scene', { detail: text, fromDream: true }); } catch { out = localScene({ detail: text }); }
  addScene({ anchor: out.anchor, scene: out.scene, detail: text, source: out.source, seed: n.seed, fromNight: n.id });
}

function pickRow(sc) {
  const on = store.selected === sc.id;
  const playing = ui.playing === `scene:${sc.id}`;
  return `<li class="pick${on ? ' on' : ''}">
    <div class="pick-row">
      <button class="pick-main" data-act="pick" data-id="${sc.id}" aria-pressed="${on}"><span class="radio" aria-hidden="true"></span><span class="pick-name">${esc(sc.anchor)}</span>${waveSvg(sc.seed, 12, 'wave mini')}</button>
      <button class="play sm" data-act="preview" data-id="${sc.id}" aria-label="${playing ? 'Stop' : `Play ${esc(sc.anchor)}`}">${icon(playing ? 'stop' : 'play', 'ic sm')}</button>
    </div>
    ${on ? `<p class="scene-text${ui.rehearsing ? ' reading' : ''}" id="scene-text">${sentences(sc.scene).map((t, i) => `<span data-i="${i}" class="${i === ui.readingIdx ? 'now' : ''}">${esc(t)} </span>`).join('')}</p>
      ${sc.source === 'local' ? '<span class="source pick-src">Template scene made on this phone, no AI</span>' : ''}` : ''}
  </li>`;
}
function buildView() {
  const recOn = ui.rec?.target === 'detail';
  const mic = canRecord && (ui.stt || canDictate);
  const can = ui.draft.anchor.trim() || ui.draft.detail.trim();
  return `<div class="back-row"><button class="icon-btn" data-act="build-cancel" aria-label="Back">${icon('back')}</button><h2>Build your own dream</h2></div>
    <div class="stack">
      <div><label class="field-label" for="b-anchor">Dream about</label>
        <input type="text" id="b-anchor" maxlength="40" autocomplete="off" placeholder="The sea, a house, a name" value="${esc(ui.draft.anchor)}"></div>
      <div><label class="field-label" for="b-detail">Details</label>
        <div class="field${mic ? ' has-mic' : ''}"><textarea id="b-detail" rows="5">${esc(ui.draft.detail)}</textarea>
          ${mic ? `<button class="mic${recOn ? ' on' : ''}" data-act="detail-mic" aria-label="${recOn ? 'Stop' : 'Dictate'}" ${ui.rec && !recOn ? 'disabled' : ''}>${icon(recOn ? 'stop' : 'mic', 'ic sm')}</button>` : ''}
        </div>
        ${ui.detailBusy ? '<div class="loading tight"><div class="track-bar"></div><p>Transcribing</p></div>' : ''}</div>
      ${ui.recNote ? `<p class="muted">${esc(ui.recNote)}</p>` : ''}
      <button class="btn primary" data-act="write" ${can ? '' : 'disabled'}>Write my scene</button>
    </div>`;
}
function renderTonight() {
  const el = $('#tonight');
  if (ui.writing) el.innerHTML = '<div class="loading"><div class="track-bar"></div><p>Writing your scene</p></div>';
  else if (ui.building) el.innerHTML = buildView();
  else {
    const own = [...store.scenes].sort((a, b) => (b.usedAt || b.createdAt) - (a.usedAt || a.createdAt));
    el.innerHTML = `${own.length ? `<p class="label">Your scenes</p><ul class="picks" id="own-scenes">${own.map(pickRow).join('')}</ul><p class="label gap-lg">Scenes</p>` : ''}
      <ul class="picks" id="preset-scenes">${PRESETS.map(pickRow).join('')}</ul>
      <button class="btn second gap-lg" data-act="build">${icon('plus', 'ic sm')} Build your own dream</button>`;
  }
  renderDock();
}
function renderDock() {
  const d = $('#dock');
  const show = ui.tab === 'tonight' && !ui.building && !ui.writing && Boolean(selectedScene());
  d.hidden = !show;
  if (show) schedulePrebuild();
  document.body.classList.toggle('has-dock', show);
  if (!show) { d.innerHTML = ''; return; }
  d.innerHTML = `<button class="btn second" data-act="rehearse">${icon(ui.rehearsing ? 'stop' : 'play', 'ic sm')}<span>${ui.rehearsing ? 'Stop' : 'Rehearse'}</span></button>
    <button class="btn primary" data-act="start">${icon('moon', 'ic sm')} Start sleep</button>`;
}

// ---------- the answer: one tap closes the night and shows past nights ----------
function setAnswer(id, v) {
  const n = nightById(id);
  if (!n) return;
  const first = !n.answer;
  n.answer = v;
  n.answeredAt = n.answeredAt || Date.now();
  if (!save()) return;
  track('morning-answer', { answer: v, changed: !first });
  if (v !== NONE) analyzeNight(id);
  if (ui.nightView === id) {
    stopSleep();
    closeNightView();
    ui.dim = true; // still in bed: the list stays dark
    ui.openId = null;
    go('journal');
  } else rerender(true);
}
function saveTyped(id) {
  const n = nightById(id);
  if (!n || !save()) return;
  document.activeElement?.blur?.();
  track('note-typed');
  analyzeNight(n.id);
  rerender(true);
}
const typedDirty = (n) => Boolean(String(n.typed || '').trim()) && n.sig !== hashString(nightText(n));
function mark(v) {
  if (!v || v === NONE) return '';
  const inner = v === 'yes' ? '<circle cx="9" cy="9" r="7" fill="currentColor"/>'
    : v === 'partly' ? '<circle cx="9" cy="9" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M9 2.75a6.25 6.25 0 0 1 0 12.5Z" fill="currentColor"/>'
      : '<circle cx="9" cy="9" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/>';
  return `<svg class="mark" viewBox="0 0 18 18" role="img" aria-label="${v}">${inner}</svg>`;
}
function askView(n, done) {
  const q = `Did ${esc(inline(n.anchor))} show up?`;
  return `<div class="ask${done ? ' done' : ''}">
    <h2 class="ask-q">${q}</h2>
    <p class="ask-sub">Any form counts: a picture, a sound, a feeling, or you just knew.</p>
    <div class="answers" role="group" aria-label="${q}">
      ${ANSWERS.map(([v, label]) => `<button class="ans" data-act="answer" data-id="${n.id}" data-v="${v}" aria-pressed="${n.answer === v}">${mark(v)}<span>${label}</span></button>`).join('')}
      <button class="ans wide" data-act="answer" data-id="${n.id}" data-v="${NONE}" aria-pressed="${n.answer === NONE}">I don't remember any dream</button>
    </div>
  </div>`;
}
function noteView(n) {
  return `<div class="note-rec gap-lg">
      ${canRecord ? recButton('note-rec', 'note', 'rec sm', n.id) : ''}
      <div class="field"><textarea id="m-text" data-id="${n.id}" rows="3" placeholder="${canRecord ? 'Or type it' : 'What did you dream?'}" aria-label="Your dream">${esc(n.typed || '')}</textarea></div>
    </div>
    ${ui.recNote ? `<p class="muted">${esc(ui.recNote)}</p>` : ''}
    <button class="btn second m-save" data-act="m-save" data-id="${n.id}" ${typedDirty(n) ? '' : 'hidden'}>Save</button>`;
}
function clipRow(n, c) {
  const busy = ui.uploading.has(c.id);
  const playing = ui.playing === c.id;
  return `<li class="clip" data-clip="${c.id}">
    ${hasAudio(c) ? `<button class="play" data-act="clip-play" data-id="${c.id}" aria-label="${playing ? 'Stop' : 'Play'}">${icon(playing ? 'stop' : 'play', 'ic sm')}</button>` : '<span class="clip-pad"></span>'}
    <div class="clip-body">
      <span class="clip-time">${icon(c.kind === 'night' ? 'moon' : 'sun', 'ic xs')}${esc(clock(c.at))}</span>
      ${busy ? '<div class="loading tight"><div class="track-bar"></div><p>Transcribing</p></div>' : ''}
      ${!busy && c.text ? `<textarea class="clip-text" data-night="${n.id}" data-id="${c.id}" rows="${rowsFor(c.text)}" aria-label="Transcript">${esc(c.text)}</textarea>` : ''}
      ${!busy && c.text && c.by === 'phone' ? '<span class="source">Phone transcription</span>' : ''}
      ${c.stt === 'failed' && !busy ? `<button class="link" data-act="clip-retry" data-night="${n.id}" data-id="${c.id}">Transcribe again</button>` : ''}
      ${held.has(c.id) ? `<p class="clip-warn">${ui.saveTried.has(c.id) ? 'Still not saved. Free some space on the phone, then try again.' : 'Not saved on this phone yet. It is kept until you close the app.'}</p>
        <button class="btn second sm" data-act="clip-save" data-id="${c.id}">Save again</button>` : ''}
      ${c.held && !held.has(c.id) && !c.audio ? '<p class="clip-warn">The phone could not save this audio.</p>' : ''}
    </div>
  </li>`;
}
function clipsView(n, only) {
  const list = (n.clips || []).filter((c) => !only || c.kind === only);
  if (!list.length) return '';
  return `<ul class="clips gap-lg">${list.map((c) => clipRow(n, c)).join('')}</ul>`;
}
function analysisView(n) {
  if (ui.analyzing.has(n.id)) return '<div class="loading"><div class="track-bar"></div><p>Reading your dream</p></div>';
  const t = n.tags;
  if (!t || n.answer === NONE) return '';
  const rows = [['person', t.people], ['pin', t.places], ['heart', t.feelings], ['cube', t.objects]].filter(([, v]) => v && v.length);
  const quote = (n.answer === 'yes' || n.answer === 'partly') && n.evidence;
  if (!rows.length && !quote) return '';
  return `<div class="gap-lg stack analysis">
    ${quote ? `<p class="quote">${esc(n.evidence)}</p>` : ''}
    ${rows.length ? `<div class="tags">${rows.map(([ic, v]) => `<div class="tag-row">${icon(ic, 'ic sm')}<p>${esc(v.join(', '))}</p></div>`).join('')}</div>` : ''}
    ${n.analysis === 'local' ? '<span class="source">Keyword tags found on this phone, no AI</span>' : ''}
  </div>`;
}
function nightRow(n, withEntry) {
  const title = n.anchor || n.title || firstWords(nightText(n), 6);
  const sub = n.anchor ? (n.answer === NONE ? 'No dream remembered' : !n.answer ? 'Not answered' : n.title) :[...(n.tags?.places || []), ...(n.tags?.people || [])].slice(0, 3).join(', ');
  const open = withEntry && ui.openId === n.id;
  return `<li data-night="${n.id}">
    <button class="list-row" data-act="open" data-id="${n.id}" aria-expanded="${open}">
      <span class="date">${esc(shortDate(when(n)))}</span>
      <span class="row-main"><span class="row-title">${esc(title)}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ''}</span>
      ${n.pic && n.card === 'picture' ? `<img class="row-pic" data-pic="${n.pic.id}"${picSrc(n) ? ` src="${picSrc(n)}"` : ''} alt="" width="44" height="44">` : ''}
      ${mark(n.answer)}
    </button>
    ${open ? entryView(n) : ''}
  </li>`;
}
// ---------- Journal ----------
function journalStats(nights) {
  const judged = nights.filter((n) => n.anchor && ANSWERS.some(([v]) => v === n.answer));
  const score = judged.reduce((s, n) => s + (n.answer === 'yes' ? 1 : n.answer === 'partly' ? 0.5 : 0), 0);
  const counts = new Map();
  for (const n of nights) {
    const seen = new Set(Object.values(n.tags || {}).flat().map((x) => String(x).toLowerCase()));
    seen.forEach((x) => counts.set(x, (counts.get(x) || 0) + 1));
  }
  const recurring = [...counts].filter(([, k]) => k >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
  return { nights: judged.length, hitRate: judged.length ? score / judged.length : null, recurring };
}
function entryView(n) {
  warmClips(n);
  return `<div class="entry">
    ${n.anchor ? askView(n, true) : ''}
    ${cardView(n)}
    ${clipsView(n)}
    ${noteView(n)}
    ${analysisView(n)}
    ${n.scene ? `<details class="scene-fold"><summary>${icon('chev', 'ic sm')} Scene</summary><p>${esc(n.scene)}</p></details>` : ''}
    ${n.answer !== NONE || n.scene ? `<button class="btn second" data-act="again" data-id="${n.id}" style="margin-top:16px">${icon('again', 'ic sm')} Dream this again</button>` : ''}
  </div>`;
}
// A night closed with the close button, or left for 20 hours, has no answer
// yet. It stays in the list so the question can still be answered there.
const inJournal = (n) => hasContent(n) || Boolean(n.sleptAt && n !== currentNight());
// Shown only in the session that found saved data it could not read.
function storeNote() {
  if (!opened.backup) return '';
  const text = opened.canSave
    ? 'Some saved nights could not be read by this version. A copy of them is kept on this phone.'
    : 'Some saved nights could not be read, and this phone has no space for a copy. New changes are not saved, so nothing is lost.';
  return `<p class="store-note" id="store-note">${text}</p>`;
}
function renderJournal() {
  const el = $('#journal');
  const all = store.nights.filter(inJournal);
  if (!all.length) {
    el.innerHTML = `${storeNote()}<div class="stack journal-empty" id="journal-empty">
      <p>Your nights show here after you answer the morning question.</p>
      <button class="btn second" data-act="to-tonight">${icon('moon', 'ic sm')} Pick tonight's scene</button>
    </div>`;
    return;
  }
  const kept = all.filter((n) => n.answer !== NONE);
  const blank = all.filter((n) => n.answer === NONE);
  const { nights, hitRate, recurring } = journalStats(all);
  const stats = [];
  if (hitRate !== null) stats.push(`<div class="panel"><p class="label">Hit rate</p><div class="figure" id="hit-rate">${Math.round(hitRate * 100)}%</div><div class="figure-sub">${nights} ${nights === 1 ? 'night' : 'nights'}</div></div>`);
  if (recurring.length) stats.push(`<div class="panel"><p class="label">Recurring</p><ul class="recur" id="recurring">${recurring.map(([t, k]) => `<li><span>${esc(t)}</span><b>${k}</b></li>`).join('')}</ul></div>`);
  el.innerHTML = `${storeNote()}${stats.length ? `<div class="stats">${stats.join('')}</div>` : ''}
    ${kept.length ? `<ul class="list${stats.length ? ' gap-lg' : ''}" id="dream-list">${kept.map((n) => nightRow(n, true)).join('')}</ul>` : ''}
    ${blank.length ? `<details class="scene-fold gap-lg" id="no-recall"${blank.some((n) => n.id === ui.openId) ? ' open' : ''}><summary>${icon('chev', 'ic sm')} No dream remembered</summary>
      <ul class="list">${blank.map((n) => nightRow(n, true)).join('')}</ul></details>` : ''}`;
}
function openNight(id) {
  if (ui.tab !== 'journal') {
    ui.openId = id;
    go('journal');
    document.querySelector(`[data-night="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
  } else {
    ui.openId = ui.openId === id ? null : id;
    renderJournal();
  }
  track('journal-open');
}

// ---------- settings ----------
function applyTheme() {
  const dark = store.settings.theme === 'dark' || ui.dim;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  setThemeColor(ui.nightView ? '#050506' : dark ? '#0d0e10' : '#f6f6f4');
}
function openSettings() {
  const s = store.settings;
  const writing = ui.ai ? 'Claude' : ui.aiKey ? 'Needs passcode' : 'Templates on this phone';
  const stt = ui.stt ? 'ElevenLabs' : ui.sttKey ? 'Needs passcode' : canDictate ? 'Phone speech recognition' : 'Off';
  const pics = ui.pic ? 'OpenAI' : ui.picKey ? 'Needs passcode' : ui.capped ? 'Limit reached today' : 'Off';
  const needPass = (ui.aiKey && !ui.ai) || (ui.sttKey && !ui.stt) || (ui.picKey && !ui.pic);
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="sheet-card" role="dialog" aria-modal="true" aria-label="Settings">
    <div class="sheet-head"><h2>Settings</h2><button class="icon-btn" data-act="close-sheet" aria-label="Close">${icon('close')}</button></div>
    <label class="settings-row"><span class="name">Demo speed</span><span class="switch"><input type="checkbox" id="demo" ${s.demo ? 'checked' : ''}><span></span></span></label>
    <div class="settings-row"${s.demo ? ' hidden' : ''}><span class="name">Sound starts after</span>
      <div class="stepper"><button data-act="less" aria-label="Shorter">&minus;</button><output id="delay">${s.delayMin} min</output><button data-act="more" aria-label="Longer">+</button></div></div>
    <label class="settings-row"><span class="name">Dark mode</span><span class="switch"><input type="checkbox" id="dark" ${s.theme === 'dark' ? 'checked' : ''}><span></span></span></label>
    <div class="settings-row"><span class="name">Scene writing</span><span class="muted" id="ai-status">${writing}</span></div>
    <div class="settings-row"><span class="name">Transcription</span><span class="muted" id="stt-status">${stt}</span></div>
    <div class="settings-row"><span class="name">Pictures</span><span class="muted" id="pic-status">${pics}</span></div>
    ${needPass ? `<div class="stack" style="padding:14px 0"><input type="password" id="pass" placeholder="Passcode" autocomplete="off" aria-label="Passcode"><button class="btn second" data-act="save-pass">Unlock</button></div>` : ''}
    <p>Your recordings and dreams stay on this phone. When transcription is on, each recording goes to ElevenLabs to become text. When scene writing is on, the words you write or say go to Claude to write the scene and read the dream. When you tap Make a picture, the words of that dream go to OpenAI, and the picture is kept on this phone. Visits and button taps are counted with Umami, without any dream text or audio.</p>
  </div>`;
  sheet.hidden = false;
}

// ---------- navigation and events ----------
function typing() {
  const a = document.activeElement;
  return Boolean(a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && $('main').contains(a));
}
function go(tab) {
  if (ui.rec && ui.rec.target !== 'night' && tab !== ui.tab) stopRec();
  if (tab !== 'tonight') stopRehearsal();
  if (tab !== ui.tab) stopPreview();
  if (tab === 'tonight') ui.dim = false;
  ui.tab = tab;
  ui.recNote = '';
  document.querySelectorAll('.screen').forEach((s) => { s.hidden = s.dataset.screen !== tab; });
  document.querySelectorAll('.tab').forEach((b) => { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('#screen-title').textContent = TITLES[tab];
  applyTheme();
  rerender(true);
  window.scrollTo(0, 0);
}
// A render while the person types would drop the keyboard, so it waits.
function rerender(force = false) {
  if (!force && typing()) { ui.deferred = true; return; }
  ui.deferred = false;
  if (ui.tab === 'tonight') renderTonight();
  else renderJournal();
  renderDock();
}
function paintAll() {
  rerender();
  if (ui.nightView) renderNight();
}
document.addEventListener('focusout', () => setTimeout(() => { if (ui.deferred && !typing()) rerender(); }, 400));

document.addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (tab) { go(tab.dataset.tab); return; }
  const b = e.target.closest('[data-act]');
  if (!b) {
    if (e.target.id === 'sheet') $('#sheet').hidden = true;
    // "Tap to resume cues": any tap on the sleep screen that is not another control.
    if (sleep?.tap && e.target.closest('#sleep-view')) resumeSleep();
    return;
  }
  if (b.disabled) return;
  const { act, id } = b.dataset;
  switch (act) {
    case 'pick': pickScene(id); break;
    case 'preview': previewScene(id); break;
    case 'build': stopRehearsal(); ui.building = true; renderTonight(); break;
    case 'build-cancel': if (ui.rec) stopRec(); ui.building = false; ui.recNote = ''; renderTonight(); break;
    case 'write': if (ui.rec) stopRec(); buildScene(); break;
    case 'detail-mic': if (ui.rec) stopRec(); else startRec('detail'); break;
    case 'rehearse': if (ui.rehearsing) stopRehearsal(); else startRehearsal(); break;
    case 'start': startSleep(); break;
    case 'night-rec': if (ui.rec) stopRec(); else startRec('night', id); break;
    case 'night-close': closeNight(); break;
    case 'cue-now': playCueNow(); break;
    case 'clip-save': saveHeld(id).then(() => { ui.saveTried.add(id); paintAll(); }); break;
    case 'sleep-resume': playNow(); break;
    case 'answer': if (ui.rec && ui.nightView === id) stopRec(); setAnswer(id, b.dataset.v); break;
    case 'note-rec': if (ui.rec) stopRec(); else startRec('note', id || null); break;
    case 'm-save': saveTyped(id); break;
    case 'clip-play': playClip(id); break;
    case 'clip-retry': retryClip(b.dataset.night, id); break;
    case 'open': openNight(id); break;
    case 'to-tonight': go('tonight'); break;
    case 'again': dreamAgain(id); break;
    case 'pic-make': makePicture(id); break;
    case 'card': showCard(id, b.dataset.v); break;
    case 'less': case 'more': {
      const v = store.settings.delayMin + (act === 'more' ? 5 : -5);
      store.settings.delayMin = Math.min(45, Math.max(5, v));
      save();
      $('#delay').textContent = `${store.settings.delayMin} min`;
      break;
    }
    case 'close-sheet': $('#sheet').hidden = true; schedulePrebuild(); break;
    case 'save-pass': {
      store.settings.pass = $('#pass').value.trim();
      save();
      checkServer().then(() => { openSettings(); runQueue(); });
      break;
    }
    default: break;
  }
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'b-anchor' || t.id === 'b-detail') {
    ui.draft[t.id === 'b-anchor' ? 'anchor' : 'detail'] = t.value;
    saveDraft();
    const w = $('[data-act="write"]');
    if (w) w.disabled = !(ui.draft.anchor.trim() || ui.draft.detail.trim());
  } else if (t.id === 'm-text') {
    const n = nightById(t.dataset.id);
    if (n) {
      n.typed = t.value;
      save();
      const s = $('[data-act="m-save"]');
      if (s) s.hidden = !typedDirty(n);
    }
  } else if (t.classList.contains('clip-text')) {
    const c = nightById(t.dataset.night)?.clips.find((x) => x.id === t.dataset.id);
    if (c) { c.text = t.value; c.by = 'you'; save(); }
    autosize(t);
  }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'demo') { store.settings.demo = t.checked; save(); openSettings(); }
  else if (t.id === 'dark') { store.settings.theme = t.checked ? 'dark' : 'light'; save(); applyTheme(); }
  else if (t.classList.contains('clip-text')) analyzeNight(t.dataset.night);
});
$('#open-settings').addEventListener('click', openSettings);

// Leaving the app saves a recording in progress. Coming back during an open
// night always lands on the sleep screen.
function route() {
  const cur = currentNight();
  if (cur && ui.nightView !== cur.id) showNightView(cur.id);
  else if (!cur && ui.nightView) { stopSleep(); closeNightView(); go(ui.tab); }
  if (cur && ui.nightView === cur.id && (!sleep || sleep.nightId !== cur.id)) rejoinNight(cur);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (ui.rec && ui.rec.handle) stopRec();
    return;
  }
  retryNow();
  route();
  resumeSleep(); // no tap here either, so it may still wait for one
});
window.addEventListener('online', retryNow);

// ---------- start ----------
(function init() {
  const m = location.hash.match(/^#k=(.+)$/);
  if (m) {
    store.settings.pass = decodeURIComponent(m[1]);
    save();
    history.replaceState(null, '', location.pathname + location.search);
  }
  navigator.storage?.persist?.().catch?.(() => {});
  go('tonight');
  route();
  PRESETS.forEach(loadWord);
  store.scenes.forEach((s) => { if (s.word || s.id === store.selected) loadWord(s); });
  checkServer().then(() => {
    runQueue();
    store.nights.filter((n) => (n.answer || n.kind === 'free') && nightText(n) && n.sig !== hashString(nightText(n))).forEach((n) => analyzeNight(n.id));
    if (!$('#sheet').hidden) openSettings();
  });
  window.speechSynthesis?.getVoices();
})();
