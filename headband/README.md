# Headband preview

A static page that replays one recorded night from a public sleep study. An open sleep-stage model reads the EEG, and a cue plays when the model has seen REM for 2 minutes. The page compares this with two clock-only schedules on the same night: the cues that the phone app plays today, and a late window that is not in the app.

This is recorded data from another person. It is not live, and Dream has no headband today.

## Files

- `index.html`, `style.css`, `app.js`: the page. It needs no server code, but it loads `data/night.json` with `fetch`, so open it through a web server, not as a `file://` path.
- `data/night.json`: the night, made by the build script. About 130 KB.
- `build/make_night.py`: makes `data/night.json`.
- `build/requirements.txt`: the Python packages for the build, with their versions.

## Sources and licences

- Data: Sleep-EDF Expanded, PhysioNet, version 1.0.0, recording SC4001. https://physionet.org/content/sleep-edfx/1.0.0/
  - Licence: Open Data Commons Attribution License 1.0 (ODC-By 1.0). https://opendatacommons.org/licenses/by/1-0/
  - Citation for the data (PhysioNet asks for it): B Kemp, AH Zwinderman, B Tuk, HAC Kamphuisen, JJL Oberyé. Analysis of a sleep-dependent neuronal feedback loop: the slow-wave microcontinuity of the EEG. IEEE-BME 47(9):1185-1194 (2000). https://ieeexplore.ieee.org/document/867928/
  - Standard citation for PhysioNet (PhysioNet asks for it): Pollard, T., Moody, B. E., Lehman, L., Gow, B., Fernandes, C., Xie, C., Johnson, A., Mark, R. G., & Heldt, T. (2026). PhysioNet as a global platform for biomedical research. Nature Health. https://doi.org/10.1038/s44360-026-00096-z
- Model: YASA 0.8.1 sleep staging. Licence: BSD 3-Clause. https://github.com/raphaelvallat/yasa

The page names all of these, with links, in its "About this replay" section. The build script also writes the data source, licence and Kemp citation into the `source` field of `data/night.json`.

## Rebuild the data

1. Make a virtual environment outside the repo and install the packages:
   `python3 -m venv <venv> && <venv>/bin/pip install -r build/requirements.txt`
2. Run the build from `headband/build/`:
   `<venv>/bin/python -I make_night.py --cache <data folder> --out ../data/night.json`
3. The script downloads about 50 MB from PhysioNet into the cache folder the first time. It takes some minutes, because it runs the model again at each 30-second period (see below).

Two runs give the same file.

## What the build does

- It keeps the night from lights out (from the study's SC-subjects.xls) to 30 minutes after the last sleep period.
- Human stages come from the study's scoring file. Stages 3 and 4 become Deep (N3). Movement time and unscored periods become "-".
- Model stages are "live style": for each 30-second period, the model sees only the recording up to the end of that period, as a headband would during the night. The first 10 periods are staged as one block. A run over the whole night at once is different: YASA scales its features over the whole night, so the stage of every period depends on the full recording, the hours still to come included. The file keeps that whole-night run too (`modelWholeNight`), for reference only.
- The cue rule: a cue plays at the start of the next period after 4 model REM periods in a row (2 minutes). It plays again every 6 periods (3 minutes) while the model still says REM. A cue counts as in REM when the human scorer marked REM for the period in which it plays.
- The clock rules. The build makes two clock-only schedules and scores them apart:
  - The app today: the rule in `app/web/sound.js`. After a delay from the Start sleep tap, the app plays 10 cues, 1 every 3 minutes for 30 minutes. The build uses the app's default delay, 15 minutes, and counts it from lights out. So the cues play from 15 to 42 minutes after lights out. These cues aim at the short dreams of sleep onset, not at REM.
  - The late window (not in the app): a cue every 3 minutes from 5 to 6 hours after lights out, aimed at the long REM periods of late night. This is a proposal. The app does not do it.
  - In `data/night.json`, the two schedules are `clock.app` and `clock.late`. Each has its cues and its window, with the minutes of human-scored REM in that window.
- Agreement: share of scored periods where model and human match, with 4 stages (N1 and N2 together as Light) and with 5 stages, and Cohen's kappa for 5 stages.
- The brain view, all from channel Fpz-Cz (`brain` in `data/night.json`), one value set per 30-second period:
  - Spectrogram: Welch power with 4-second windows, averaged into half-hertz rows from 0.5 to 30 Hz, in decibels, scaled to 0 to 255 between the 2nd and 98th percentile of the night.
  - Band strengths: share of the 0.5 to 30 Hz power in delta (0.5 to 4 Hz), theta (4 to 8), alpha (8 to 12), sigma (12 to 16) and beta (16 to 30), YASA's default band edges. Each value is the mean of the last 4 periods (2 minutes), so a headband could show it live. The page draws the bars on a square-root scale so the small fast bands still move, and prints the plain share as the number.
  - Raw window: the middle 4 seconds of each period, filtered 0.3 to 30 Hz, int8 over plus and minus 100 microvolts.
  - `make_night.py --brain-only` redoes only these, keeping the stages and cues already in the file.

## Results for this night

| | Live style (on the page) | Whole night at once |
|---|---|---|
| Match, 4 stages | 76% | 84% |
| Match, 5 stages | 74% | 83% |
| Cohen's kappa, 5 stages | 0.66 | 0.77 |
| Human REM the model found | 38% | 75% |
| Model REM that was human REM | 70% | 86% |

Cues that played in human-scored REM:

- With EEG: 5 of 6.
- Clock, the app today: 0 of 10. Its window had 0 minutes of human-scored REM.
- Clock, late window (not built): 7 of 20. Its window had 21 minutes of human-scored REM.

The night had 62.5 minutes of human-scored REM. The live-style model found 38% of it. The page shows this next to the score.

These numbers are for one night of one person. They do not show how the model does on other people.

## Review copy

Copy the static files (not `build/`) to `/srv/media/dream-headband/`. The page is then at https://media.ericzou.dev/dream-headband/.

## Analytics

Umami at analytics.ugmi.ca, website "Dream headband preview", id `6fbad343-bbf9-4b8c-bf78-9c6d35a3c436`, only on media.ericzou.dev. Events: `replay-play` (with `from`: start or middle), `replay-end`, `replay-scrub`, `sound` (with `on`), `about-open`.
