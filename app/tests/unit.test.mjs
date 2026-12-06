// Unit tests for the parts of the app that hold no DOM and make no calls:
// the store on the phone and the server limits. Run with: npm run test:unit
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { KEY, OLD_KEY, BACKUP_PREFIX, readStore, openStore, emptyStore, backupKey } from '../web/store.js';
import { windowLimit, dayLimit, readBody, readJson, passMatches, staticFile } from '../server/parts.mjs';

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

// ---------- server parts (F8, F10, F11, F15) ----------
test('server: a window limit counts per address and forgets after the window', () => {
  const l = windowLimit(1000, 2);
  l.add('a', 0); l.add('a', 10);
  assert.equal(l.full('a', 20), true);
  assert.equal(l.full('b', 20), false, 'another address has its own count');
  assert.equal(l.full('a', 1005), false, 'the first call left the window');
});

test('server: a day limit starts again on the next UTC day', () => {
  const d = dayLimit(2);
  const t = Date.UTC(2026, 11, 5, 23, 0);
  d.add(t); d.add(t);
  assert.equal(d.full(t), true);
  assert.equal(d.full(t + 2 * 3_600_000), false);
});

test('server: a body larger than the limit is a 413, and bad JSON is a 400', async () => {
  const req = (parts) => {
    const r = Object.assign(new EventEmitter(), { destroy() {} });
    setImmediate(() => { for (const p of parts) r.emit('data', Buffer.from(p)); r.emit('end'); });
    return r;
  };
  await assert.rejects(readBody(req(['12345', '67890']), 8), { status: 413 });
  assert.equal((await readBody(req(['1234']), 8)).toString(), '1234');
  await assert.rejects(readJson(req(['{bad'])), { status: 400 });
  assert.deepEqual(await readJson(req([])), {});
  assert.deepEqual(await readJson(req(['{"a":1}'])), { a: 1 });
});

test('server: the passcode check fails closed', () => {
  assert.equal(passMatches('x', ''), false, 'no passcode set means no match');
  assert.equal(passMatches('', ''), false);
  assert.equal(passMatches('abc', 'abc'), true);
  assert.equal(passMatches('abd', 'abc'), false);
  assert.equal(passMatches(undefined, 'abc'), false);
});

test('server: static paths stay inside the web folder (F15)', () => {
  const root = '/srv/web';
  assert.equal(staticFile(root, 'index.html'), '/srv/web/index.html');
  assert.equal(staticFile(root, 'words/a.wav'), '/srv/web/words/a.wav');
  assert.equal(staticFile(root, '../web-old/x.js'), null, 'a folder next to it with the same start');
  assert.equal(staticFile(root, '../../etc/passwd'), null);
  assert.equal(staticFile(root, '/etc/passwd'), '/srv/web/etc/passwd', 'a leading slash stays inside');
  assert.equal(staticFile('web', 'app.js'), path.resolve('web/app.js'), 'a relative folder works too');
});
