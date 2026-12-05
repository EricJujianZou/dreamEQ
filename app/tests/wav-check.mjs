// Decode the sleep track bytes and check where the sound really starts.
// Run: node app/tests/wav-check.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sleepTrack, rehearsalBed, renderCue, hashString, cueParams, parseWav, RATE } from '../web/sound.js';
import { PRESETS } from '../web/presets.js';

function toBytes(parts) {
  return Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength)));
}

function decode(buf) {
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  assert.equal(buf.readUInt16LE(20), 1, 'PCM');
  assert.equal(buf.readUInt16LE(22), 1, 'mono');
  const rate = buf.readUInt32LE(24);
  assert.equal(buf.readUInt16LE(34), 16, '16 bit');
  assert.equal(buf.toString('ascii', 36, 40), 'data');
  const dataBytes = buf.readUInt32LE(40);
  assert.equal(buf.readUInt32LE(4), 36 + dataBytes, 'RIFF size');
  assert.equal(buf.length, 44 + dataBytes, 'file length matches header');
  const samples = new Int16Array(buf.buffer.slice(buf.byteOffset + 44, buf.byteOffset + 44 + dataBytes));
  return { rate, samples };
}

// A cue onset is the first non-zero sample after at least 1 second of silence.
// The fade in starts from zero, so the first non-zero sample comes a few ms late.
function onsets({ rate, samples }) {
  const found = [];
  let quiet = rate; // treat the start as silence
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    peak = Math.max(peak, v);
    if (v === 0) { quiet++; continue; }
    if (quiet >= rate) found.push(i / rate);
    quiet = 0;
  }
  return { found, peak };
}

// With a spoken word, each cue is: word, a quiet gap, then the sound. Check
// that the gap is silent and the sound comes back at onset + soundOffsetSec.
function checkWordGap(label, wav, t, track) {
  const at = (s) => Math.round(s * wav.rate);
  const soundAt = t + track.soundOffsetSec;
  let gapLoud = 0;
  for (let i = at(soundAt - 0.25); i < at(soundAt - 0.01); i++) gapLoud = Math.max(gapLoud, Math.abs(wav.samples[i]));
  assert.equal(gapLoud, 0, `${label}: gap before the sound at ${soundAt}s is not silent`);
  let back = -1;
  for (let i = at(soundAt - 0.01); i < at(soundAt + 0.05); i++) if (wav.samples[i] !== 0) { back = i / wav.rate; break; }
  assert.ok(back >= 0, `${label}: no sound within 50 ms of ${soundAt}s`);
}

function check(label, track, expected, maxSeconds) {
  const buf = toBytes(track.parts);
  const wav = decode(buf);
  assert.equal(wav.rate, RATE);
  const { found, peak } = onsets(wav);
  const duration = wav.samples.length / wav.rate;
  assert.equal(found.length, expected.length, `${label}: cue count ${found.length}`);
  found.forEach((t, i) => assert.ok(t - expected[i] >= 0 && t - expected[i] < 0.05, `${label}: cue ${i} at ${t}s, want ${expected[i]}s`));
  if (track.soundOffsetSec > 0) expected.forEach((t) => checkWordGap(label, wav, t, track));
  if (maxSeconds) assert.ok(duration < maxSeconds, `${label}: ${duration}s is too long`);
  assert.ok(peak <= Math.ceil(0.16 * 32767), `${label}: peak ${peak} is too loud`);
  const word = track.soundOffsetSec > 0 ? `, word then sound ${track.soundOffsetSec.toFixed(2)} s later` : '';
  console.log(`${label}: 1 WAV, ${(buf.length / 1e6).toFixed(1)} MB, ${duration.toFixed(1)} s, cues at ${found.map((t) => +t.toFixed(3)).join(', ')} s${word}, peak ${(peak / 32767).toFixed(3)} of full scale`);
}

const seed = hashString('the roof of my old school at night, my brother is there, we need to fix the clock');

// Same seed gives the same sound; another seed gives another.
assert.deepEqual(renderCue(seed), renderCue(seed));
assert.notDeepEqual(renderCue(seed), renderCue(seed + 1));
for (let s = 1; s < 200; s++) {
  const d = cueParams(hashString('scene ' + s)).duration;
  assert.ok(d >= 2 && d <= 4, `sound length ${d}`);
}

// Times are written out here, not taken from the code under test.
const demoWant = [10, 15, 20, 25, 30, 35, 40, 45];
check('demo speed, sound only', sleepTrack(seed, { demo: true }), demoWant, 60);

const realWant = Array.from({ length: 10 }, (_, k) => 15 * 60 + k * 180);
check('default 15 min, sound only', sleepTrack(seed, { delayMin: 15 }), realWant);

const longWant = Array.from({ length: 10 }, (_, k) => 45 * 60 + k * 180);
check('longest 45 min, sound only', sleepTrack(seed, { delayMin: 45 }), longWant);

// The real spoken word of a preset, as the phone gets it.
const words = new URL('../web/words/', import.meta.url);
for (const p of PRESETS) {
  const { rate, samples } = parseWav(await readFile(new URL(`${p.key}.wav`, words)));
  assert.equal(rate, RATE, `${p.key}: word rate`);
  const sec = samples.length / rate;
  assert.ok(sec > 0.2 && sec < 1.5, `${p.key}: word is ${sec}s`);
}
const sea = PRESETS.find((p) => p.key === 'sea');
const word = parseWav(await readFile(new URL('sea.wav', words))).samples;
const demoWord = sleepTrack(sea.seed, { demo: true, word });
const step = demoWord.plan.spacingSec;
assert.ok(step >= 5 && step <= 8, `demo spacing with a word is ${step}s`);
const demoWordWant = [];
for (let t = 0; t < 40; t += step) demoWordWant.push(10 + t);
check(`demo speed, word "${sea.anchor}", ${step} s apart`, demoWord, demoWordWant, 60);
check(`default 15 min, word "${sea.anchor}"`, sleepTrack(sea.seed, { delayMin: 15, word }), realWant);

const bed = toBytes(rehearsalBed(seed, { word }).parts);
decode(bed);
console.log(`rehearsal bed: ${(bed.length / 1e6).toFixed(1)} MB`);
console.log('wav-check pass');
