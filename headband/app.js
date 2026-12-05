// Dream headband preview: replays data/night.json (built by build/make_night.py).
// Nothing here is live. The whole night plays in PLAY_SECONDS.
(() => {
  'use strict';

  const PLAY_SECONDS = 75;
  const TRACE_WINDOW_S = 300; // the trace shows the last 5 minutes of the night
  const TRACE_RANGE_UV = 75; // half the trace height, in microvolts; bigger waves are clipped
  const STAGES = {
    W: { name: 'Awake', row: 0, color: 'awake' },
    R: { name: 'REM', row: 1, color: 'accent' },
    1: { name: 'Light', row: 2, color: 'light' },
    2: { name: 'Light', row: 2, color: 'light' },
    3: { name: 'Deep', row: 3, color: 'deep' },
    '-': { name: 'Not scored', row: -1, color: null },
  };

  const $ = (s) => document.querySelector(s);
  const track = (name, data) => { try { window.umami && window.umami.track(name, data); } catch (e) { /* analytics never blocks */ } };

  const els = {
    play: $('#play'), restart: $('#restart'), sound: $('#sound'),
    clock: $('#clock'), since: $('#since'), stageModel: $('#stage-model'), stageHuman: $('#stage-human'),
    flag: $('#cue-flag'), trace: $('#trace'), lanes: $('#lanes'), timeline: $('#timeline'),
    loading: $('#loading'), agree: $('#agree'), about: $('#about'), lateName: $('#late-name'),
  };
  const names = Array.from(document.querySelectorAll('.lane-name'));
  const COMPACT = window.matchMedia('(max-width: 760px), (max-height: 820px)');

  let D = null; // the night
  let n = 0; // number of 30-second periods
  let nightS = 0; // length of the replay in night seconds
  let trace = null; // Int8Array of min,max pairs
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
    const bin = atob(D.trace.minmax);
    trace = new Int8Array(bin.length);
    for (let i = 0; i < bin.length; i++) trace[i] = (bin.charCodeAt(i) << 24) >> 24;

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
    els.agree.textContent = `matches the scorer ${pct(s.live.agree4)} of the night`;
    els.timeline.setAttribute('aria-valuemax', String(Math.round(nightS / 60)));

    readColors();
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

  function resize() {
    if (!D) return;
    const phone = window.matchMedia('(max-width: 760px)').matches;
    const short = COMPACT.matches; // phones and short laptop screens get lower lanes
    const name = 18, hyp = short ? 44 : 56, cue = phone ? 18 : 20, gap = phone ? 10 : 12, axis = 22;
    const lanes = [];
    let y = 0;
    for (const kind of ['hyp', 'hyp', 'cue', 'cue']) {
      const h = kind === 'hyp' ? hyp : cue;
      lanes.push({ kind, nameTop: y, top: y + name + 4, h });
      y += name + 4 + h + gap;
    }
    const w = els.timeline.clientWidth;
    layout = { w, lanes, height: y - gap + axis, axisY: y - gap + 15 };
    lanes.forEach((l, i) => { names[i].style.top = l.nameTop + 'px'; });
    // The late window's name ends where that window ends, when the lane has room for it.
    const late = els.lateName, room = w - late.previousElementSibling.offsetWidth - 12 - late.offsetWidth - 2;
    late.style.marginRight = Math.max(0, Math.min(w - xOf(D.clock.late.window.end), room)) + 'px';
    sizeCanvas(els.lanes, w, layout.height);

    const tr = els.trace.parentElement;
    sizeCanvas(els.trace, tr.clientWidth, tr.clientHeight);
    buildLanes();
    draw();
  }

  const xOf = (s) => (s / nightS) * layout.w;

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
        const x0 = (i / n) * layout.w, x1 = (j / n) * layout.w;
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
    const [human, model, eeg, clock] = layout.lanes;

    // lane grounds
    ctx.fillStyle = C.panel;
    for (const l of layout.lanes) ctx.fillRect(0, l.top, layout.w, l.h);

    // the two clock windows: the app today, and the late window that is not built
    ctx.fillStyle = C.line;
    for (const { window: win } of [D.clock.app, D.clock.late]) ctx.fillRect(xOf(win.start), clock.top, xOf(Math.min(win.end, nightS)) - xOf(win.start), clock.h);

    // whole clock hours: faint guides and labels
    ctx.font = '12px "Public Sans", sans-serif';
    ctx.textBaseline = 'alphabetic';
    const [hh, mm] = D.night.lightsOff.split(':').map(Number);
    const first = 3600 - ((hh * 3600 + mm * 60) % 3600);
    const phone = layout.w < 560;
    for (let s = first, k = 0; s < nightS; s += 3600, k++) {
      const x = xOf(s);
      ctx.fillStyle = C.line;
      ctx.fillRect(x, human.top, 1, clock.top + clock.h - human.top);
      if (phone && k % 2 === 1) continue;
      ctx.fillStyle = C['ink-faint'];
      const label = clockAt(s, false);
      const tw = ctx.measureText(label).width;
      ctx.fillText(label, Math.min(Math.max(x - tw / 2, 0), layout.w - tw), layout.axisY);
    }

    drawHypno(ctx, D.human, human);
    drawHypno(ctx, D.model, model);
    drawTicks(ctx, D.cues, eeg);
    drawTicks(ctx, D.clock.app.cues, clock);
    drawTicks(ctx, D.clock.late.cues, clock);
    lanesStatic = cv;
  }

  function drawLanes() {
    const ctx = els.lanes.getContext('2d');
    const { w, height, lanes } = layout;
    ctx.clearRect(0, 0, w, height);
    ctx.drawImage(lanesStatic, 0, 0, w, height);
    const x = xOf(t);
    const top = lanes[0].top, bottom = lanes[3].top + lanes[3].h;
    // the part of the night still to come sits back
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = C.ground;
    ctx.fillRect(x, top - 1, w - x, bottom - top + 2);
    ctx.globalAlpha = 1;
    // playhead with a handle, so it reads as something to drag
    ctx.fillStyle = C.ink;
    ctx.fillRect(Math.round(x) - 1, top - 6, 2, bottom - top + 6);
    ctx.beginPath();
    ctx.arc(Math.min(Math.max(x, 6), w - 6), top - 6, 6, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawTrace() {
    const cv = els.trace;
    const ctx = cv.getContext('2d');
    const w = cv.clientWidth, h = cv.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const mid = h / 2 + 8, half = h / 2 - 22;
    const bps = D.trace.binsPerS;
    const scale = (D.trace.clipUv / 127 / TRACE_RANGE_UV) * half;
    const from = t - TRACE_WINDOW_S;
    const total = trace.length / 2;
    const cols = Math.max(1, Math.floor(w));
    ctx.strokeStyle = C.ink;
    ctx.globalAlpha = 0.78;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x < cols; x++) {
      const a = Math.floor((from + (x / cols) * TRACE_WINDOW_S) * bps);
      const b = Math.max(a + 1, Math.floor((from + ((x + 1) / cols) * TRACE_WINDOW_S) * bps));
      if (b <= 0 || a >= total) continue;
      let lo = 127, hi = -127;
      for (let k = Math.max(a, 0); k < Math.min(b, total); k++) {
        if (trace[2 * k] < lo) lo = trace[2 * k];
        if (trace[2 * k + 1] > hi) hi = trace[2 * k + 1];
      }
      const y0 = mid - Math.min(hi * scale, half + 10), y1 = mid - Math.max(lo * scale, -half - 10);
      ctx.moveTo(x + 0.5, y0);
      ctx.lineTo(x + 0.5, Math.max(y1, y0 + 1));
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // cues inside the window, as event marks on the record
    ctx.font = '600 12px "Public Sans", sans-serif';
    for (const c of D.cues) {
      if (c.t <= from || c.t > t) continue;
      const x = ((c.t - from) / TRACE_WINDOW_S) * w;
      ctx.fillStyle = c.rem ? C.accent : C.miss;
      ctx.fillRect(x - 1, 30, 2, h - 30);
      const label = 'Cue';
      const tw = ctx.measureText(label).width;
      ctx.fillText(label, Math.min(x + 5, w - tw - 4), 42);
    }
  }

  function updateReadout() {
    const k = Math.min(n - 1, Math.floor(t / D.night.periodS));
    els.clock.textContent = clockAt(t);
    els.since.textContent = sinceText(t);
    const m = D.model[k], hu = D.human[k];
    els.stageModel.textContent = STAGES[m].name;
    els.stageModel.dataset.stage = m;
    els.stageHuman.textContent = STAGES[hu].name;
    els.stageHuman.dataset.stage = hu;
    els.timeline.setAttribute('aria-valuenow', String(Math.round(t / 60)));
    els.timeline.setAttribute('aria-valuetext', `${clockAt(t)}, model says ${STAGES[m].name}, scorer says ${STAGES[hu].name}`);
  }

  function draw() {
    if (!D || !layout) return;
    drawLanes();
    drawTrace();
    updateReadout();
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
    t = Math.min(Math.max((clientX - r.left) / r.width, 0), 1) * nightS;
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
