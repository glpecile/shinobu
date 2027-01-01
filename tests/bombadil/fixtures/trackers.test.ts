import { expect, mock, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { getAniListLibrary } from '@/lib/providers/anilist/library';
import {
  getCurrentAnime,
  getCurrentManga,
  getListActivity,
  getViewer,
} from '@/lib/providers/anilist/reads';
import { getListFilmsPage, getListsPage } from '@/lib/providers/letterboxd/lists';
import { getWatchlist } from '@/lib/providers/letterboxd/watchlist';
import { getSerializdDiary } from '@/lib/providers/serializd/diary';
import { getSerializdList, getSerializdListsPage } from '@/lib/providers/serializd/lists';
import { getSerializdScore } from '@/lib/providers/serializd/score';
import { getSerializdUserTags } from '@/lib/providers/serializd/tags';
import { getSerializdUpcoming } from '@/lib/providers/serializd/upcoming';
import { getSerializdWatchlist } from '@/lib/providers/serializd/watched';
import { getAllItems } from '@/lib/providers/simkl/reads';
import type { ProviderSession } from '@/types/session';

import { trackers } from './trackers.ts';
import { fixtureFetch } from './types.ts';

mock.module('react-native-mmkv', () => ({ createMMKV: () => ({}) }));
const { getHardcoverList, getHardcoverLists } = await import('@/lib/providers/hardcover/lists');
const hardcoverReads = await import('@/lib/providers/hardcover/reads');

const fetch = fixtureFetch(trackers);
const session: ProviderSession = {
  accessToken: 'x',
  refreshToken: 'y',
  expiresAt: Date.now() + 1e10,
};
const tokens = { get: () => session, set() {}, clear() {} };
const simkl = { fetch, tokens, clientId: 'x' };
const anilist = { fetch, tokens };
const letterboxd = { fetch, username: 'fixture' };
const serializd = {
  fetch,
  baseUrl: '/api/serializd',
  session: { accessToken: 'x', username: 'fixture' },
};
const hardcover = {
  fetch,
  tokens,
  clientId: 'x',
  refreshLock: <A>(run: () => Promise<A>) => run(),
};
const run = Effect.runPromise;

test('tracker fixtures answer every Simkl, AniList, Letterboxd, Serializd and Hardcover read the UI sweep makes', async () => {
  {
    const { shows, movies } = await run(getAllItems(simkl));
    const statuses = new Set([...shows, ...movies].map((entry) => entry.status));
    expect([...statuses].toSorted()).toEqual(
      expect.arrayContaining(['completed', 'plantowatch', 'watching']),
    );
    expect((await run(getAllItems(simkl, { status: 'watching' }))).movies).toEqual([]);
  }

  {
    const viewer = await run(getViewer(anilist));
    expect((await run(getCurrentAnime(anilist, { viewerId: viewer.id }))).length).toBeGreaterThan(
      0,
    );
    expect((await run(getCurrentManga(anilist, { viewerId: viewer.id }))).length).toBeGreaterThan(
      0,
    );
    expect((await run(getAniListLibrary(anilist, viewer.id))).length).toBeGreaterThan(0);
    const activity = await run(getListActivity(anilist, { viewerId: viewer.id, page: 1 }));
    expect(activity.entries.length).toBeGreaterThan(0);
  }

  {
    for (const kind of ['created', 'liked'] as const) {
      expect((await run(getListsPage(letterboxd, { kind, page: 1 }))).lists.length).toBeGreaterThan(
        2,
      );
    }
    const list = await run(
      getListFilmsPage(letterboxd, { owner: 'fixture', slug: 'list-1', page: 1 }),
    );
    expect(list.items.length).toBeGreaterThan(20);
    expect((await run(getWatchlist(letterboxd))).length).toBeGreaterThan(5);
  }

  for (const kind of ['created', 'liked'] as const) {
    const page = await run(
      getSerializdListsPage(serializd, { username: 'fixture', kind, page: 1 }),
    );
    expect(page.lists.length).toBeGreaterThan(2);
  }
  expect((await run(getSerializdList(serializd, '701'))).entries.length).toBeGreaterThan(10);
  expect((await run(getSerializdDiary(serializd, { page: 1 }))).entries.length).toBeGreaterThan(5);
  expect((await run(getSerializdUpcoming(serializd))).length).toBeGreaterThan(1);
  expect(await run(getSerializdWatchlist(serializd))).toHaveLength(4);
  expect(await run(getSerializdUserTags(serializd))).toEqual([{ name: 'couch', count: 4 }]);
  expect(await run(getSerializdScore(serializd, 3000))).toMatchObject({ value: 4.2, scale: 5 });

  {
    const viewer = await run(hardcoverReads.getViewer(hardcover));
    const library = await run(hardcoverReads.getLibrary(hardcover));
    expect(new Set(library.map((entry) => entry.statusId)).size).toBeGreaterThan(1);
    const journal = await run(
      hardcoverReads.getReadingJournal(hardcover, { userId: viewer.id, page: 1, perPage: 50 }),
    );
    expect(journal.entries.length).toBeGreaterThan(2);
    for (const kind of ['created', 'liked'] as const) {
      expect((await run(getHardcoverLists(hardcover, kind))).length).toBeGreaterThan(2);
    }
    const list = await run(getHardcoverList(hardcover, { id: 501, viewerId: viewer.id, page: 1 }));
    expect(list.mine && list.list.ranked).toBe(true);
    expect(list.entries.length).toBeGreaterThan(20);
    expect((await run(hardcoverReads.getBook(hardcover, 1001))).authors.length).toBeGreaterThan(0);
    expect((await run(hardcoverReads.getBookEntry(hardcover, 1001)))?.openRead).not.toBeNull();
    expect(
      (await run(hardcoverReads.getAuthor(hardcover, { id: 77 }))).rows.length,
    ).toBeGreaterThan(0);
    expect(
      (await run(hardcoverReads.searchBooks(hardcover, { query: 'a', perPage: 20 }))).length,
    ).toBeGreaterThan(5);
  }
});

test('no tracker accepts a write', async () => {
  const writes: [string, RequestInit][] = [
    ['https://api.simkl.com/sync/history', { method: 'POST', body: '{}' }],
    ['https://graphql.anilist.co', { method: 'POST', body: '{"query":"mutation { x }"}' }],
    [
      'https://api.hardcover.app/v1/graphql',
      { method: 'POST', body: '{"query":"mutation M { x }"}' },
    ],
    [
      'https://api.hardcover.app/v1/graphql',
      { method: 'POST', body: '{"query":"query A { me { id } } mutation B { x }"}' },
    ],
    [
      'https://api.hardcover.app/v1/graphql',
      { method: 'POST', body: '{"query":"query A { me { id } },mutation B { x }"}' },
    ],
    [
      'https://api.hardcover.app/v1/graphql',
      { method: 'POST', body: '{"query":"query A { f(s: \\"#\\") } mutation B { x }"}' },
    ],
    ['/api/serializd/episode_log/add', { method: 'POST', body: '{}' }],
  ];
  for (const [url, init] of writes) expect((await fetch(url, init)).status).toBe(405);
  const req = new Request('https://graphql.anilist.co', {
    method: 'POST',
    body: JSON.stringify({ query: '# read\nquery { Viewer { id name avatar { medium } } }' }),
  });
  expect((await fetch(req)).status).toBe(200);
});
