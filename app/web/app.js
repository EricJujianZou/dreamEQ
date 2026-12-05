import { hashString, renderCue, envelope, sleepTrack, rehearsalBed, previewTrack } from './sound.js';
import { localScene, localAnalysis, sentences, closestLine } from './local.js';

const KEY = 'dream.v1';
const DRAFT = 'dream.draft';
const DAY = 24 * 3600 * 1000;
const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
const TITLES = { tonight: 'Tonight', morning: 'Morning', journal: 'Journal' };

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (id, cls = 'ic') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const track = (name, data) => { try { window.umami?.track(name, data); } catch { /* analytics never blocks */ } };
const firstWords = (t, n) => { const w = t.trim().split(/\s+/); return w.slice(0, n).join(' ').replace(/[.,!?;:]+$/, '') + (w.length > n ? '…' : ''); };
const fmt = (sec) => { sec = Math.max(0, Math.ceil(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
const shortDate = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

// ---------- storage: everything lives on the phone ----------
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.v === 1) return s;
  } catch { /* fall through to a fresh store */ }
  return { v: 1, settings: { theme: 'light', demo: false, delayMin: 15, pass: '' }, tonight: null, plans: [], dreams: [] };
}
const store = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(store)); return true; }
  catch { alert('This phone is out of space, so the last change was not saved.'); return false; }
}
const planById = (id) => store.plans.find((p) => p.id === id) || null;
const dreamById = (id) => store.dreams.find((d) => d.id === id) || null;
const tonightPlan = () => planById(store.tonight);
function lastNightPlan() {
  const now = Date.now();
  const slept = store.plans.filter((p) => p.sleptAt && now - p.sleptAt < 0.75 * DAY).sort((a, b) => b.sleptAt - a.sleptAt)[0];
  if (slept) return slept;
  const p = tonightPlan();
  return p && now - p.createdAt < 0.75 * DAY ? p : null;
}

const ui = {
  tab: 'tonight', sceneDraft: '', morningText: '', writing: false, rehearsing: false, readingIdx: -1,
  morningId: null, openId: null, ai: false, aiKey: false, rec: null, recNote: '',
};

