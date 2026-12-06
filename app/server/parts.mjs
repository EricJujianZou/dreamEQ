// Small parts of the server that hold no keys and make no calls: the limits,
// the body reader, the passcode check and the static path check. They take the
// time as an argument, so the unit tests can run them with a fake clock.
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';

// At most `max` events per key (an address) in a window of `ms`.
// Counters live in memory. Keys with no event in the window are removed when
// the map gets big, so many addresses cannot fill the memory.
export function windowLimit(ms, max) {
  const hits = new Map();
  const recent = (key, now) => (hits.get(key) || []).filter((t) => now - t < ms);
  return {
    full: (key, now = Date.now()) => recent(key, now).length >= max,
    add(key, now = Date.now()) {
      if (hits.size >= 5000) for (const [k, times] of hits) if (!times.some((t) => now - t < ms)) hits.delete(k);
      hits.set(key, [...recent(key, now), now]);
    },
    get size() { return hits.size; },
  };
}

// At most `max` events per UTC day, for all callers together.
export function dayLimit(max) {
  let day = '';
  let count = 0;
  const roll = (now) => {
    const d = new Date(now).toISOString().slice(0, 10);
    if (d !== day) { day = d; count = 0; }
  };
  return {
    full(now = Date.now()) { roll(now); return count >= max; },
    add(now = Date.now()) { roll(now); count++; },
  };
}

const fail = (message, status) => Object.assign(new Error(message), { status });

// Reads a request body of at most `limit` bytes. A larger body is a 413.
export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(fail('too big', 413)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Reads a JSON body. Text that is not JSON is a 400.
export async function readJson(req, limit = 24_000) {
  const raw = await readBody(req, limit);
  try { return JSON.parse(raw.toString('utf8') || '{}'); } catch { throw fail('bad json', 400); }
}

// Compares a passcode in constant time. With no passcode set, nothing matches.
export function passMatches(given, pass) {
  if (!pass) return false;
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(pass);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Security headers for the web files. nginx sends the same list in production
// (deploy/nginx-dream.conf); the e2e test checks that the two lists match and
// runs the whole app under this policy. Only the app's own files run, plus the
// Umami analytics script; no other site may show the app in a frame.
export const WEB_HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self' https://analytics.ugmi.ca; connect-src 'self' blob: https://analytics.ugmi.ca; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(self)',
};

// The file for a path under the web folder, or null when the path leaves it.
// The check adds the separator, so a folder such as "web-old" next to "web"
// does not pass.
export function staticFile(root, rel) {
  const base = path.resolve(root);
  const file = path.resolve(base, `.${path.sep}${rel}`);
  return file.startsWith(base + path.sep) ? file : null;
}
