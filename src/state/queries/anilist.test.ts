import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { createElement, Suspense, type ReactNode } from 'react';

import { computeUpNext } from '@/lib/core/up-next/compute';
import type { AniListCurrentEntry } from '@/lib/providers/anilist/normalize';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { act, renderHook, waitFor } = await import('@testing-library/react');

// Import-time stubs only: MMKV, the native fetch client and react-native's
// entry point don't load under bun. Provider reads use the stub transport;
// the watchlist selector reads seeded query data.
const store = new Map<string, string>();
const listeners = new Set<() => void>();
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => store.get(key),
    set: (key: string, value: string) => {
      store.set(key, value);
      for (const listener of listeners) listener();
    },
    remove: (key: string) => {
      store.delete(key);
      for (const listener of listeners) listener();
    },
    getAllKeys: () => [...store.keys()],
    addOnValueChangedListener: (listener: () => void) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  }),
}));
let requests = 0;
let failureStatus: number | undefined;
let progressOverride: number | undefined;
let sequelProgress: number | undefined;
let mangaList: unknown[] | undefined;
mock.module('@/lib/http/client', () => ({
  httpFetch: async (url: string, init: RequestInit) => {
    requests++;
    if (url.includes('hardcover')) return new Response('{}', { status: 500 });
    if (failureStatus != null) return new Response('{}', { status: failureStatus });
    if (mangaList != null && JSON.parse(String(init.body)).query.includes('MediaListCollection')) {
      return Response.json({ data: { MediaListCollection: { lists: [{ entries: mangaList }] } } });
    }
    const { query, variables } = JSON.parse(String(init.body));
    if (query.includes('Page(page:'))
      return Response.json({
        data: {
          Page: {
            pageInfo: { hasNextPage: false },
            media: Array.from({ length: 50 }, (_, i) => ({ id: i + 1, type: 'ANIME' })),
          },
        },
      });
    if (variables.id === 2 && sequelProgress != null) {
      return Response.json({
        data: {
          Media: {
            id: 2,
            type: 'ANIME',
            title: { romaji: 'Sequel' },
            episodes: 12,
            mediaListEntry: { id: 200, status: 'CURRENT', progress: sequelProgress },
          },
        },
      });
    }
    return new Response(
      JSON.stringify({
        data: {
          Media: {
            id: 1,
            type: 'ANIME',
            title: { romaji: 'Title' },
            description: 'Full synopsis',
            mediaListEntry: {
              id: 100,
              status: 'CURRENT',
              progress:
                progressOverride ??
                (new Headers(init.headers).get('Authorization') === 'Bearer second' ? 2 : 1),
            },
            episodes: 1,
            duration: 24,
            airingSchedule: { edges: [] },
            streamingEpisodes: [],
            relations: {
              edges: [
                {
                  relationType: 'SEQUEL',
                  node: { id: 2, type: 'ANIME', title: { romaji: 'Sequel' } },
                },
              ],
            },
          },
        },
      }),
    );
  },
}));
mock.module('react-native', () => ({
  Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web },
}));

const {
  anilistQueryKeys,
  anilistRelationsQuery,
  fetchAniListSequel,
  useAniListEpisodesQuery,
  useSuspenseAniListRelationsQuery,
  useAnimeByIdQuery,
  useAniListEntryStateQuery,
  useSuspenseSeasonalAnimePagesQuery,
} = await import('./anilist');
const { watchlistInputs } = await import('@/lib/core/watchlist/inputs');
const { appEnv, runCore } = await import('@/state/env');
const planned = async (client: InstanceType<typeof QueryClient>) =>
  (await runCore(watchlistInputs(appEnv(client), ['anilist']))).inputs.map(({ item }) => item.id);
const { useSuspenseContinueReadingQuery } = await import('./continue-reading');
const { setProviderSession, clearProviderSession } = await import('@/state/session/tokens');
const { createQueryClient } = await import('./query-client');

