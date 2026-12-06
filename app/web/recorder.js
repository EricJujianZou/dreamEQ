// One recorder for the night clips, the morning voice note and the scene
// detail. MediaRecorder keeps the audio. When the server has no speech to text
// key, the browser's own speech recognition runs at the same time as a
// fallback, so there is still some text. The caller never asks for it for a
// night clip: it can show a permission prompt or play a tone.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;

export const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
export const canDictate = Boolean(SR);

function pickMime() {
  // iOS Safari records audio/mp4 (AAC); Chrome and Firefox record webm or ogg.
  for (const t of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']) {
    try { if (MediaRecorder.isTypeSupported(t)) return t; } catch { /* old browser */ }
  }
  return '';
}

function setSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* older iOS */ }
}

// Starts recording. Resolves once the microphone is open.
// The returned stop() changes the audio session back at once, so the caller
// can restart a paused sleep track in the same tap, then waits for the file.
export async function startRecorder({ maxSec = 120, dictate = false, onText, onLimit } = {}) {
  const before = navigator.audioSession?.type || 'auto';
  setSession('play-and-record');
  let stream;
  try {
    // Echo cancellation off: on iOS it moves playback to the earpiece and can crackle.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    setSession(before);
    throw err;
  }
  const mime = pickMime();
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const done = new Promise((resolve) => { mr.onstop = resolve; mr.onerror = resolve; });
  const startedAt = Date.now();
  mr.start(1000);

  let sr = null;
  let finalText = '';
  let liveText = '';
  let listening = Boolean(dictate && SR);
  let srEnded = Promise.resolve();
  if (listening) {
    sr = new SR();
    sr.lang = navigator.language || 'en-US';
    sr.continuous = true;
    sr.interimResults = true;
    let endSignal;
    srEnded = new Promise((r) => { endSignal = r; });
    sr.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText = `${finalText} ${e.results[i][0].transcript}`.trim();
        else interim += e.results[i][0].transcript;
      }
      liveText = `${finalText} ${interim}`.trim();
      onText?.(liveText);
    };
    // Only a quiet pause restarts listening; any other error ends it, so a
    // broken recognizer cannot loop. The clip keeps recording either way.
    sr.onerror = (e) => { if (e.error !== 'no-speech') listening = false; };
    let restarts = 0;
    sr.onend = () => {
      if (listening && restarts++ < 20) { try { sr.start(); return; } catch { /* finish */ } }
      endSignal();
    };
    try { sr.start(); } catch { listening = false; endSignal(); }
  }

  const limit = setTimeout(() => onLimit?.(), maxSec * 1000);
  let stopping = null;

  return {
    startedAt,
    maxSec,
    stop() {
      if (stopping) return stopping;
      const stoppedAt = Date.now();
      clearTimeout(limit);
      setSession(before === 'play-and-record' ? 'auto' : before);
      listening = false;
      try { if (mr.state !== 'inactive') mr.stop(); } catch { /* already stopped */ }
      try { sr?.stop(); } catch { /* none */ }
      stopping = (async () => {
        await done;
        stream.getTracks().forEach((t) => t.stop());
        await Promise.race([srEnded, new Promise((r) => setTimeout(r, 1200))]);
        const type = mr.mimeType || mime || 'audio/mp4';
        return {
          blob: new Blob(chunks, { type }),
          mime: type,
          sec: Math.round((stoppedAt - startedAt) / 100) / 10,
          text: (finalText || liveText).trim(),
        };
      })();
      return stopping;
    },
  };
}
