# Dream demo

A phone web app for iPhone Safari. Live at https://apps.ericzou.dev/dream/

The user picks a scene with one anchor word (or builds one), then taps Start
sleep. One near-black sleep screen stays open until the user answers "Did
<anchor> show up?". One audio element plays one generated track: the scene
narration, silence for the delay, then the anchor word and the scene's sound
at each cue. The cues run on the clock. The app does not detect sleep.

## Folders

- `web/`: the app. No build step. `app.js` has the screens.
  - `nightRow(n)` draws one night in the Journal list.
  - `entryView(n)` draws an open night (clips, note, tags, "Dream this again").
  - `sound.js` makes the track as one WAV. `recorder.js` and `clips.js` record
    and keep clips in IndexedDB on the phone.
- `server/`: the API, Node, no framework. All routes are in `server.mjs`:
  `/dream/api/health`, `scene`, `analyze` (Claude), `transcribe` (ElevenLabs
  speech to text), `word` (Piper speaks the anchor word).
- `deploy/`: the deploy script, the user service and the nginx lines.
- `tests/e2e.mjs`: the end to end test in a headless browser at 390px.

## Keys

The API reads `/home/ubuntu/data/dream/secrets.env` (mode 600, not in git):

- `DREAM_PASSCODE`: required for every keyed call (header `x-dream-pass`).
  Open the app once with `#k=<passcode>` after the URL to save it on the phone.
- `ANTHROPIC_API_KEY`: optional. Without it, scenes and reports come from
  templates on the phone, labelled as such.
- `ELEVENLABS_API_KEY`: optional. Without it, the phone's speech recognition
  makes the text, labelled as such.
- `DREAM_STT_MODEL` (default `scribe_v3`) and `DREAM_MODEL` (default
  `claude-opus-5-5`) are optional.

After you change the file: `systemctl --user restart dream`

## Deploy

    app/deploy/deploy.sh

It copies `web/` to `/srv/apps/dream`, copies the API to `~/apps/dream`,
restarts the user service `dream` (127.0.0.1:8806) and curls three URLs for a
200. nginx needs the lines in `deploy/nginx-dream.conf` once. They are in the
apps.ericzou.dev site since 2026-12-05.

## Test

    node app/tests/e2e.mjs

It starts its own API with a mock ElevenLabs, runs the three screens in demo
speed, decodes the track to check the cue times, and checks that entries
survive a reload.

## Analytics

Umami website id `91e309fa-7047-4216-88cc-976b8ecac1fe`. The event list is in
the pull-numbers skill.
