// The store on the phone is one JSON object in localStorage. Reading it never
// loses data: text that this version cannot read in full is kept as a backup
// copy under its own key before the app saves anything over it, and the store
// of the first version is moved to the current shape.
// No DOM here, so the unit tests run it in Node.

export const KEY = 'dream.v2';
export const OLD_KEY = 'dream.v1';
export const BACKUP_PREFIX = 'dream.backup.';
const ANSWERS = ['yes', 'partly', 'no', 'none'];
const TAG_KEYS = ['people', 'places', 'feelings', 'objects'];

export function emptyStore() {
  return { v: 2, settings: { theme: 'light', demo: false, delayMin: 15, pass: '' }, selected: null, scenes: [], nights: [] };
}

const isObj = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const num = (x, d = null) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x) => (typeof x === 'string' ? x : '');

// FNV-1a, 32 bit, as 8 hex digits. The same text always gets the same backup
// key, so opening the app again does not add another copy.
export function textHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
export const backupKey = (raw) => BACKUP_PREFIX + textHash(raw);

function parse(raw) { try { return JSON.parse(raw); } catch { return undefined; } }

function tagsOf(t) {
  if (!isObj(t)) return null;
  const out = {};
  for (const k of TAG_KEYS) out[k] = Array.isArray(t[k]) ? t[k].filter((x) => typeof x === 'string') : [];
  return out;
}

// Keeps a current (v2) store usable: every list is a list and every night has
// the fields the screens read. Items that are not objects cannot be kept, so
// the result says so and the caller keeps the raw text as a backup.
export function normalize(s) {
  let dropped = false;
  const list = (x) => {
    if (x === undefined) return [];
    if (!Array.isArray(x)) { dropped = true; return []; }
    const ok = x.filter(isObj);
    if (ok.length !== x.length) dropped = true;
    return ok;
  };
  const base = emptyStore();
  const store = {
    ...s,
    v: 2,
    settings: { ...base.settings, ...(isObj(s.settings) ? s.settings : {}) },
    selected: typeof s.selected === 'string' ? s.selected : null,
    scenes: list(s.scenes),
    nights: list(s.nights).filter((n) => {
      if (typeof n.id === 'string' && n.id) return true;
      dropped = true;
      return false;
    }),
  };
  for (const n of store.nights) {
    n.clips = list(n.clips);
    if (n.kind !== 'night' && n.kind !== 'free') n.kind = n.sleptAt ? 'night' : 'free';
    n.createdAt = num(n.createdAt, num(n.sleptAt, 0));
    if (n.answer !== null && n.answer !== undefined && !ANSWERS.includes(n.answer)) { n.answer = null; dropped = true; }
  }
  return { store, dropped };
}

// The first version kept plans (the scene for a night) and dreams (the morning
// text) apart. Each dream becomes one entry, joined to its night when the plan
// was slept on. Migrated nights are closed, so none of them opens again.
export function fromV1(old) {
  const store = emptyStore();
  if (isObj(old.settings)) store.settings = { ...store.settings, ...old.settings };
  const plans = new Map((Array.isArray(old.plans) ? old.plans : []).filter(isObj).map((p) => [p.id, p]));
  const dreams = (Array.isArray(old.dreams) ? old.dreams : []).filter(isObj);
  dreams.forEach((d, i) => {
    const p = d.planId ? plans.get(d.planId) : null;
    const sleptAt = p ? num(p.sleptAt) : null;
    const at = num(d.createdAt, sleptAt || 0);
    const text = str(d.transcript);
    store.nights.push({
      id: str(d.id) || `v1-${i}-${textHash(text)}`,
      kind: sleptAt ? 'night' : 'free',
      createdAt: at, sleptAt, sceneId: null,
      anchor: sleptAt ? str(p.title) : '', scene: sleptAt ? str(p.scene) : '',
      seed: num(d.seed, null) ?? (p ? num(p.seed, null) : null) ?? parseInt(textHash(text), 16),
      answer: sleptAt && ANSWERS.includes(d.verdict) ? d.verdict : null,
      answeredAt: sleptAt && d.verdict ? at : null, closedAt: sleptAt ? at : null,
      clips: [], typed: text, tags: tagsOf(d.tags), evidence: str(d.evidence), title: str(d.title),
      analysis: d.tags ? 'ai' : null,
    });
  });
  store.nights.sort((a, b) => (b.sleptAt || b.createdAt) - (a.sleptAt || a.createdAt));
  return store;
}

// Reads the saved text. Returns the store to use, a backup to write before the
// first save (null when nothing would be lost) and where the store came from.
export function readStore(raw, oldRaw = null) {
  if (raw === null || raw === undefined) {
    if (oldRaw === null || oldRaw === undefined) return { store: emptyStore(), backup: null, from: 'new' };
    const old = parse(oldRaw);
    // The old key is left as it is, so it is its own backup.
    if (isObj(old) && old.v === 1) return { store: fromV1(old), backup: null, from: 'v1' };
    return { store: emptyStore(), backup: null, from: 'new' };
  }
  const s = parse(raw);
  const backup = { key: backupKey(raw), raw };
  if (isObj(s) && s.v === 2) {
    const { store, dropped } = normalize(s);
    return { store, backup: dropped ? backup : null, from: 'v2' };
  }
  if (isObj(s) && s.v === 1) return { store: fromV1(s), backup, from: 'v1' };
  return { store: emptyStore(), backup, from: 'unreadable' };
}

// Loads the store through a Storage-like object. A backup that cannot be
// written (the phone is out of space) turns saving off, so the unread data is
// never overwritten; the screen says so.
export function openStore(ls) {
  let raw = null;
  let oldRaw = null;
  try { raw = ls.getItem(KEY); oldRaw = raw === null ? ls.getItem(OLD_KEY) : null; } catch { /* no storage */ }
  const out = readStore(raw, oldRaw);
  let canSave = true;
  if (out.backup) {
    try { if (ls.getItem(out.backup.key) !== out.backup.raw) ls.setItem(out.backup.key, out.backup.raw); }
    catch { canSave = false; }
  }
  return { ...out, canSave };
}

export function hasBackup(ls) {
  try {
    for (let i = 0; i < ls.length; i++) if (String(ls.key(i)).startsWith(BACKUP_PREFIX)) return true;
  } catch { /* no storage */ }
  return false;
}
