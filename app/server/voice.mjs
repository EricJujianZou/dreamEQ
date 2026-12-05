// Speaks one anchor word with Piper (an on-device text-to-speech engine) and
// returns it as a short 8 kHz WAV, ready to go into the sleep track.
// The voice is en_US-libritts_r-medium (LibriTTS-R data, CC BY 4.0).
//
// Env: DREAM_PIPER (piper binary), DREAM_VOICE (.onnx model), DREAM_SPEAKER (300).
import { spawn } from 'node:child_process';
import { prepareWord, toPcm16, wavHeader, RATE } from '../web/sound.js';

const TTS = '/home/ubuntu/apps/dream-tts';
export const PIPER = process.env.DREAM_PIPER || `${TTS}/venv/bin/piper`;
export const VOICE = process.env.DREAM_VOICE || `${TTS}/en_US-libritts_r-medium.onnx`;
export const SPEAKER = String(process.env.DREAM_SPEAKER || 300);
const PIPER_RATE = 22050;

// Only short names and words: letters, digits, spaces, apostrophes, hyphens.
export function cleanWord(text) {
  const t = String(text || '').normalize('NFC').replace(/[^\p{L}\p{N}' -]/gu, ' ').replace(/\s+/g, ' ').trim();
  return t.slice(0, 40);
}

let queue = Promise.resolve();

// Run one Piper job at a time, so a burst of requests cannot load the box.
export function speak(text) {
  const job = queue.then(() => run(text));
  queue = job.catch(() => {});
  return job;
}

function run(text) {
  return new Promise((resolve, reject) => {
    const p = spawn(PIPER, ['-m', VOICE, '-s', SPEAKER, '--length-scale', '1.2', '--output-raw'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('tts timeout')); }, 20_000);
    p.stdout.on('data', (c) => chunks.push(c));
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`piper exit ${code}`));
      const raw = Buffer.concat(chunks);
      const n = Math.floor(raw.length / 2);
      const floats = new Float32Array(n);
      for (let i = 0; i < n; i++) floats[i] = raw.readInt16LE(i * 2) / 32768;
      const word = prepareWord(floats, PIPER_RATE, RATE);
      if (!word) return reject(new Error('silent'));
      const pcm = toPcm16(word, 0.95, 0, RATE);
      const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      resolve(Buffer.concat([Buffer.from(wavHeader(data.length, RATE)), data]));
    });
    p.stdin.end(`${text}.`);
  });
}
