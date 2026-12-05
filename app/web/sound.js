// Scene sounds and the sleep track.
// Every scene gets one short soft sound made from a seed, so the same seed
// always gives the same sound. The sleep track is one WAV file: silence for the
// delay, then the sound about every 3 minutes for 30 minutes, then the end.
// iOS Safari keeps a playing <audio> element going when the phone locks, but it
// stops timers, so the cue times live inside the audio file and not in setTimeout.
// This module has no browser globals, so Node tests can import it.

export const RATE = 8000; // 8 kHz mono 16-bit keeps a 75 minute track near 70 MB

export function hashString(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function rng(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SCALE = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2]; // major pentatonic plus octave
const ROOTS = [196, 220, 233.08, 246.94, 261.63, 293.66, 329.63];
const TIMBRES = [
  { name: 'bell', partials: [[1, 1], [2.76, 0.32], [5.4, 0.12]], decay: 1.6 },
  { name: 'glass', partials: [[1, 1], [3, 0.22], [5, 0.08]], decay: 2.2 },
  { name: 'soft', partials: [[1, 1], [2, 0.18]], decay: 1.2 },
  { name: 'hollow', partials: [[1, 1], [1.5, 0.25], [3.01, 0.1]], decay: 1.8 },
];

export function cueParams(seed) {
  const r = rng(seed);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const duration = 2 + r() * 2; // 2 to 4 seconds
  const count = 2 + Math.floor(r() * 3); // 2 to 4 notes
  const root = pick(ROOTS);
  const timbre = pick(TIMBRES);
  const notes = [];
  let step = Math.floor(r() * 3);
  for (let i = 0; i < count; i++) {
    const at = (i / count) * duration * 0.55 + r() * 0.08;
    notes.push({ at, freq: root * SCALE[step % SCALE.length], amp: 0.75 + r() * 0.25 });
    step += 1 + Math.floor(r() * 2);
  }
  return {
    seed: seed >>> 0,
    duration,
    timbre: timbre.name,
    partials: timbre.partials,
    decay: timbre.decay,
    tremoloRate: 3 + r() * 3,
    tremoloDepth: r() * 0.15,
    notes,
  };
}

// Render the sound at full scale (peak 1). The caller sets the volume.
export function renderCue(seed, rate = RATE) {
  const p = cueParams(seed);
  const n = Math.round(p.duration * rate);
  const out = new Float32Array(n);
  const nyquistSafe = rate * 0.4;
  for (const note of p.notes) {
    const start = Math.round(note.at * rate);
    for (const [ratio, amp] of p.partials) {
      const f = note.freq * ratio;
      if (f > nyquistSafe) continue;
      const w = (2 * Math.PI * f) / rate;
      for (let i = start; i < n; i++) {
        const t = (i - start) / rate;
        const attack = Math.min(1, t / 0.06);
        const env = attack * Math.exp(-t * p.decay * (1 + ratio * 0.15));
        out[i] += Math.sin(w * (i - start)) * amp * note.amp * env;
      }
    }
  }
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const trem = 1 - p.tremoloDepth * (0.5 + 0.5 * Math.sin((2 * Math.PI * p.tremoloRate * i) / rate));
    const tail = Math.min(1, (n - i) / (0.35 * rate)); // soft end, no click
    out[i] *= trem * tail;
    peak = Math.max(peak, Math.abs(out[i]));
  }
  if (peak > 0) for (let i = 0; i < n; i++) out[i] /= peak;
  return out;
}

// Peak per bin, for drawing the sound as a small waveform.
export function envelope(samples, bins = 48) {
  const out = [];
  const size = Math.max(1, Math.floor(samples.length / bins));
  for (let b = 0; b < bins; b++) {
    let peak = 0;
    for (let i = b * size; i < Math.min(samples.length, (b + 1) * size); i++) peak = Math.max(peak, Math.abs(samples[i]));
    out.push(peak);
  }
  return out;
}

export function toPcm16(samples, gain = 1, fadeInSec = 0, rate = RATE) {
  const pcm = new Int16Array(samples.length);
  const fadeN = Math.max(1, Math.round(fadeInSec * rate));
  for (let i = 0; i < samples.length; i++) {
    const fade = fadeInSec > 0 && i < fadeN ? Math.sin(((i / fadeN) * Math.PI) / 2) ** 2 : 1;
    const v = Math.max(-1, Math.min(1, samples[i] * gain * fade));
    pcm[i] = Math.round(v * 32767);
  }
  return pcm;
}

export function wavHeader(dataBytes, rate = RATE) {
  const b = new ArrayBuffer(44);
  const v = new DataView(b);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, dataBytes, true);
  return new Uint8Array(b);
}

// Cue start times in seconds: one every spacing, inside the window, after the delay.
export function cueTimes({ delaySec, spacingSec = 180, windowSec = 1800 }) {
  const times = [];
  for (let t = 0; t < windowSec; t += spacingSec) times.push(delaySec + t);
  return times;
}

export const DEMO = { delaySec: 10, spacingSec: 5, windowSec: 45 };
export const SLEEP = { spacingSec: 180, windowSec: 1800 };

// Build a WAV as a list of parts for new Blob(parts). Silence reuses one
// zero buffer, so the parts stay small in memory until the Blob is made.
export function buildTrack(cue, times, { rate = RATE, gain = 0.16, fadeInSec = 1.2, tailSec = 0.6 } = {}) {
  const pcm = toPcm16(cue, gain, fadeInSec, rate);
  const second = new Int16Array(rate);
  const body = [];
  let cursor = 0; // samples written so far
  const starts = [];
  const silence = (count) => {
    while (count >= rate) { body.push(second); count -= rate; }
    if (count > 0) body.push(new Int16Array(count));
  };
  for (const t of times) {
    const at = Math.round(t * rate);
    if (at < cursor) throw new Error('cues overlap');
    silence(at - cursor);
    starts.push(at);
    body.push(pcm);
    cursor = at + pcm.length;
  }
  const tail = Math.round(tailSec * rate);
  silence(tail);
  cursor += tail;
  return {
    parts: [wavHeader(cursor * 2, rate), ...body],
    durationSec: cursor / rate,
    bytes: 44 + cursor * 2,
    starts: starts.map((s) => s / rate),
  };
}

export function sleepTrack(seed, { demo = false, delayMin = 15 } = {}) {
  const plan = demo ? DEMO : { delaySec: delayMin * 60, ...SLEEP };
  return buildTrack(renderCue(seed), cueTimes(plan), { gain: 0.16, fadeInSec: 1.2 });
}

// Bed for rehearsal: the sound every few seconds under the narration.
export function rehearsalBed(seed, { seconds = 240, every = 8 } = {}) {
  const times = [];
  for (let t = 0.3; t < seconds; t += every) times.push(t);
  return buildTrack(renderCue(seed), times, { gain: 0.32, fadeInSec: 0.4 });
}

export function previewTrack(seed) {
  return buildTrack(renderCue(seed), [0.15], { gain: 0.6, fadeInSec: 0.2, tailSec: 0.3 });
}
