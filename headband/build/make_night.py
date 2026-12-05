"""Build headband/data/night.json from one public Sleep-EDF night and the YASA sleep-stage model.

The page replays this file. Nothing here runs in the browser.

Run from any folder (downloads go to --cache, about 50 MB):
    python -I make_night.py --cache /path/to/cache --out ../data/night.json

What it does:
1. Gets night 1 of subject 0 (SC4001) from the Sleep-EDF Expanded sleep-cassette study
   (PhysioNet, ODC-By 1.0) through MNE, and the lights-off time from SC-subjects.xls.
2. Cuts the recording from lights off to 30 minutes after the last scored sleep.
3. Runs YASA 0.8.1 (BSD 3-Clause) on the forehead EEG channel (Fpz-Cz) only, two ways:
   - live-style: for each 30-second period the model sees only the recording up to the end of
     that period, the way a headband would during the night. The page shows these stages.
   - whole-night: one run over the full night, the way YASA is normally used. Kept for reference.
4. Compares both with the human scorer, applies the cue rule to the live-style stages, and
   applies two clock-only schedules, scored apart:
   - app: the cues the phone app plays today (app/web/sound.js cueTimes and SLEEP, with the
     default delay in app/web/app.js).
   - late: a second clock window 5 to 6 hours in. The app does not have it. It is a proposal only.
5. Writes a small JSON file with a display trace and the source, licence and citation of the data.
"""
import argparse
import base64
import json
import multiprocessing
import os
import urllib.request
import warnings
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta

import mne
import numpy as np
import pandas as pd
import yasa
from mne.datasets.sleep_physionet.age import fetch_data
from sklearn.exceptions import InconsistentVersionWarning
from sklearn.metrics import cohen_kappa_score

# YASA's classifiers carry a LabelEncoder pickled with scikit-learn 0.24.2. It only holds the five
# stage names, so newer versions read it correctly; this hides the 800 repeats of that warning.
warnings.filterwarnings('ignore', category=InconsistentVersionWarning)

SUBJECT, NIGHT = 0, 1  # SC4001: the first night of the study, also the one the MNE tutorial uses
EEG = 'EEG Fpz-Cz'
EPOCH_S = 30
SFREQ = 100
AFTER_LAST_SLEEP_EPOCHS = 60  # 30 minutes
WARMUP_EPOCHS = 10  # the first 5 minutes are read as one block; YASA needs a few minutes to start

STABLE_EPOCHS = 4  # first cue after 2 minutes of model REM
REPEAT_EPOCHS = 6  # then one cue every 3 minutes while the model still says REM

# The phone app today (app/web/sound.js cueTimes, SLEEP; app/web/app.js delayMin): after a delay the
# user sets from the Start sleep tap (15 min by default), one cue every 3 minutes for 30 minutes,
# so 10 cues. Here the delay counts from lights out.
APP_DELAY_MIN = 15
APP_SPACING_MIN = 3
APP_WINDOW_MIN = 30
# Not in the app: a second clock window 5 to 6 hours after lights out, aimed at the long REM dreams
# of late night (research/15-when-dreams-happen.md). It gets its own count, apart from the app.
LATE_WINDOW_MIN = (300, 360)
LATE_SPACING_MIN = 3

SOURCE = {
    'data': 'Sleep-EDF Database Expanded 1.0.0, PhysioNet, recording SC4001',
    'url': 'https://physionet.org/content/sleep-edfx/1.0.0/',
    'licence': 'Open Data Commons Attribution License 1.0',
    'licenceUrl': 'https://opendatacommons.org/licenses/by/1-0/',
    'cite': ('B Kemp, AH Zwinderman, B Tuk, HAC Kamphuisen, JJL Oberyé. Analysis of a sleep-dependent '
             'neuronal feedback loop: the slow-wave microcontinuity of the EEG. IEEE-BME 47(9):1185-1194 '
             '(2000). https://ieeexplore.ieee.org/document/867928/'),
}

TRACE_BINS_PER_S = 2  # min and max of the display trace for every half second
XLS_URL = 'https://physionet.org/files/sleep-edfx/1.0.0/SC-subjects.xls'

HUMAN_CODES = {
    'Sleep stage W': 'W', 'Sleep stage 1': '1', 'Sleep stage 2': '2',
    'Sleep stage 3': '3', 'Sleep stage 4': '3',  # R&K stages 3 and 4 are both deep sleep (N3)
    'Sleep stage R': 'R',
}  # 'Sleep stage ?' and 'Movement time' stay unscored ('-')
YASA_CODES = {'WAKE': 'W', 'N1': '1', 'N2': '2', 'N3': '3', 'REM': 'R'}