test('the episode read keeps the retry budget and seasonal pages reuse Home’s first page', async () => {
  {
    requests = 0;
    failureStatus = 503;
    const client = createQueryClient();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retryDelay: 0 } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const read = renderHook(() => useAniListEpisodesQuery({ mediaId: 1 }), { wrapper });
    try {
      await waitFor(() => expect(read.result.current.isError).toBe(true));
      expect(requests).toBe(4);
    } finally {
      read.unmount();
      client.clear();
      failureStatus = undefined;
    }
  }
  {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const window = { season: 'WINTER' as const, year: 2027 };
    client.setQueryData(anilistQueryKeys.seasonalAnime(window, 'TV'), {
      items: [],
      hasNextPage: true,
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client },
        createElement(Suspense, { fallback: null }, children),
      );
    requests = 0;
    const pages = renderHook(() => useSuspenseSeasonalAnimePagesQuery(window, 'TV'), { wrapper });
    await waitFor(() => expect(pages.result.current.hasNextPage).toBe(true));
    expect(requests).toBe(0);
    await pages.result.current.fetchNextPage();
    await waitFor(() => expect(pages.result.current.hasNextPage).toBe(false));
    expect(requests).toBe(1);
    pages.unmount();
    client.clear();
  }
});

test('detail reads share a request, revalidate for a new account, and a sequel handoff sees fresh progress', async () => {
  {
    requests = 0;
    setProviderSession('anilist', { accessToken: 'first' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client },
        createElement(Suspense, { fallback: null }, children),
      );
    const episodes = renderHook(() => useAniListEpisodesQuery({ mediaId: 1 }).data, { wrapper });
    const relations = renderHook(
      () => useSuspenseAniListRelationsQuery({ mediaId: 1, type: 'ANIME' }).data,
      { wrapper },
    );
    const metadata = renderHook(() => useAnimeByIdQuery(1), { wrapper });
    const progress = renderHook(() => useAniListEntryStateQuery({ mediaId: 1 }), { wrapper });
    await waitFor(() => expect(episodes.result.current?.episodes).toHaveLength(1));
    await waitFor(() => expect(relations.result.current?.relations[0].item.id).toBe('anilist-2'));
    expect(requests).toBe(1);
    await waitFor(() => expect(metadata.result.current.data?.overview).toBe('Full synopsis'));
    await waitFor(() => expect(progress.result.current.data?.entry?.progress).toBe(1));
    await act(async () => {
      setProviderSession('anilist', { accessToken: 'second' });
    });
    await waitFor(() => expect(progress.result.current.data?.entry?.progress).toBe(2));
    await waitFor(() => expect(relations.result.current?.entryState?.entry?.progress).toBe(2));
    expect(requests).toBe(2);
    progressOverride = 3;
    await act(async () => {
      await client.invalidateQueries({ queryKey: anilistQueryKeys.relations(1) });
    });
    await waitFor(() => expect(progress.result.current.data?.entry?.progress).toBe(3));
    expect(
      client.getQueryData<{ entry: { progress: number } }>(anilistQueryKeys.entryState(1))?.entry
        .progress,
    ).toBe(3);
    expect(requests).toBe(3);
    metadata.unmount();
    progress.unmount();
    episodes.unmount();
    relations.unmount();
    const revisit = renderHook(() => useAniListEpisodesQuery({ mediaId: 1 }).data, { wrapper });
    await waitFor(() => expect(revisit.result.current?.episodes).toHaveLength(1));
    expect(requests).toBe(3);
    revisit.unmount();
    client.clear();
    clearProviderSession('anilist');
    progressOverride = undefined;
  }
  {
    setProviderSession('anilist', { accessToken: 'first' });
    const client = createQueryClient();
    try {
      sequelProgress = 1;
      await client.fetchQuery(anilistRelationsQuery(client, { mediaId: 2, type: 'ANIME' }));
      sequelProgress = 2;
      expect((await fetchAniListSequel(client, 1))?.entryState?.entry?.progress).toBe(2);
    } finally {
      client.clear();
      clearProviderSession('anilist');
      sequelProgress = undefined;
    }
  }
});

function entry(anilistId: number, status: AniListCurrentEntry['status']): AniListCurrentEntry {
  return {
    entryId: anilistId * 100,
    item: {
      id: `anilist-${anilistId}`,
      title: `Anime ${anilistId}`,
      coverImage: '',
      type: 'ANIME',
      currentProgress: status === 'CURRENT' ? 3 : 0,
      progressUnit: 'episode',
      lastUpdated: '2026-07-21T00:00:00.000Z',
      externalIds: { anilist: anilistId },
    },
    status,
    nextAiring: null,
    totalEpisodes: 12,
  };
}

function mangaMedia(id: number) {
  return { id, type: 'MANGA', title: { romaji: `Manga ${id}` }, chapters: 59 };
}