// ---------- AI with on-device fallback ----------
async function checkAi() {
  try {
    const r = await fetch('api/health', { headers: { 'x-dream-pass': store.settings.pass || '' }, cache: 'no-store' });
    const j = await r.json();
    ui.aiKey = Boolean(j.ai);
    ui.ai = Boolean(j.ai && j.pass);
  } catch { ui.ai = false; ui.aiKey = false; }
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
    if (!r.ok) throw new Error(`http ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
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

const preview = $('#preview-audio');
function playPreview(seed) {
  stopRehearsal();
  if (!preview.paused && preview.dataset.seed === String(seed)) { freeAudio(preview); return; }
  freeAudio(preview);
  playbackSession();
  preview.dataset.seed = String(seed);
  preview.src = wavUrl(previewTrack(seed));
  preview.play().catch(() => {});
}

// Rehearse: the voice reads the scene while the sound repeats under it.
const bed = $('#bed-audio');
let rehearsal = 0;
function startRehearsal() {
  const p = tonightPlan();
  if (!p) return;
  freeAudio(preview);
  const token = ++rehearsal;
  playbackSession();
  bed.src = wavUrl(rehearsalBed(p.seed));
  bed.play().catch(() => {});
  ui.rehearsing = true;
  ui.readingIdx = -1;
  const parts = sentences(p.scene);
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

// Start sleep: one WAV, one <audio>. The cue times are inside the file.
const sleepAudio = $('#sleep-audio');
let sleep = null;
function startSleep() {
  const p = tonightPlan();
  if (!p) return;
  stopRehearsal();
  freeAudio(preview);
  const demo = Boolean(store.settings.demo);
  const t = sleepTrack(p.seed, { demo, delayMin: store.settings.delayMin });
  playbackSession();
  sleepAudio.src = wavUrl(t);
  sleep = { planId: p.id, starts: t.starts, duration: t.durationSec, demo, done: false, paused: false, stopping: false };
  const playing = sleepAudio.play();
  p.sleptAt = Date.now();
  save();
  if ('mediaSession' in navigator && window.MediaMetadata) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: p.title, artist: 'Dream', artwork: [{ src: 'icon-512.png', sizes: '512x512', type: 'image/png' }] });
  }
  $('#sleep-view').hidden = false;
  renderSleep();
  if (playing) playing.catch(() => { if (sleep) { sleep.paused = true; renderSleep(); } });
  track('sleep-start', { demo, delay: demo ? 0 : store.settings.delayMin });
}
function stopSleep() {
  if (sleep) sleep.stopping = true;
  freeAudio(sleepAudio);
  sleep = null;
  $('#sleep-view').hidden = true;
  $('#sleep-view').innerHTML = '';
}
function renderSleep() {
  const v = $('#sleep-view');
  if (!sleep) return;
  const p = planById(sleep.planId);
  if (sleep.done) {
    v.innerHTML = `<p class="s-title">${esc(p?.title)}</p>
      <div class="s-mid"><p class="s-clock" style="font-size:44px">Good morning</p></div>
      <button class="btn primary" data-act="sleep-morning">${icon('sun', 'ic sm')} Tell me the dream</button>
      <button class="btn second" data-act="sleep-close" style="margin-top:10px">Close</button>`;
    return;
  }
  v.innerHTML = `<p class="s-title">${esc(p?.title)}</p>
    <div class="s-mid">
      <div><p class="s-label" id="s-label">Sound in</p><p class="s-clock" id="s-clock">${fmt(sleep.starts[0])}</p></div>
      <div class="timeline"><div class="base"></div><div class="done" id="tl-done"></div>
        ${sleep.starts.map((s, i) => `<i class="cue" data-i="${i}" style="left:${(s / sleep.duration) * 100}%"></i>`).join('')}
        <div class="now" id="tl-now" style="left:0"></div></div>
    </div>
    ${sleep.paused ? `<button class="btn primary" data-act="sleep-resume">${icon('play', 'ic sm')} Play</button>` : ''}
    <button class="btn second" data-act="sleep-stop" style="margin-top:10px">${icon('stop', 'ic sm')} Stop</button>`;
  tick();
}
function tick() {
  if (!sleep || sleep.done) return;
  const t = sleepAudio.currentTime || 0;
  const next = sleep.starts.find((s) => s > t);
  const label = $('#s-label');
  const clock = $('#s-clock');
  if (!label) return;
  if (next === undefined) { label.textContent = 'Ends in'; clock.textContent = fmt(sleep.duration - t); }
  else { label.textContent = t < sleep.starts[0] ? 'Sound in' : 'Next sound in'; clock.textContent = fmt(next - t); }
  const pct = `${Math.min(100, (t / sleep.duration) * 100)}%`;
  $('#tl-done').style.width = pct;
  $('#tl-now').style.left = pct;
  document.querySelectorAll('.timeline .cue').forEach((c) => c.classList.toggle('past', sleep.starts[Number(c.dataset.i)] <= t));
}
sleepAudio.addEventListener('timeupdate', tick);
sleepAudio.addEventListener('ended', () => {
  if (!sleep) return;
  sleep.done = true;
  track('sleep-done', { demo: sleep.demo });
  renderSleep();
  const u = sleepAudio.src;
  sleepAudio.removeAttribute('src');
  if (u.startsWith('blob:')) URL.revokeObjectURL(u);
});
sleepAudio.addEventListener('pause', () => { if (sleep && !sleep.done && !sleep.stopping && !sleepAudio.ended && !sleep.paused) { sleep.paused = true; renderSleep(); } });
sleepAudio.addEventListener('play', () => { if (sleep && sleep.paused) { sleep.paused = false; renderSleep(); } });

// ---------- speech to text, typing always works ----------
function startRecording(target) {
  if (!SR || ui.rec) return;
  const max = target === 'morning' ? 120 : 60;
  const current = target === 'morning' ? ui.morningText : ui.sceneDraft;
  const rec = { target, max, base: current.trim() ? `${current.trim()} ` : '', session: '', startedAt: Date.now(), active: true, r: new SR() };
  ui.rec = rec;
  ui.recNote = '';
  const r = rec.r;
  r.lang = navigator.language || 'en-US';
  r.continuous = true;
  r.interimResults = true;
  r.onresult = (e) => {
    let s = '';
    for (let i = 0; i < e.results.length; i++) s += e.results[i][0].transcript;
    rec.session = s;
    setText(target, rec.base + s);
  };
  r.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      ui.recNote = 'The microphone is blocked. Type it instead.';
      rec.active = false;
    }
  };
  r.onend = () => {
    rec.base = `${(rec.base + rec.session).trim()} `;
    rec.session = '';
    if (rec.active && Date.now() - rec.startedAt < max * 1000) {
      try { r.start(); return; } catch { /* fall through and finish */ }
    }
    finishRecording(rec);
  };
  try { r.start(); } catch { ui.rec = null; return; }
  rec.timer = setInterval(() => {
    const left = max - (Date.now() - rec.startedAt) / 1000;
    if (left <= 0) stopRecording();
    updateRecUi(left);
  }, 250);
  rerender();
  track('record-start', { target });
}
function stopRecording() {
  const rec = ui.rec;
  if (!rec) return;
  rec.active = false;
  try { rec.r.stop(); } catch { finishRecording(rec); }
  setTimeout(() => { if (ui.rec === rec) finishRecording(rec); }, 1500);
}
function finishRecording(rec) {
  if (ui.rec !== rec) return;
  clearInterval(rec.timer);
  ui.rec = null;
  rerender();
}
function setText(target, text) {
  if (target === 'morning') ui.morningText = text; else ui.sceneDraft = text;
  try { localStorage.setItem(DRAFT, JSON.stringify({ target, text, at: Date.now() })); } catch { /* keep going */ }
  const el = target === 'morning' ? $('#m-text') : $('#scene-input');
  if (el && el.value !== text) el.value = text;
  const btn = target === 'morning' ? $('[data-act="m-save"]') : $('[data-act="write"]');
  if (btn) btn.disabled = !text.trim();
}
function updateRecUi(left) {
  const ring = $('#ring-arc');
  if (ring && ui.rec) ring.style.strokeDashoffset = String(RING * (1 - left / ui.rec.max));
  const t = $('#rec-time');
  if (t) t.textContent = fmt(left);
}
const RING = 2 * Math.PI * 80;

// ---------- Tonight ----------
async function writeScene(input, { seed, fromDreamId, title } = {}) {
  ui.writing = true;
  renderTonight();
  const shown = Date.now();
  let out;
  try { out = await api('scene', { input, fromDream: Boolean(fromDreamId) }); }
  catch { out = localScene(input); }
  const wait = 600 - (Date.now() - shown); // keep the bar up long enough to read
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const plan = {
    id: uid(), createdAt: Date.now(), input, title: out.title || title || 'Tonight', scene: out.scene, source: out.source,
    seed: seed ?? hashString(out.scene), fromDreamId: fromDreamId || null, sleptAt: null,
  };
  store.plans.unshift(plan);
  store.tonight = plan.id;
  save();
  ui.writing = false;
  if (!fromDreamId) { ui.sceneDraft = ''; clearDraft('scene'); }
  renderTonight();
  track('scene-written', { source: plan.source, again: Boolean(fromDreamId) });
}
function clearDraft(target) {
  try { const d = JSON.parse(localStorage.getItem(DRAFT)); if (!d || d.target === target) localStorage.removeItem(DRAFT); } catch { localStorage.removeItem(DRAFT); }
}
function dreamAgain(id) {
  const d = dreamById(id);
  if (!d) return;
  track('dream-again');
  go('tonight');
  writeScene(d.transcript, { seed: d.seed, fromDreamId: d.id, title: d.title });
}

function renderTonight() {
  const el = $('#tonight');
  if (ui.writing) {
    el.innerHTML = '<div class="loading"><div class="track-bar"></div><p>Writing your scene</p></div>';
    return;
  }
  const p = tonightPlan();
  if (!p) {
    const past = store.dreams.slice(0, 6);
    const recOn = ui.rec?.target === 'scene';
    el.innerHTML = `<div class="stack">
        <div class="field${SR ? ' has-mic' : ''}">
          <textarea id="scene-input" rows="6" placeholder="A place, a person, a problem" aria-label="Your scene">${esc(ui.sceneDraft)}</textarea>
          ${SR ? `<button class="mic${recOn ? ' on' : ''}" data-act="scene-mic" aria-label="${recOn ? 'Stop dictating' : 'Dictate'}">${icon(recOn ? 'stop' : 'mic', 'ic sm')}</button>` : ''}
        </div>
        ${ui.recNote ? `<p class="muted">${esc(ui.recNote)}</p>` : ''}
        <button class="btn primary" data-act="write" ${ui.sceneDraft.trim() ? '' : 'disabled'}>Write my scene</button>
      </div>
      ${past.length ? `<div class="gap-lg"><p class="label">Dream again</p><ul class="list">${past.map((d) => `<li>
        <button class="list-row" data-act="again" data-id="${d.id}">
          <span class="date">${esc(shortDate(d.createdAt))}</span>
          <span class="row-main"><span class="row-title">${esc(d.title)}</span></span>
          ${icon('again', 'ic sm chev')}
        </button></li>`).join('')}</ul></div>` : ''}`;
    return;
  }
  const s = store.settings;
  el.innerHTML = `<div class="scene-head">
      <button class="play" data-act="preview" data-seed="${p.seed}" aria-label="Play the sound">${icon('play')}</button>
      ${waveSvg(p.seed)}
    </div>
    <h2 class="scene-title">${esc(p.title)}</h2>
    <p class="scene-text${ui.rehearsing ? ' reading' : ''}" id="scene-text">${sentences(p.scene).map((t, i) => `<span data-i="${i}" class="${i === ui.readingIdx ? 'now' : ''}">${esc(t)} </span>`).join('')}</p>
    ${p.source === 'local' ? '<span class="source">Template scene made on this phone, no AI</span>' : ''}
    <div class="row-actions gap-lg">
      <button class="btn second" data-act="rehearse">${icon(ui.rehearsing ? 'stop' : 'play', 'ic sm')} ${ui.rehearsing ? 'Stop' : 'Rehearse'}</button>
    </div>
    <div class="gap-lg">
      <div class="settings-row"${s.demo ? ' hidden' : ''}><span class="name">Sound starts after</span>
        <div class="stepper"><button data-act="less" aria-label="Shorter">&minus;</button><output id="delay">${s.delayMin} min</output><button data-act="more" aria-label="Longer">+</button></div></div>
      <label class="settings-row"><span class="name">Demo speed</span><span class="switch"><input type="checkbox" id="demo" ${s.demo ? 'checked' : ''}><span></span></span></label>
    </div>
    <button class="btn primary gap-lg" data-act="start">${icon('moon', 'ic sm')} Start sleep</button>
    <button class="link" data-act="new-scene">New scene</button>`;
}

// ---------- Morning ----------
async function saveMorning() {
  const text = ui.morningText.trim();
  if (!text) return;
  if (ui.rec) { ui.rec.active = false; try { ui.rec.r.abort(); } catch { /* none */ } finishRecording(ui.rec); }
  const p = lastNightPlan();
  const d = {
    id: uid(), createdAt: Date.now(), transcript: text, planId: p?.id || null,
    seed: p ? p.seed : hashString(text), title: firstWords(text, 6),
    tags: null, verdict: null, verdictBy: null, evidence: '', analysis: 'pending',
  };
  store.dreams.unshift(d);
  if (!save()) { store.dreams.shift(); return; } // the entry is on the phone before any AI call
  clearDraft('morning');
  ui.morningText = '';
  ui.morningId = d.id;
  renderMorning();
  track('dream-saved', { linked: Boolean(p) });
  await analyze(d.id);
}
async function analyze(id) {
  const d = dreamById(id);
  if (!d) return;
  const p = planById(d.planId);
  let out;
  try {
    out = await api('analyze', { transcript: d.transcript, scene: p ? `${p.input}\n\n${p.scene}` : '' });
    if (out.evidence && !d.transcript.includes(out.evidence)) out.evidence = closestLine(d.transcript, out.evidence);
  } catch { out = localAnalysis(d.transcript, p); }
  const cur = dreamById(id);
  if (!cur) return;
  cur.tags = out.tags;
  cur.evidence = out.evidence || '';
  if (out.title && out.source === 'ai') cur.title = out.title;
  if (cur.verdictBy !== 'you') { cur.verdict = p ? out.verdict || null : null; cur.verdictBy = cur.verdict ? 'ai' : null; }
  cur.analysis = out.source;
  save();
  rerender();
}
function setVerdict(id, v) {
  const d = dreamById(id);
  if (!d) return;
  const was = d.verdict;
  d.verdict = v;
  d.verdictBy = 'you';
  save();
  rerender();
  track('verdict', { verdict: v, changed: Boolean(was && was !== v) });
}

function entryView(d) {
  const p = planById(d.planId);
  if (d.analysis === 'pending') {
    return `<div class="entry stack"><p class="transcript">${esc(d.transcript)}</p>
      <div class="loading"><div class="track-bar"></div><p>Reading your dream</p></div></div>`;
  }
  const t = d.tags || {};
  const rows = [['person', t.people], ['pin', t.places], ['heart', t.feelings], ['cube', t.objects]].filter(([, v]) => v && v.length);
  return `<div class="entry stack">
    <p class="transcript">${esc(d.transcript)}</p>
    ${rows.length ? `<div class="tags">${rows.map(([ic, v]) => `<div class="tag-row">${icon(ic, 'ic sm')}<p>${esc(v.join(', '))}</p></div>`).join('')}</div>` : ''}
    ${d.analysis === 'local' ? '<span class="source">Keyword tags found on this phone, no AI</span>' : ''}
    ${p ? `<div class="gap-lg"><p class="label">Did the scene show up?</p>
      <div class="seg" role="group" aria-label="Did the scene show up?">${['yes', 'partly', 'no'].map((v) => `<button data-act="verdict" data-id="${d.id}" data-v="${v}" aria-pressed="${d.verdict === v}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</div>
      ${d.evidence ? `<p class="quote">${esc(d.evidence)}</p>` : ''}</div>` : ''}
  </div>`;
}

function renderMorning() {
  const el = $('#morning');
  const d = ui.morningId && dreamById(ui.morningId);
  if (d) {
    el.innerHTML = `${entryView(d)}<button class="btn primary gap-lg" data-act="m-done">Done</button>`;
    return;
  }
  const p = lastNightPlan();
  const on = ui.rec?.target === 'morning';
  el.innerHTML = `${p ? `<div class="last-night">${waveSvg(p.seed, 16)}<span>${esc(p.title)}</span></div>` : ''}
    ${SR ? `<div class="rec-wrap">
      <button class="rec${on ? ' on' : ''}" data-act="rec" aria-label="${on ? 'Stop recording' : 'Record'}">
        ${on ? `<svg class="ring" viewBox="0 0 166 166"><circle id="ring-arc" cx="83" cy="83" r="80" stroke-dasharray="${RING}" stroke-dashoffset="0"/></svg>` : ''}
        ${icon(on ? 'stop' : 'mic')}
      </button>
      <div class="rec-time" id="rec-time">${on ? fmt(ui.rec.max - (Date.now() - ui.rec.startedAt) / 1000) : ''}</div>
    </div>` : ''}
    ${ui.recNote ? `<p class="muted">${esc(ui.recNote)}</p>` : ''}
    <div class="stack${SR ? '' : ' gap-lg'}">
      <div class="field"><textarea id="m-text" rows="6" placeholder="${SR ? 'Or type it' : 'What did you dream?'}" aria-label="Your dream">${esc(ui.morningText)}</textarea></div>
      <button class="btn primary" data-act="m-save" ${ui.morningText.trim() ? '' : 'disabled'}>Save</button>
    </div>`;
}

// ---------- Journal ----------
function mark(v) {
  if (!v) return '';
  const inner = v === 'yes' ? '<circle cx="9" cy="9" r="7" fill="currentColor"/>'
    : v === 'partly' ? '<circle cx="9" cy="9" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M9 2.75a6.25 6.25 0 0 1 0 12.5Z" fill="currentColor"/>'
      : '<circle cx="9" cy="9" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/>';
  return `<svg class="mark" viewBox="0 0 18 18" role="img" aria-label="${v}">${inner}</svg>`;
}
export function journalStats(dreams) {
  const judged = dreams.filter((d) => d.planId && d.verdict);
  const score = judged.reduce((s, d) => s + (d.verdict === 'yes' ? 1 : d.verdict === 'partly' ? 0.5 : 0), 0);
  const counts = new Map();
  for (const d of dreams) {
    const seen = new Set(Object.values(d.tags || {}).flat().map((x) => x.toLowerCase()));
    seen.forEach((x) => counts.set(x, (counts.get(x) || 0) + 1));
  }
  const recurring = [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
  return { nights: judged.length, hitRate: judged.length ? score / judged.length : null, recurring };
}
function renderJournal() {
  const el = $('#journal');
  const ds = store.dreams;
  if (!ds.length) {
    el.innerHTML = `<button class="btn second" data-act="go-morning">${icon('mic', 'ic sm')} Record a dream</button>`;
    return;
  }
  const { nights, hitRate, recurring } = journalStats(ds);
  const stats = [];
  if (hitRate !== null) stats.push(`<div class="panel"><p class="label">Hit rate</p><div class="figure" id="hit-rate">${Math.round(hitRate * 100)}%</div><div class="figure-sub">${nights} ${nights === 1 ? 'night' : 'nights'}</div></div>`);
  if (recurring.length) stats.push(`<div class="panel"><p class="label">Recurring</p><ul class="recur" id="recurring">${recurring.map(([t, n]) => `<li><span>${esc(t)}</span><b>${n}</b></li>`).join('')}</ul></div>`);
  el.innerHTML = `${stats.length ? `<div class="stats">${stats.join('')}</div>` : ''}
    <ul class="list${stats.length ? ' gap-lg' : ''}" id="dream-list">${ds.map((d) => {
      const t = d.tags || {};
      const sub = [...(t.places || []), ...(t.people || []), ...(t.objects || [])].slice(0, 4).join(', ');
      const open = ui.openId === d.id;
      const p = planById(d.planId);
      return `<li>
        <button class="list-row" data-act="open" data-id="${d.id}" aria-expanded="${open}">
          <span class="date">${esc(shortDate(d.createdAt))}</span>
          <span class="row-main"><span class="row-title" style="display:block">${esc(d.title)}</span>${sub ? `<span class="row-sub" style="display:block">${esc(sub)}</span>` : ''}</span>
          ${mark(d.verdict)}
        </button>
        ${open ? `${entryView(d)}
          ${p ? `<details class="scene-fold"><summary>${icon('chev', 'ic sm')} Scene: ${esc(p.title)}</summary><p>${esc(p.scene)}</p></details>` : ''}
          <div class="scene-head" style="padding:12px 0 6px">
            <button class="play" data-act="preview" data-seed="${d.seed}" aria-label="Play its sound">${icon('play')}</button>${waveSvg(d.seed)}
          </div>
          <button class="btn second" data-act="again" data-id="${d.id}" style="margin:12px 0 24px">${icon('again', 'ic sm')} Dream this again</button>` : ''}
      </li>`;
    }).join('')}</ul>`;
}

// ---------- settings ----------
function applyTheme() {
  const dark = store.settings.theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? '#0d0e10' : '#f6f6f4'));
}
function openSettings() {
  const s = $('#sheet');
  const status = ui.ai ? 'On' : ui.aiKey ? 'Needs passcode' : 'Off, templates on this phone';
  s.innerHTML = `<div class="sheet-card" role="dialog" aria-modal="true" aria-label="Settings">
    <div class="sheet-head"><h2>Settings</h2><button class="icon-btn" data-act="close-sheet" aria-label="Close">${icon('close')}</button></div>
    <label class="settings-row"><span class="name">Dark mode</span><span class="switch"><input type="checkbox" id="dark" ${store.settings.theme === 'dark' ? 'checked' : ''}><span></span></span></label>
    <div class="settings-row"><span class="name">AI</span><span class="muted" id="ai-status">${status}</span></div>
    ${ui.aiKey && !ui.ai ? `<div class="stack" style="padding:14px 0"><input type="password" id="pass" placeholder="Passcode" autocomplete="off" aria-label="Passcode"><button class="btn second" data-act="save-pass">Unlock AI</button></div>` : ''}
    <p>Your dreams and scenes stay on this phone. When AI is on, the words you write or say go to Claude to write the scene and read the dream. Visits and button taps are counted with Umami, without any dream text.</p>
  </div>`;
  s.hidden = false;
}

// ---------- navigation and events ----------
function go(tab) {
  if (ui.rec && tab !== ui.tab) stopRecording();
  if (tab !== 'tonight') stopRehearsal();
  ui.tab = tab;
  document.querySelectorAll('.screen').forEach((s) => { s.hidden = s.dataset.screen !== tab; });
  document.querySelectorAll('.tab').forEach((b) => { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('#screen-title').textContent = TITLES[tab];
  rerender();
  window.scrollTo(0, 0);
}
function rerender() {
  if (ui.tab === 'tonight') renderTonight();
  else if (ui.tab === 'morning') renderMorning();
  else renderJournal();
}

document.addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (tab) { go(tab.dataset.tab); return; }
  const b = e.target.closest('[data-act]');
  if (!b) {
    if (e.target.id === 'sheet') $('#sheet').hidden = true;
    return;
  }
  const act = b.dataset.act;
  const id = b.dataset.id;
  switch (act) {
    case 'write': if (ui.rec) stopRecording(); if (ui.sceneDraft.trim()) writeScene(ui.sceneDraft.trim()); break;
    case 'scene-mic': if (ui.rec) stopRecording(); else startRecording('scene'); break;
    case 'again': dreamAgain(id); break;
    case 'preview': playPreview(Number(b.dataset.seed)); break;
    case 'rehearse': if (ui.rehearsing) stopRehearsal(); else startRehearsal(); break;
    case 'less': case 'more': {
      const v = store.settings.delayMin + (act === 'more' ? 5 : -5);
      store.settings.delayMin = Math.min(45, Math.max(5, v));
      save();
      $('#delay').textContent = `${store.settings.delayMin} min`;
      break;
    }
    case 'start': startSleep(); break;
    case 'new-scene': stopRehearsal(); store.tonight = null; save(); renderTonight(); break;
    case 'sleep-stop': case 'sleep-close': stopSleep(); break;
    case 'sleep-resume': sleepAudio.play().catch(() => {}); break;
    case 'sleep-morning': stopSleep(); go('morning'); break;
    case 'rec': if (ui.rec) stopRecording(); else startRecording('morning'); break;
    case 'm-save': saveMorning(); break;
    case 'm-done': ui.morningId = null; go('journal'); break;
    case 'verdict': setVerdict(id, b.dataset.v); break;
    case 'open': ui.openId = ui.openId === id ? null : id; renderJournal(); break;
    case 'go-morning': go('morning'); break;
    case 'close-sheet': $('#sheet').hidden = true; break;
    case 'save-pass': {
      store.settings.pass = $('#pass').value.trim();
      save();
      checkAi().then(openSettings);
      break;
    }
    default: break;
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'scene-input') setText('scene', e.target.value);
  if (e.target.id === 'm-text') setText('morning', e.target.value);
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'demo') { store.settings.demo = e.target.checked; save(); renderTonight(); }
  if (e.target.id === 'dark') { store.settings.theme = e.target.checked ? 'dark' : 'light'; save(); applyTheme(); }
});
$('#open-settings').addEventListener('click', openSettings);

// ---------- start ----------
(function init() {
  const m = location.hash.match(/^#k=(.+)$/);
  if (m) {
    store.settings.pass = decodeURIComponent(m[1]);
    save();
    history.replaceState(null, '', location.pathname + location.search);
  }
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT));
    if (d?.text) { if (d.target === 'morning') ui.morningText = d.text; else ui.sceneDraft = d.text; }
  } catch { /* no draft */ }
  applyTheme();
  navigator.storage?.persist?.().catch?.(() => {});
  const p = lastNightPlan();
  const morningDue = p?.sleptAt && Date.now() - p.sleptAt > 3600 * 1000 && !store.dreams.some((d) => d.planId === p.id);
  go(morningDue || ui.morningText ? 'morning' : 'tonight');
  checkAi().then(() => {
    store.dreams.filter((d) => d.analysis === 'pending').forEach((d) => analyze(d.id));
  });
  window.speechSynthesis?.getVoices();
})();
