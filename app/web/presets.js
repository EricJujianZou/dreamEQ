// Preset scenes. Each one is an anchor (one place, thing or person) with a
// short scene around it. The sound seed is fixed, so a preset always has the
// same sound. The spoken anchor word is pre-rendered in words/<key>.wav.
import { hashString } from './sound.js';

const RAW = [
  ['sea', 'The sea', 'You are standing at the edge of the sea. The sand is cool and firm under your bare feet, and each wave reaches a little closer before it slides back. The air tastes of salt. Far out, the water turns from green to deep blue, and the light moves on it in long slow lines. You walk along the edge where the foam fades. A soft sound rings once behind you, and you know you are by the sea.'],
  ['mountain', 'The mountain', 'You are high on a mountain path in the early morning. The air is thin and clean, and every breath feels cold at the back of your throat. Grey rock rises on your left, warm where the sun has reached it. Below you the valley is still full of mist. Your boots find each step without effort. When you look up, the summit is close, sharp against a pale sky. A soft sound rings once from the rocks, and you know you are on the mountain.'],
  ['house', 'Your old house', 'You open the front door of the house you grew up in. It smells exactly as it did, of wood and of something cooking. The floor creaks in the same place by the stairs. Light comes through the kitchen window and lands on the table. You run your hand along the wall as you walk, and it feels smooth and familiar. Every room is where you left it. A soft sound rings once down the hall, and you know you are home.'],
  ['forest', 'The forest', 'You walk into a quiet forest after rain. The ground is soft with needles and moss, and it gives a little under each step. Tall trunks stand all around you, dark and wet, and the air smells green. Drops fall now and then from high branches and tap on the leaves. Ahead, a path of pale light leads between the trees. You follow it slowly. A soft sound rings once among the trunks, and you know you are in the forest.'],
  ['train', 'The night train', 'You sit by the window of a night train. The seat is soft and the carriage hums under you in a steady rhythm. Outside, dark fields slide past, and now and then a small town glows and is gone. Your reflection floats faintly on the glass over the landscape. A warm lamp lights the book on your lap. The train leans gently into a long curve. A soft sound rings once along the carriage, and you know you are on the night train.'],
  ['library', 'The library', 'You step into a large old library late in the evening. The shelves climb higher than you can reach, and a ladder rests against one of them. Green lamps glow over long wooden tables. It is so quiet that you can hear a page turn somewhere far away. You pull out a heavy book and its spine is cool in your hand. When you open it, the words are clear and easy to read. A soft sound rings once between the shelves, and you know you are in the library.'],
  ['sky', 'The sky', 'You are standing on a wide hill in a warm wind, and you feel light. You push off the grass and the ground drops away below you, slowly, as if you were floating in water. The wind holds you. Fields and roads spread out beneath you like a map, and a river shines between them. You lean to one side and turn with ease. The clouds are close enough to touch and cool on your face. A soft sound rings once in the wind, and you know you are in the sky.'],
  ['rooftop', 'The rooftop', 'You stand on a flat rooftop above a city at night. The concrete still holds the warmth of the day under your hands. Thousands of windows glow below you, and the streets are lines of moving light. The traffic is far away and soft, like the sea. A cool breeze comes up from the street and touches your face. Above you a few bright stars show through the haze. A soft sound rings once over the roofs, and you know you are on the rooftop.'],
];

export const PRESETS = RAW.map(([key, anchor, scene]) => ({
  id: `preset:${key}`,
  key,
  anchor,
  scene,
  source: 'preset',
  seed: hashString(`preset:${key}`),
  word: `words/${key}.wav`,
}));
