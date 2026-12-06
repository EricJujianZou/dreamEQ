// The rules for the clips that wait to be sent for text. No DOM and no
// network here, and the time is an argument, so the unit tests can run them.
import { MIN } from './night.js';

export const MAX_TRIES = 6;

// The wait after try number `tries` fails: 30 s, 1 min, 2 min, 4 min, 8 min,
// then at most 10 min.
export const backoff = (tries) => Math.min(10 * MIN, 15000 * 2 ** tries);

const waiting = (c, hasAudio) => c.stt === 'queued' && hasAudio(c);

// The next clip to send now, or null.
export function nextJob(nights, now, hasAudio) {
  for (const n of nights) for (const c of n.clips || []) if (waiting(c, hasAudio) && !(c.retryAt > now)) return { n, c };
  return null;
}

// Marks a failed send: the clip waits, and after MAX_TRIES it stops.
export function markFailed(c, now) {
  c.tries = (c.tries || 0) + 1;
  c.retryAt = now + backoff(c.tries);
  if (c.tries >= MAX_TRIES) c.stt = 'failed';
}

// The earliest time a waiting clip may try again, or null.
export function nextWake(nights, hasAudio) {
  const times = nights.flatMap((n) => (n.clips || []).filter((c) => waiting(c, hasAudio) && c.retryAt).map((c) => c.retryAt));
  return times.length ? Math.min(...times) : null;
}
