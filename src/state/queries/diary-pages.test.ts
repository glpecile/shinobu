import { expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';

import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedDiaryEntry } from '@/types/media';
import { mergeDiaryEntries } from '@/lib/core/diary/merge';
import { diaryStates, nextDiaryCursor, type DiaryPage } from '@/lib/core/diary/pages';

import { DIARY_QUERY_ROOT, findInDiaryCache } from './diary-pages';

function diaryEntry(
  itemId: string,
  provider: ProviderId = 'trakt',
  watchedAt = '2026-07-20T18:30:00.000Z',
): NormalizedDiaryEntry {
  return {
    id: `${provider}-log-${itemId}`,
    provider,
    watchedAt,
    item: {
      id: itemId,
      title: 'Perfect Blue',
      coverImage: '',
      type: 'MOVIE',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: watchedAt,
      externalIds: { trakt: 100 },
    },
  };
}

test('diary paging advances the watermark provider and keeps a failed page retryable', () => {
  const watermark: DiaryPage[] = [
    {
      slices: {
        trakt: { entries: [diaryEntry('a', 'trakt', '2026-07-10T00:00:00Z')], next: 2 },
        simkl: { entries: [diaryEntry('b', 'simkl', '2026-07-01T00:00:00Z')], next: undefined },
      },
    },
  ];
  expect(nextDiaryCursor(watermark)).toEqual({ trakt: 2 });
  expect(
    nextDiaryCursor([{ slices: { simkl: { entries: [], next: undefined } } }]),
  ).toBeUndefined();

  const [failedFirst] = diaryStates([
    { slices: { anilist: { entries: [], next: 1, error: 'boom' } } },
  ]);
  expect(failedFirst).toMatchObject({
    provider: 'anilist',
    posture: { kind: 'failed', error: 'boom' },
  });

  const failedLater: DiaryPage[] = [
    { slices: { trakt: { entries: [diaryEntry('a')], next: 2 } } },
    { slices: { trakt: { entries: [diaryEntry('b')], next: 3 } } },
    { slices: { trakt: { entries: [], next: 3, error: 'boom' } } },
  ];
  for (const page of failedLater) Object.freeze(page.slices.trakt!.entries);
  const [later] = diaryStates(failedLater);
  expect(later.entries.map((entry) => entry.item.id)).toEqual(['a', 'b']);
  expect(later.posture).toEqual({ kind: 'paging', next: 3, error: 'boom' });
  expect(nextDiaryCursor(failedLater)).toEqual({ trakt: 3 });

  const [readPast] = diaryStates([
    { slices: { anilist: { entries: [], next: 2, readTo: '2026-07-10T00:00:00.000Z' } } },
    { slices: { anilist: { entries: [], next: 2, error: 'boom' } } },
  ]);
  expect(readPast).toMatchObject({
    posture: { kind: 'paging', next: 2, error: 'boom' },
    readTo: '2026-07-10T00:00:00.000Z',
  });

  const emptyFirst: DiaryPage[] = [
    { slices: { hardcover: { entries: [], next: 2 } } },
    { slices: { hardcover: { entries: [], next: 2, error: 'boom' } } },
  ];
  expect(diaryStates(emptyFirst)[0].posture).toEqual({ kind: 'paging', next: 2, error: 'boom' });
  expect(nextDiaryCursor(emptyFirst)).toEqual({ hardcover: 2 });

  const [oldest] = diaryStates([
    { slices: { anilist: { entries: [], next: 2, readTo: '2026-07-10T00:00:00.000Z' } } },
    { slices: { anilist: { entries: [], next: 3, readTo: '2026-07-12T00:00:00.000Z' } } },
  ]);
  expect(oldest.readTo).toBe('2026-07-10T00:00:00.000Z');
});

test('a first page that fails beside its RSS logs gets one retry, then stops holding back the others', () => {
  const rss = diaryEntry('rss', 'letterboxd', '2026-07-20');
  const older = diaryEntry('older', 'trakt', '2026-07-01T00:00:00Z');
  const failed = { entries: [rss], next: 1, error: 'boom' };
  const first: DiaryPage = {
    slices: { letterboxd: failed, trakt: { entries: [older], next: 2 } },
  };
  const shown = (pages: DiaryPage[]) =>
    mergeDiaryEntries(diaryStates(pages)).map(({ item }) => item.id);

  expect(diaryStates([first])[0].posture).toEqual({ kind: 'paging', next: 1, error: 'boom' });
  expect(nextDiaryCursor([first])).toEqual({ letterboxd: 1 });

  const backdated = diaryEntry('backdated', 'letterboxd', '2015-01-01');
  const behind: DiaryPage = {
    slices: { ...first.slices, letterboxd: { ...failed, entries: [rss, backdated] } },
  };
  expect(nextDiaryCursor([behind])).toEqual({ letterboxd: 1, trakt: 2 });

  const html = diaryEntry('html', 'letterboxd', '2026-06-20');
  const recovered: DiaryPage[] = [
    first,
    { slices: { letterboxd: { entries: [rss, html], next: 2, readTo: '2026-06-20' } } },
  ];
  expect(diaryStates(recovered)[0].posture).toEqual({ kind: 'paging', next: 2, error: undefined });
  expect(shown(recovered)).toEqual(['rss', 'older']);

  for (const again of [failed, { ...failed, entries: [] }]) {
    const gaveUp: DiaryPage[] = [first, { slices: { letterboxd: again } }];
    expect(diaryStates(gaveUp)[0].posture).toEqual({ kind: 'failed', error: 'boom' });
    expect(shown(gaveUp)).toEqual(['rss', 'older']);
    expect(nextDiaryCursor(gaveUp)).toEqual({ trakt: 2 });
  }
});

test('findInDiaryCache takes the first copy in cache order and survives malformed rows', () => {
  const malformed = new QueryClient();
  malformed.setQueryData([...DIARY_QUERY_ROOT, 'trakt', '', ''], {
    pages: [{ slices: { trakt: { entries: [undefined, {}, diaryEntry('trakt-100')] } } }],
    pageParams: [{ trakt: 1 }],
  });
  malformed.setQueryData([...DIARY_QUERY_ROOT, 'malformed-entries'], {
    pages: [{ slices: { trakt: { entries: {} } } }],
  });
  malformed.setQueryData([...DIARY_QUERY_ROOT, 'malformed-pages'], { pages: {} });
  expect(findInDiaryCache(malformed, 'trakt-100')?.title).toBe('Perfect Blue');
  expect(findInDiaryCache(malformed, 'trakt-999')).toBeUndefined();

  const queryClient = new QueryClient();
  const first = diaryEntry('trakt-100');
  const later = { ...first, item: { ...first.item, title: 'Later copy' } };
  queryClient.setQueryData([...DIARY_QUERY_ROOT, 'first'], {
    pages: [
      { slices: { trakt: { entries: [first] }, simkl: { entries: [later] } } },
      { slices: { trakt: { entries: [later, diaryEntry('trakt-200')] } } },
    ],
  });
  queryClient.setQueryData([...DIARY_QUERY_ROOT, 'second'], {
    pages: [{ slices: { trakt: { entries: [later, diaryEntry('trakt-300')] } } }],
  });
  expect(findInDiaryCache(queryClient, 'trakt-100')).toBe(first.item);
  expect(findInDiaryCache(queryClient, 'trakt-200')?.id).toBe('trakt-200');
  expect(findInDiaryCache(queryClient, 'trakt-300')?.id).toBe('trakt-300');
  expect(findInDiaryCache(queryClient, 'missing')).toBeUndefined();
});
