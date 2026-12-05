// Dream API: writes tonight's scene and reads the morning report with Claude.
// Without ANTHROPIC_API_KEY every AI route answers 503 and the phone uses its
// on-device fallback. With a key, every call needs the passcode header.
//
// Env: ANTHROPIC_API_KEY, DREAM_PASSCODE, DREAM_PORT (8806), DREAM_MODEL
// (claude-opus-5-5), DREAM_DAILY_CAP (300), DREAM_STATIC (serve ../web at
// /dream/ for local tests; nginx serves the files in production).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

const PORT = Number(process.env.DREAM_PORT || 8806);
const MODEL = process.env.DREAM_MODEL || 'claude-opus-5-5';
const PASS = process.env.DREAM_PASSCODE || '';
const DAILY_CAP = Number(process.env.DREAM_DAILY_CAP || 300);
const STATIC = process.env.DREAM_STATIC || '';
const KEY = process.env.ANTHROPIC_API_KEY || '';
const client = KEY ? new Anthropic() : null;

const SCENE_SYSTEM = `You write a scene that one person will picture tonight as they fall asleep, so that it may come back in a dream.
Write about 150 words, in the second person and the present tense ("You are standing...").
Make it sensory and calm: what they see, hear, feel on their skin and smell, in slow, plain sentences.
It is a scene to picture, not a task list: no steps, no instructions, no advice.
Use the place, the person and the problem they give you. Keep their details exact. The problem is present in the scene and feels light and solvable.
Near the end, a soft sound rings once somewhere in the scene and the person notices it belongs to this place.
Never mention health, therapy, treatment or medical words. Never mention sleep or bedtime.
Also give a title of two to four words, taken from their own details.`;

const ANALYZE_SYSTEM = `You read a dream report that a person spoke out loud just after waking. Speech to text may have made small errors.
Give the dream a title of two to five words from its own content.
Extract tags that appear in the report itself: people, places, feelings and objects. Use short lowercase phrases of one to three words, at most 6 per list, no duplicates. Leave a list empty when the report has none.
If a scene from last night is given, judge whether it showed up in the dream:
"yes" when its place, person or problem clearly appears; "partly" when a piece or the theme of it appears; "no" when nothing of it appears.
evidence is the one sentence from the report, copied word for word, that decided your verdict most. Use an empty string when there is none.
If no scene is given, the verdict is "none" and evidence is an empty string.`;

const SCENE_SCHEMA = {
  type: 'object',
  properties: { title: { type: 'string' }, scene: { type: 'string' } },
  required: ['title', 'scene'],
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

// Limits: per address, per minute; and one cap per day for all callers.
const perIp = new Map();
let day = '';
let dayCount = 0;
function allowed(ip) {
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; dayCount = 0; perIp.clear(); }
  if (dayCount >= DAILY_CAP) return false;
  const recent = (perIp.get(ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= 8) return false;
  recent.push(now);
  perIp.set(ip, recent);
  dayCount++;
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

const clean = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
const tidy = (arr) => [...new Set((arr || []).map((t) => clean(t, 40).toLowerCase()).filter(Boolean))].slice(0, 6);

const routes = {
  async scene(body) {
    const input = clean(body.input, 2000);
    if (!input) throw Object.assign(new Error('empty'), { status: 400 });
    const fromDream = body.fromDream ? 'This is a dream they had before and want to have again. Keep its place, people and feeling.\n\n' : '';
    const out = await ask(SCENE_SYSTEM, `${fromDream}${input}`, SCENE_SCHEMA, 2000);
    return { title: clean(out.title, 60), scene: clean(out.scene, 2400), source: 'ai' };
  },
  async analyze(body) {
    const transcript = clean(body.transcript, 6000);
    if (!transcript) throw Object.assign(new Error('empty'), { status: 400 });
    const scene = clean(body.scene, 2400);
    const user = scene
      ? `Last night's scene:\n${scene}\n\nMorning report:\n${transcript}`
      : `No scene last night.\n\nMorning report:\n${transcript}`;
    const out = await ask(ANALYZE_SYSTEM, user, ANALYZE_SCHEMA, 1500);
    const verdict = scene && out.verdict !== 'none' ? out.verdict : null;
    return {
      title: clean(out.title, 60),
      tags: { people: tidy(out.people), places: tidy(out.places), feelings: tidy(out.feelings), objects: tidy(out.objects) },
      verdict,
      evidence: clean(out.evidence, 600),
      source: 'ai',
    };
  },
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (url.pathname === '/dream/api/health') {
      return send(res, 200, { ai: Boolean(client && PASS), model: client ? MODEL : null, pass: passOk(req.headers['x-dream-pass']) });
    }
    const m = url.pathname.match(/^\/dream\/api\/(scene|analyze)$/);
    if (m) {
      if (req.method !== 'POST') return send(res, 405, { error: 'post only' });
      if (!client || !PASS) return send(res, 503, { error: 'no_key' });
      if (!passOk(req.headers['x-dream-pass'])) return send(res, 401, { error: 'passcode' });
      if (!allowed(ip)) return send(res, 429, { error: 'slow down' });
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
    console.error(new Date().toISOString(), url.pathname, status, err.message);
    send(res, status, { error: status === 503 ? 'no_key' : 'failed' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`dream api on 127.0.0.1:${PORT}, ai ${client && PASS ? 'on' : 'off'}, model ${MODEL}`);
});
