// Render the spoken anchor word of every preset scene into web/words/<key>.wav.
// Run once after a preset changes: node server/render-words.mjs
import { writeFile, mkdir } from 'node:fs/promises';
import { PRESETS } from '../web/presets.js';
import { speak } from './voice.mjs';

const dir = new URL('../web/words/', import.meta.url);
await mkdir(dir, { recursive: true });
for (const p of PRESETS) {
  const wav = await speak(p.anchor);
  await writeFile(new URL(`${p.key}.wav`, dir), wav);
  console.log(p.key, wav.length, 'bytes', ((wav.length - 44) / 2 / 8000).toFixed(2), 's');
}
