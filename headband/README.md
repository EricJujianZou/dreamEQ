# Headband preview

A static page that replays one recorded night from a public sleep study. An open sleep-stage model reads the EEG, and a cue plays when the model has seen REM for 2 minutes. The page compares this with the clock-only cues of the phone app on the same night.

This is recorded data from another person. It is not live, and Dream has no headband today.

## Files

- `index.html`, `style.css`, `app.js`: the page. It needs no server code, but it loads `data/night.json` with `fetch`, so open it through a web server, not as a `file://` path.
- `data/night.json`: the night, made by the build script. About 130 KB.
- `build/make_night.py`: makes `data/night.json`.
- `build/requirements.txt`: the Python packages for the build, with their versions.

## Sources and licences

- Data: Sleep-EDF Expanded, PhysioNet, version 1.0.0, recording SC4001. Licence: Open Data Commons Attribution License 1.0. https://physionet.org/content/sleep-edfx/1.0.0/
- Model: YASA 0.8.1 sleep staging. Licence: BSD 3-Clause. https://github.com/raphaelvallat/yasa

The page names both, with links, in its "About this replay" section.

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
- Model stages are "live style": for each 30-second period, the model sees only the recording up to the end of that period, as a headband would during the night. The first 10 periods are staged as one block. YASA smooths over about 7.5 minutes, centred, so a run over the whole night at once sees about 3.75 minutes ahead. The file keeps that whole-night run too (`modelWholeNight`), for reference only.
- The cue rule: a cue plays at the start of the next period after 4 model REM periods in a row (2 minutes). It plays again every 6 periods (3 minutes) while the model still says REM. A cue counts as in REM when the human scorer marked REM for the period in which it plays.
- The clock rule (the phone app): a cue every 3 minutes from 15 to 45 minutes after lights out, and from 5 to 6 hours after lights out.
- Agreement: share of scored periods where model and human match, with 4 stages (N1 and N2 together as Light) and with 5 stages, and Cohen's kappa for 5 stages.
- The EEG trace: channel Fpz-Cz, filtered 0.3 to 30 Hz, one minimum and one maximum per half second, stored as base64 int8.

## Results for this night

| | Live style (on the page) | Whole night at once |
|---|---|---|
| Match, 4 stages | 76% | 84% |
| Match, 5 stages | 74% | 83% |
| Cohen's kappa, 5 stages | 0.66 | 0.77 |
| Human REM the model found | 38% | 75% |
| Model REM that was human REM | 70% | 86% |

Cues: with EEG, 5 of 6 played in human-scored REM. Clock only, 7 of 30 played in human-scored REM. The night had 62.5 minutes of human-scored REM.

These numbers are for one night of one person. They do not show how the model does on other people.

## Review copy

Copy the static files (not `build/`) to `/srv/media/dream-headband/`. The page is then at https://media.ericzou.dev/dream-headband/.

## Analytics

Umami at analytics.ugmi.ca, website "Dream headband preview", id `6fbad343-bbf9-4b8c-bf78-9c6d35a3c436`, only on media.ericzou.dev. Events: `replay-play` (with `from`: start or middle), `replay-end`, `replay-scrub`, `sound` (with `on`), `about-open`.
