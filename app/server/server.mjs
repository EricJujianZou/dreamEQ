// Dream API: writes tonight's scene and reads the morning report with Claude,
// turns a recorded clip into text with ElevenLabs speech to text, and speaks
// a scene's anchor word for the sleep track.
// Without ANTHROPIC_API_KEY the scene and analyze routes answer 503, and
// without ELEVENLABS_API_KEY the transcribe route answers 503; the phone then
// uses its on-device fallback. Keyed calls are open to every visitor, with
// limits: 20 an hour per address (5 of them pictures) and DREAM_DAILY_CAP a
// day for all visitors. The address comes from X-Forwarded-For, which nginx
// sets; the server listens on 127.0.0.1 only, so no client can set it.
//
// Env: ANTHROPIC_API_KEY, ELEVENLABS_API_KEY, DREAM_PORT (8806), DREAM_MODEL
// (claude-opus-5-5), DREAM_STT_MODEL (scribe_v3), DREAM_STT_URL (the
// ElevenLabs endpoint; tests point it at a mock), DREAM_DAILY_CAP (100),
// DREAM_DATA (word cache folder), DREAM_STATIC (serve ../web at /dream/ for
// local tests; nginx serves the files in production). DREAM_REQUIRE_PASS=1
// (default off) makes every keyed call ask for DREAM_PASSCODE in the header
// x-dream-pass.
// Voice settings are in voice.mjs.
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import Anthropic from '@anthropic-ai/sdk';
import { speak, cleanWord, SPEAKER } from './voice.mjs';

const WORDS = path.join(process.env.DREAM_DATA || path.join(os.homedir(), 'data/dream'), 'words');
const PORT = Number(process.env.DREAM_PORT || 8806);
const MODEL = process.env.DREAM_MODEL || 'claude-opus-5-5';
const PASS = process.env.DREAM_PASSCODE || '';
const REQUIRE_PASS = process.env.DREAM_REQUIRE_PASS === '1';
const OPEN = !REQUIRE_PASS || Boolean(PASS); // with the switch on and no passcode set, keyed routes stay closed
const DAILY_CAP = Number(process.env.DREAM_DAILY_CAP || 100);
const IP_HOUR = 20; // keyed calls per address per hour
const PIC_HOUR = 5; // pictures per address per hour, inside the 20
const STATIC = process.env.DREAM_STATIC || '';
const KEY = process.env.ANTHROPIC_API_KEY || '';
const client = KEY ? new Anthropic() : null;
const ELEVEN = process.env.ELEVENLABS_API_KEY || '';
const STT_MODEL = process.env.DREAM_STT_MODEL || 'scribe_v3';
const STT_URL = process.env.DREAM_STT_URL || 'https://api.elevenlabs.io/v1/speech-to-text';
const CLIP_LIMIT = 16_000_000; // 2 minutes of phone audio is about 1 to 2 MB
// Dream pictures with the OpenAI Images API. Only made when the user taps.
const OPENAI = process.env.OPENAI_API_KEY || '';
const IMAGE_MODEL = process.env.DREAM_IMAGE_MODEL || 'gpt-image-2.6-sunburst';
const IMAGE_URL = process.env.DREAM_IMAGE_URL || 'https://api.openai.com/v1/images/generations';

const SCENE_SYSTEM = `You write a scene that one person will hear tonight as they fall asleep, so that it may come back in a dream.
The scene is built around ONE anchor: a single place, thing or person, such as a mountain, the sea, a house or a named person.
If they give an anchor, keep it exactly as written. If they give only a description or a past dream, choose the one anchor from it that is easiest to name, as a short word or name of one to three words ("The lake", "Grandma", "The red car").
Write about 150 words, in the second person and the present tense ("You are standing...").
Make it sensory and calm: what they see, hear, feel on their skin and smell, in slow, plain sentences. The anchor is at the center of every sentence.
It is a scene, not a task list: no steps, no instructions, no advice.
Never tell them to picture, imagine, visualize or see anything. Many people have no pictures in their mind. If one line speaks to them about the anchor, it says to think of the word.
Use the details they give you and keep them exact.
Near the end, a soft sound rings once somewhere in the scene and the person notices it belongs to the anchor.
Never mention health, therapy, treatment or medical words. Never mention sleep or bedtime.`;

