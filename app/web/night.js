// The rules for one night. No DOM and no storage here, and the time is an
// argument, so the unit tests can run the rules with a fake clock.
// Nothing here measures sleep. A night is only the time from Start sleep until
// one answer is tapped.
export const MIN = 60 * 1000;
export const HOUR = 60 * MIN;
export const OPEN_FOR = 20 * HOUR; // a night nobody answers closes by itself after this
export const MISTAP = 3 * MIN; // closed sooner with nothing recorded: a mistap

export const lastNight = (nights) => nights.find((n) => n.sleptAt) || null;

// The night that is still open, or null. A night stays open from Start sleep
// until one answer is tapped, whether that is at 3 am or at 8 am.
export function openNightOf(nights, now) {
  const n = lastNight(nights);
  return n && !n.answer && !n.closedAt && now - n.sleptAt < OPEN_FOR ? n : null;
}

// What closing a night with no answer does: 'drop' a mistap (closed within
// 3 minutes with nothing recorded), else 'close' it and keep it.
export function closeKind(n, now, recording) {
  return !recording && !(n.clips || []).length && now - n.sleptAt < MISTAP ? 'drop' : 'close';
}

// The night clock. t0 is the time at which the track was at 0 s; "Play cue
// now" moves it. The track belongs at (now - t0), so after a reload the cues
// still come from the track position, not from page timers.
export const nightT0 = (n) => n.t0 ?? n.sleptAt;
export const trackPos = (n, now) => Math.max(0, (now - nightT0(n)) / 1000);
