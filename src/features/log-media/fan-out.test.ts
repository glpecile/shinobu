import { describe, expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';
import { fanOutLog, type LogMediaVariables } from './fan-out';

const item: NormalizedMediaItem = {
  id: 'trakt-1',
  title: 'Perfect Blue',
  coverImage: '',
  type: 'ANIME',
  isFilm: true,
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-07-10T00:00:00Z',
  externalIds: { trakt: 1, tmdb: 10494 },
};

const variables: LogMediaVariables = { item };

describe('fanOutLog', () => {
  test('one failure surfaces per-provider, never collapsing the others', async () => {
    const result = await fanOutLog(
      {
        trakt: () => Promise.resolve({ status: 'ok' as const }),
        letterboxd: () => Promise.reject(new Error('api access revoked')),
      },
      ['trakt', 'letterboxd'],
      variables,
    );

    expect(result.succeeded).toEqual(['trakt']);
    expect(result.failed).toEqual(['letterboxd']);
    expect(result.outcomes[1]).toEqual({
      provider: 'letterboxd',
      status: 'error',
      message: 'api access revoked',
    });
  });

  test('a routed target without an adapter is a loud error, not a skip', async () => {
    const result = await fanOutLog(
      { trakt: () => Promise.resolve({ status: 'ok' as const }) },
      ['trakt', 'anilist'],
      variables,
    );

    expect(result.failed).toEqual(['anilist']);
    expect(result.outcomes[1]).toEqual({
      provider: 'anilist',
      status: 'error',
      message: 'anilist write adapter is not implemented yet',
    });
  });

  test('adapters run in parallel and outcomes keep target order', async () => {
    const started: string[] = [];
    let releaseTrakt!: () => void;
    const traktGate = new Promise<void>((resolve) => {
      releaseTrakt = resolve;
    });
    const result = await fanOutLog(
      {
        trakt: () => {
          started.push('trakt');
          return traktGate.then(() => ({ status: 'ok' as const }));
        },
        letterboxd: () => {
          started.push('letterboxd');
          releaseTrakt();
          return Promise.resolve({ status: 'ok' as const });
        },
      },
      ['trakt', 'letterboxd'],
      variables,
    );

    expect(started).toEqual(['trakt', 'letterboxd']);
    expect(result.outcomes.map((outcome) => outcome.provider)).toEqual(['trakt', 'letterboxd']);
  });

  test('an adapter-reported skip surfaces as a skipped outcome with its reason', async () => {
    const result = await fanOutLog(
      {
        trakt: () => Promise.resolve({ status: 'ok' as const }),
        serializd: () =>
          Promise.resolve({ status: 'skipped' as const, reason: 'season unavailable' }),
      },
      ['trakt', 'serializd'],
      variables,
    );

    expect(result.succeeded).toEqual(['trakt']);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual(['serializd']);
    expect(result.outcomes[1]).toEqual({
      provider: 'serializd',
      status: 'skipped',
      reason: 'season unavailable',
    });
  });

  test('an ok carrying a partial-write reason passes it through (plan 0031 R16)', async () => {
    const result = await fanOutLog(
      {
        trakt: () => Promise.resolve({ status: 'ok' as const }),
        serializd: () =>
          Promise.resolve({
            status: 'ok' as const,
            reason: 'S1 is already watched on Serializd',
          }),
      },
      ['trakt', 'serializd'],
      variables,
    );

    expect(result.succeeded).toEqual(['trakt', 'serializd']);
    expect(result.skipped).toEqual([]);
    expect(result.outcomes[0]).toEqual({ provider: 'trakt', status: 'ok' });
    expect(result.outcomes[1]).toEqual({
      provider: 'serializd',
      status: 'ok',
      reason: 'S1 is already watched on Serializd',
    });
  });

  test('non-Error rejections stringify into the outcome message', async () => {
    const result = await fanOutLog({ trakt: () => Promise.reject('boom') }, ['trakt'], variables);

    expect(result.outcomes[0]).toEqual({
      provider: 'trakt',
      status: 'error',
      message: 'boom',
    });
  });
});
