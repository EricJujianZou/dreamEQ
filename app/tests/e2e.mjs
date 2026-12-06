// End to end check of the three screens in demo speed, at 390 px, in headless
// Chromium. It starts its own servers: one with no keys (the fallbacks), one
// with a speech to text key that points at a mock ElevenLabs endpoint, one to
// test the limits (per address and per day) and one with the passcode switch on.
// Run: npm test in app/ (after npm install), or node app/tests/e2e.mjs.
// Playwright comes from app/node_modules (playwright-core, a dev dependency).
// Set PLAYWRIGHT to the path of another playwright-core index.mjs to use that
// one instead. Set DREAM_E2E_PORT to move the five ports (8827 to 8831 by default).
// It takes no screenshots. Widths are measured with scrollWidth.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleepPlan, parseWav, prepareWord, RATE } from '../web/sound.js';
import { PRESETS } from '../web/presets.js';
import { WEB_HEADERS } from '../server/parts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const PW = process.env.PLAYWRIGHT || 'playwright-core';
const { chromium } = await import(PW).catch((err) => {
  console.error(`Playwright did not load from ${PW}. Run "npm install" in app/, or set PLAYWRIGHT to the path of playwright-core's index.mjs. Then run "npx playwright-core install chromium" if no browser is installed.`);
  throw err;
});

const BASE = Number(process.env.DREAM_E2E_PORT || 8827);
const PORT_A = BASE; // speech to text key, mock ElevenLabs
const PORT_B = BASE + 1; // no keys
const PORT_MOCK = BASE + 2;
const PORT_C = BASE + 3; // keys, for the limits; no call reaches a provider
const PORT_D = BASE + 4; // keys, DREAM_REQUIRE_PASS=1
const PORT_E = BASE + 5; // its own word cache, capped at one file
const PASS = 'testpass';
const MOCK_TEXT = 'I was on the beach and my sister was there';
const ANY_FORM = 'Any form counts: a picture, a sound, a feeling, or you just knew.';
const W = 390;

const results = [];
const step = (name) => { results.push(name); console.log(`ok  ${name}`); };
const widths = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(150);
  }
}

// ---------- mock ElevenLabs speech to text (fails the first call) and mock OpenAI images ----------
const mockCalls = [];
const imageCalls = [];
let MOCK_JPEG = ''; // base64, drawn by the browser once it starts
const mock = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (req.url === '/v1/images/generations') {
      imageCalls.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      // A short wait, so the loading state can be seen.
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ created: 1, data: [{ b64_json: MOCK_JPEG }], usage: { input_tokens: 60, output_tokens: 1056, total_tokens: 1116 } }));
      }, 900);
      return;
    }
    const body = Buffer.concat(chunks).toString('latin1');
    const model = body.match(/name="model_id"\r\n\r\n([^\r]+)/)?.[1] || '';
    const file = body.match(/name="file"; filename="([^"]+)"/)?.[1] || '';
    mockCalls.push({ path: req.url, key: req.headers['xi-api-key'], model, file, bytes: body.length });
    res.writeHead(mockCalls.length === 1 ? 500 : 200, { 'content-type': 'application/json' });
    res.end(mockCalls.length === 1 ? '{"detail":"try later"}' : JSON.stringify({ text: MOCK_TEXT, language_code: 'eng' }));
  });
});
await new Promise((r) => mock.listen(PORT_MOCK, '127.0.0.1', r));

