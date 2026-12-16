// Output text scale — a single multiplier applied to text on every audience-
// or stage-facing output (Program, Presentation, Stream, Stage, Confidence
// monitor, Timer). Stored in settings as `outputTextScale` (1 = 100%).
import { useApp } from '../store/AppContext';

export const OUTPUT_TEXT_SCALE_MIN = 0.5;
export const OUTPUT_TEXT_SCALE_MAX = 2;
export const OUTPUT_TEXT_SCALE_DEFAULT = 1;

export function clampTextScale(value) {
  if (value === null || value === undefined || value === '') return OUTPUT_TEXT_SCALE_DEFAULT;
  const n = Number(value);
  if (!Number.isFinite(n)) return OUTPUT_TEXT_SCALE_DEFAULT;
  const clamped = Math.max(OUTPUT_TEXT_SCALE_MIN, Math.min(OUTPUT_TEXT_SCALE_MAX, n));
  return Math.round(clamped * 100) / 100;
}

/**
 * Scale a font size by k. Accepts a px number, a unitless number, or a CSS
 * size string such as 'clamp(16px, 2.8vw, 40px)' or '2.6vw' (returned as calc()).
 */
export function scaleCss(value, k) {
  if (value == null || k === 1) return value;
  if (typeof value === 'number') return value * k;
  return `calc(${value} * ${k})`;
}

/**
 * Current output text scale from settings. Falls back to 100% when rendered
 * outside an AppProvider (e.g. isolated component tests).
 */
export function useOutputTextScale() {
  const settings = useApp()?.settings;
  return clampTextScale(settings?.outputTextScale ?? OUTPUT_TEXT_SCALE_DEFAULT);
}