/**
 * The regression gate (plan 0031 R28, widened by plan 0035 R2): one
 * request carries both statuses, and every consumer takes a *slice*. A future
 * "simplification" that deletes `compute.ts`'s PLANNING gate on the grounds
 * that plan-to-watch is displayed now anyway floods Continue
 * Watching with the user's whole backlog. This test is what fails first.
 */
describe('the PLANNING gate (anilist-shared-list-query-status-gate.md)', () => {
  test('PLANNING anime and manga reach only the watchlist, and a Hardcover outage keeps the manga cards', async () => {
    {
      // Mid-run: five episodes have already aired, progress is 0, the next airing
      // is in the past. Exactly the shape that classifies as `aired` and pours
      // into Continue Watching without the gate.
      const NOW = new Date(2026, 6, 23, 20, 0);
      const planning: AniListCurrentEntry = {
        ...entry(42, 'PLANNING'),
        nextAiring: {
          episode: 6,
          airingAt: new Date(2026, 6, 22, 20, 0).toISOString(),
        },
      };
      const client = new QueryClient();
      client.setQueryData(anilistQueryKeys.currentAnimeEntries(), [planning]);
      client.setQueryData(anilistQueryKeys.currentMangaEntries(), []);

      expect(await planned(client)).toEqual(['anilist-42']);

      // 2. Neither Up Next section does — not Continue Watching (it is not
      //    "aired, waiting, one tap away"; nothing has been started) and not
      //    Calendar (episode 6 already aired, so there is no event this week).
      const upNext = computeUpNext(
        {
          progress: [],
          calendar: [],
          releases: [],
          anilist: [planning],
          errors: [],
        },
        NOW,
      );
      expect(upNext.continueWatching).toEqual([]);
      expect(upNext.calendar).toEqual([]);
    }
    {
      setProviderSession('anilist', { accessToken: 'first' });
      setProviderSession('hardcover', { accessToken: 'hc' });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      client.setQueryData(anilistQueryKeys.viewer(), { id: 1, name: 'Reader' });
      mangaList = [
        { id: 13, status: 'PLANNING', progress: 0, updatedAt: 1_752_000_300, media: mangaMedia(3) },
        { id: 11, status: 'CURRENT', progress: 12, updatedAt: 1_752_000_100, media: mangaMedia(1) },
        {
          id: 12,
          status: 'REPEATING',
          progress: 4,
          updatedAt: 1_752_000_200,
          media: mangaMedia(2),
        },
      ];
      requests = 0;
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(
          QueryClientProvider,
          { client },
          createElement(Suspense, { fallback: null }, children),
        );
      const rail = renderHook(() => useSuspenseContinueReadingQuery(), { wrapper });

      // Newest update first. The planned manga is the newest update and still
      // stays off a rail that means "you are partway through this".
      await waitFor(() =>
        expect(rail.result.current?.map((item) => item.id)).toEqual(['anilist-2', 'anilist-1']),
      );
      client.setQueryData(anilistQueryKeys.currentAnimeEntries(), []);
      expect(await planned(client)).toEqual(['anilist-3']);
      expect(requests).toBe(2);
      rail.unmount();
      client.clear();
      clearProviderSession('anilist');
      clearProviderSession('hardcover');
      mangaList = undefined;
    }
  });

  test('useAnimeByIdQuery pauses refetches and session updates when inactive while keeping cached data', async () => {
    requests = 0;
    setProviderSession('anilist', { accessToken: 'first' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const hook = renderHook(({ active }: { active: boolean }) => useAnimeByIdQuery(1, 'ANIME', active), {
      initialProps: { active: true },
      wrapper,
    });
    try {
      await waitFor(() => expect(hook.result.current.data?.overview).toBe('Full synopsis'));
      expect(requests).toBe(1);

      hook.rerender({ active: false });
      expect(hook.result.current.data?.overview).toBe('Full synopsis');

      await act(async () => {
        await client.invalidateQueries({ queryKey: anilistQueryKeys.relations(1) });
        setProviderSession('anilist', { accessToken: 'second' });
      });
      expect(requests).toBe(1);
      expect(hook.result.current.data?.overview).toBe('Full synopsis');
    } finally {
      hook.unmount();
      client.clear();
      clearProviderSession('anilist');
    }
  });
});
