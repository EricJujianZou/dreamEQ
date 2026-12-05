// Decode the sleep track bytes and check where the sound really starts.
// Run: node app/tests/wav-check.mjs
import assert from 'node:assert/strict';
import { sleepTrack, rehearsalBed, renderCue, hashString, cueParams, RATE } from '../web/sound.js';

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

function check(label, track, expected, maxSeconds) {
  const buf = toBytes(track.parts);
  const wav = decode(buf);
  assert.equal(wav.rate, RATE);
  const { found, peak } = onsets(wav);
  const duration = wav.samples.length / wav.rate;
  assert.equal(found.length, expected.length, `${label}: cue count ${found.length}`);
  found.forEach((t, i) => assert.ok(t - expected[i] >= 0 && t - expected[i] < 0.05, `${label}: cue ${i} at ${t}s, want ${expected[i]}s`));
  if (maxSeconds) assert.ok(duration < maxSeconds, `${label}: ${duration}s is too long`);
  assert.ok(peak <= Math.ceil(0.16 * 32767), `${label}: peak ${peak} is too loud`);
  console.log(`${label}: 1 WAV, ${(buf.length / 1e6).toFixed(1)} MB, ${duration.toFixed(1)} s, cues at ${found.map((t) => +t.toFixed(3)).join(', ')} s, peak ${(peak / 32767).toFixed(3)} of full scale`);
}

const seed = hashString('the roof of my old school at night, my brother is there, we need to fix the clock');

// Same seed gives the same sound; another seed gives another.
assert.deepEqual(renderCue(seed), renderCue(seed));
assert.notDeepEqual(renderCue(seed), renderCue(seed + 1));
for (let s = 1; s < 200; s++) {
  const d = cueParams(hashString('scene ' + s)).duration;
  assert.ok(d >= 2 && d <= 4, `sound length ${d}`);
}

const demoWant = [10, 15, 20, 25, 30, 35, 40, 45, 50];
check('demo speed', sleepTrack(seed, { demo: true }), demoWant, 60);

const realWant = Array.from({ length: 10 }, (_, k) => 15 * 60 + k * 180);
check('default 15 min', sleepTrack(seed, { delayMin: 15 }), realWant);

const longWant = Array.from({ length: 10 }, (_, k) => 45 * 60 + k * 180);
check('longest 45 min', sleepTrack(seed, { delayMin: 45 }), longWant);

const bed = toBytes(rehearsalBed(seed).parts);
decode(bed);
console.log(`rehearsal bed: ${(bed.length / 1e6).toFixed(1)} MB`);
console.log('wav-check pass');