const ANALYZE_SYSTEM = `You read a dream report that a person spoke out loud just after waking. Speech to text may have made small errors.
Give the dream a title of two to five words from its own content.
Extract tags that appear in the report itself: people, places, feelings and objects. Use short lowercase phrases of one to three words, at most 6 per list, no duplicates. Leave a list empty when the report has none.
If an anchor from last night is given, judge whether it showed up in the dream:
"yes" when the anchor itself clearly appears; "partly" when a piece of it, its scene or something close to it appears; "no" when nothing of it appears.
evidence is the one sentence from the report, copied word for word, that decided your verdict most. Use an empty string when there is none.
If no anchor is given, the verdict is "none" and evidence is an empty string.`;

const SCENE_SCHEMA = {
  type: 'object',
  properties: { anchor: { type: 'string' }, scene: { type: 'string' } },
  required: ['anchor', 'scene'],
  additionalProperties: false,
};

const list = { type: 'array', items: { type: 'string' } };
const ANALYZE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    people: list, places: list, feelings: list, objects: list,
    verdict: { type: 'string', enum: ['yes', 'partly', 'no', 'none'] },
    evidence: { type: 'string' },
  },
  required: ['title', 'people', 'places', 'feelings', 'objects', 'verdict', 'evidence'],
  additionalProperties: false,
};

async function ask(system, user, schema, maxTokens) {
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
  });
  if (response.stop_reason === 'refusal') throw Object.assign(new Error('refused'), { status: 422 });
  if (response.stop_reason === 'max_tokens') throw Object.assign(new Error('cut off'), { status: 502 });
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

// Limits for keyed calls: per address per hour, and one cap per day (UTC) for
// all callers. A refused call does not count. Counters live in memory.
const HOUR = 3_600_000;
const perIp = new Map(); // address -> times of keyed calls in the last hour
const picIp = new Map(); // address -> times of pictures in the last hour
let day = '';
let dayCount = 0;
function capped() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; dayCount = 0; }
  return dayCount >= DAILY_CAP;
}
const recent = (map, ip, now) => (map.get(ip) || []).filter((t) => now - t < HOUR);
function prune(map, now) {
  if (map.size < 5000) return;
  for (const [ip, times] of map) if (!times.some((t) => now - t < HOUR)) map.delete(ip);
}
// Returns null when the call may go on, or the refusal to send.
function limit(ip, isPicture) {
  if (capped()) return [503, { error: 'daily_cap', message: `The demo has used its ${DAILY_CAP} calls for today. Try again tomorrow.` }];
  const now = Date.now();
  const calls = recent(perIp, ip, now);
  if (calls.length >= IP_HOUR) return [429, { error: 'slow down', message: `Too many requests from this address: ${IP_HOUR} an hour. Try again later.` }];
  const pics = isPicture ? recent(picIp, ip, now) : null;
  if (pics && pics.length >= PIC_HOUR) return [429, { error: 'slow down', message: `Too many pictures from this address: ${PIC_HOUR} an hour. Try again later.` }];
  prune(perIp, now);
  perIp.set(ip, [...calls, now]);
  if (pics) { prune(picIp, now); picIp.set(ip, [...pics, now]); }
  dayCount++;
  return null;
}
// Runs the checks every keyed route shares. Returns true when it answered.
function refuse(req, res, ip, hasKey, isPicture) {
  let no = null;
  if (req.method !== 'POST') no = [405, { error: 'post only' }];
  else if (!hasKey || !OPEN) no = [503, { error: 'no_key' }];
  else if (REQUIRE_PASS && !passOk(req.headers['x-dream-pass'])) no = [401, { error: 'passcode' }];
  else no = limit(ip, isPicture);
  if (no) send(res, no[0], no[1]);
  return Boolean(no);
}

