// Dream: pick a scene, sleep with one continuous audio track, answer one
// question in the morning. Everything is stored on the phone.
import { hashString, renderCue, envelope, sleepTrack, rehearsalBed, previewTrack, parseWav, prepareWord } from './sound.js';
import { localScene, localAnalysis, sentences, inline, anchorLine } from './local.js';
import { PRESETS } from './presets.js';
import { putClip, getClip } from './clips.js';
import { startRecorder, canRecord, canDictate } from './recorder.js';

const KEY = 'dream.v2';
const DRAFT = 'dream.draft.v2';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const TITLES = { tonight: 'Tonight', morning: 'Morning', journal: 'Journal' };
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
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.v === 2) return s;
  } catch { /* start fresh */ }
  return { v: 2, settings: { theme: 'light', demo: false, delayMin: 15, pass: '' }, selected: null, scenes: [], nights: [] };
}
const store = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(store)); return true; }
  catch { alert('This phone is out of space, so the last change was not saved.'); return false; }
}
function loadDraft() { try { return JSON.parse(localStorage.getItem(DRAFT)) || {}; } catch { return {}; } }
function saveDraft() {
  try { localStorage.setItem(DRAFT, JSON.stringify({ anchor: ui.draft.anchor, detail: ui.draft.detail, free: ui.freeText })); } catch { /* keep going */ }
}

const sceneById = (id) => PRESETS.find((p) => p.id === id) || store.scenes.find((s) => s.id === id) || null;
const nightById = (id) => store.nights.find((n) => n.id === id) || null;
const selectedScene = () => sceneById(store.selected);
const lastNight = () => store.nights.find((n) => n.sleptAt) || null;
const when = (n) => n.sleptAt || n.createdAt;
const nightText = (n) => [...(n.clips || []).map((c) => c.text), n.typed].map((s) => String(s || '').trim()).filter(Boolean).join('\n');
const hasContent = (n) => Boolean(n.answer || nightText(n) || (n.clips || []).length);

// A night stays open for capture until 6 am (or 5 hours after sleep, if
// later). In demo speed it ends with the track.
function nightEnd(sleptAt, demo, trackSec) {
  if (demo) return sleptAt + Math.ceil(trackSec * 1000);
  const six = new Date(sleptAt);
  six.setHours(6, 0, 0, 0);
  if (six.getTime() <= sleptAt) six.setDate(six.getDate() + 1);
  const byClock = six.getTime() - sleptAt <= 10 * HOUR ? six.getTime() : 0;
  return Math.max(sleptAt + 5 * HOUR, byClock);
}
function activeNight() { const n = lastNight(); return n && !n.answer && Date.now() < n.endsAt ? n : null; }
function waitingNight() { const n = lastNight(); return n && !n.answer && Date.now() - n.sleptAt < 20 * HOUR ? n : null; }
function newFreeEntry() {
  const id = uid();
  const n = { id, kind: 'free', createdAt: Date.now(), sleptAt: null, sceneId: null, anchor: '', scene: '', seed: hashString(id), answer: null, clips: [], typed: '', tags: null, evidence: '', title: '', analysis: null };
  store.nights.unshift(n);
  return n;
}

const draft0 = loadDraft();
const ui = {
  tab: 'tonight', building: false, writing: false,
  draft: { anchor: draft0.anchor || '', detail: draft0.detail || '' }, freeText: draft0.free || '',
  rehearsing: false, readingIdx: -1, nightView: null, morningId: null, openId: null,
  ai: false, aiKey: false, stt: false, sttKey: false, rec: null, recNote: '', detailBusy: false,
  analyzing: new Set(), uploading: new Set(), playing: null, deferred: false,
};

