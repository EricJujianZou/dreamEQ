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
  - `entryView(n)` draws an open night (picture or quote, clips, note, tags,
    "Dream this again"). `cardView(n)` draws the picture or the quote.
  - `sound.js` makes the track as one WAV. `recorder.js` and `clips.js` record
    and keep clips in IndexedDB on the phone.
- `server/`: the API, Node, no framework. All routes are in `server.mjs`:
  `/dream/api/health`, `scene`, `analyze` (Claude), `transcribe` (ElevenLabs
  speech to text), `word` (Piper speaks the anchor word), `picture` (OpenAI
  makes one picture of a dream).
- `deploy/`: the deploy script, the user service and the nginx lines.
- `tests/e2e.mjs`: the end to end test in a headless browser at 390px.

## Keys

The API reads `/home/ubuntu/data/dream/secrets.env` (mode 600, not in git):

- `ANTHROPIC_API_KEY`: optional. Without it, scenes and reports come from
  templates on the phone, labelled as such.
- `ELEVENLABS_API_KEY`: optional. Without it, the phone's speech recognition
  makes the text, labelled as such.
- `OPENAI_API_KEY`: optional. Without it, the app does not show "Make a
  picture", Settings shows "Pictures: Off", and "Show my words" still works.
- `DREAM_STT_MODEL` (default `scribe_v3`), `DREAM_MODEL` (default
  `claude-opus-5-5`) and `DREAM_IMAGE_MODEL` (default
  `gpt-image-2.6-sunburst`) are optional.
- `DREAM_DAILY_CAP`: optional. The maximum number of keyed calls in one day
  (UTC) for all visitors together. The default is 100.
- `DREAM_REQUIRE_PASS=1` and `DREAM_PASSCODE`: optional, off by default. When
  the switch is on, each keyed call must send the passcode in the header
  `x-dream-pass`, or the API answers 401. Open the app once with
  `#k=<passcode>` after the URL to save the passcode on the phone. When the
  switch is on and `DREAM_PASSCODE` is empty, the keyed routes stay closed.

After you change the file: `systemctl --user restart dream`

The last line of `journalctl --user -u dream -n 1 -o cat` tells which parts
are on, whether the passcode is required, and the limits.

## Limits

The keyed routes (`scene`, `analyze`, `transcribe`, `picture`) are open to
every visitor. No passcode is necessary. These limits protect the keys:

- Each address: 20 keyed calls in one hour. Of these, 5 can be pictures. The
  next call gets 429 and a plain message.
- All visitors together: `DREAM_DAILY_CAP` keyed calls in one day (100 by
  default). The next call gets 503 with `error: "daily_cap"`. The health route
  then gives `capped: true` and shows the features as off.
- A refused call does not count. The counters are in memory, so a restart sets
  them to zero.
- At the cap, the phone uses its fallbacks, as it does with no key: templates
  for scenes, the phone's speech recognition for text. The picture button
  shows "Limit reached today".
- The API gets the address from `X-Forwarded-For`. nginx sets this header to
  the real address (`$remote_addr`) and the API listens on 127.0.0.1 only, so a
  visitor cannot change it.
- The size limits do not change: 24 KB for a JSON body and 16 MB for a clip.

## Dream pictures

- The app makes a picture only when the user taps "Make a picture" on a night
  that has a voice note transcript.
- The request to OpenAI holds only a style line and the transcript. It does
  not hold a name, an email, the app name or a user id.
- The route uses the same limits as the other keyed routes, and also a limit
  of 5 pictures in one hour for each address. The call stops after 85
  seconds, because nginx stops at 90.
- The phone keeps the picture in the IndexedDB clip store (id `pic-<night id>`).
  The server does not keep it. The server log gives the size and the token
  count of each picture, not the text.

## Deploy

    app/deploy/deploy.sh

It copies `web/` to `/srv/apps/dream`, copies the API to `~/apps/dream`,
restarts the user service `dream` (127.0.0.1:8806) and curls three URLs for a
200. nginx needs the lines in `deploy/nginx-dream.conf` once. They are in the
apps.ericzou.dev site since 2026-12-05.

## Test

    node app/tests/e2e.mjs

It starts its own API with a mock ElevenLabs and a mock OpenAI, runs the three
screens in demo speed, decodes the track to check the cue times, and checks
that entries and pictures survive a reload. It also checks the limits and the
passcode switch. It uses the ports 8827 to 8831. When other runs use these
ports, set `DREAM_E2E_PORT` to a different first port.

## Analytics

Umami website id `91e309fa-7047-4216-88cc-976b8ecac1fe`. The event list is in
the pull-numbers skill.
