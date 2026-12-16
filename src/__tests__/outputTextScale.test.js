import { clampTextScale, scaleCss, OUTPUT_TEXT_SCALE_MIN, OUTPUT_TEXT_SCALE_MAX } from '../utils/outputTextScale';
import { validateSettings, validateTimerPresets } from '../store/persistence';

describe('clampTextScale', () => {
  it('defaults to 1 for missing or non-numeric input', () => {
    expect(clampTextScale(undefined)).toBe(1);
    expect(clampTextScale(null)).toBe(1);
    expect(clampTextScale('abc')).toBe(1);
    expect(clampTextScale(NaN)).toBe(1);
  });

  it('clamps to the supported range', () => {
    expect(clampTextScale(0.1)).toBe(OUTPUT_TEXT_SCALE_MIN);
    expect(clampTextScale(9)).toBe(OUTPUT_TEXT_SCALE_MAX);
  });

  it('keeps in-range values and rounds to 2 decimals', () => {
    expect(clampTextScale(1.25)).toBe(1.25);
    expect(clampTextScale('0.75')).toBe(0.75);
    expect(clampTextScale(1.234)).toBe(1.23);
  });
});

describe('scaleCss', () => {
  it('returns the value unchanged at scale 1', () => {
    expect(scaleCss(24, 1)).toBe(24);
    expect(scaleCss('clamp(14px, 2vw, 24px)', 1)).toBe('clamp(14px, 2vw, 24px)');
  });

  it('multiplies numeric sizes', () => {
    expect(scaleCss(20, 1.5)).toBe(30);
  });

  it('wraps CSS size strings in calc()', () => {
    expect(scaleCss('clamp(14px, 2vw, 24px)', 2)).toBe('calc(clamp(14px, 2vw, 24px) * 2)');
  });

  it('passes through null and undefined', () => {
    expect(scaleCss(undefined, 2)).toBeUndefined();
    expect(scaleCss(null, 2)).toBeNull();
  });
});

describe('validateTimerPresets', () => {
  it('returns an empty list for non-array input', () => {
    expect(validateTimerPresets(undefined)).toEqual([]);
    expect(validateTimerPresets({})).toEqual([]);
  });

  it('drops entries with no name or an unknown type', () => {
    const out = validateTimerPresets([
      { name: '  ', type: 'countdown', durationSecs: 60 },
      { name: 'Bad', type: 'alarm', durationSecs: 60 },
      { name: 'Sermon', type: 'countdown', durationSecs: 1800 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: 'Sermon', type: 'countdown', durationSecs: 1800 });
  });

  it('assigns an id when missing and zeroes duration for non-countdown timers', () => {
    const [sw] = validateTimerPresets([{ name: 'Stopwatch', type: 'stopwatch', durationSecs: 999 }]);
    expect(typeof sw.id).toBe('string');
    expect(sw.id.length).toBeGreaterThan(0);
    expect(sw.durationSecs).toBe(0);
  });

  it('keeps an existing id', () => {
    const [p] = validateTimerPresets([{ id: 'abc', name: 'Announcements', type: 'countdown', durationSecs: 120 }]);
    expect(p.id).toBe('abc');
  });
});

describe('validateSettings — output text scale and presets', () => {
  it('defaults outputTextScale to 1 and timerPresets to []', () => {
    const s = validateSettings(null);
    expect(s.outputTextScale).toBe(1);
    expect(s.timerPresets).toEqual([]);
  });

  it('sanitises stored timer presets', () => {
    const s = validateSettings({ timerPresets: [{ name: 'Prayer', type: 'countdown', durationSecs: 300 }] });
    expect(s.timerPresets).toHaveLength(1);
    expect(s.timerPresets[0].name).toBe('Prayer');
  });
});
