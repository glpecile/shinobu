import { describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';

import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedDiaryEntry } from '@/types/media';
import {
  DIARY_QUERY_ROOT,
  diaryStates,
  findInDiaryCache,
  nextDiaryCursor,
  type DiaryPage,
} from './diary-pages';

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

describe('nextDiaryCursor', () => {
  test('advances only the watermark provider, at its own next page', () => {
    const pages: DiaryPage[] = [
      {
        slices: {
          // Trakt's oldest loaded (Jul 10) is newer than Simkl's (Jul 1) and it
          // has more pages — it defines the cut and must advance.
          trakt: { entries: [diaryEntry('a', 'trakt', '2026-07-10T00:00:00Z')], next: 2 },
          simkl: { entries: [diaryEntry('b', 'simkl', '2026-07-01T00:00:00Z')], next: undefined },
        },
      },
    ];
    expect(nextDiaryCursor(pages)).toEqual({ trakt: 2 });
  });

  test('is undefined once nobody has more pages', () => {
    expect(
      nextDiaryCursor([{ slices: { simkl: { entries: [], next: undefined } } }]),
    ).toBeUndefined();
  });
});

describe('diaryStates', () => {
  test('a provider whose first fetch failed drops out of the watermark', () => {
    const [state] = diaryStates([{ slices: { anilist: { entries: [], next: 1, error: 'boom' } } }]);
    expect(state).toMatchObject({
      provider: 'anilist',
      posture: { kind: 'failed', error: 'boom' },
    });
  });

  test('a failed later page keeps the entries and retries that page', () => {
    const pages: DiaryPage[] = [
      { slices: { trakt: { entries: [diaryEntry('a')], next: 2 } } },
      { slices: { trakt: { entries: [diaryEntry('b')], next: 3 } } },
      { slices: { trakt: { entries: [], next: 3, error: 'boom' } } },
    ];
    for (const page of pages) Object.freeze(page.slices.trakt!.entries);
    const [state] = diaryStates(pages);
    expect(state.entries.map((entry) => entry.item.id)).toEqual(['a', 'b']);
    expect(state.posture).toEqual({ kind: 'paging', next: 3, error: 'boom' });
    expect(nextDiaryCursor(pages)).toEqual({ trakt: 3 });
  });

  test('a page read past dropped rows keeps its place when the next page fails', () => {
    const [state] = diaryStates([
      { slices: { anilist: { entries: [], next: 2, readTo: '2026-07-10T00:00:00.000Z' } } },
      { slices: { anilist: { entries: [], next: 2, error: 'boom' } } },
    ]);
    expect(state).toMatchObject({
      posture: { kind: 'paging', next: 2, error: 'boom' },
      readTo: '2026-07-10T00:00:00.000Z',
    });
  });

  test('an empty first page whose next page throws keeps paging and retries it', () => {
    const pages: DiaryPage[] = [
      { slices: { hardcover: { entries: [], next: 2 } } },
      { slices: { hardcover: { entries: [], next: 2, error: 'boom' } } },
    ];
    const [state] = diaryStates(pages);
    expect(state.posture).toEqual({ kind: 'paging', next: 2, error: 'boom' });
    expect(nextDiaryCursor(pages)).toEqual({ hardcover: 2 });
  });

  test('readTo keeps the oldest across pages', () => {
    const [state] = diaryStates([
      { slices: { anilist: { entries: [], next: 2, readTo: '2026-07-10T00:00:00.000Z' } } },
      { slices: { anilist: { entries: [], next: 3, readTo: '2026-07-12T00:00:00.000Z' } } },
    ]);
    expect(state.readTo).toBe('2026-07-10T00:00:00.000Z');
  });
});

function cache(entries: unknown[]): QueryClient {
  const queryClient = new QueryClient();
  queryClient.setQueryData([...DIARY_QUERY_ROOT, 'trakt', '', ''], {
    pages: [{ slices: { trakt: { entries, next: undefined } } }],
    pageParams: [{ trakt: 1 }],
  });
  return queryClient;
}

describe('findInDiaryCache', () => {
  // Belt-and-braces: a malformed row under the diary key must degrade to
  // "Not found", never throw — a resolution helper that throws takes the
  // route's ErrorBoundary with it.
  test('survives a malformed row', () => {
    const queryClient = cache([undefined, {}, diaryEntry('trakt-100')]);
    queryClient.setQueryData([...DIARY_QUERY_ROOT, 'malformed-entries'], {
      pages: [{ slices: { trakt: { entries: {} } } }],
    });
    queryClient.setQueryData([...DIARY_QUERY_ROOT, 'malformed-pages'], { pages: {} });
    expect(findInDiaryCache(queryClient, 'trakt-100')?.title).toBe('Perfect Blue');
    expect(findInDiaryCache(queryClient, 'trakt-999')).toBeUndefined();
  });

  test('keeps query, page and provider order when an item has several copies', () => {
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
});