// ---------- the app servers ----------
const data = await mkdtemp(path.join(os.tmpdir(), 'dream-e2e-'));
const procs = [];
process.on('exit', () => procs.forEach((p) => p.kill()));
function startServer(port, extra) {
  const env = { ...process.env, ANTHROPIC_API_KEY: '', ELEVENLABS_API_KEY: '', OPENAI_API_KEY: '', DREAM_PASSCODE: '', DREAM_PORT: String(port), DREAM_STATIC: path.join(APP, 'web'), DREAM_DATA: data, ...extra };
  const p = spawn(process.execPath, [path.join(APP, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  p.stdout.on('data', (d) => { log += d; });
  p.stderr.on('data', (d) => { log += d; });
  p.log = () => log;
  procs.push(p);
  // A server that exits (EADDRINUSE) must not let the check talk to another run's server.
  return until(async () => {
    if (p.exitCode !== null) throw new Error(`server ${port} exited: ${log.slice(-200)}`);
    return fetch(`http://127.0.0.1:${port}/dream/api/health`).then((r) => r.ok).catch(() => false);
  }, 10000, `server ${port}`);
}
const KEYS = {
  ELEVENLABS_API_KEY: 'test-key', DREAM_STT_URL: `http://127.0.0.1:${PORT_MOCK}/v1/speech-to-text`,
  OPENAI_API_KEY: 'test-openai', DREAM_IMAGE_URL: `http://127.0.0.1:${PORT_MOCK}/v1/images/generations`,
};
await startServer(PORT_A, KEYS);
await startServer(PORT_B, {});
await startServer(PORT_C, KEYS);
await startServer(PORT_D, { ...KEYS, DREAM_REQUIRE_PASS: '1', DREAM_PASSCODE: PASS });
const A = `http://127.0.0.1:${PORT_A}/dream/`;
const B = `http://127.0.0.1:${PORT_B}/dream/`;
const C = `http://127.0.0.1:${PORT_C}/dream/`;
const D = `http://127.0.0.1:${PORT_D}/dream/`;

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
let failed = null;
// Every page runs under the same security headers as production (F13). Any
// line the browser logs about the policy fails the run at the end.
const cspErrors = [];
const watch = (c) => { c.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) cspErrors.push(m.text().slice(0, 200)); }); return c; };
// Rows in the clip store (voice clips and pictures) of one page.
const idbAll = (pg) => pg.evaluate(() => new Promise((res, rej) => {
  const r = indexedDB.open('dream-clips', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('clips', { keyPath: 'id' });
  r.onsuccess = () => { const q = r.result.transaction('clips').objectStore('clips').getAll(); q.onsuccess = () => { res(q.result.map((x) => ({ id: x.id, size: x.bytes.byteLength, mime: x.mime }))); r.result.close(); }; };
  r.onerror = () => rej(r.error);
}));
try {
  // A real JPEG for the mock OpenAI answer, drawn by the browser.
  const tmp = await browser.newPage();
  MOCK_JPEG = await tmp.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 256, 256);
    grad.addColorStop(0, '#1b2440');
    grad.addColorStop(1, '#6a7fa8');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 40; i++) { g.fillStyle = `hsl(${i * 9}, 40%, ${30 + (i % 5) * 8}%)`; g.beginPath(); g.arc((i * 37) % 256, (i * 71) % 256, 6 + (i % 7) * 3, 0, 7); g.fill(); }
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  });
  await tmp.close();
  assert.ok(Buffer.from(MOCK_JPEG, 'base64').length > 2000, 'the mock picture is a real JPEG');

  // ---------- API: keyed routes are closed without a key ----------
  for (const r of ['scene', 'analyze']) {
    const res = await fetch(`${B}api/${r}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dream-pass': PASS }, body: '{"anchor":"sea","transcript":"sea"}' });
    assert.equal(res.status, 503, `${r} without key`);
  }
  assert.equal((await fetch(`${B}api/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: Buffer.alloc(2000) })).status, 503, 'transcribe without key');
  // No passcode by default: a call with no header passes the gate (a tiny clip is
  // refused as empty, so nothing reaches the mock), and a stale passcode is ignored.
  assert.equal((await fetch(`${A}api/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: Buffer.alloc(100) })).status, 400, 'transcribe with no passcode passes the gate');
  assert.equal((await fetch(`${A}api/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm', 'x-dream-pass': 'old-pass' }, body: Buffer.alloc(100) })).status, 400, 'an old passcode is ignored');
  const picBody = JSON.stringify({ text: MOCK_TEXT });
  assert.equal((await fetch(`${B}api/picture`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: picBody })).status, 503, 'picture without key');
  assert.equal((await fetch(`${A}api/picture`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"  "}' })).status, 400, 'picture with no words, no passcode');
  assert.equal((await fetch(`${A}api/picture`)).status, 405, 'picture is POST only');
  assert.equal(imageCalls.length, 0, 'no call reached OpenAI');
  const hb = await (await fetch(`${B}api/health`)).json();
  assert.deepEqual([hb.ai, hb.stt, hb.pic], [false, false, false]);
  const ha = await (await fetch(`${A}api/health`)).json();
  assert.deepEqual([ha.ai, ha.stt, ha.pic, ha.pass, ha.capped], [false, true, true, true, false], 'with no passcode header the features are usable');
  assert.match(procs[0].log(), /pictures on \(gpt-image-2\.6-sunburst\), passcode off, 100 keyed calls a day, 20 an hour per address/, 'server A logs that pictures are on and the default limits');
  assert.match(procs[1].log(), /pictures off/, 'server B logs that pictures are off');

  // The passcode switch: DREAM_REQUIRE_PASS=1 brings back the 401.
  const tiny = (base, headers = {}) => fetch(`${base}api/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm', ...headers }, body: Buffer.alloc(100) });
  assert.equal((await tiny(D)).status, 401, 'with the switch on, no passcode is 401');
  assert.equal((await tiny(D, { 'x-dream-pass': 'wrong' })).status, 401, 'with the switch on, a wrong passcode is 401');
  assert.equal((await tiny(D, { 'x-dream-pass': PASS })).status, 400, 'with the switch on, the passcode passes the gate');
  const hd = await (await fetch(`${D}api/health`)).json();
  assert.deepEqual([hd.stt, hd.pass], [true, false]);
  assert.equal((await (await fetch(`${D}api/health`, { headers: { 'x-dream-pass': PASS } })).json()).pass, true);
  // Ten wrong passcodes from one address stop the checks from it for the hour,
  // on the health route too, so health cannot be used to guess.
  const guesser = { 'x-forwarded-for': '203.0.113.9' };
  for (let i = 0; i < 6; i++) assert.equal((await tiny(D, { ...guesser, 'x-dream-pass': `guess${i}` })).status, 401);
  for (let i = 6; i < 10; i++) assert.equal((await (await fetch(`${D}api/health`, { headers: { ...guesser, 'x-dream-pass': `guess${i}` } })).json()).pass, false);
  assert.equal((await tiny(D, { ...guesser, 'x-dream-pass': PASS })).status, 429, 'after 10 wrong passcodes the right one is refused too');
  assert.equal((await (await fetch(`${D}api/health`, { headers: { ...guesser, 'x-dream-pass': PASS } })).json()).pass, false);
  assert.equal((await tiny(D, { 'x-forwarded-for': '203.0.113.10', 'x-dream-pass': PASS })).status, 400, 'another address is not affected');
  step('keyed routes need no passcode by default; DREAM_REQUIRE_PASS=1 brings back the 401, and 10 wrong passcodes (on any route, health too) lock that address out');

  // Per address: 20 keyed calls an hour, 5 of them pictures. The address comes
  // from X-Forwarded-For, as nginx sets it. A refused call does not count.
  const from = (ip) => ({ 'x-forwarded-for': ip });
  for (let i = 0; i < 20; i++) assert.equal((await tiny(C, from('10.0.0.1'))).status, 400, `call ${i + 1} from one address`);
  const r21 = await tiny(C, from('10.0.0.1'));
  assert.equal(r21.status, 429, 'call 21 in an hour from one address');
  assert.match((await r21.json()).message, /20 an hour/);
  assert.equal((await tiny(C, from('10.0.0.2'))).status, 400, 'another address is not limited');
  const blankPic = (ip) => fetch(`${C}api/picture`, { method: 'POST', headers: { 'content-type': 'application/json', ...from(ip) }, body: '{"text":" "}' });
  for (let i = 0; i < 5; i++) assert.equal((await blankPic('10.0.0.3')).status, 400, `picture ${i + 1} from one address`);
  const p6 = await blankPic('10.0.0.3');
  assert.equal(p6.status, 429, 'picture 6 in an hour from one address');
  assert.match((await p6.json()).message, /5 an hour/);
  assert.equal((await tiny(C, from('10.0.0.3'))).status, 400, 'the same address can still transcribe');
  // Daily cap: 100 keyed calls for all visitors. 27 are used above.
  for (let i = 0; i < 72; i++) assert.equal((await tiny(C, from(`10.0.1.${i}`))).status, 400, `call ${28 + i} of the day`);
  const h99 = await (await fetch(`${C}api/health`)).json();
  assert.deepEqual([h99.stt, h99.pic, h99.capped], [true, true, false], 'still open after 99 calls');
  assert.equal((await tiny(C, from('10.0.1.200'))).status, 400, 'call 100 of the day');
  const over = await tiny(C, from('10.0.2.1'));
  assert.equal(over.status, 503, 'call 101 of the day');
  const overBody = await over.json();
  assert.equal(overBody.error, 'daily_cap');
  assert.match(overBody.message, /100 calls for today/);
  assert.equal((await blankPic('10.0.2.2')).status, 503, 'pictures stop at the cap too');
  const hc = await (await fetch(`${C}api/health`)).json();
  assert.deepEqual([hc.stt, hc.pic, hc.capped], [false, false, true], 'at the cap the health route reports the features as off');
  assert.equal(imageCalls.length + mockCalls.length, 0, 'no limit test reached a provider');
  assert.doesNotMatch(procs.map((p) => p.log()).join(''), /test-openai|test-key/, 'no key in the logs');
  step('per address: 20 keyed calls and 5 pictures an hour, then 429; for all visitors: 100 a day, then 503 daily_cap and the health route reports the features off');
  const word = await fetch(`${B}api/word?text=${encodeURIComponent('the sea')}`);
  assert.equal(word.status, 200);
  assert.equal(word.headers.get('content-type'), 'audio/wav');
  assert.equal(Buffer.from(await word.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');
  step('scene, analyze, transcribe and picture answer 503 with no key; the word endpoint returns a WAV; the start log says if pictures are on');

  // The word cache has a cap (F12): past it, a new word is still sent but not kept.
  const dataE = await mkdtemp(path.join(os.tmpdir(), 'dream-e2e-words-'));
  await startServer(PORT_E, { DREAM_DATA: dataE, DREAM_WORD_CACHE: '1' });
  const E = `http://127.0.0.1:${PORT_E}/dream/`;
  for (const w of ['the lake', 'the hill']) {
    const r = await fetch(`${E}api/word?text=${encodeURIComponent(w)}`);
    assert.equal(r.status, 200);
    assert.equal(Buffer.from(await r.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');
  }
  assert.equal((await readdir(path.join(dataE, 'words'))).length, 1, 'the word cache stops at its cap');
  await rm(dataE, { recursive: true, force: true });
  step('the word cache keeps at most DREAM_WORD_CACHE files and still answers past it');

  // ---------- Part 1: no keys, the phone fallbacks ----------
  const ctx = watch(await browser.newContext({ viewport: { width: W, height: 844 }, permissions: ['microphone'] }));
  // A stand-in for the phone's speech recognition, so the fallback text is predictable.
  await ctx.addInitScript(() => {
    class FakeSR {
      start() { window.__srStarts = (window.__srStarts || 0) + 1; this.t = setTimeout(() => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'I was walking by the sea' }], { isFinal: true })] }), 300); }
      stop() { clearTimeout(this.t); setTimeout(() => this.onend?.(), 30); }
      abort() { this.stop(); }
    }
    window.SpeechRecognition = FakeSR;
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const measure = async (screen) => {
    const w = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
    widths.push([screen, w]);
    assert.ok(w <= W, `${screen} is ${w}px wide`);
  };
  const store = () => page.evaluate(() => JSON.parse(localStorage.getItem('dream.v2')));
  const playing = () => page.evaluate(() => [...document.querySelectorAll('audio')].filter((a) => !a.paused).map((a) => `${a.id}:${a.src.slice(0, 5)}`));
  const idbClips = () => idbAll(page);
  const record = async (sel) => {
    await page.locator(sel).click();
    await until(() => page.locator(`${sel}.on`).count(), 5000, 'recording to start');
    await sleep(2200);
    await page.locator(sel).click();
  };

  const fontHosts = [];
  page.on('request', (r) => { if (/fonts\.(googleapis|gstatic)\.com/.test(r.url())) fontHosts.push(r.url()); });
  const first = await page.goto(B);
  await page.waitForLoadState('networkidle');
  // F13: the test server sends the production headers; nginx has the same list.
  const conf = await readFile(path.join(APP, 'deploy/nginx-dream.conf'), 'utf8');
  for (const [k, v] of Object.entries(WEB_HEADERS)) {
    assert.equal(first.headers()[k], v, `the page is served with ${k}`);
    assert.ok(conf.toLowerCase().includes(`add_header ${k} "${v}" always;`.toLowerCase()), `nginx sends the same ${k}`);
  }
  // F20: the fonts come from the app's own folder.
  const fams = await page.evaluate(() => document.fonts.ready.then(() => [...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')))].sort()));
  for (const f of ['Newsreader', 'Public Sans']) assert.ok(fams.includes(f), `${f} loads`);
  assert.deepEqual(fontHosts, [], 'no request to Google Fonts');
  assert.equal(await page.locator('main textarea, main input').count(), 0, 'Tonight opens on a list, not a text box');
  assert.equal(await page.locator('#preset-scenes .pick').count(), 8);
  assert.equal(await page.locator('#dock').isVisible(), false);
  await measure('Tonight list');
  await page.locator('#open-settings').click();
  assert.equal(await page.locator('#ai-status').textContent(), 'Templates on this phone');
  assert.equal(await page.locator('#stt-status').textContent(), 'Phone speech recognition');
  assert.equal(await page.locator('#pic-status').textContent(), 'Off');
  await page.locator('#demo').check({ force: true });
  await measure('Settings sheet');
  await page.locator('[data-act="close-sheet"]').click();
  step('Tonight opens on a pick list of 8 presets; settings label the fallbacks "Templates on this phone" and "Phone speech recognition"');

  // An empty journal says what to do and leads back to Tonight; it is never a blank page.
  await page.locator('.tab[data-tab="journal"]').click();
  assert.ok(await page.locator('#journal-empty').isVisible(), 'the empty journal shows a line and a button');
  assert.match(await page.locator('#journal').innerText(), /after you answer the morning question/);
  await measure('Empty journal');
  await page.locator('#journal-empty [data-act="to-tonight"]').click();
  assert.ok(await page.locator('#tonight').isVisible(), 'the button goes back to Tonight');
  step('the journal with no nights says what to do and has a button back to Tonight');

  // Night 1: one tap on a scene, one tap on Start sleep.
  await page.locator('[data-act="pick"][data-id="preset:sea"]').click();
  assert.ok(await page.locator('#dock [data-act="start"]').isVisible(), 'Start sleep shows after one tap');
  assert.equal(await page.locator('.dock-note').count(), 0, 'with no keys nothing leaves the phone, so no line about it');
  await measure('Tonight with a scene picked');
  await page.locator('[data-act="rehearse"]').click();
  await until(async () => (await playing()).some((p) => p.startsWith('bed-audio')), 5000, 'rehearsal bed');
  await page.locator('[data-act="rehearse"]').click();
  assert.deepEqual(await playing(), []);
  await page.locator('[data-act="start"]').click();
  await sleep(400);
  assert.deepEqual(await playing(), ['sleep-audio:blob:'], 'exactly one audio element plays, from one generated file');
  const n1 = (await store()).nights[0];
  assert.equal(n1.word, true, 'the spoken anchor word is in the track');

  // Decode the track the page is playing and check every cue onset.
  const b64 = await page.evaluate(async () => {
    const buf = new Uint8Array(await (await fetch(document.querySelector('#sleep-audio').src)).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const wav = parseWav(new Uint8Array(Buffer.from(b64, 'base64')));
  assert.equal(wav.rate, RATE);
  const seaWord = parseWav(new Uint8Array(await readFile(path.join(APP, 'web/words/sea.wav'))));
  const { times } = sleepPlan(PRESETS[0].seed, { demo: true, word: prepareWord(seaWord.samples, seaWord.rate) });
  const found = [];
  let quiet = 0;
  for (let i = 0; i < wav.samples.length; i++) {
    if (Math.abs(wav.samples[i]) * 32768 >= 1) { if (quiet >= 0.5 * RATE || i === quiet) found.push(i / RATE); quiet = 0; } else quiet++;
  }
  const duration = wav.samples.length / RATE;
  assert.equal(found.length, times.length, `cue count ${found.length} vs ${times.length}`);
  found.forEach((t, i) => assert.ok(Math.abs(t - times[i]) < 0.05, `cue ${i} at ${t.toFixed(3)} s, planned ${times[i]} s`));
  assert.ok(Math.abs(times[0] - 10) < 1e-9 && duration < 60, `demo delay 10 s and total ${duration.toFixed(1)} s`);
  step(`Start sleep plays one blob WAV; decoded cue onsets ${found.map((t) => t.toFixed(2)).join(', ')} s match the plan within 50 ms; track ${duration.toFixed(1)} s`);

  // One sleep screen: anchor, track line, record, the question.
  const sv = page.locator('#sleep-view');
  const state = () => page.locator('#nv-state').getAttribute('data-state');
  assert.ok(await sv.isVisible());
  assert.equal(await page.locator('.nv-anchor').textContent(), PRESETS[0].anchor);
  assert.equal(await state(), 'wait');
  assert.match(await page.locator('#nv-state').innerText(), /^Cues start at \d{1,2}:\d\d [AP]M$/);
  assert.equal(await sv.locator('.ask-q').textContent(), 'Did the sea show up?');
  assert.equal(await sv.locator('.ask-sub').textContent(), ANY_FORM, 'the line under the question says any form counts');
  assert.equal(await sv.locator('.ans').count(), 4);
  assert.equal(await sv.locator('.nv-rec').count(), 1);
  assert.doesNotMatch(await sv.innerText(), /asleep|\bREM\b|stage|detect|alarm/, 'no claim of sleep detection');
  await measure('Sleep screen');
  // The middle block stretches to fill the screen, so measure it at its own height.
  const fit = await sv.evaluate((el) => {
    const mid = el.querySelector('.nv-mid');
    mid.style.flex = 'none';
    const natural = el.lastElementChild.getBoundingClientRect().bottom + parseFloat(getComputedStyle(el).paddingBottom) - el.getBoundingClientRect().top;
    mid.style.flex = '';
    return [Math.round(natural), el.scrollHeight, el.clientHeight];
  });
  console.log(`sleep screen content ${fit[0]} px (scroll ${fit[1]} px) in a ${fit[2]} px tall viewport`);
  assert.ok(fit[0] <= fit[2] && fit[1] <= fit[2], 'the sleep screen fits without scrolling at 390 by 844');
  await record('#sleep-view .nv-rec');
  await until(async () => (await page.locator('.nv-dots i').count()) === 1, 8000, 'the fragment dot');
  assert.deepEqual(await playing(), ['sleep-audio:blob:'], 'the sleep track keeps playing after a recording');
  const clips1 = await idbClips();
  assert.equal(clips1.length, 1);
  assert.ok(clips1[0].size > 800, 'the clip audio is saved on the device');
  const c1 = (await store()).nights[0].clips[0];
  // F4: night clips are audio only, so the phone's speech recognition never starts in the night.
  assert.deepEqual([c1.kind, c1.text, c1.by, c1.audio], ['night', '', '', true]);
  assert.equal(await page.evaluate(() => window.__srStarts || 0), 0, 'no speech recognition for a night clip');
  step(`night capture saves the clip on the device (${clips1[0].size} bytes, ${clips1[0].mime}) and the track keeps playing`);

  // Play cue now moves the same track to its first cue.
  const audioAt = () => page.evaluate(() => document.querySelector('#sleep-audio').currentTime);
  await page.locator('[data-act="cue-now"]').click();
  await until(async () => (await state()) === 'cues', 5000, 'cues after Play cue now');
  const jumped = await audioAt();
  assert.ok(jumped >= times[0] - 0.3 && jumped < times[0] + 3, `jumped to ${jumped.toFixed(2)} s, first cue at ${times[0]} s`);
  assert.equal(await page.locator('[data-act="cue-now"]').count(), 0);
  assert.deepEqual(await playing(), ['sleep-audio:blob:']);
  // The track ends and the screen stays until an answer.
  await page.evaluate(() => { const a = document.querySelector('#sleep-audio'); a.currentTime = Math.max(0, a.duration - 0.4); });
  await until(async () => (await state()) === 'done', 8000, 'the track to finish');
  assert.equal(await page.locator('#nv-state').innerText(), 'Cues finished');
  assert.ok(await sv.isVisible(), 'the sleep screen stays after the track ends');
  assert.equal(await page.locator('[data-act="cue-now"]').count(), 1);
  step(`the sleep screen shows the anchor, "Cues start at" a clock time, Record and four answers; Play cue now jumps to ${jumped.toFixed(2)} s; the screen stays after the track ends`);

  await page.locator('[data-act="answer"][data-v="none"]').click();
  assert.ok(!(await sv.isVisible()) && (await page.locator('#journal').isVisible()), 'the answer closes the night and shows the journal');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal((await store()).nights[0].answer, 'none');
  assert.equal(await page.locator('#no-recall li').count(), 1);
  step('one tap on "I don\'t remember any dream" closes the night and shows past nights on a dark surface');

  // Night 2: a reload during the night returns to the same screen.
  await page.locator('.tab[data-tab="tonight"]').click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await page.locator('[data-act="pick"][data-id="preset:mountain"]').click();
  await page.locator('[data-act="start"]').click();
  await sleep(1500);
  // F2: reopening puts the rebuilt track where the night clock says, it does
  // not start the cues again from the first one.
  const track1 = () => page.evaluate(() => { const a = document.querySelector('#sleep-audio'); return { at: a.currentTime, paused: a.paused, now: Date.now() }; });
  const reopenAt = async (ago, what) => {
    if (ago !== null) await page.evaluate((ms) => { const s = JSON.parse(localStorage.getItem('dream.v2')); s.nights[0].t0 = Date.now() - ms; localStorage.setItem('dream.v2', JSON.stringify(s)); }, ago);
    const t0 = (await store()).nights[0].t0;
    await page.reload();
    await page.waitForLoadState('networkidle');
    assert.ok(await sv.isVisible(), `${what}: reopening during a night shows the sleep screen`);
    await until(async () => (await state()) === 'done' || !(await track1()).paused, 5000, `${what}: the track to play again`);
    const t = await track1();
    return { at: t.at, want: (t.now - t0) / 1000 };
  };
  const r1 = await reopenAt(null, 'just after Start');
  assert.ok(Math.abs(r1.at - r1.want) < 0.75, `just after Start: the track is at ${r1.at.toFixed(2)} s, the night clock says ${r1.want.toFixed(2)} s`);
  assert.equal(await state(), 'wait', 'before the first cue it still waits');
  const r2 = await reopenAt(times[0] * 1000 + 6000, 'in the cues');
  assert.ok(Math.abs(r2.at - r2.want) < 0.75, `in the cues: the track is at ${r2.at.toFixed(2)} s, the night clock says ${r2.want.toFixed(2)} s`);
  assert.equal(await state(), 'cues');
  await reopenAt(3600 * 1000, 'after the end');
  assert.equal(await state(), 'done', 'past the end of the track the cues count as finished');
  assert.deepEqual(await playing(), [], 'nothing plays late');
  assert.equal(await sv.locator('.ask-q').textContent(), 'Did the mountain show up?');
  await page.locator('[data-act="cue-now"]').click();
  await until(async () => (await state()) === 'cues', 5000, 'cues after a reload');
  assert.deepEqual(await playing(), ['sleep-audio:blob:'], 'Play cue now plays the rebuilt track');
  step(`reopening during a night puts the track on the night clock (${r1.at.toFixed(1)} s before the first cue, ${r2.at.toFixed(1)} s in the cues), and past the end shows "Cues finished"`);
  await record('#sleep-view .nv-rec');
  await until(async () => (await page.locator('.nv-dots i').count()) === 1, 8000, 'the second fragment');
  await page.locator('[data-act="answer"][data-v="partly"]').click();
  assert.equal(await page.locator('#hit-rate').textContent(), '50%');
  assert.equal(await page.locator('#dream-list > li').count(), 1);
  assert.equal(await page.locator('#no-recall li').count(), 1);
  assert.deepEqual(await playing(), [], 'the answer stops the track');
  await measure('Journal after the answer');
  step('after a reload the sleep screen returns and Play cue now rebuilds the track; "Partly" gives a 50% hit rate and "don\'t remember" is listed apart');

  // The entry: fragment, optional typing and voice note, labelled local tags.
  await page.locator('#dream-list [data-act="open"]').first().click();
  assert.equal(await page.locator('.entry .clip').count(), 1);
  assert.equal(await page.locator('.entry .clip .source').count(), 0, 'the night clip has no phone text');
  await page.locator('#m-text').fill('I climbed a mountain with my brother and felt calm');
  await page.locator('[data-act="m-save"]').click();
  await until(() => page.locator('.entry .tags').count(), 5000, 'tags');
  assert.ok((await page.locator('.entry').innerText()).includes('Keyword tags found on this phone, no AI'));
  await record('.entry .rec.sm');
  await until(async () => (await page.locator('.entry .clip').count()) === 2, 8000, 'the voice note clip');
  await until(() => page.locator('.entry .clip .source').count(), 3000, 'phone text for the voice note');
  assert.equal(await page.locator('.entry .clip .source').textContent(), 'Phone transcription', 'a voice note in the day still gets phone text');
  assert.ok(await page.locator('.entry [data-act="again"]').isVisible());
  // With no OpenAI key there is no picture button, and the words card still works.
  assert.equal(await page.locator('.entry [data-act="pic-make"]').count(), 0, 'no picture button when pictures are off');
  await page.locator('.entry [data-act="card"][data-v="words"]').click();
  assert.ok((await page.locator('.entry .dream-quote').textContent()).includes('I was walking by the sea'));
  assert.equal(await page.locator('.entry [data-act="pic-make"]').count(), 0);
  await measure('Journal with an entry open');
  step('the journal entry shows the fragment, takes typing and a voice note, labels the local tags, and shows the words as a quote with no picture button');

  // A reload keeps every entry and every clip.
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.locator('.tab[data-tab="journal"]').click();
  assert.equal(await page.locator('#hit-rate').textContent(), '50%');
  assert.equal(await page.locator('#dream-list > li').count(), 1);
  assert.equal((await idbClips()).length, 3);
  const kept = (await store()).nights.find((n) => n.anchor === 'The mountain');
  assert.equal(kept.typed, 'I climbed a mountain with my brother and felt calm');
  step('after a reload the journal entries, typed text and all 3 clips are still there');

  // Build your own dream: saved, reused, same sound.
  await page.locator('.tab[data-tab="tonight"]').click();
  await page.locator('[data-act="build"]').click();
  await measure('Build your own dream');
  await page.locator('#b-anchor').fill("Grandma's kitchen");
  await page.locator('#b-detail').fill('Warm light and bread on the table');
  await page.locator('[data-act="write"]').click();
  await until(() => page.locator('#own-scenes .pick').count(), 8000, 'the new scene in the list');
  const tonightText = await page.locator('#tonight').innerText();
  assert.ok(tonightText.includes('Template scene made on this phone, no AI'));
  assert.ok(tonightText.includes("Think of the word, Grandma's kitchen"), 'the template scene says to think of the word');
  assert.doesNotMatch(tonightText, /imagine|visuali[sz]e|look closely|picture (it|the|yourself)/i, 'no scene tells the user to picture it');
  const built = (await store()).scenes[0];
  assert.equal(built.anchor, "Grandma's kitchen");
  await until(async () => typeof (await store()).scenes[0].word === 'string', 15000, 'the spoken word for the new anchor');
  await page.reload();
  await page.waitForLoadState('networkidle');
  const again = (await store()).scenes[0];
  assert.deepEqual([again.id, again.seed, (await store()).selected], [built.id, built.seed, built.id]);
  assert.equal(await page.locator('#own-scenes .pick.on').count(), 1);
  await page.locator('[data-act="start"]').click();
  const n3 = (await store()).nights[0];
  assert.deepEqual([n3.sceneId, n3.seed, n3.word], [built.id, built.seed, true]);
  await page.locator('[data-act="night-close"]').click();
  assert.equal((await store()).nights.length, 2, 'closing at once with nothing recorded drops the night');
  step('a built scene is saved with its seed and spoken word, survives a reload, and starts with the same sound');

  // A night closed with the close button after 3 minutes, with no answer and
  // no clip, stays in the journal so the question can still be answered.
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('dream.v2'));
    const t = Date.now() - 2 * 3600e3;
    s.nights.push({ id: 'closed-1', kind: 'night', createdAt: t, sleptAt: t, demo: true, delayMin: 15, sceneId: 'preset:forest', anchor: 'The forest', scene: 'Tall pines.', seed: 7, word: false, answer: null, answeredAt: null, closedAt: t + 10 * 60e3, clips: [], typed: '', tags: null, evidence: '', title: '', analysis: null });
    localStorage.setItem('dream.v2', JSON.stringify(s));
  });
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.locator('.tab[data-tab="journal"]').click();
  const closedRow = page.locator('#dream-list li[data-night="closed-1"]');
  assert.match(await closedRow.innerText(), /The forest[\s\S]*Not answered/);
  await closedRow.locator('[data-act="open"]').click();
  await closedRow.locator('[data-act="answer"][data-v="no"]').click();
  assert.equal((await store()).nights.find((n) => n.id === 'closed-1').answer, 'no');
  assert.equal(await page.locator('#hit-rate').textContent(), '25%');
  step('a night closed without an answer shows in the journal as "Not answered" and takes the answer there');
  assert.deepEqual(errors, [], 'no page errors');
  await ctx.close();

  // ---------- Part 2: ElevenLabs speech to text through the server ----------
  const ctx2 = watch(await browser.newContext({ viewport: { width: W, height: 844 }, permissions: ['microphone'] }));
  const p2 = await ctx2.newPage();
  p2.on('pageerror', (e) => errors.push(e.message));
  const store2 = () => p2.evaluate(() => JSON.parse(localStorage.getItem('dream.v2')));
  // An old passcode link from before saves a passcode the server no longer needs: nothing breaks.
  await p2.goto(`${A}#k=old-pass`);
  await p2.waitForLoadState('networkidle');
  assert.equal((await store2()).settings.pass, 'old-pass');
  assert.equal(new URL(p2.url()).hash, '', 'the passcode leaves the address bar');
  await p2.locator('#open-settings').click();
  await until(async () => (await p2.locator('#stt-status').textContent()) === 'ElevenLabs', 5000, 'ElevenLabs status');
  assert.equal(await p2.locator('#pass').count(), 0, 'Settings does not ask for a passcode');
  await p2.locator('#demo').check({ force: true });
  await p2.locator('[data-act="close-sheet"]').click();
  await p2.locator('[data-act="pick"][data-id="preset:forest"]').click();
  // F9: what leaves the phone is said next to Start, in one line at 390px.
  assert.equal(await p2.locator('.dock-note').innerText(), 'Recordings go to ElevenLabs for text.');
  const noteBox = await p2.locator('.dock-note').boundingBox();
  assert.ok(noteBox.height < 22 && noteBox.x >= 16 && noteBox.x + noteBox.width <= W - 16, `the line next to Start fits on one line (${Math.round(noteBox.width)}x${Math.round(noteBox.height)})`);
  widths.push(['Dock with the upload line', await p2.evaluate(() => document.documentElement.scrollWidth)]);
  const longest = await p2.evaluate(() => {
    const p = Object.assign(document.createElement('p'), { className: 'dock-note', textContent: 'Recordings go to ElevenLabs, words to Claude.' });
    document.querySelector('#dock').append(p);
    const h = p.getBoundingClientRect().height;
    p.remove();
    return h;
  });
  assert.ok(longest < 22, 'the longest version of the line also fits on one line');
  await p2.locator('[data-act="start"]').click();
  await p2.locator('#sleep-view .nv-rec').click();
  await until(() => p2.locator('#sleep-view .nv-rec.on').count(), 5000, 'recording');
  await sleep(2200);
  await p2.locator('#sleep-view .nv-rec').click();
  await until(async () => ((await store2()).nights[0].clips[0]?.tries || 0) >= 1, 10000, 'the first upload to fail');
  let c = (await store2()).nights[0].clips[0];
  assert.deepEqual([c.stt, c.text, c.audio], ['queued', '', true], 'a failed upload keeps the clip queued');
  assert.equal(await p2.locator('#sleep-view .nv-rec:not([disabled])').count(), 1, 'the screen is not blocked');
  await p2.reload();
  await p2.waitForLoadState('networkidle');
  assert.ok(await p2.locator('#sleep-view .nv-rec').isVisible());
  await p2.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(async () => (await store2()).nights[0].clips[0].stt === 'done', 10000, 'the retry to finish');
  c = (await store2()).nights[0].clips[0];
  assert.deepEqual([c.text, c.by], [MOCK_TEXT, 'eleven']);
  assert.equal(mockCalls.length, 2);
  for (const call of mockCalls) {
    assert.equal(call.path, '/v1/speech-to-text');
    assert.equal(call.key, 'test-key');
    assert.equal(call.model, 'scribe_v3');
    assert.match(call.file, /^clip\.(webm|m4a|ogg)$/);
    assert.ok(call.bytes > 800);
  }
  await p2.locator('[data-act="answer"][data-v="yes"]').click();
  await p2.locator('#dream-list [data-act="open"]').first().click();
  assert.equal(await p2.locator('.entry .clip-text').inputValue(), MOCK_TEXT);
  assert.equal(await p2.locator('.entry .clip .source').count(), 0, 'no fallback label on ElevenLabs text');
  assert.match(procs[0].log(), /api\/transcribe 502 upstream 500/, 'the log keeps the status numbers');
  assert.doesNotMatch(procs[0].log(), /try later/, 'the provider error text stays out of the log');
  step(`a failed upload keeps the clip; after a reload it retries and ElevenLabs text arrives (mock saw model_id scribe_v3, file ${mockCalls[1].file}, xi-api-key)`);

  // ---------- Dream picture through the server, with a mock OpenAI ----------
  const measure2 = async (screen) => {
    const w = await p2.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
    widths.push([screen, w]);
    assert.ok(w <= W, `${screen} is ${w}px wide`);
  };
  const picShown = (sel) => p2.evaluate((s) => { const img = document.querySelector(s); return Boolean(img && img.complete && img.naturalWidth > 0); }, sel);
  assert.equal(imageCalls.length, 0, 'no picture is made without a tap');
  const fitButtons = await p2.evaluate(() => [...document.querySelectorAll('.entry .dream-card .btn')].map((b) => ({ text: b.textContent.trim(), over: b.scrollWidth > b.clientWidth, h: Math.round(b.getBoundingClientRect().height) })));
  assert.deepEqual(fitButtons.map((b) => b.text), ['Make a picture', 'Show my words']);
  assert.ok(fitButtons.every((b) => !b.over && b.h <= 52), `the two card buttons fit on one line at 390px: ${JSON.stringify(fitButtons)}`);
  await measure2('Journal entry with the picture buttons');
  await p2.locator('.entry .btn[data-act="pic-make"]').click();
  await until(() => p2.locator('.entry .dream-card.loading').count(), 3000, 'the picture loading bar');
  assert.equal(await p2.locator('.entry .dream-card.loading p').textContent(), 'Making the picture');
  await until(() => picShown('.entry img.dream-pic'), 15000, 'the picture in the entry');
  assert.equal(imageCalls.length, 1);
  const call = imageCalls[0];
  assert.equal(call.headers.authorization, 'Bearer test-openai');
  assert.equal(call.headers['x-dream-pass'], undefined, 'the passcode is not sent on');
  assert.equal(call.headers.cookie, undefined);
  assert.deepEqual(Object.keys(call.body).sort(), ['model', 'n', 'output_compression', 'output_format', 'prompt', 'quality', 'size'], 'only the picture settings and the prompt, no user field');
  assert.deepEqual([call.body.model, call.body.n, call.body.size, call.body.output_format], ['gpt-image-2.6-sunburst', 1, '1024x1024', 'jpeg']);
  assert.ok(call.body.prompt.endsWith(`: ${MOCK_TEXT}`), 'the prompt ends with the dream text');
  assert.doesNotMatch(call.body.prompt.slice(0, -MOCK_TEXT.length), /dream|@|https?:|testpass/i, 'the style line holds no app name, email, link or passcode');
  const pn = (await store2()).nights.find((n) => n.pic);
  assert.deepEqual([pn.pic.id, pn.card], [`pic-${pn.id}`, 'picture']);
  const picRow = (await idbAll(p2)).find((r) => r.id === pn.pic.id);
  assert.ok(picRow && picRow.size > 2000 && picRow.mime === 'image/jpeg', 'the picture is kept in the clip store on the phone');
  assert.ok(await picShown('#dream-list img.row-pic'), 'the past nights row shows a small copy');
  await measure2('Journal entry with a dream picture');
  // It stays after a reload, and the words are one tap away.
  await p2.reload();
  await p2.waitForLoadState('networkidle');
  await p2.locator('.tab[data-tab="journal"]').click();
  await until(() => picShown('#dream-list img.row-pic'), 5000, 'the row picture after a reload');
  await p2.locator('#dream-list [data-act="open"]').first().click();
  await until(() => picShown('.entry img.dream-pic'), 5000, 'the entry picture after a reload');
  await p2.locator('.entry [data-act="card"][data-v="words"]').click();
  assert.equal(await p2.locator('.entry .dream-quote').textContent(), MOCK_TEXT);
  assert.equal(await p2.locator('.entry img.dream-pic').count(), 0);
  assert.equal(await p2.locator('#dream-list img.row-pic').count(), 0);
  await p2.locator('.entry [data-act="card"][data-v="picture"]').click();
  await until(() => picShown('.entry img.dream-pic'), 5000, 'the picture again');
  assert.equal(imageCalls.length, 1, 'switching cards makes no new picture');
  step(`a tap on Make a picture sends only the dream text and a style line to OpenAI (mock), shows the picture, keeps it on the phone after a reload, and "Show my words instead" swaps it for a quote`);

  // ---------- the daily cap, as the phone sees it ----------
  // The server answers as it does at the cap (see the limit test on server C).
  await p2.route('**/api/health', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ai: false, stt: false, pic: false, model: null, pass: true, capped: true }) }));
  const night = (await store2()).nights.find((n) => n.pic);
  await p2.evaluate((id) => { const s = JSON.parse(localStorage.getItem('dream.v2')); const n = s.nights.find((x) => x.id === id); delete n.pic; delete n.card; localStorage.setItem('dream.v2', JSON.stringify(s)); }, night.id);
  await p2.reload();
  await p2.waitForLoadState('networkidle');
  await p2.locator('.tab[data-tab="journal"]').click();
  await p2.locator('#dream-list [data-act="open"]').first().click();
  await until(() => p2.locator('.entry .btn.pic-limit').count(), 5000, 'the limit state on the picture button');
  const limitBtn = await p2.evaluate(() => { const b = document.querySelector('.entry .btn.pic-limit'); return { text: b.textContent.trim(), disabled: b.disabled, over: b.scrollWidth > b.clientWidth, h: Math.round(b.getBoundingClientRect().height) }; });
  assert.deepEqual([limitBtn.text, limitBtn.disabled], ['Limit reached today', true]);
  assert.ok(!limitBtn.over && limitBtn.h <= 52, `the limit button fits on one line at 390px: ${JSON.stringify(limitBtn)}`);
  assert.equal(await p2.locator('.entry [data-act="pic-make"]').count(), 0, 'no Make a picture button at the cap');
  await measure2('Journal entry at the daily cap');
  await p2.locator('#open-settings').click();
  await until(async () => (await p2.locator('#pic-status').textContent()) === 'Limit reached today', 5000, 'the pictures status at the cap');
  assert.notEqual(await p2.locator('#stt-status').textContent(), 'ElevenLabs', 'transcription falls back at the cap');
  assert.equal(await p2.locator('#pass').count(), 0, 'Settings does not ask for a passcode at the cap');
  await p2.locator('[data-act="close-sheet"]').click();
  await p2.unrouteAll();
  step(`at the daily cap the picture button says "Limit reached today" (fits at 390px), Settings shows the fallback transcription, and nothing asks for a passcode`);
  assert.deepEqual(errors, [], 'no page errors');
  await ctx2.close();

  // ---------- Part 3: the sleep track after a recording, iPhone rules ----------
  // Stand-ins for iOS Safari: opening the microphone pauses the sleep track,
  // play() on the paused track is refused outside a tap and while the page is
  // hidden, and the 120 s clip limit is cut to 3 s so the test reaches it.
  const ctx3 = watch(await browser.newContext({ viewport: { width: W, height: 844 }, permissions: ['microphone'] }));
  await ctx3.addInitScript(() => {
    let inTap = false;
    window.addEventListener('click', (e) => { if (e.isTrusted) { inTap = true; setTimeout(() => { inTap = false; }, 0); } }, true);
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    window.__setHidden = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); };
    window.__refused = 0;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.id === 'sleep-audio' && this.paused && (!inTap || hidden)) { window.__refused++; return Promise.reject(new DOMException('needs a tap', 'NotAllowedError')); }
      return play.call(this);
    };
    window.__denyMic = false;
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      document.querySelector('#sleep-audio')?.pause();
      // The answer to the permission prompt comes later and is not a tap.
      if (window.__denyMic) { await new Promise((r) => setTimeout(r, 300)); throw new DOMException('denied', 'NotAllowedError'); }
      return gum(c);
    };
    // Optional: the track pauses again as the microphone closes, at once
    // ('now') or 300 ms later, after the resumed track has started ('later').
    window.__repause = '';
    const stopTrack = MediaStreamTrack.prototype.stop;
    MediaStreamTrack.prototype.stop = function () {
      const a = document.querySelector('#sleep-audio');
      if (window.__repause === 'now') a.pause();
      if (window.__repause === 'later') setTimeout(() => a.pause(), 300);
      return stopTrack.call(this);
    };
    const st = window.setTimeout;
    window.setTimeout = (fn, ms, ...a) => st(fn, ms === 120000 ? 3000 : ms, ...a);
    window.__nudges = 0;
    navigator.vibrate = () => { window.__nudges++; return true; };
    window.Notification = class { constructor() { window.__nudges++; } static requestPermission() { window.__nudges++; return Promise.resolve('denied'); } };
  });
  const p3 = await ctx3.newPage();
  p3.on('pageerror', (e) => errors.push(e.message));
  const rec3 = '#sleep-view .nv-rec';
  const state3 = () => p3.locator('#nv-state').getAttribute('data-state');
  const track3 = () => p3.evaluate(() => { const a = document.querySelector('#sleep-audio'); return { at: a.currentTime, paused: a.paused, now: Date.now() }; });
  const playing3 = () => p3.evaluate(() => [...document.querySelectorAll('audio')].filter((a) => !a.paused).map((a) => a.id));
  // Resumed where it would be had nothing paused it: the position when the
  // recording started plus the time since. Cue times stay on the track's clock.
  const caughtUp = async (before, what) => {
    await until(async () => !(await track3()).paused, 3000, `${what}: the track to play again`);
    const t = await track3();
    const want = before.at + (t.now - before.now) / 1000;
    assert.ok(Math.abs(t.at - want) < 0.75, `${what}: track at ${t.at.toFixed(2)} s, expected about ${want.toFixed(2)} s`);
    await until(async () => (await state3()) !== 'tap', 2000, `${what}: the screen to leave "Tap to resume cues"`);
    return t.at;
  };
  const startRec3 = async () => {
    const before = await track3();
    assert.equal(before.paused, false, 'the track plays before the recording');
    await p3.locator(rec3).click();
    await until(() => p3.locator(`${rec3}.on`).count(), 5000, 'recording to start');
    return before;
  };
  await p3.goto(B);
  await p3.waitForLoadState('networkidle');
  await p3.locator('#open-settings').click();
  await p3.locator('#demo').check({ force: true });
  await p3.locator('[data-act="close-sheet"]').click();
  await p3.locator('[data-act="pick"][data-id="preset:sea"]').click();
  await p3.locator('[data-act="start"]').click();
  await sleep(400);
  assert.deepEqual(await playing3(), ['sleep-audio'], 'Start sleep is a tap, so the track plays');

  // 1. Stop by tap: the track resumes in the same tap.
  let before = await startRec3();
  assert.equal((await track3()).paused, true, 'the stand-in microphone paused the track');
  await sleep(1500);
  await p3.locator(rec3).click();
  const at1 = await caughtUp(before, 'stop by tap');
  assert.equal(await p3.evaluate(() => window.__refused), 0, 'no play was refused');

  // 2. The 120 s limit (3 s here) stops it with no tap: iOS refuses the play.
  before = await startRec3();
  await until(async () => (await state3()) === 'tap', 8000, '"Tap to resume cues" after the clip limit');
  assert.equal(await p3.locator(`${rec3}.on`).count(), 0, 'the limit ended the recording');
  assert.ok((await p3.evaluate(() => window.__refused)) >= 1, 'the play was refused, not skipped');
  assert.equal(await p3.locator('#nv-state').innerText(), 'Tap to resume cues');
  assert.deepEqual(await playing3(), [], 'nothing plays while it waits for the tap');
  const tapBox = await p3.locator('#nv-state').boundingBox();
  const tapW = await p3.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  const tapFit = await p3.locator('#sleep-view').evaluate((el) => [el.scrollHeight, el.clientHeight]);
  widths.push(['Sleep screen, tap to resume', tapW]);
  assert.ok(tapW <= W && tapBox.x >= 0 && tapBox.x + tapBox.width <= W && tapBox.height <= 46, `"Tap to resume cues" fits on one line (${tapBox.width.toFixed(0)} by ${tapBox.height.toFixed(0)} px)`);
  assert.ok(tapFit[0] <= tapFit[1], `the sleep screen still fits without scrolling (${tapFit[0]} in ${tapFit[1]} px)`);
  await sleep(1000);
  await p3.locator('.nv-anchor').click(); // a tap on the screen, not on a control
  const at2 = await caughtUp(before, 'the clip limit');

  // 3. The phone locks during a recording: the clip is saved, the play is refused
  // while hidden, coming back without a tap still waits, and a tap resumes.
  before = await startRec3();
  await sleep(800);
  await p3.evaluate(() => window.__setHidden(true));
  await until(async () => (await state3()) === 'tap', 5000, '"Tap to resume cues" after the phone locks');
  assert.equal(await p3.locator(`${rec3}.on`).count(), 0, 'locking the phone ended the recording');
  await p3.evaluate(() => window.__setHidden(false));
  await sleep(300);
  assert.equal(await state3(), 'tap', 'back on screen with no tap, it still waits for one');
  assert.deepEqual(await playing3(), []);
  await sleep(700);
  await p3.locator('#nv-state').click();
  const at3 = await caughtUp(before, 'a locked phone');
  await until(async () => (await p3.locator('.nv-dots i').count()) === 3, 8000, 'three saved fragments');

  // 4. The microphone is refused: the track was paused for nothing and comes back.
  await p3.evaluate(() => { window.__denyMic = true; });
  before = await startRec3();
  await until(async () => (await state3()) === 'tap', 5000, '"Tap to resume cues" after a refused microphone');
  assert.match(await p3.locator('#sleep-view .nv-note').innerText(), /microphone is blocked/);
  await sleep(500);
  await p3.locator('.nv-anchor').click();
  const at4 = await caughtUp(before, 'a refused microphone');

  // 5. A tap that comes after the track would have ended does not start cues late.
  await p3.evaluate(() => { const a = document.querySelector('#sleep-audio'); a.currentTime = a.duration - 1; });
  await startRec3();
  await until(async () => (await state3()) === 'tap', 5000, 'tap state near the end');
  await sleep(1500);
  await p3.locator('.nv-anchor').click();
  await until(async () => (await state3()) === 'done', 3000, 'the cues to count as finished');
  assert.deepEqual(await playing3(), [], 'no late cues');

  // 6. Stop by tap, then the track pauses again as the microphone closes.
  await p3.evaluate(() => { window.__denyMic = false; });
  await p3.locator('[data-act="cue-now"]').click();
  await until(async () => (await state3()) === 'cues', 3000, 'cues after Play cue now');
  // 'now' pauses as the microphone closes, which cuts the resume in the tap
  // short; 'later' pauses 300 ms after, once the resumed track plays. The
  // second resume waits 600 ms after the microphone is released for both.
  for (const mode of ['now', 'later']) {
    await p3.evaluate((m) => { window.__repause = m; }, mode);
    before = await startRec3();
    await sleep(1200);
    await p3.locator(rec3).click();
    await until(async () => (await state3()) === 'tap', 5000, `"Tap to resume cues" after the microphone closed (${mode})`);
    await p3.evaluate(() => { window.__repause = ''; });
    await sleep(500);
    await p3.locator('.nv-anchor').click();
    await caughtUp(before, `a pause as the microphone closed (${mode})`);
  }
  // 7. iOS closed the tab in the night (F2): reopening is not a tap, so the
  // play is refused; the next tap resumes on the night clock.
  const t0 = (await p3.evaluate(() => JSON.parse(localStorage.getItem('dream.v2')))).nights[0].t0;
  await p3.reload();
  await p3.waitForLoadState('networkidle');
  await until(async () => (await state3()) === 'tap', 5000, '"Tap to resume cues" after reopening');
  assert.deepEqual(await playing3(), [], 'nothing plays before the tap');
  await sleep(500);
  await p3.locator('.nv-anchor').click();
  await until(async () => !(await track3()).paused, 3000, 'the track after the tap');
  const t7 = await track3();
  const want7 = (t7.now - t0) / 1000;
  assert.ok(Math.abs(t7.at - want7) < 0.75, `after reopening: track at ${t7.at.toFixed(2)} s, the night clock says ${want7.toFixed(2)} s`);
  assert.equal(await p3.evaluate(() => window.__nudges), 0, 'nothing vibrates or notifies');
  step(`on iPhone rules the sleep track resumes after a tap (${at1.toFixed(1)} s), the clip limit (${at2.toFixed(1)} s), a locked phone (${at3.toFixed(1)} s) and a refused microphone (${at4.toFixed(1)} s), at the caught-up position; a refused play, or a second pause as the microphone closes, shows "Tap to resume cues" and the next tap resumes; after a reopen the tap resumes on the night clock (${t7.at.toFixed(1)} s)`);
  assert.deepEqual(errors, [], 'no page errors');
  await ctx3.close();

  // ---------- Part 4: saved data this version cannot read (F3) ----------
  const ctx4 = watch(await browser.newContext({ viewport: { width: W, height: 844 }, permissions: ['microphone'] }));
  // Phone storage that refuses audio while __blockIdb is on, like a full phone.
  await ctx4.addInitScript(() => {
    window.__blockIdb = false;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...a) {
      if (window.__blockIdb) throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, a);
    };
  });
  const BROKEN = '{"v":2,"nights":[{"id":"n1","kind":"night","sleptAt":1'; // cut short
  await ctx4.addInitScript((raw) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('dream.v2', raw); sessionStorage.setItem('seeded', '1'); } }, BROKEN);
  const p4 = await ctx4.newPage();
  p4.on('pageerror', (e) => errors.push(e.message));
  await p4.goto(B);
  await p4.waitForLoadState('networkidle');
  await p4.locator('.tab[data-tab="journal"]').click();
  await until(() => p4.locator('#store-note').count(), 3000, 'the note about unread data');
  const noteW = await p4.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  widths.push(['Journal, unread data note', noteW]);
  assert.ok(noteW <= W, 'the note fits at 390px');
  // A change that saves: dark mode on.
  await p4.locator('#open-settings').click();
  await p4.locator('#dark').check({ force: true });
  await p4.locator('[data-act="close-sheet"]').click();
  const kept4 = await p4.evaluate(() => {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith('dream.backup.'));
    return { keys: keys.length, raw: keys.length ? localStorage.getItem(keys[0]) : '', now: JSON.parse(localStorage.getItem('dream.v2')) };
  });
  assert.equal(kept4.keys, 1, 'one backup copy');
  assert.equal(kept4.raw, BROKEN, 'the backup holds the exact unread text');
  assert.equal(kept4.now.settings.theme, 'dark', 'the app saves again after the copy is kept');
  step('saved data the app cannot read is kept as a copy before the first save, and the Journal says so in one line (fits at 390px)');

  // ---------- Part 5: the phone storage refuses a clip (F7) ----------
  await p4.locator('.tab[data-tab="tonight"]').click();
  await p4.locator('[data-act="pick"][data-id="preset:sea"]').click();
  await p4.locator('[data-act="start"]').click();
  await p4.evaluate(() => { window.__blockIdb = true; });
  await p4.locator('#sleep-view .nv-rec').click();
  await until(() => p4.locator('#sleep-view .nv-rec.on').count(), 5000, 'recording to start');
  await sleep(2000);
  await p4.locator('#sleep-view .nv-rec').click();
  await until(() => p4.locator('.nv-dots i').count(), 8000, 'the clip dot');
  assert.match(await p4.locator('#sleep-view .nv-note').innerText(), /not saved on the phone yet/, 'the sleep screen says the clip is not saved');
  await p4.locator('[data-act="answer"][data-v="yes"]').click();
  await p4.locator('#dream-list [data-act="open"]').first().click();
  const row5 = p4.locator('.entry .clip').first();
  assert.equal(await row5.locator('[data-act="clip-play"]').count(), 1, 'the held clip still plays');
  assert.match(await row5.locator('.clip-warn').innerText(), /Not saved on this phone yet/);
  const w5 = await p4.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  widths.push(['Journal entry, clip not saved', w5]);
  assert.ok(w5 <= W, 'the unsaved clip row fits at 390px');
  await row5.locator('[data-act="clip-save"]').click();
  await until(async () => /Still not saved/.test(await row5.locator('.clip-warn').innerText()), 3000, 'the second refusal line');
  await p4.evaluate(() => { window.__blockIdb = false; });
  await row5.locator('[data-act="clip-save"]').click();
  await until(async () => (await row5.locator('.clip-warn').count()) === 0, 3000, 'the clip to be saved');
  const saved5 = await idbAll(p4);
  assert.equal(saved5.length, 1, 'Save again keeps the audio on the phone');
  assert.ok(saved5[0].size > 800);
  const c5 = JSON.parse(await p4.evaluate(() => localStorage.getItem('dream.v2'))).nights[0].clips[0];
  assert.deepEqual([c5.audio, c5.held], [true, false]);
  step(`when the phone storage refuses a clip, the audio stays in memory and plays, the screen says it is not saved, and Save again keeps it (${saved5[0].size} bytes)`);
  assert.deepEqual(errors, [], 'no page errors');
  await ctx4.close();
  assert.deepEqual(cspErrors, [], 'no part of the app is blocked by the security policy');
  step(`every page runs under the production security headers with nothing blocked, and the fonts load from the app (${fams.join(', ')})`);
} catch (err) {
  failed = err;
} finally {
  await browser.close();
  procs.forEach((p) => p.kill());
  mock.close();
  await rm(data, { recursive: true, force: true });
}

console.log(`widths at ${W}px: ${widths.map(([s, w]) => `${s} ${w}`).join('; ')}`);
if (failed) {
  console.log(`FAIL after ${results.length} steps: ${failed.message}`);
  process.exit(1);
}
console.log(`PASS ${results.length} steps`);
