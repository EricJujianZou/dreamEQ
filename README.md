# dreamEQ

dreamEQ is a phone web app that plays a quiet spoken word during sleep and records what you remember when you wake. The aim is to find out if a chosen word or scene can show up in a dream.

Live demo: https://apps.ericzou.dev/dream/

Headband preview: https://media.ericzou.dev/dream-headband/

## How it works

1. Choose a scene. Each scene has one anchor word, for example "mountain".
2. Tap Start sleep. One audio track plays silence first. Then it speaks the anchor word quietly at intervals, timed for when dreams are likely.
3. When you wake, record a voice note on the same dark screen. The app changes the voice note into text.
4. Answer one question: did the word show up? Yes, partly, no, or don't remember.
5. The journal shows your past nights and your hit rate. You can make a picture from a voice note.

The app uses a clock for the timing. It does not detect sleep or sleep stages. It makes no sound other than the cues, and it does not wake you.

## Folders

- `app/`: the web app, its Node server, the tests and the deploy files. See `app/README.md` for how to run it.
- `headband/`: a page that replays one public overnight EEG recording. It compares cues timed by a sleep-stage model with cues timed by a clock. It is a replay of recorded data from another person. It is not a product. See `headband/README.md`.

## Limits

- This is a demo. It is not a medical device and it makes no health claims.
- The effect of the cues is not proved. The journal exists to measure it.
- The headband page shows one night from one person.

## Credits

- Sleep-EDF Expanded dataset, PhysioNet, ODC-By 1.0: https://physionet.org/content/sleep-edfx/1.0.0/
- YASA sleep staging, BSD 3-Clause: https://github.com/raphaelvallat/yasa
- Spoken word clips: Piper text to speech (https://github.com/rhasspy/piper), voice en_US-libritts_r-medium (speaker 300), trained on LibriTTS-R (Koizumi et al., https://www.openslr.org/141/), CC BY 4.0, https://creativecommons.org/licenses/by/4.0/. The clips were trimmed and resampled to 8 kHz.
- ElevenLabs Scribe for speech to text, and the OpenAI image API for pictures.

## License

MIT. See `LICENSE`.
