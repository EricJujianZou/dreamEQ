// Unit tests for the parts of the app that hold no DOM: the store on the
// phone. Run with: node --test tests/unit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { KEY, OLD_KEY, BACKUP_PREFIX, readStore, openStore, emptyStore, backupKey } from '../web/store.js';

// A Storage stand-in with an optional size limit, like localStorage.
function fakeStorage(init = {}, { full = false } = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (full) throw new DOMException('full', 'QuotaExceededError'); m.set(k, String(v)); },
    removeItem: (k) => m.delete(k),
    map: m,
  };
}
const night = (id, extra = {}) => ({ id, kind: 'night', createdAt: 1, sleptAt: 1, answer: 'yes', clips: [], typed: 'a boat', ...extra });

test('F3: no saved data gives an empty store and no backup', () => {
  const out = readStore(null);
  assert.deepEqual(out.store, emptyStore());
  assert.equal(out.backup, null);
});

test('F3: a good v2 store is read as it is, with no backup', () => {
  const s = { ...emptyStore(), nights: [night('a'), night('b', { kind: 'free', sleptAt: null })] };
  const out = readStore(JSON.stringify(s));
  assert.equal(out.backup, null);
  assert.deepEqual(out.store.nights.map((n) => n.id), ['a', 'b']);
});

test('F3: text that is not JSON is kept as a backup before any save', () => {
  const raw = '{"v":2,"nights":[{"id":"a"'; // cut short
  const ls = fakeStorage({ [KEY]: raw });
  const out = openStore(ls);
  assert.equal(out.from, 'unreadable');
  assert.equal(out.canSave, true);
  assert.deepEqual(out.store.nights, []);
  assert.equal(ls.getItem(backupKey(raw)), raw, 'the exact text is kept');
  assert.ok(backupKey(raw).startsWith(BACKUP_PREFIX));
  // Opening again does not add a second copy.
  openStore(ls);
  assert.equal([...ls.map.keys()].filter((k) => k.startsWith(BACKUP_PREFIX)).length, 1);
});

test('F3: a store from a newer version is kept, not overwritten', () => {
  const raw = JSON.stringify({ v: 3, nights: [night('x')] });
  const ls = fakeStorage({ [KEY]: raw });
  const out = openStore(ls);
  assert.equal(out.from, 'unreadable');
  assert.equal(ls.getItem(backupKey(raw)), raw);
});

test('F3: with no space for the backup, saving is turned off', () => {
  const raw = 'not json';
  const out = openStore(fakeStorage({ [KEY]: raw }, { full: true }));
  assert.equal(out.canSave, false);
  assert.ok(out.backup);
});

test('F3: a v2 store with broken items keeps the good nights and backs up the rest', () => {
  const raw = JSON.stringify({ v: 2, settings: { theme: 'dark' }, nights: [night('a'), 'junk', { kind: 'night' }, night('b', { clips: 'x', answer: 'maybe' })] });
  const ls = fakeStorage({ [KEY]: raw });
  const out = openStore(ls);
  assert.deepEqual(out.store.nights.map((n) => n.id), ['a', 'b']);
  assert.deepEqual(out.store.nights[1].clips, []);
  assert.equal(out.store.nights[1].answer, null);
  assert.equal(out.store.settings.theme, 'dark');
  assert.equal(out.store.settings.delayMin, 15, 'missing settings get their defaults');
  assert.equal(ls.getItem(backupKey(raw)), raw);
});

test('F3: the first version (v1) store is moved to the current shape', () => {
  const v1 = {
    v: 1,
    settings: { theme: 'dark', demo: true, delayMin: 20, pass: '' },
    tonight: 'p1',
    plans: [{ id: 'p1', title: 'Sea', scene: 'Waves on a beach.', seed: 7, sleptAt: 1000 }, { id: 'p2', title: 'Forest', scene: 'Trees.', seed: 8, sleptAt: null }],
    dreams: [
      { id: 'd1', createdAt: 5000, transcript: 'I was on a boat', planId: 'p1', seed: 7, title: 'I was on a boat', tags: { places: ['boat'], people: [] }, verdict: 'partly', evidence: 'boat' },
      { id: 'd2', createdAt: 9000, transcript: 'A free note', planId: null, seed: 9, title: 'A free note', tags: null, verdict: null },
    ],
  };
  // Under its own old key: the old key stays as it is, so no backup is needed.
  const ls = fakeStorage({ [OLD_KEY]: JSON.stringify(v1) });
  const out = openStore(ls);
  assert.equal(out.from, 'v1');
  assert.equal(out.backup, null);
  assert.equal(ls.getItem(OLD_KEY), JSON.stringify(v1));
  const [free, n] = out.store.nights;
  assert.equal(n.kind, 'night');
  assert.equal(n.sleptAt, 1000);
  assert.equal(n.anchor, 'Sea');
  assert.equal(n.answer, 'partly');
  assert.equal(n.typed, 'I was on a boat');
  assert.ok(n.closedAt, 'a moved night never opens again');
  assert.deepEqual(n.tags.places, ['boat']);
  assert.equal(free.kind, 'free');
  assert.equal(free.answer, null);
  assert.equal(free.typed, 'A free note');
  assert.equal(out.store.settings.delayMin, 20);
  // A v1 store saved under the v2 key is moved too, and its text is backed up.
  const raw = JSON.stringify(v1);
  const ls2 = fakeStorage({ [KEY]: raw });
  const out2 = openStore(ls2);
  assert.equal(out2.from, 'v1');
  assert.equal(out2.store.nights.length, 2);
  assert.equal(ls2.getItem(backupKey(raw)), raw);
});