// The spoken word costs no key, so it needs no passcode, but it runs a local
// process: 12 new words per address per minute, 500 per day for all callers.
const wordIp = new Map();
let wordDay = '';
let wordCount = 0;
function wordAllowed(ip) {
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  if (today !== wordDay) { wordDay = today; wordCount = 0; wordIp.clear(); }
  if (wordCount >= 500) return false;
  const recent = (wordIp.get(ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= 12) return false;
  recent.push(now);
  wordIp.set(ip, recent);
  wordCount++;
  return true;
}

function passOk(given) {
  if (!PASS) return false; // fail closed
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(PASS);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 24_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('too big'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('bad json'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('too big'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// One recorded clip to text with ElevenLabs. The key stays on this server.
async function transcribe(audio, contentType) {
  const type = String(contentType || 'audio/mp4').split(';')[0].trim();
  const ext = /webm/.test(type) ? 'webm' : /ogg/.test(type) ? 'ogg' : /wav/.test(type) ? 'wav' : /mpeg|mp3/.test(type) ? 'mp3' : 'm4a';
  const form = new FormData();
  form.append('model_id', STT_MODEL);
  form.append('tag_audio_events', 'false');
  form.append('file', new Blob([audio], { type }), `clip.${ext}`);
  const r = await fetch(STT_URL, { method: 'POST', headers: { 'xi-api-key': ELEVEN }, body: form, signal: AbortSignal.timeout(90_000) });
  if (!r.ok) {
    const detail = (await r.text().catch(() => '')).slice(0, 200);
    const status = r.status === 401 || r.status === 403 ? 503 : r.status === 429 ? 429 : r.status === 400 || r.status === 422 ? 422 : 502;
    throw Object.assign(new Error(`stt ${r.status} ${detail}`), { status });
  }
  const out = await r.json();
  return { text: String(out.text || '').trim().slice(0, 8000), language: out.language_code || null, source: 'elevenlabs' };
}

// One picture of a dream. The request holds only the style line and the
// dream text: no name, no email, no app name and no user id. The style line
// does not use the word "dream" because that is also the app's name.
const PICTURE_STYLE = 'A soft painting of the scene below, as a person remembers it just after waking. Muted night colors, gentle light, a little hazy, a little strange. No words, letters, captions or frames.';

async function picture(text) {
  const r = await fetch(IMAGE_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${OPENAI}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: IMAGE_MODEL,
      prompt: `${PICTURE_STYLE}\n\nWhat they remember, in their own words: ${text}`,
      size: '1024x1024',
      quality: 'medium',
      output_format: 'jpeg',
      output_compression: 80,
      n: 1,
    }),
    signal: AbortSignal.timeout(85_000), // nginx gives up at 90 seconds
  });
  if (!r.ok) {
    const detail = (await r.text().catch(() => '')).slice(0, 200);
    const status = r.status === 401 || r.status === 403 ? 503 : r.status === 429 ? 429 : r.status === 400 ? 422 : 502;
    throw Object.assign(new Error(`image ${r.status} ${detail}`), { status });
  }
  const out = await r.json();
  const jpeg = Buffer.from(String(out.data?.[0]?.b64_json || ''), 'base64');
  if (jpeg.length < 500) throw Object.assign(new Error('image empty'), { status: 502 });
  const u = out.usage || {};
  console.log(new Date().toISOString(), 'picture', IMAGE_MODEL, `${jpeg.length} bytes`, `tokens in ${u.input_tokens ?? '?'} out ${u.output_tokens ?? '?'}`);
  return jpeg;
}

const clean = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
const tidy = (arr) => [...new Set((arr || []).map((t) => clean(t, 40).toLowerCase()).filter(Boolean))].slice(0, 6);

const routes = {
  async scene(body) {
    const anchor = clean(body.anchor, 40);
    const detail = clean(body.detail, 2000);
    if (!anchor && !detail) throw Object.assign(new Error('empty'), { status: 400 });
    const parts = [];
    if (body.fromDream) parts.push('This is a dream they had before and want to have again. Keep its place, people and feeling.');
    if (anchor) parts.push(`Anchor: ${anchor}`);
    if (detail) parts.push(`${body.fromDream ? 'The dream' : 'Details'}: ${detail}`);
    const out = await ask(SCENE_SYSTEM, parts.join('\n\n'), SCENE_SCHEMA, 2000);
    return { anchor: anchor || clean(out.anchor, 40), scene: clean(out.scene, 2400), source: 'ai' };
  },
  async analyze(body) {
    const transcript = clean(body.transcript, 6000);
    if (!transcript) throw Object.assign(new Error('empty'), { status: 400 });
    const anchor = clean(body.anchor, 40);
    const scene = clean(body.scene, 2400);
    const user = anchor
      ? `Last night's anchor: ${anchor}\nIts scene:\n${scene}\n\nMorning report:\n${transcript}`
      : `No anchor last night.\n\nMorning report:\n${transcript}`;
    const out = await ask(ANALYZE_SYSTEM, user, ANALYZE_SCHEMA, 1500);
    const verdict = anchor && out.verdict !== 'none' ? out.verdict : null;
    return {
      title: clean(out.title, 60),
      tags: { people: tidy(out.people), places: tidy(out.places), feelings: tidy(out.feelings), objects: tidy(out.objects) },
      verdict,
      evidence: clean(out.evidence, 600),
      source: 'ai',
    };
  },
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.wav': 'audio/wav', '.webmanifest': 'application/manifest+json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (url.pathname === '/dream/api/health') {
      // A feature is usable when its key is set and today's cap is not reached.
      const open = OPEN && !capped();
      return send(res, 200, { ai: Boolean(client) && open, stt: Boolean(ELEVEN) && open, pic: Boolean(OPENAI) && open, model: client ? MODEL : null, pass: !REQUIRE_PASS || passOk(req.headers['x-dream-pass']), capped: capped() });
    }
    if (url.pathname === '/dream/api/picture') {
      if (refuse(req, res, ip, Boolean(OPENAI), true)) return;
      const text = clean((await readBody(req)).text, 3000);
      if (!text) return send(res, 400, { error: 'empty' });
      const jpeg = await picture(text);
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' });
      return res.end(jpeg);
    }
    if (url.pathname === '/dream/api/transcribe') {
      if (refuse(req, res, ip, Boolean(ELEVEN), false)) return;
      const audio = await readRaw(req, CLIP_LIMIT);
      if (audio.length < 800) return send(res, 400, { error: 'empty' });
      return send(res, 200, await transcribe(audio, req.headers['content-type']));
    }
    if (url.pathname === '/dream/api/word') {
      const text = cleanWord(url.searchParams.get('text'));
      if (!text) return send(res, 400, { error: 'empty' });
      const file = path.join(WORDS, `${createHash('sha1').update(`${SPEAKER}|${text.toLowerCase()}`).digest('hex').slice(0, 20)}.wav`);
      let wav = await readFile(file).catch(() => null);
      if (!wav) {
        if (!wordAllowed(ip)) return send(res, 429, { error: 'slow down' });
        wav = await speak(text);
        await mkdir(WORDS, { recursive: true });
        await writeFile(file, wav);
      }
      res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'public, max-age=31536000, immutable' });
      return res.end(wav);
    }
    const m = url.pathname.match(/^\/dream\/api\/(scene|analyze)$/);
    if (m) {
      if (refuse(req, res, ip, Boolean(client), false)) return;
      const body = await readBody(req);
      return send(res, 200, await routes[m[1]](body));
    }
    if (STATIC && url.pathname.startsWith('/dream/')) {
      const rel = url.pathname.slice('/dream/'.length) || 'index.html';
      const file = path.join(STATIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
      if (!file.startsWith(path.resolve(STATIC))) return send(res, 403, { error: 'no' });
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      return res.end(data);
    }
    send(res, 404, { error: 'not found' });
  } catch (err) {
    if (err.code === 'ENOENT') return send(res, 404, { error: 'not found' });
    let status = err.status || 500;
    if (err instanceof Anthropic.RateLimitError) status = 429;
    else if (err instanceof Anthropic.AuthenticationError) status = 503;
    else if (err instanceof Anthropic.APIError) status = 502;
    else if (err instanceof SyntaxError) status = 502;
    else if (err.name === 'TimeoutError') status = 504;
    console.error(new Date().toISOString(), url.pathname, status, err.message);
    send(res, status, { error: status === 503 ? 'no_key' : 'failed' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`dream api on 127.0.0.1:${PORT}, ai ${client && OPEN ? 'on' : 'off'}, model ${MODEL}, speech to text ${ELEVEN && OPEN ? `on (${STT_MODEL})` : 'off'}, pictures ${OPENAI && OPEN ? `on (${IMAGE_MODEL})` : 'off'}, passcode ${REQUIRE_PASS ? 'required' : 'off'}, ${DAILY_CAP} keyed calls a day, ${IP_HOUR} an hour per address`);
});
