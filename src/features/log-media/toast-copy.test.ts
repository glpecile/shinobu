import { describe, expect, test } from 'bun:test';

import { episodeNoticeToastCopy, logToastCopy } from './toast-copy';

describe('logToastCopy (plan 0032 R9)', () => {
  test('names where the log landed and what kind it was, and never says an offline save was logged', () => {
    expect(
      logToastCopy({ rewatch: false, succeeded: ['trakt', 'serializd'], skipped: [] }),
    ).toEqual({ title: 'Logged', message: 'Trakt, Serializd' });
    expect(logToastCopy({ rewatch: true, succeeded: ['trakt'], skipped: [] }).title).toBe(
      'Logged rewatch',
    );
    expect(
      logToastCopy({ rewatch: true, succeeded: ['anilist'], skipped: [] }, 'reread').title,
    ).toBe('Logged reread');
    expect(
      logToastCopy(
        { rewatch: false, succeeded: ['anilist'], skipped: [] },
        'reread',
        'chapters 6–12',
      ).title,
    ).toBe('Logged chapters 6–12');
    expect(
      logToastCopy({ rewatch: false, succeeded: ['trakt'], skipped: ['anilist'] }).message,
    ).toBe('Trakt — AniList already had it');
    expect(
      logToastCopy({ rewatch: false, succeeded: [], skipped: [], queued: ['trakt', 'simkl'] }),
    ).toEqual({ title: 'Saved offline', message: 'Logs to Trakt, Simkl when you are back online' });
  });
});

describe('episodeNoticeToastCopy', () => {
  test('reports a skip or failure as not logged, else the log with its note', () => {
    expect(
      episodeNoticeToastCopy('Episode 118', {
        succeeded: [],
        failed: [],
        outcomes: [
          {
            provider: 'simkl',
            status: 'skipped',
            reason: 'Simkl could not match any submitted item (not_found)',
          },
        ],
      }),
    ).toEqual({
      tone: 'error',
      title: 'Episode 118 was not logged',
      message: 'Simkl: Simkl could not match any submitted item (not_found).',
    });
    expect(
      episodeNoticeToastCopy('Episode 118', {
        succeeded: ['anilist'],
        failed: ['simkl'],
        outcomes: [],
      }),
    ).toEqual({
      tone: 'error',
      title: 'Episode 118 failed on Simkl',
      message: 'Logged on AniList.',
    });
    expect(
      episodeNoticeToastCopy('Episode 118', {
        succeeded: ['simkl', 'anilist'],
        failed: [],
        outcomes: [
          {
            provider: 'simkl',
            status: 'ok',
            reason: 'Simkl could not match 1 of 2 submitted items',
          },
          { provider: 'anilist', status: 'ok' },
        ],
      }),
    ).toEqual({
      tone: 'success',
      title: 'Logged episode 118',
      message: 'Simkl, AniList. Simkl: Simkl could not match 1 of 2 submitted items.',
    });
  });
});
