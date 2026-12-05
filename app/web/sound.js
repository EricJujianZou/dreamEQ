// Scene sounds and the sleep track.
// Every scene gets one short soft sound made from a seed, so the same seed
// always gives the same sound. The sleep track is one WAV file: silence for the
// delay, then a cue about every 3 minutes for 30 minutes, then the end. A cue
// is the scene's anchor word spoken quietly, a short gap, then the sound.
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

export const DEMO = { delaySec: 10, spacingSec: 5, windowSec: 40 };
export const SLEEP = { spacingSec: 180, windowSec: 1800 };
export const WORD_GAP = 0.35; // seconds between the spoken word and the sound

// Read a 16-bit PCM WAV (mono or the first channel) into floats.
export function parseWav(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a wav');
  let o = 12, rate = 0, channels = 1, bits = 16;
  while (o + 8 <= bytes.length) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === 'fmt ') {
      channels = v.getUint16(o + 10, true);
      rate = v.getUint32(o + 12, true);
      bits = v.getUint16(o + 22, true);
    } else if (id === 'data') {
      if (bits !== 16 || !rate) throw new Error('need 16-bit pcm');
      const end = Math.min(bytes.length, o + 8 + size);
      const n = Math.floor((end - o - 8) / (2 * channels));
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = v.getInt16(o + 8 + i * 2 * channels, true) / 32768;
      return { rate, samples: out };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('no data chunk');
}

// Windowed-sinc resampler with a low-pass at 0.45 of the lower rate, so the
// spoken word has no aliasing when it goes down to 8 kHz.
export function resample(samples, from, to) {
  if (from === to) return Float32Array.from(samples);
  const ratio = from / to;
  const n = Math.floor(samples.length / ratio);
  const out = new Float32Array(n);
  const cutoff = (0.45 * Math.min(from, to)) / from; // cycles per input sample
  const half = 16 * Math.max(1, ratio);
  for (let i = 0; i < n; i++) {
    const center = i * ratio;
    const lo = Math.max(0, Math.ceil(center - half));
    const hi = Math.min(samples.length - 1, Math.floor(center + half));
    let acc = 0;
    for (let k = lo; k <= hi; k++) {
      const x = k - center;
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const win = 0.5 + 0.5 * Math.cos((Math.PI * x) / half);
      acc += samples[k] * sinc * win;
    }
    out[i] = acc;
  }
  return out;
}

// Turn a spoken word recording into a cue part: resample, trim the silence at
// both ends, set the peak to 1 and soften the edges.
export function prepareWord(samples, fromRate, rate = RATE) {
  const x = resample(samples, fromRate, rate);
  let peak = 0;
  for (const s of x) peak = Math.max(peak, Math.abs(s));
  if (peak === 0) return null;
  const gate = peak * 0.03;
  let a = 0, b = x.length - 1;
  while (a < b && Math.abs(x[a]) < gate) a++;
  while (b > a && Math.abs(x[b]) < gate) b--;
  a = Math.max(0, a - Math.round(0.02 * rate));
  b = Math.min(x.length - 1, b + Math.round(0.06 * rate));
  const out = x.slice(a, b + 1);
  const fadeIn = Math.round(0.01 * rate), fadeOut = Math.round(0.05 * rate);
  for (let i = 0; i < out.length; i++) {
    let g = 1 / peak;
    if (i < fadeIn) g *= i / fadeIn;
    if (out.length - 1 - i < fadeOut) g *= (out.length - 1 - i) / fadeOut;
    out[i] *= g;
  }
  return out;
}

// One cue: the anchor word spoken quietly, a short gap, then the scene's sound
// with its fade-in. Without a word the cue is the sound alone.
export function cuePcm(sound, word, { rate = RATE, gain = 0.16, fadeInSec = 1.2, wordGain = 0.14 } = {}) {
  const s = toPcm16(sound, gain, fadeInSec, rate);
  if (!word || !word.length) return { pcm: s, soundOffsetSec: 0 };
  const w = toPcm16(word, wordGain, 0, rate);
  const gap = Math.round(WORD_GAP * rate);
  const pcm = new Int16Array(w.length + gap + s.length);
  pcm.set(w, 0);
  pcm.set(s, w.length + gap);
  return { pcm, soundOffsetSec: (w.length + gap) / rate };
}

// Build a WAV as a list of parts for new Blob(parts). Silence reuses one
// zero buffer, so the parts stay small in memory until the Blob is made.
export function buildTrack(sound, times, { rate = RATE, gain = 0.16, fadeInSec = 1.2, tailSec = 0.6, word = null, wordGain = 0.14 } = {}) {
  const { pcm, soundOffsetSec } = cuePcm(sound, word, { rate, gain, fadeInSec, wordGain });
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
    soundOffsetSec,
    cueSec: pcm.length / rate,
  };
}

// The sleep plan for a scene. In demo speed a cue with a spoken word can run
// past 5 seconds, so the spacing grows to keep 0.6 s of quiet between cues.
export function sleepPlan(seed, { demo = false, delayMin = 15, word = null } = {}) {
  const sound = renderCue(seed);
  const cueSec = (sound.length + (word && word.length ? word.length + Math.round(WORD_GAP * RATE) : 0)) / RATE;
  const plan = demo
    ? { ...DEMO, spacingSec: Math.max(DEMO.spacingSec, Math.ceil(cueSec + 0.6)) }
    : { delaySec: delayMin * 60, ...SLEEP };
  return { sound, plan, times: cueTimes(plan) };
}

export function sleepTrack(seed, { demo = false, delayMin = 15, word = null } = {}) {
  const { sound, plan, times } = sleepPlan(seed, { demo, delayMin, word });
  return { ...buildTrack(sound, times, { gain: 0.16, fadeInSec: 1.2, word, wordGain: 0.14 }), plan };
}

// Bed for rehearsal: the word and the sound every few seconds under the narration.
export function rehearsalBed(seed, { seconds = 240, every = 9, word = null } = {}) {
  const times = [];
  for (let t = 0.3; t < seconds; t += every) times.push(t);
  return buildTrack(renderCue(seed), times, { gain: 0.32, fadeInSec: 0.4, word, wordGain: 0.3 });
}

export function previewTrack(seed, word = null) {
  return buildTrack(renderCue(seed), [0.15], { gain: 0.6, fadeInSec: 0.2, tailSec: 0.3, word, wordGain: 0.5 });
}