DATA = None  # (channels, samples) in volts, shared with worker processes through fork
INFO = None


def human_epochs(hyp_path, n_epochs):
    out = np.array(['-'] * n_epochs)
    for a in mne.read_annotations(hyp_path):
        code = HUMAN_CODES.get(a['description'])
        if code is None:
            continue
        first = int(round(a['onset'] / EPOCH_S))
        last = int(round((a['onset'] + a['duration']) / EPOCH_S))
        out[first:min(last, n_epochs)] = code
    return out


def stage_prefix(n):
    """YASA stages for the first n periods, seeing only those n periods."""
    raw = mne.io.RawArray(DATA[:, :n * EPOCH_S * SFREQ], INFO, verbose='error')
    hyp = yasa.SleepStaging(raw, eeg_name=EEG).predict()
    return [YASA_CODES.get(s, '-') for s in hyp.hypno.astype(str)]


def live_style(n_epochs, workers):
    # Runs before any model call in this process: LightGBM's thread pool is not safe across fork.
    ns = list(range(WARMUP_EPOCHS, n_epochs + 1))
    stages = []
    with ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context('fork')) as pool:
        for n, prefix in zip(ns, pool.map(stage_prefix, ns, chunksize=8)):
            stages.extend(prefix if n == WARMUP_EPOCHS else prefix[-1:])
    return np.array(stages)


def agreement(model, human):
    keep = human != '-'
    m, h = model[keep], human[keep]
    light = lambda a: np.where(np.isin(a, ['1', '2']), 'L', a)
    rem_h, rem_m = h == 'R', m == 'R'
    return {
        'periods': int(keep.sum()),
        'agree4': round(float(np.mean(light(m) == light(h))), 4),
        'agree5': round(float(np.mean(m == h)), 4),
        'kappa5': round(float(cohen_kappa_score(h, m)), 3),
        'remFound': round(float(np.mean(rem_m[rem_h])), 4),  # share of human REM the model also called REM
        'remRight': round(float(np.mean(rem_h[rem_m])), 4),  # share of model REM the human also called REM
    }


def eeg_cues(model, human):
    cues = []
    run = 0
    for k, s in enumerate(model):
        run = run + 1 if s == 'R' else 0
        if run >= STABLE_EPOCHS and (run - STABLE_EPOCHS) % REPEAT_EPOCHS == 0 and k + 1 < len(model):
            # The model knows period k at its end, so the cue plays in period k + 1.
            cues.append({'t': (k + 1) * EPOCH_S, 'rem': bool(human[k + 1] == 'R')})
    return cues


