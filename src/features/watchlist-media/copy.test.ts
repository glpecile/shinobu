import { describe, expect, test } from 'bun:test';

import type { ProviderWriteOutcome } from '@/features/log-media/fan-out';
import type { NormalizedMediaItem } from '@/types/media';

import {
  addedToastTitle,
  addedToSentence,
  destructiveProviders,
  removalLine,
  failedOnSentence,
  isUnwatchlistCtaSettled,
  isWatchlistCtaSettled,
  removedFromSentence,
  removedToastTitle,
  unwatchlistConfirmLabel,
  unwatchlistCtaCopy,
  watchlistConfirmLabel,
  watchlistCtaCopy,
  watchlistResultView,
  type WatchlistReportLike,
} from './copy';

const FILM: NormalizedMediaItem = {
  id: 'trakt-1',
  title: 'A Film',
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-07-27T00:00:00.000Z',
  year: 1997,
  externalIds: { trakt: 1, tmdb: 77, letterboxd: 'a-film' },
};

const MANGA: NormalizedMediaItem = {
  ...FILM,
  id: 'anilist-5',
  title: 'A Manga',
  type: 'MANGA',
  progressUnit: 'chapter',
  externalIds: { anilist: 5 },
};

function report(outcomes: readonly ProviderWriteOutcome[]): WatchlistReportLike {
  return {
    succeeded: outcomes.filter((o) => o.status === 'ok').map((o) => o.provider),
    failed: outcomes.filter((o) => o.status === 'error').map((o) => o.provider),
    outcomes,
  };
}

describe('watchlist copy follows the item’s intent (plan 0031 R14/R38, plan 0032 R3)', () => {
  test('watch items say watchlist, read items say reading list, and only results name providers', () => {
    expect(watchlistCtaCopy(FILM)).toMatchObject({
      idle: 'Add to watchlist',
      settled: 'On your watchlist',
    });
    expect(watchlistCtaCopy(MANGA)).toMatchObject({
      idle: 'Add to reading list',
      settled: 'On your reading list',
    });
    expect(unwatchlistCtaCopy(FILM)).toEqual({
      idle: 'Remove from watchlist',
      settled: 'Removed',
      pending: 'Removing…',
    });
    expect(unwatchlistCtaCopy(MANGA).idle).toBe('Remove from reading list');

    const film = { type: 'MOVIE' } as const;
    const manga = { type: 'MANGA' } as const;
    expect(watchlistConfirmLabel(film, 1)).toBe('Add to watchlist');
    expect(watchlistConfirmLabel(film, 2)).toBe('Add to 2 watchlists');
    expect(watchlistConfirmLabel(manga, 1)).toBe('Add to reading list');
    expect(unwatchlistConfirmLabel(film, 1)).toBe('Remove from watchlist');
    expect(unwatchlistConfirmLabel(manga, 2)).toBe('Remove from 2 reading lists');
    expect(addedToastTitle(film)).toBe('Added to watchlist');
    expect(addedToastTitle(manga)).toBe('Added to reading list');
    expect(removedToastTitle(film)).toBe('Removed from watchlist');
    expect(removedToastTitle(manga)).toBe('Removed from reading list');
    expect(removedFromSentence(['trakt', 'anilist'])).toBe('Removed from Trakt, AniList.');
  });
});

describe('watchlistResultView report families (plan 0031 R14, KTD-8/R17)', () => {
  test('names what took it and what failed; each reasoned skip is its own line, reason-less ones none', () => {
    const allOk = watchlistResultView(
      report([
        { provider: 'trakt', status: 'ok' },
        { provider: 'anilist', status: 'ok' },
      ]),
      FILM,
    );
    expect(allOk.allSkip).toBe(false);
    expect(addedToSentence(allOk.succeeded)).toBe('Added to Trakt, AniList.');

    const mixed = watchlistResultView(
      report([
        { provider: 'trakt', status: 'ok' },
        { provider: 'anilist', status: 'error', message: 'token expired' },
      ]),
      FILM,
    );
    expect(failedOnSentence(mixed.failed)).toBe('Failed on AniList.');

    const silent = watchlistResultView(report([{ provider: 'trakt', status: 'skipped' }]), FILM);
    expect(silent.reasonedSkips).toEqual([]);
    expect(silent.allSkip).toBe(false);

    const reasoned = watchlistResultView(
      report([
        { provider: 'trakt', status: 'skipped', reason: 'already on your watchlist' },
        { provider: 'anilist', status: 'skipped', reason: 'already watching' },
      ]),
      FILM,
    );
    expect(reasoned.reasonedSkips.map((skip) => skip.provider)).toEqual(['trakt', 'anilist']);
    expect(reasoned.reasonedSkips.map((skip) => skip.reason)).toEqual([
      'already on your watchlist',
      'already watching',
    ]);
    expect(reasoned.allSkip).toBe(true);
  });
});

describe('CTA settling (plan 0031 U15/U16, R14, R35, KTD-14)', () => {
  const clean = watchlistResultView(report([{ provider: 'trakt', status: 'ok' }]), FILM);
  const mixed = watchlistResultView(
    report([
      { provider: 'trakt', status: 'ok' },
      { provider: 'anilist', status: 'error', message: 'token expired' },
    ]),
    FILM,
  );

  test('the add CTA settles on known membership, never on a cold cache, a failure or a missing list', () => {
    expect(isWatchlistCtaSettled(true, null)).toBe(true);
    expect(isWatchlistCtaSettled(undefined, null)).toBe(false);
    expect(isWatchlistCtaSettled(true, mixed)).toBe(false);
    expect(isWatchlistCtaSettled(true, null, true)).toBe(false);
  });

  test('the remove CTA settles only on a clean report, a landed refetch and no unknown membership', () => {
    expect(isUnwatchlistCtaSettled(false, null, [])).toBe(false);
    expect(isUnwatchlistCtaSettled(false, clean, [])).toBe(true);
    expect(isUnwatchlistCtaSettled(true, clean, [])).toBe(false);
    expect(isUnwatchlistCtaSettled(undefined, clean, [])).toBe(false);
    expect(isUnwatchlistCtaSettled(false, clean, ['serializd'])).toBe(false);
    expect(isUnwatchlistCtaSettled(false, mixed, [])).toBe(false);
  });
});

describe('removalLine and destructiveProviders (the remove sheet’s confirm step)', () => {
  test('a Planning entry or an unwatched Simkl row only leaves the list; one holding progress is deleted whole', () => {
    const book = { item: { bridgedAniList: { id: 143703, title: 'Nisemonogatari' } } };
    expect(removalLine('hardcover', book)).toEqual({
      text: 'Leaves Want to Read.',
      destructive: false,
    });
    expect(removalLine('anilist', { ...book, anilistStatus: 'PLANNING' })).toEqual({
      text: 'Deletes the Planning entry “Nisemonogatari”.',
      destructive: false,
    });
    expect(removalLine('anilist', { ...book, anilistStatus: 'CURRENT' }).destructive).toBe(true);

    const show = { item: {} };
    expect(removalLine('simkl', { ...show, simklWatchedCount: 0 })).toEqual({
      text: 'Leaves Plan to Watch.',
      destructive: false,
    });
    expect(removalLine('simkl', { ...show, simklWatchedCount: 12 }).destructive).toBe(true);

    const mixedShow = { item: {}, anilistStatus: 'PLANNING' as const, simklWatchedCount: 12 };
    expect(destructiveProviders(['anilist', 'simkl', 'trakt'], mixedShow)).toEqual(['simkl']);
  });
});
