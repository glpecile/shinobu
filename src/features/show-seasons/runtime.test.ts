import { describe, expect, test } from 'bun:test';

import type { NormalizedSeason } from '@/types/media';
import { formatRuntime, seasonRuntimeMinutes, seriesRuntimeMinutes } from './runtime';

describe('formatRuntime', () => {
  test('formats days, hours and minutes, and never renders zero or junk as "0m"', () => {
    expect(formatRuntime(1440 * 2 + 180)).toBe('2d 3h');
    expect(formatRuntime(1440)).toBe('1d');
    expect(formatRuntime(135)).toBe('2h 15m');
    expect(formatRuntime(120)).toBe('2h');
    expect(formatRuntime(45)).toBe('45m');
    expect(formatRuntime(0)).toBe('—');
    expect(formatRuntime(-5)).toBe('—');
    expect(formatRuntime(Number.NaN)).toBe('—');
  });
});

describe('season/series runtime sums', () => {
  const season: NormalizedSeason = {
    number: 1,
    title: 'Season 1',
    episodes: [
      { number: 1, title: 'A', runtime: 45 },
      { number: 2, title: 'B', runtime: 50 },
      { number: 3, title: 'C' },
    ],
  };

  test('sum episode runtimes, skipping absent ones, per season and across seasons', () => {
    expect(seasonRuntimeMinutes(season)).toBe(95);
    expect(seriesRuntimeMinutes([season, season])).toBe(190);
  });
});
