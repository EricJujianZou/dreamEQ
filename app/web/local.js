// On-device fallback for when the AI server has no key or cannot be reached:
// a template scene, keyword tags and the closest line. The verdict stays manual.
// No browser globals, so Node tests can import it.

const SWAPS = [
  [/\bI am\b/gi, 'you are'], [/\bI'm\b/gi, "you're"], [/\bI was\b/gi, 'you were'],
  [/\bI've\b/gi, "you've"], [/\bI'll\b/gi, "you'll"], [/\bI'd\b/gi, "you'd"],
  [/\bmyself\b/gi, 'yourself'], [/\bmine\b/gi, 'yours'], [/\bmy\b/gi, 'your'],
  [/\bme\b/gi, 'you'], [/\bI\b/g, 'you'], [/\bwe\b/gi, 'you both'], [/\bour\b/gi, 'your'], [/\bus\b/gi, 'you both'],
];

export function toSecondPerson(text) {
  let t = text;
  for (const [re, to] of SWAPS) t = t.replace(re, to);
  return t;
}

export function sentences(text) {
  return (text.replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]*/g) || []).map((s) => s.trim()).filter(Boolean);
}

function clip(text, words) {
  const w = text.split(/\s+/).filter(Boolean);
  return w.length <= words ? text : w.slice(0, words).join(' ');
}

export function localScene(input) {
  const core = clip(sentences(toSecondPerson(input)).slice(0, 2).join(' '), 40)
    .replace(/[.!?]+$/, '')
    .replace(/^\w/, (c) => c.toLowerCase())
    .replace(/([.!?]\s+)([a-z])/g, (m, a, b) => a + b.toUpperCase());
  const scene = [
    `Let the room go quiet. You are already there: ${core}.`,
    'Feel the ground under your feet and the temperature of the air on your skin.',
    'Look slowly to your left, then to your right, and take in the colors, the edges and the way the light falls.',
    'Breathe in and notice what this place smells like.',
    'If someone is with you, let them turn toward you, and see their face clearly, close enough to touch.',
    'Whatever needs solving is here too, and it does not feel heavy.',
    'You walk toward it with your hands open, curious, and look at it from a side you have not seen before.',
    'Somewhere near you, a soft sound rings once. It belongs to this place.',
    'Each time you hear it, the scene comes back a little brighter, and you remember where you are.',
  ].join(' ');
  return { title: titleFrom(input), scene, source: 'local' };
}

export function titleFrom(text) {
  const stop = new Set(STOP);
  const words = toSecondPerson(text).toLowerCase().match(/[a-z']+/g) || [];
  const keep = words.filter((w) => !stop.has(w) && w.length > 2).slice(0, 3);
  const t = keep.join(' ') || 'Untitled scene';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const STOP = `a an the and or but so then to of in on at by for with from into onto over under up down out off
is are was were be been being am do does did have has had i me my mine you your yours we us our they them their he him his she
her it its this that these those there here what when where who why how all any some just very really like kind sort
not no yes was were would could should can will shall may might must also again still back about around through
one two get got go went going come came see saw know knew think thought feel felt said say says lot little thing things
dream dreamt dreamed dreaming remember remembered`.split(/\s+/);

const PEOPLE = `mom mum mother dad father brother sister grandma grandmother grandpa grandfather aunt uncle cousin son daughter
wife husband girlfriend boyfriend partner friend friends roommate boss teacher professor coworker classmate baby kid kids
child children stranger neighbor neighbour doctor police crowd family`.split(/\s+/);

const PLACES = `house home school university campus classroom beach ocean sea lake river forest woods mountain mountains city
street road highway car train station airport plane bus subway office room bedroom kitchen bathroom hallway basement attic roof
park garden yard field farm store shop mall restaurant cafe hotel library church temple castle bridge island desert cave
hospital gym stadium apartment elevator stairs tower village town space`.split(/\s+/);

const FEELINGS = `scared afraid fear terrified anxious nervous worried stressed panicked panic happy joy joyful calm peaceful safe
excited sad angry mad confused lost free relieved embarrassed ashamed guilty lonely curious proud frustrated weird strange
love loved warm cold tired hopeful`.split(/\s+/);

const OBJECTS = `phone key keys door doors window mirror clock watch bag ring letter book books computer laptop money wallet
water fire rain snow tree trees flower flowers ball sword gun knife shoes teeth hair light lights candle boat ship bike bicycle
dog cat bird birds snake spider fish horse wolf bear tiger lion rabbit mouse rat shark whale dragon insect bugs bees butterfly
cake food bread coffee piano guitar camera map ticket box gift cup chair bed table elevator ladder rope moon sun stars`.split(/\s+/);

function wordsOf(text) {
  return text.toLowerCase().match(/[a-z']+/g) || [];
}

export function keywordTags(transcript) {
  const words = wordsOf(transcript);
  const have = (list) => [...new Set(words.filter((w) => list.includes(w)))].slice(0, 6);
  const names = new Set();
  for (const s of sentences(transcript)) {
    const tokens = s.split(/\s+/);
    tokens.forEach((tok, i) => {
      const w = tok.replace(/[^A-Za-z']/g, '');
      if (i > 0 && /^[A-Z][a-z]{2,}$/.test(w) && !STOP.includes(w.toLowerCase()) && !PLACES.includes(w.toLowerCase())) names.add(w);
    });
  }
  return {
    people: [...names, ...have(PEOPLE)].slice(0, 6),
    places: have(PLACES),
    feelings: have(FEELINGS),
    objects: have(OBJECTS),
  };
}

// The transcript sentence that shares the most words with the scene.
export function closestLine(transcript, scene) {
  const stop = new Set(STOP);
  const sceneWords = new Set(wordsOf(toSecondPerson(scene)).filter((w) => !stop.has(w) && w.length > 2));
  let best = '';
  let bestScore = 0;
  for (const s of sentences(transcript)) {
    const score = new Set(wordsOf(toSecondPerson(s)).filter((w) => sceneWords.has(w))).size;
    if (score > bestScore) { best = s; bestScore = score; }
  }
  return best;
}

export function localAnalysis(transcript, plan) {
  return {
    tags: keywordTags(transcript),
    verdict: null,
    evidence: plan ? closestLine(transcript, plan.input || '') || closestLine(transcript, plan.scene || '') : '',
    source: 'local',
  };
}