// ---------- server: AI and speech to text, each with a fallback on the phone ----------
async function checkServer() {
  try {
    const r = await fetch('api/health', { headers: { 'x-dream-pass': store.settings.pass || '' }, cache: 'no-store' });
    const j = await r.json();
    ui.aiKey = Boolean(j.ai);
    ui.sttKey = Boolean(j.stt);
    ui.ai = Boolean(j.ai && j.pass);
    ui.stt = Boolean(j.stt && j.pass);
  } catch { ui.ai = ui.aiKey = ui.stt = ui.sttKey = false; }
}
async function api(route, body) {
  if (!ui.ai) throw new Error('ai off');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const r = await fetch(`api/${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dream-pass': store.settings.pass || '' },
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
      headers: { 'content-type': String(mime || blob.type || 'audio/mp4').split(';')[0], 'x-dream-pass': store.settings.pass || '' },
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
function startSleep() {
  const sc = selectedScene();
  if (!sc) return;
  if (ui.rec) stopRec();
  stopRehearsal();
  stopPreview();
  const demo = Boolean(store.settings.demo);
  const delayMin = store.settings.delayMin;
  const word = wordFor(sc);
  const t = sleepTrack(sc.seed, { demo, delayMin, word });
  playbackSession();
  sleepAudio.src = wavUrl(t);
  const playing = sleepAudio.play();
  const now = Date.now();
  const n = {
    id: uid(), kind: 'night', createdAt: now, sleptAt: now, endsAt: nightEnd(now, demo, t.durationSec), demo, delayMin,
    sceneId: sc.id, anchor: sc.anchor, scene: sc.scene, seed: sc.seed, word: Boolean(word),
    answer: null, answeredAt: null, clips: [], typed: '', tags: null, evidence: '', title: '', analysis: null,
  };
  store.nights.unshift(n);
  const own = store.scenes.find((s) => s.id === sc.id);
  if (own) own.usedAt = now;
  save();
  sleep = { nightId: n.id, starts: t.starts, duration: t.durationSec, demo, done: false, paused: false, stopping: false };
  if ('mediaSession' in navigator && window.MediaMetadata) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: sc.anchor, artist: 'Dream', artwork: [{ src: 'icon-512.png', sizes: '512x512', type: 'image/png' }] });
  }
  showNightView(n.id);
  if (playing) playing.catch(() => { if (sleep) { sleep.paused = true; renderNight(); } });
  track('sleep-start', { demo, delay: demo ? 0 : delayMin, word: Boolean(word), kind: sc.source === 'preset' ? 'preset' : 'own' });
}
function stopSleep() {
  if (!sleep) return;
  sleep.stopping = true;
  freeAudio(sleepAudio);
  sleep = null;
}
sleepAudio.addEventListener('timeupdate', () => tickNight());
sleepAudio.addEventListener('ended', () => {
  if (!sleep) return;
  const n = nightById(sleep.nightId);
  sleep.done = true;
  track('sleep-done', { demo: sleep.demo });
  const u = sleepAudio.src;
  sleepAudio.removeAttribute('src');
  if (u.startsWith('blob:')) URL.revokeObjectURL(u);
  if (sleep.demo && n && !n.answer && !ui.rec) {
    sleep = null;
    closeNightView();
    go('morning');
  } else renderNight();
});
sleepAudio.addEventListener('pause', () => { if (sleep && !sleep.done && !sleep.stopping && !sleepAudio.ended && !sleep.paused) { sleep.paused = true; renderNight(); } });
sleepAudio.addEventListener('play', () => { if (sleep && sleep.paused) { sleep.paused = false; renderNight(); } });

// ---------- night screen: one record button on near black ----------
function showNightView(id) {
  ui.nightView = id;
  $('#sleep-view').hidden = false;
  setThemeColor('#050506');
  renderNight();
}
function closeNightView() {
  ui.nightView = null;
  const v = $('#sleep-view');
  v.hidden = true;
  v.innerHTML = '';
  applyTheme();
}
function closeNight() {
  if (ui.rec) stopRec();
  const n = nightById(ui.nightView);
  stopSleep();
  closeNightView();
  // Closed within 3 minutes with nothing recorded: treat it as a mistap.
  if (n && !n.answer && !n.clips.length && Date.now() - n.sleptAt < 3 * MIN) {
    store.nights = store.nights.filter((x) => x !== n);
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
function renderNight() {
  const v = $('#sleep-view');
  const n = ui.nightView && nightById(ui.nightView);
  if (!n) return;
  const frags = n.clips.filter((c) => c.kind === 'night').length;
  const mine = sleep && sleep.nightId === n.id;
  v.innerHTML = `<div class="nv-top">
      <button class="nv-icon" data-act="night-close" aria-label="Close">${icon('close')}</button>
      ${mine && sleep.paused ? `<button class="nv-icon" data-act="sleep-resume" aria-label="Play">${icon('play')}</button>` : ''}
      <button class="nv-icon" data-act="night-morning" aria-label="Morning">${icon('sun')}</button>
    </div>
    <div class="nv-mid">
      ${canRecord ? recButton('night-rec', 'night', 'nv-rec', n.id) : ''}
      <div class="nv-dots" aria-label="${frags} saved">${'<i></i>'.repeat(frags)}</div>
      ${ui.recNote && ui.rec === null ? `<p class="nv-note">${esc(ui.recNote)}</p>` : ''}
    </div>
    <div class="nv-foot">${mine && !sleep.done ? `<div class="timeline"><div class="base"></div><div class="done" id="tl-done"></div>
      ${sleep.starts.map((s, i) => `<i class="cue" data-i="${i}" style="left:${(s / sleep.duration) * 100}%"></i>`).join('')}
      <div class="now" id="tl-now" style="left:0"></div></div>` : ''}</div>`;
  tickNight();
}
function tickNight() {
  if (!sleep || sleep.done) return;
  const done = $('#tl-done');
  if (!done) return;
  const t = sleepAudio.currentTime || 0;
  const pct = `${Math.min(100, (t / sleep.duration) * 100)}%`;
  done.style.width = pct;
  $('#tl-now').style.left = pct;
  document.querySelectorAll('.timeline .cue').forEach((c) => c.classList.toggle('past', sleep.starts[Number(c.dataset.i)] <= t));
}

// ---------- recording: the clip is saved on the phone first ----------
async function startRec(target, nightId = null) {
  if (ui.rec || !canRecord) return;
  const rec = { target, nightId, max: MAX_CLIP, startedAt: Date.now(), handle: null, starting: true, base: target === 'detail' ? ui.draft.detail.trim() : '' };
  ui.rec = rec;
  ui.recNote = '';
  paintAll();
  try {
    rec.handle = await startRecorder({
      maxSec: MAX_CLIP,
      dictate: !ui.stt && canDictate,
      onText: (t) => { if (target === 'detail') { const el = $('#b-detail'); if (el) el.value = `${rec.base} ${t}`.trim(); } },
      onLimit: () => { if (ui.rec === rec) stopRec(); },
    });
  } catch (err) {
    if (ui.rec === rec) ui.rec = null;
    ui.recNote = err?.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this site, then try again.' : 'The microphone did not start.';
    paintAll();
    return;
  }
  if (ui.rec !== rec) { rec.handle.stop(); return; }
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
  if (sleep && !sleep.done && sleepAudio.paused) sleepAudio.play().catch(() => {}); // same tap, so iOS allows it
  paintAll();
  pending.then((out) => keepClip(rec, out)).catch(() => {});
}
async function keepClip(rec, out) {
  if (rec.target === 'detail') { keepDetail(out); return; }
  const id = uid();
  const at = Date.now();
  let audio = false;
  if (out.blob.size) {
    try { await putClip({ id, blob: out.blob, mime: out.mime, sec: out.sec, at }); audio = true; } catch { /* the text is still kept */ }
  }
  if (!audio && !out.text) { ui.recNote = 'This phone did not save the recording.'; paintAll(); return; }
  let n = rec.nightId && nightById(rec.nightId);
  if (!n) { n = newFreeEntry(); ui.morningId = n.id; }
  n.clips.push({ id, kind: rec.target === 'night' ? 'night' : 'note', at, sec: out.sec, mime: out.mime, audio, text: out.text || '', by: out.text ? 'phone' : '', stt: audio ? 'queued' : 'done', tries: 0 });
  save();
  if (audio) clipUrls.set(id, URL.createObjectURL(out.blob));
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
  for (const n of store.nights) for (const c of n.clips || []) if (c.stt === 'queued' && c.audio && !(c.retryAt > now)) return { n, c };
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
        const row = await getClip(c.id);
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
  const times = store.nights.flatMap((n) => (n.clips || []).filter((c) => c.stt === 'queued' && c.audio && c.retryAt).map((c) => c.retryAt));
  if (times.length && ui.stt) queueTimer = setTimeout(runQueue, Math.max(1000, Math.min(...times) - Date.now()));
}
// Back online or back in the app: waiting clips try again now.
function retryNow() {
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
  document.body.classList.toggle('has-dock', show);
  if (!show) { d.innerHTML = ''; return; }
  d.innerHTML = `<button class="btn second" data-act="rehearse">${icon(ui.rehearsing ? 'stop' : 'play', 'ic sm')}<span>${ui.rehearsing ? 'Stop' : 'Rehearse'}</span></button>
    <button class="btn primary" data-act="start">${icon('moon', 'ic sm')} Start sleep</button>`;
}

// ---------- Morning: one tap first, everything else optional ----------
function setAnswer(id, v) {
  const n = nightById(id);
  if (!n) return;
  const first = !n.answer;
  n.answer = v;
  n.answeredAt = n.answeredAt || Date.now();
  if (!save()) return;
  if (sleep && sleep.nightId === id) stopSleep();
  if (ui.nightView === id) closeNightView();
  if (ui.tab === 'morning') ui.morningId = id;
  track('morning-answer', { answer: v, changed: !first });
  if (v !== NONE) analyzeNight(id);
  rerender(true);
}
function saveTyped(id) {
  let n = id && nightById(id);
  if (!n) {
    const text = ui.freeText.trim();
    if (!text) return;
    n = newFreeEntry();
    n.typed = text;
    ui.freeText = '';
    saveDraft();
    ui.morningId = n.id;
  }
  if (!save()) return;
  document.activeElement?.blur?.();
  track('note-typed');
  analyzeNight(n.id);
  rerender(true);
}
function typedDirty(n) {
  if (!n) return Boolean(ui.freeText.trim());
  return Boolean(String(n.typed || '').trim()) && n.sig !== hashString(nightText(n));
}
function morningNight() {
  const cur = ui.morningId && nightById(ui.morningId);
  if (cur && Date.now() - (cur.answeredAt || cur.createdAt) < 12 * HOUR) return cur;
  return waitingNight();
}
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
    <div class="answers" role="group" aria-label="${q}">
      ${ANSWERS.map(([v, label]) => `<button class="ans" data-act="answer" data-id="${n.id}" data-v="${v}" aria-pressed="${n.answer === v}">${mark(v)}<span>${label}</span></button>`).join('')}
      <button class="ans wide" data-act="answer" data-id="${n.id}" data-v="${NONE}" aria-pressed="${n.answer === NONE}">I don't remember any dream</button>
    </div>
  </div>`;
}
function noteView(n) {
  const value = n ? n.typed || '' : ui.freeText;
  return `<div class="note-rec${n?.anchor ? ' gap-lg' : ''}">
      ${canRecord ? recButton('note-rec', 'note', 'rec sm', n?.id || '') : ''}
      <div class="field"><textarea id="m-text" data-id="${n?.id || ''}" rows="3" placeholder="${canRecord ? 'Or type it' : 'What did you dream?'}" aria-label="Your dream">${esc(value)}</textarea></div>
    </div>
    ${ui.recNote ? `<p class="muted">${esc(ui.recNote)}</p>` : ''}
    <button class="btn second m-save" data-act="m-save" data-id="${n?.id || ''}" ${typedDirty(n) ? '' : 'hidden'}>Save</button>`;
}
function clipRow(n, c) {
  const busy = ui.uploading.has(c.id);
  const playing = ui.playing === c.id;
  return `<li class="clip" data-clip="${c.id}">
    ${c.audio ? `<button class="play" data-act="clip-play" data-id="${c.id}" aria-label="${playing ? 'Stop' : 'Play'}">${icon(playing ? 'stop' : 'play', 'ic sm')}</button>` : '<span class="clip-pad"></span>'}
    <div class="clip-body">
      <span class="clip-time">${icon(c.kind === 'night' ? 'moon' : 'sun', 'ic xs')}${esc(clock(c.at))}</span>
      ${busy ? '<div class="loading tight"><div class="track-bar"></div><p>Transcribing</p></div>' : ''}
      ${!busy && c.text ? `<textarea class="clip-text" data-night="${n.id}" data-id="${c.id}" rows="${rowsFor(c.text)}" aria-label="Transcript">${esc(c.text)}</textarea>` : ''}
      ${!busy && c.text && c.by === 'phone' ? '<span class="source">Phone transcription</span>' : ''}
      ${c.stt === 'failed' && !busy ? `<button class="link" data-act="clip-retry" data-night="${n.id}" data-id="${c.id}">Transcribe again</button>` : ''}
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
  const sub = n.anchor ? (n.answer === NONE ? 'No dream remembered' : n.title) : [...(n.tags?.places || []), ...(n.tags?.people || [])].slice(0, 3).join(', ');
  const open = withEntry && ui.openId === n.id;
  return `<li data-night="${n.id}">
    <button class="list-row" data-act="open" data-id="${n.id}" aria-expanded="${open}">
      <span class="date">${esc(shortDate(when(n)))}</span>
      <span class="row-main"><span class="row-title">${esc(title)}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ''}</span>
      ${mark(n.answer)}
    </button>
    ${open ? entryView(n) : ''}
  </li>`;
}
function pastView(excludeId) {
  const past = store.nights.filter((n) => n.id !== excludeId && hasContent(n)).slice(0, 7);
  if (!past.length) return '';
  return `<div class="gap-lg past"><p class="label">Past nights</p><ul class="list" id="past-nights">${past.map((n) => nightRow(n, false)).join('')}</ul></div>`;
}
function renderMorning() {
  const el = $('#morning');
  const n = morningNight();
  warmClips(n);
  if (n && n.anchor && !n.answer) {
    el.innerHTML = `${askView(n, false)}${clipsView(n, 'night')}`;
    return;
  }
  const parts = [];
  if (n && n.anchor) parts.push(askView(n, true));
  if (!n || n.answer !== NONE) parts.push(noteView(n));
  if (n) parts.push(clipsView(n), analysisView(n));
  parts.push(pastView(n?.id));
  el.innerHTML = parts.join('');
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
    ${clipsView(n)}
    ${n.typed ? `<p class="transcript">${esc(n.typed)}</p>` : ''}
    ${analysisView(n)}
    ${n.scene ? `<details class="scene-fold"><summary>${icon('chev', 'ic sm')} Scene</summary><p>${esc(n.scene)}</p></details>` : ''}
    ${n.answer !== NONE || n.scene ? `<button class="btn second" data-act="again" data-id="${n.id}" style="margin-top:16px">${icon('again', 'ic sm')} Dream this again</button>` : ''}
  </div>`;
}
function renderJournal() {
  const el = $('#journal');
  const all = store.nights.filter(hasContent);
  if (!all.length) { el.innerHTML = ''; return; }
  const kept = all.filter((n) => n.answer !== NONE);
  const blank = all.filter((n) => n.answer === NONE);
  const { nights, hitRate, recurring } = journalStats(all);
  const stats = [];
  if (hitRate !== null) stats.push(`<div class="panel"><p class="label">Hit rate</p><div class="figure" id="hit-rate">${Math.round(hitRate * 100)}%</div><div class="figure-sub">${nights} ${nights === 1 ? 'night' : 'nights'}</div></div>`);
  if (recurring.length) stats.push(`<div class="panel"><p class="label">Recurring</p><ul class="recur" id="recurring">${recurring.map(([t, k]) => `<li><span>${esc(t)}</span><b>${k}</b></li>`).join('')}</ul></div>`);
  el.innerHTML = `${stats.length ? `<div class="stats">${stats.join('')}</div>` : ''}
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
  const dark = store.settings.theme === 'dark' || ui.tab === 'morning';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  setThemeColor(ui.nightView ? '#050506' : dark ? '#0d0e10' : '#f6f6f4');
}
function openSettings() {
  const s = store.settings;
  const writing = ui.ai ? 'Claude' : ui.aiKey ? 'Needs passcode' : 'Templates on this phone';
  const stt = ui.stt ? 'ElevenLabs' : ui.sttKey ? 'Needs passcode' : canDictate ? 'Phone speech recognition' : 'Off';
  const needPass = (ui.aiKey && !ui.ai) || (ui.sttKey && !ui.stt);
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="sheet-card" role="dialog" aria-modal="true" aria-label="Settings">
    <div class="sheet-head"><h2>Settings</h2><button class="icon-btn" data-act="close-sheet" aria-label="Close">${icon('close')}</button></div>
    <label class="settings-row"><span class="name">Demo speed</span><span class="switch"><input type="checkbox" id="demo" ${s.demo ? 'checked' : ''}><span></span></span></label>
    <div class="settings-row"${s.demo ? ' hidden' : ''}><span class="name">Sound starts after</span>
      <div class="stepper"><button data-act="less" aria-label="Shorter">&minus;</button><output id="delay">${s.delayMin} min</output><button data-act="more" aria-label="Longer">+</button></div></div>
    <label class="settings-row"><span class="name">Dark mode</span><span class="switch"><input type="checkbox" id="dark" ${s.theme === 'dark' ? 'checked' : ''}><span></span></span></label>
    <div class="settings-row"><span class="name">Scene writing</span><span class="muted" id="ai-status">${writing}</span></div>
    <div class="settings-row"><span class="name">Transcription</span><span class="muted" id="stt-status">${stt}</span></div>
    ${needPass ? `<div class="stack" style="padding:14px 0"><input type="password" id="pass" placeholder="Passcode" autocomplete="off" aria-label="Passcode"><button class="btn second" data-act="save-pass">Unlock</button></div>` : ''}
    <p>Your recordings and dreams stay on this phone. When transcription is on, each recording goes to ElevenLabs to become text. When scene writing is on, the words you write or say go to Claude to write the scene and read the dream. Visits and button taps are counted with Umami, without any dream text or audio.</p>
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
  else if (ui.tab === 'morning') renderMorning();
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
    case 'night-morning': if (ui.rec) stopRec(); stopSleep(); closeNightView(); go('morning'); break;
    case 'sleep-resume': sleepAudio.play().catch(() => {}); break;
    case 'answer': setAnswer(id, b.dataset.v); break;
    case 'note-rec': if (ui.rec) stopRec(); else startRec('note', id || null); break;
    case 'm-save': saveTyped(id); break;
    case 'clip-play': playClip(id); break;
    case 'clip-retry': retryClip(b.dataset.night, id); break;
    case 'open': openNight(id); break;
    case 'again': dreamAgain(id); break;
    case 'less': case 'more': {
      const v = store.settings.delayMin + (act === 'more' ? 5 : -5);
      store.settings.delayMin = Math.min(45, Math.max(5, v));
      save();
      $('#delay').textContent = `${store.settings.delayMin} min`;
      break;
    }
    case 'close-sheet': $('#sheet').hidden = true; break;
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
    const n = t.dataset.id && nightById(t.dataset.id);
    if (n) { n.typed = t.value; save(); } else { ui.freeText = t.value; saveDraft(); }
    const s = $('[data-act="m-save"]');
    if (s) s.hidden = !typedDirty(n);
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

// Coming back to the app: a recording in progress is saved, the night screen
// gives way to the morning question once the night is over.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    if (ui.rec && ui.rec.handle) stopRec();
    return;
  }
  retryNow();
  if (ui.nightView) {
    const n = nightById(ui.nightView);
    if (!n || n.answer || Date.now() >= n.endsAt) {
      stopSleep();
      closeNightView();
      go(n && !n.answer ? 'morning' : ui.tab);
    }
    return;
  }
  if (hiddenAt && Date.now() - hiddenAt > 20 * MIN) {
    const a = activeNight();
    if (a) showNightView(a.id);
    else if (waitingNight()) go('morning');
  }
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
  const a = activeNight();
  go(!a && waitingNight() ? 'morning' : 'tonight');
  if (a) showNightView(a.id);
  PRESETS.forEach(loadWord);
  store.scenes.forEach((s) => { if (s.word || s.id === store.selected) loadWord(s); });
  checkServer().then(() => {
    runQueue();
    store.nights.filter((n) => (n.answer || n.kind === 'free') && nightText(n) && n.sig !== hashString(nightText(n))).forEach((n) => analyzeNight(n.id));
    if (!$('#sheet').hidden) openSettings();
  });
  window.speechSynthesis?.getVoices();
})();
