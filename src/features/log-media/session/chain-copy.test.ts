import { describe, expect, test } from 'bun:test';

import { chainFailure, chainLabel } from './chain-copy';

describe('chainLabel', () => {
  test('the chain label shows failures before logs before offline saves, and failures name their episodes', () => {
    expect(chainLabel('episode 3', { landed: 0, failed: 0 })).toBe('Log episode 3');
    expect(chainLabel('episode 4', { landed: 1, failed: 0 })).toBe('Log episode 4 · 1 logged');
    expect(chainLabel('episode 6', { landed: 2, failed: 1 })).toBe('Log episode 6 · 1 failed');
    expect(chainLabel('episode 7', { landed: 0, failed: 0, saved: 2 })).toBe(
      'Log episode 7 · 2 saved offline',
    );
    expect(chainLabel('episode 7', { landed: 1, failed: 0, saved: 2 })).toBe(
      'Log episode 7 · 1 logged',
    );
    expect(chainFailure(['episode 6'], ['anilist'])).toBe('Episode 6 failed on AniList');
    expect(chainFailure(['episode 5', 'episode 6'], ['anilist'])).toBe(
      'Episode 5 and episode 6 failed on AniList',
    );
    expect(chainFailure(['e 4', 'e 5', 'e 6'], ['anilist', 'simkl'])).toBe(
      '3 episodes failed on AniList, Simkl',
    );
    expect(chainFailure(['episode 6'], [])).toBe('Episode 6 didn’t log');
  });
});

describe('chainFailure', () => {});
