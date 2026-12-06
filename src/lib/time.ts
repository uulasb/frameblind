/** Timestamps are stored in seconds, rounded to microseconds (1e-6 s). */
export const TIME_DECIMALS = 6;
const SCALE = 10 ** TIME_DECIMALS;

export function roundTime(t: number): number {
  return Math.round(t * SCALE) / SCALE;
}

/** True for a timestamp at the clip's exact end, which can only show the last frame. */
export function isAtClipEnd(t: number, duration: number): boolean {
  return duration > 0 && Number.isFinite(duration) && t >= roundTime(duration);
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** `m:ss.mmm` (or `h:mm:ss.mmm`) for display. */
export function formatTime(t: number, decimals = 3): string {
  if (!Number.isFinite(t)) return '–';
  const sign = t < 0 ? '-' : '';
  // Round before splitting, so 59.9996 s reads 1:00.000 and never 0:60.000.
  const abs = Number(Math.abs(t).toFixed(decimals));
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs - h * 3600 - m * 60;
  const sec = s.toFixed(decimals).padStart(decimals ? decimals + 3 : 2, '0');
  return h > 0 ? `${sign}${h}:${String(m).padStart(2, '0')}:${sec}` : `${sign}${m}:${sec}`;
}

export function formatSeconds(t: number, decimals = 3): string {
  return Number.isFinite(t) ? `${t.toFixed(decimals)} s` : '–';
}
