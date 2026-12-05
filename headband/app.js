// Dream headband preview: replays data/night.json (built by build/make_night.py).
// Nothing here is live. The whole night plays in PLAY_SECONDS.
(() => {
  'use strict';

  const PLAY_SECONDS = 75;
  const TRACE_RANGE_UV = 90; // half the raw window's height, in microvolts; bigger waves are clipped
  const STAGES = {
    W: { name: 'Awake', long: 'Awake', row: 0, color: 'awake' },
    R: { name: 'REM', long: 'REM', row: 1, color: 'accent' },
    1: { name: 'Light', long: 'Light sleep', row: 2, color: 'light' },
    2: { name: 'Light', long: 'Light sleep', row: 2, color: 'light' },
    3: { name: 'Deep', long: 'Deep sleep', row: 3, color: 'deep' },
    '-': { name: 'Not scored', long: 'Not scored', row: -1, color: null },
  };

  const $ = (s) => document.querySelector(s);
  const track = (name, data) => { try { window.umami && window.umami.track(name, data); } catch (e) { /* analytics never blocks */ } };

  const els = {
    play: $('#play'), restart: $('#restart'), sound: $('#sound'),
    clock: $('#clock'), since: $('#since'), stageModel: $('#stage-model'), stageHuman: $('#stage-human'),
    flag: $('#cue-flag'), trace: $('#trace'), lanes: $('#lanes'), timeline: $('#timeline'),
    loading: $('#loading'), agree: $('#agree'), about: $('#about'),
  };
  const bandEls = Array.from(document.querySelectorAll('.band')).map((b) => ({ bar: b.querySelector('.bar i'), pct: b.querySelector('.bp') }));
  const names = Array.from(document.querySelectorAll('.lane-name'));
  const COMPACT = window.matchMedia('(max-width: 760px), (max-height: 820px)');

  let D = null; // the night
  let n = 0; // number of 30-second periods
  let nightS = 0; // length of the replay in night seconds
  let raw = null; // Int8Array, RAW samples for every 30-second period
  let rawLen = 0;
  let bands = null; // Uint8Array, 5 band percentages for every period
  let spec = null; // canvas holding the night's spectrogram, one pixel per period and half hertz
  let shownK = -1;
  let t = 0; // playhead, night seconds after lights out
  let playing = false;
  let lastFrame = 0;
  let soundOn = true;
  let audio = null;
  let flagTimer = 0;
  let scrubbed = false;
  let lanesStatic = null;
  let layout = null;
  const C = {};

  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    for (const k of ['ground', 'panel', 'ink', 'ink-soft', 'ink-faint', 'line', 'accent', 'miss', 'awake', 'light', 'deep']) {
      C[k] = cs.getPropertyValue('--' + k).trim();
    }
  }

  // Clock time of the night, 12-hour, from lights out plus seconds.
  function clockAt(s, withMinutes = true) {
    const [hh, mm] = D.night.lightsOff.split(':').map(Number);
    const total = Math.floor((hh * 3600 + mm * 60 + s) / 60) % (24 * 60);
    const h = Math.floor(total / 60), m = total % 60;
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const ap = h < 12 ? 'am' : 'pm';
    return withMinutes ? `${h12}:${String(m).padStart(2, '0')} ${ap}` : `${h12} ${ap}`;
  }
  function sinceText(s) {
    if (s < 60) return 'Lights out';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h} h ${m} min after lights out` : `${m} min after lights out`;
  }
  const pct = (x) => `${Math.round(x * 100)}%`;
  const minutes = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(1));

  // ---------- data ----------
  fetch('data/night.json')
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then(init)
    .catch(() => {
      els.loading.classList.add('failed');
      els.loading.lastElementChild.textContent = 'Could not load the night. Reload the page.';
    });

  function init(data) {
    D = data;
    n = D.human.length;
    nightS = n * D.night.periodS;
    const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    raw = new Int8Array(bytes(D.brain.raw.data).buffer);
    rawLen = D.brain.raw.seconds * D.brain.raw.sfreq;
    bands = bytes(D.brain.bandPct);

    const s = D.stats;
    const app = D.rule.appClock, late = D.rule.lateClock;
    const fill = {
      eegHit: s.eegCuesInRem, eegAll: s.eegCues, remFound: pct(s.live.remFound),
      appHit: s.appClockCuesInRem, appAll: s.appClockCues, lateHit: s.lateClockCuesInRem, lateAll: s.lateClockCues,
      lightsOff: clockAt(0), yasa: D.versions.yasa, stable: minutes(D.rule.stableMin), repeat: minutes(D.rule.repeatMin),
      appSpacing: minutes(app.spacingMin), appWindow: minutes(app.windowMin), appDelay: minutes(app.delayMin),
      appRem: minutes(D.clock.app.window.remMin),
      lateSpacing: minutes(late.spacingMin), lateFrom: minutes(late.windowMin[0] / 60), lateTo: minutes(late.windowMin[1] / 60),
      lateRem: minutes(D.clock.late.window.remMin),
      agree5: pct(s.live.agree5), agreeWhole: pct(s.wholeNight.agree5),
    };
    document.querySelectorAll('[data-k]').forEach((el) => { el.textContent = fill[el.dataset.k]; });
    units(document.querySelector('[data-units="eeg"]'), D.cues);
    units(document.querySelector('[data-units="app"]'), D.clock.app.cues);
    units(document.querySelector('[data-units="late"]'), D.clock.late.cues);
    els.agree.textContent = `Model matches the scorer ${pct(s.live.agree4)} of the night`;
    els.timeline.setAttribute('aria-valuemax', String(Math.round(nightS / 60)));

    readColors();
    spec = specImage(bytes(D.brain.spec.data), D.brain.spec.rows);
    els.loading.hidden = true;
    [els.play, els.restart, els.sound].forEach((b) => { b.disabled = false; });
    resize();
    new ResizeObserver(resize).observe(els.timeline);
    COMPACT.addEventListener('change', resize);
    if (document.fonts) document.fonts.ready.then(() => { buildLanes(); draw(); });
  }

  function units(box, cues) {
    const hits = cues.filter((c) => c.rem).length;
    box.textContent = '';
    cues.forEach((c, i) => {
      const u = document.createElement('i');
      if (i >= hits) u.className = 'miss';
      box.appendChild(u);
    });
  }

  // ---------- layout and drawing ----------
  function sizeCanvas(cv, w, h) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv.style.height = h + 'px';
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  const hex = (c) => {
    const m = c.replace('#', '');
    return [0, 2, 4].map((i) => parseInt(m.slice(i, i + 2), 16));
  };

  // The night's spectrogram as one pixel per 30-second period and half hertz, low frequencies at the bottom.
  // Dark is weak, light is strong; one grey ramp, so no colour has to be learned.
  function specImage(data, rows) {
    const cv = document.createElement('canvas');
    cv.width = n;
    cv.height = rows;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(n, rows);
    const lo = hex(C.panel), hi = hex(C.ink);
    for (let k = 0; k < n; k++) {
      for (let r = 0; r < rows; r++) {
        const v = Math.pow(data[k * rows + r] / 255, 1.25);
        const o = ((rows - 1 - r) * n + k) * 4;
        for (let c = 0; c < 3; c++) img.data[o + c] = Math.round(lo[c] + (hi[c] - lo[c]) * v);
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return cv;
  }

  function resize() {
    if (!D) return;
    const w = els.timeline.clientWidth;
    const stacked = w < 640; // phones: lane names sit above their lane
    const short = COMPACT.matches;
    const side = stacked ? 0 : 132;
    const name = stacked ? 20 : 0;
    const sizes = { spec: short ? 52 : 76, hyp: short ? 32 : 44, cue: 18 };
    const gap = stacked ? 10 : 8, axis = 22;
    const lanes = [];
    let y = 0;
    for (const kind of ['spec', 'hyp', 'hyp', 'cue', 'cue']) {
      const h = stacked && kind === 'spec' ? 64 : sizes[kind];
      lanes.push({ kind, nameTop: y, top: y + name, h });
      y += name + h + gap;
    }
    els.timeline.classList.toggle('stacked', stacked);
    layout = { w, x0: side, lw: w - side, lanes, height: y - gap + axis, axisY: y - gap + 16, stacked };
    lanes.forEach((l, i) => {
      const s = names[i].style;
      s.top = (stacked ? l.nameTop : l.top) + 'px';
      s.height = (stacked ? 18 : l.h) + 'px';
      s.width = stacked ? 'auto' : side - 12 + 'px';
    });
    sizeCanvas(els.lanes, w, layout.height);

    const tr = els.trace.parentElement;
    sizeCanvas(els.trace, tr.clientWidth, tr.clientHeight);
    buildLanes();
    shownK = -1;
    draw();
  }

  const xOf = (s) => layout.x0 + (s / nightS) * layout.lw;

  function drawHypno(ctx, stages, lane) {
    const rh = lane.h / 4;
    let i = 0;
    while (i < n) {
      const code = stages[i];
      let j = i + 1;
      while (j < n && stages[j] === code) j++;
      const st = STAGES[code];
      if (st && st.row >= 0) {
        ctx.fillStyle = C[st.color];
        const x0 = xOf(i * D.night.periodS), x1 = xOf(j * D.night.periodS);
        ctx.fillRect(x0, lane.top + st.row * rh + 1, Math.max(x1 - x0, 0.75), rh - 2);
      }
      i = j;
    }
  }

  function drawTicks(ctx, cues, lane) {
    for (const c of cues) {
      const x = xOf(c.t);
      ctx.fillStyle = c.rem ? C.accent : C.miss;
      if (c.rem) ctx.fillRect(x - 1, lane.top, 2, lane.h);
      else ctx.fillRect(x - 1, lane.top + lane.h / 4, 2, lane.h / 2);
    }
  }

  function buildLanes() {
    if (!layout) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const cv = document.createElement('canvas');
    cv.width = Math.round(layout.w * dpr);
    cv.height = Math.round(layout.height * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const [sp, human, model, eeg, clock] = layout.lanes;
    const { x0, lw } = layout;

    ctx.fillStyle = C.panel;
    for (const l of layout.lanes.slice(1)) ctx.fillRect(x0, l.top, lw, l.h);

    // the spectrogram, stretched over the night
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(spec, x0, sp.top, lw, sp.h);

    // the two clock windows: the app today, and the late window that is not built
    ctx.fillStyle = C.line;
    for (const { window: win } of [D.clock.app, D.clock.late]) ctx.fillRect(xOf(win.start), clock.top, xOf(Math.min(win.end, nightS)) - xOf(win.start), clock.h);

    // whole clock hours: faint guides and labels
    ctx.font = '12px "Public Sans", sans-serif';
    ctx.textBaseline = 'alphabetic';
    const [hh, mm] = D.night.lightsOff.split(':').map(Number);
    const first = 3600 - ((hh * 3600 + mm * 60) % 3600);
    const narrow = lw < 560;
    for (let s = first, k = 0; s < nightS; s += 3600, k++) {
      const x = xOf(s);
      ctx.fillStyle = C.line;
      ctx.fillRect(x, human.top, 1, clock.top + clock.h - human.top);
      if (narrow && k % 2 === 1) continue;
      ctx.fillStyle = C['ink-faint'];
      const label = clockAt(s, false);
      const tw = ctx.measureText(label).width;
      ctx.fillText(label, Math.min(Math.max(x - tw / 2, x0), layout.w - tw), layout.axisY);
    }

    drawHypno(ctx, D.human, human);
    drawHypno(ctx, D.model, model);
    drawTicks(ctx, D.cues, eeg);
    drawTicks(ctx, D.clock.app.cues, clock);
    drawTicks(ctx, D.clock.late.cues, clock);

    // name each clock window where it sits: the app's after its window, the late one before its window
    ctx.fillStyle = C['ink-soft'];
    ctx.textBaseline = 'middle';
    const cy = clock.top + clock.h / 2 + 1;
    ctx.fillText('the app today', xOf(D.clock.app.window.end) + 6, cy);
    const late = 'late window, not built';
    ctx.fillText(late, xOf(D.clock.late.window.start) - 6 - ctx.measureText(late).width, cy);
    ctx.textBaseline = 'alphabetic';
    lanesStatic = cv;
  }

  function drawLanes() {
    const ctx = els.lanes.getContext('2d');
    const { w, height, lanes } = layout;
    ctx.clearRect(0, 0, w, height);
    ctx.drawImage(lanesStatic, 0, 0, w, height);
    const x = xOf(t);
    const top = lanes[0].top, bottom = lanes[4].top + lanes[4].h;
    // the part of the night still to come sits back
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = C.ground;
    ctx.fillRect(x, top - 1, w - x, bottom - top + 2);
    ctx.globalAlpha = 1;
    // playhead with a handle, so it reads as something to drag
    ctx.fillStyle = C.ink;
    ctx.fillRect(Math.round(x) - 1, top - 6, 2, bottom - top + 6);
    ctx.beginPath();
    ctx.arc(Math.min(Math.max(x, layout.x0 + 6), w - 6), top - 6, 6, 0, Math.PI * 2);
    ctx.fill();
  }

  // 4 seconds of the forehead signal from the middle of the current 30-second period, as recorded.
  function drawTrace(k) {
    const cv = els.trace;
    const ctx = cv.getContext('2d');
    const w = cv.clientWidth, h = cv.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const top = 24, bottom = h - 4;
    const mid = (top + bottom) / 2, half = (bottom - top) / 2;
    const uv = D.brain.raw.clipUv / 127;
    const yOf = (v) => mid - Math.max(-1, Math.min(1, (v * uv) / TRACE_RANGE_UV)) * half;
    const right = w - 52; // room for the scale bar
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1.25;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const o = k * rawLen;
    for (let i = 0; i < rawLen; i++) {
      const x = (i / (rawLen - 1)) * right;
      const y = yOf(raw[o + i]);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.stroke();
    // scale: 50 microvolts tall, 1 second wide
    const bar = (50 / TRACE_RANGE_UV) * half, sx = w - 30;
    ctx.fillStyle = C['ink-faint'];
    ctx.fillRect(sx, bottom - bar, 1.5, bar);
    ctx.fillRect(right - right / 4, bottom - 1.5, right / 4, 1.5);
    ctx.font = '12px "Public Sans", sans-serif';
    ctx.fillStyle = C['ink-soft'];
    ctx.textBaseline = 'middle';
    ctx.fillText('50', sx + 5, bottom - bar / 2 - 7);
    ctx.fillText('µV', sx + 5, bottom - bar / 2 + 7);
    ctx.textBaseline = 'alphabetic';
    const one = '1 s';
    ctx.fillText(one, right - right / 8 - ctx.measureText(one).width / 2, bottom - 6);
  }

  function drawBands(k) {
    for (let b = 0; b < 5; b++) {
      const v = bands[k * 5 + b];
      // bar length on a square-root scale, so the small fast bands still move; the number is the plain share
      bandEls[b].bar.style.transform = `scaleX(${Math.sqrt(v / 100).toFixed(3)})`;
      bandEls[b].pct.textContent = `${v}%`;
    }
  }

  function updateReadout(k) {
    els.clock.textContent = clockAt(t);
    els.since.textContent = sinceText(t);
    const m = D.model[k], hu = D.human[k];
    els.stageModel.textContent = STAGES[m].long;
    els.stageModel.dataset.stage = m;
    els.stageHuman.textContent = STAGES[hu].name;
    els.stageHuman.dataset.stage = hu;
    els.timeline.setAttribute('aria-valuenow', String(Math.round(t / 60)));
    els.timeline.setAttribute('aria-valuetext', `${clockAt(t)}, model says ${STAGES[m].name}, scorer says ${STAGES[hu].name}`);
  }

  function draw() {
    if (!D || !layout) return;
    const k = Math.min(n - 1, Math.floor(t / D.night.periodS));
    drawLanes();
    if (k !== shownK) {
      drawTrace(k);
      drawBands(k);
      shownK = k;
    }
    updateReadout(k);
  }

  // ---------- cue sound ----------
  function ensureAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    // Same as the phone app: on iPhone, let the cue play with the silent switch on.
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* older iOS */ }
    if (!audio) audio = new AC();
    if (audio.state === 'suspended') audio.resume();
  }

  function chime() {
    if (!soundOn || !audio) return;
    const now = audio.currentTime;
    const out = audio.createGain();
    out.gain.setValueAtTime(0.0001, now);
    out.gain.exponentialRampToValueAtTime(0.1, now + 0.02);
    out.gain.exponentialRampToValueAtTime(0.0001, now + 0.7);
    out.connect(audio.destination);
    [[659.25, 1], [987.77, 0.35]].forEach(([f, g]) => {
      const o = audio.createOscillator();
      const og = audio.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      og.gain.value = g;
      o.connect(og).connect(out);
      o.start(now);
      o.stop(now + 0.75);
    });
  }

  function fire(c) {
    chime();
    els.flag.classList.toggle('miss', !c.rem);
    els.flag.classList.add('on');
    clearTimeout(flagTimer);
    flagTimer = setTimeout(() => els.flag.classList.remove('on'), 450);
  }

  // ---------- playback ----------
  function setPlayButton() {
    const end = t >= nightS;
    const icon = playing ? '#i-pause' : end ? '#i-replay' : '#i-play';
    const label = playing ? 'Pause' : end ? 'Play again' : t > 0 ? 'Resume' : 'Play the night';
    els.play.querySelector('use').setAttribute('href', icon);
    els.play.querySelector('span').textContent = label;
  }

  function frame(now) {
    if (!playing) return;
    // The first frame's timestamp can be a little before the click time, so never step back.
    const dt = Math.max(0, Math.min((now - lastFrame) / 1000, 0.1));
    lastFrame = Math.max(lastFrame, now);
    const prev = t;
    t = Math.min(nightS, t + dt * (nightS / PLAY_SECONDS));
    const passed = D.cues.filter((c) => c.t > prev && c.t <= t);
    if (passed.length) fire(passed[passed.length - 1]);
    draw();
    if (t >= nightS) {
      playing = false;
      setPlayButton();
      track('replay-end');
      return;
    }
    requestAnimationFrame(frame);
  }

  function play() {
    if (t >= nightS) t = 0;
    ensureAudio();
    track('replay-play', { from: t === 0 ? 'start' : 'middle' });
    playing = true;
    lastFrame = performance.now();
    setPlayButton();
    requestAnimationFrame(frame);
  }
  function pause() { playing = false; setPlayButton(); }

  els.play.addEventListener('click', () => (playing ? pause() : play()));
  els.restart.addEventListener('click', () => { t = 0; setPlayButton(); draw(); });
  els.sound.addEventListener('click', () => {
    soundOn = !soundOn;
    if (soundOn) ensureAudio();
    els.sound.setAttribute('aria-pressed', String(soundOn));
    els.sound.setAttribute('aria-label', soundOn ? 'Sound on' : 'Sound off');
    els.sound.querySelector('use').setAttribute('href', soundOn ? '#i-sound' : '#i-mute');
    track('sound', { on: soundOn });
  });

  // ---------- scrubbing ----------
  let dragging = false;
  function seekTo(clientX) {
    const r = els.timeline.getBoundingClientRect();
    t = Math.min(Math.max((clientX - r.left - layout.x0) / layout.lw, 0), 1) * nightS;
    setPlayButton();
    draw();
    if (!scrubbed) { scrubbed = true; track('replay-scrub'); }
  }
  els.timeline.addEventListener('pointerdown', (e) => {
    if (!D) return;
    dragging = true;
    els.timeline.setPointerCapture(e.pointerId);
    seekTo(e.clientX);
  });
  els.timeline.addEventListener('pointermove', (e) => { if (dragging) seekTo(e.clientX); });
  const stopDrag = () => { dragging = false; };
  els.timeline.addEventListener('pointerup', stopDrag);
  els.timeline.addEventListener('pointercancel', stopDrag);
  els.timeline.addEventListener('keydown', (e) => {
    if (!D) return;
    const step = (e.shiftKey ? 30 : 5) * 60;
    const moves = { ArrowRight: t + step, ArrowLeft: t - step, Home: 0, End: nightS };
    if (e.key in moves) {
      e.preventDefault();
      t = Math.min(Math.max(moves[e.key], 0), nightS);
      setPlayButton();
      draw();
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      playing ? pause() : play();
    }
  });

  els.about.addEventListener('toggle', () => { if (els.about.open) track('about-open'); });
})();