def clock_cues(human, start, end, spacing):
    """One cue every `spacing` minutes from `start` up to (not at) `end`, in minutes after lights out."""
    cues = []
    for minute in range(start, end, spacing):
        t = minute * 60
        k = t // EPOCH_S
        if k < len(human):
            cues.append({'t': t, 'rem': bool(human[k] == 'R')})
    ks = range(start * 60 // EPOCH_S, min(end * 60 // EPOCH_S, len(human)))
    window = {'start': start * 60, 'end': end * 60,
              'remMin': sum(human[k] == 'R' for k in ks) * EPOCH_S / 60,
              'min': len(ks) * EPOCH_S / 60}
    return {'cues': cues, 'window': window}


def trace(eeg_volts):
    x = mne.filter.filter_data(eeg_volts * 1e6, SFREQ, 0.3, 30, verbose='error')
    clip = float(np.ceil(np.percentile(np.abs(x), 99.9) / 10) * 10)
    per = SFREQ // TRACE_BINS_PER_S
    bins = x[: len(x) // per * per].reshape(-1, per)
    pairs = np.stack([bins.min(axis=1), bins.max(axis=1)], axis=1).ravel()
    q = np.clip(np.round(pairs / clip * 127), -127, 127).astype(np.int8)
    return {'binsPerS': TRACE_BINS_PER_S, 'clipUv': clip,
            'minmax': base64.b64encode(q.tobytes()).decode('ascii')}


# The brain rhythms shown on the page: YASA's default band edges, in Hz.
BANDS = [('delta', 0.5, 4), ('theta', 4, 8), ('alpha', 8, 12), ('sigma', 12, 16), ('beta', 16, 30)]
SPEC_HZ = (0.5, 30)  # spectrogram range
SPEC_STEP_HZ = 0.5  # one spectrogram row per half hertz
BAND_TRAIL_EPOCHS = 4  # band strengths are the mean of the last 2 minutes, so a headband could show them live
RAW_S = 4  # seconds of signal kept from the middle of each 30-second period
RAW_CLIP_UV = 100  # the raw window is stored as int8 over +-100 microvolts


def brain(eeg_volts, n):
    """Spectrogram, band strengths and a short raw window for every 30-second period, from the one channel."""
    from scipy.signal import welch
    x = eeg_volts[: n * EPOCH_S * SFREQ] * 1e6
    epochs = x.reshape(n, EPOCH_S * SFREQ)
    f, psd = welch(epochs, SFREQ, nperseg=4 * SFREQ, axis=1)  # 4-second windows, 0.25 Hz steps
    # spectrogram: mean power in half-hertz rows, log scale, 0 to 255 between the 2nd and 98th percentile
    edges = np.arange(SPEC_HZ[0], SPEC_HZ[1] + 1e-9, SPEC_STEP_HZ)
    rows = np.stack([psd[:, (f >= a) & (f < b)].mean(axis=1) for a, b in zip(edges[:-1], edges[1:])], axis=1)
    db = 10 * np.log10(rows + 1e-12)
    lo, hi = np.percentile(db, 2), np.percentile(db, 98)
    spec = np.clip(np.round((db - lo) / (hi - lo) * 255), 0, 255).astype(np.uint8)
    # band strengths: share of 0.5 to 30 Hz power in each band, trailing mean over the last 2 minutes
    total = psd[:, (f >= SPEC_HZ[0]) & (f < SPEC_HZ[1])].sum(axis=1)
    share = np.stack([psd[:, (f >= a) & (f < b)].sum(axis=1) / total for _, a, b in BANDS], axis=1)
    trail = np.stack([share[max(0, k - BAND_TRAIL_EPOCHS + 1): k + 1].mean(axis=0) for k in range(n)])
    pct = np.round(trail * 100).astype(np.uint8)
    # raw window: band-passed like a sleep lab display, middle RAW_S seconds of each period
    xf = mne.filter.filter_data(x, SFREQ, 0.3, 30, verbose='error').reshape(n, EPOCH_S * SFREQ)
    mid = (EPOCH_S - RAW_S) // 2 * SFREQ
    raw = np.clip(np.round(xf[:, mid: mid + RAW_S * SFREQ] / RAW_CLIP_UV * 127), -127, 127).astype(np.int8)
    b64 = lambda a: base64.b64encode(a.tobytes()).decode('ascii')
    return {
        'bands': [{'name': name, 'lo': a, 'hi': b} for name, a, b in BANDS],
        'bandPct': b64(pct),  # n x 5, uint8 percent
        'bandTrailMin': BAND_TRAIL_EPOCHS * EPOCH_S / 60,
        'spec': {'loHz': SPEC_HZ[0], 'hiHz': SPEC_HZ[1], 'stepHz': SPEC_STEP_HZ, 'rows': spec.shape[1],
                 'dbLo': round(float(lo), 1), 'dbHi': round(float(hi), 1), 'data': b64(spec)},  # n x rows, uint8
        'raw': {'seconds': RAW_S, 'sfreq': SFREQ, 'clipUv': RAW_CLIP_UV, 'data': b64(raw)},  # n x RAW_S*SFREQ, int8
    }


def load(cache):
    """The night from lights off to 30 minutes after the last sleep: (raw, human stages, lights-off time, n)."""
    psg, hyp_path = fetch_data(subjects=[SUBJECT], recording=[NIGHT], path=cache, verbose='error')[0]
    xls = os.path.join(cache, 'SC-subjects.xls')
    if not os.path.exists(xls) or os.path.getsize(xls) == 0:
        urllib.request.urlretrieve(XLS_URL, xls)
    sheet = pd.read_excel(xls)
    row = sheet[(sheet['subject'] == SUBJECT) & (sheet['night'] == NIGHT)].iloc[0]
    raw = mne.io.read_raw_edf(psg, include=[EEG], preload=True, verbose='error')
    start = raw.info['meas_date'].replace(tzinfo=None)
    off = datetime.combine(start.date(), datetime.strptime(str(row['LightsOff']), '%H:%M:%S').time())
    if off < start:
        off += timedelta(days=1)
    off_s = int((off - start).total_seconds())
    total_epochs = int(raw.n_times // (EPOCH_S * SFREQ))
    human_all = human_epochs(hyp_path, total_epochs)
    first = off_s // EPOCH_S
    sleep_idx = np.flatnonzero(np.isin(human_all, ['1', '2', '3', 'R']))
    last = min(int(sleep_idx[-1]) + 1 + AFTER_LAST_SLEEP_EPOCHS, total_epochs)
    raw.crop(first * EPOCH_S, last * EPOCH_S, include_tmax=False)
    return raw, human_all[first:last], off, last - first


def main():
    global DATA, INFO
    ap = argparse.ArgumentParser()
    ap.add_argument('--cache', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--workers', type=int, default=max(1, (os.cpu_count() or 2) - 2))
    ap.add_argument('--brain-only', action='store_true',
                    help='keep the stages and cues already in --out and only redo the spectrogram, bands and raw window')
    args = ap.parse_args()

    if args.brain_only:
        raw, human, off, n = load(args.cache)
        with open(args.out) as fh:
            out = json.load(fh)
        assert out['human'] == ''.join(human) and out['night']['periods'] == n, 'night in --out does not match'
        out.pop('trace', None)
        out['brain'] = brain(raw.get_data()[0], n)
        with open(args.out, 'w') as fh:
            json.dump(out, fh, separators=(',', ':'))
        print('periods', n, 'bytes', os.path.getsize(args.out))
        return

    psg, hyp_path = fetch_data(subjects=[SUBJECT], recording=[NIGHT], path=args.cache, verbose='error')[0]
    xls = os.path.join(args.cache, 'SC-subjects.xls')
    if not os.path.exists(xls) or os.path.getsize(xls) == 0:
        urllib.request.urlretrieve(XLS_URL, xls)
    sheet = pd.read_excel(xls)
    row = sheet[(sheet['subject'] == SUBJECT) & (sheet['night'] == NIGHT)].iloc[0]
    lights_off = str(row['LightsOff'])

    raw = mne.io.read_raw_edf(psg, include=[EEG], preload=True, verbose='error')
    start = raw.info['meas_date'].replace(tzinfo=None)  # clock time of the recording, local to the study
    off = datetime.combine(start.date(), datetime.strptime(lights_off, '%H:%M:%S').time())
    if off < start:
        off += timedelta(days=1)
    off_s = int((off - start).total_seconds())
    assert off_s % EPOCH_S == 0

    total_epochs = int(raw.n_times // (EPOCH_S * SFREQ))
    human_all = human_epochs(hyp_path, total_epochs)
    first = off_s // EPOCH_S
    sleep_idx = np.flatnonzero(np.isin(human_all, ['1', '2', '3', 'R']))
    last = min(int(sleep_idx[-1]) + 1 + AFTER_LAST_SLEEP_EPOCHS, total_epochs)
    human = human_all[first:last]
    n = last - first

    raw.crop(first * EPOCH_S, last * EPOCH_S, include_tmax=False)
    DATA = raw.get_data()[:, : n * EPOCH_S * SFREQ]
    INFO = raw.info

    live = live_style(n, args.workers)
    whole = np.array(stage_prefix(n))
    cues = eeg_cues(live, human)
    app = clock_cues(human, APP_DELAY_MIN, APP_DELAY_MIN + APP_WINDOW_MIN, APP_SPACING_MIN)
    late = clock_cues(human, *LATE_WINDOW_MIN, LATE_SPACING_MIN)

    stats = {'live': agreement(live, human), 'wholeNight': agreement(whole, human),
             'eegCues': len(cues), 'eegCuesInRem': sum(c['rem'] for c in cues),
             'appClockCues': len(app['cues']), 'appClockCuesInRem': sum(c['rem'] for c in app['cues']),
             'lateClockCues': len(late['cues']), 'lateClockCuesInRem': sum(c['rem'] for c in late['cues']),
             'humanRemMin': float(np.sum(human == 'R') * EPOCH_S / 60)}
    out = {
        'night': {'recording': 'SC4001', 'lightsOff': off.strftime('%H:%M'),
                  'periodS': EPOCH_S, 'periods': n, 'channel': 'Fpz-Cz'},
        'rule': {'stableMin': STABLE_EPOCHS * EPOCH_S / 60, 'repeatMin': REPEAT_EPOCHS * EPOCH_S / 60,
                 'appClock': {'delayMin': APP_DELAY_MIN, 'spacingMin': APP_SPACING_MIN, 'windowMin': APP_WINDOW_MIN},
                 'lateClock': {'windowMin': list(LATE_WINDOW_MIN), 'spacingMin': LATE_SPACING_MIN, 'inApp': False}},
        'model': ''.join(live), 'modelWholeNight': ''.join(whole), 'human': ''.join(human),
        'cues': cues, 'clock': {'app': app, 'late': late},
        'stats': stats, 'brain': brain(DATA[0], n),
        'versions': {'yasa': yasa.__version__, 'mne': mne.__version__},
        'source': SOURCE,
    }
    with open(args.out, 'w') as f:
        json.dump(out, f, separators=(',', ':'))
    print(json.dumps(stats, indent=1))
    print('periods', n, 'lights off', off.strftime('%H:%M'), 'bytes', os.path.getsize(args.out))


if __name__ == '__main__':
    main()
