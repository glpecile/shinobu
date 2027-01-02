import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';
import type { ProviderError } from '@/lib/providers/errors';

import type { SerializdDeps } from './deps';
import {
  createSerializdList,
  deleteSerializdList,
  getSerializdList,
  getSerializdListLiked,
  renameSerializdList,
  getSerializdListsPage,
  serializdListUrl,
  serializdListsUrl,
  setSerializdListLiked,
  setSerializdListMembership,
} from './lists';

const show = { showId: 1396, showName: 'Breaking Bad', bannerImage: '/show.jpg' };
const list = {
  listId: 42,
  listName: 'Pilots',
  owner: { username: 'gian' },
  numberOfItems: 2,
  listItems: [show],
};

function deps(payload: unknown): SerializdDeps {
  return {
    baseUrl: 'https://api.test',
    session: { accessToken: 'tok', username: 'gian' },
    fetch: async () => Response.json(payload),
  };
}

type Call = {
  method: string;
  url: string;
  auth: string | null;
  body?: unknown;
};

function recording(respond: (call: Call) => unknown, session = deps({}).session) {
  const calls: Call[] = [];
  const d: SerializdDeps = {
    ...deps({}),
    session,
    fetch: async (url, init) => {
      const call: Call = {
        method: init?.method ?? 'GET',
        url: String(url),
        auth: new Headers(init?.headers).get('Authorization'),
        ...(init?.body != null ? { body: JSON.parse(String(init.body)) } : {}),
      };
      calls.push(call);
      return Response.json(respond(call));
    },
  };
  return { d, calls };
}

const failure = (effect: Effect.Effect<unknown, ProviderError>) =>
  Effect.runPromise(Effect.flip(effect));

const editorSettings = {
  listDescription: 'My favourites',
  listCollaborators: [{ username: 'friend' }],
  isPrivate: false,
  isRanked: true,
  allowsComments: false,
  bannerImagePath: null,
};
const editable = { ...list, ...editorSettings, numberOfItems: 1 };

test('list pages use the verified sort, paginate, and send the bearer only when signed in', async () => {
  for (const kind of ['created', 'liked'] as const) {
    const d = deps({ lists: [list], totalPages: 2 });
    const calls: string[] = [];
    d.fetch = async (url, init) => {
      calls.push(String(url));
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok');
      return Response.json({ lists: [list], totalPages: 2 });
    };
    const first = await Effect.runPromise(
      getSerializdListsPage(d, { username: 'gian', kind, page: 1 }),
    );
    expect(calls).toEqual([
      `https://api.test/user/gian/${kind === 'liked' ? 'liked_lists?sort_by=liked_on_desc' : 'lists?sort_by=date_created_desc'}&page=1`,
    ]);
    expect(first.hasNextPage).toBe(true);
    expect(first.lists[0]).toMatchObject({
      id: '42',
      title: 'Pilots',
      itemCount: 2,
      previews: [{ title: 'Breaking Bad', externalIds: { tmdb: 1396 } }],
    });
    expect(
      (await Effect.runPromise(getSerializdListsPage(d, { username: 'gian', kind, page: 2 })))
        .hasNextPage,
    ).toBe(false);
  }

  for (const session of [deps({}).session, null]) {
    const { d, calls } = recording(
      (call) => (call.url.includes('/user/') ? { lists: [], totalPages: 0 } : list),
      session,
    );
    await Effect.runPromise(getSerializdList(d, '42'));
    await Effect.runPromise(
      getSerializdListsPage(d, { username: 'gian', kind: 'created', page: 1 }),
    );
    const bearer = session == null ? null : 'Bearer tok';
    expect(calls.map(({ url, auth }) => ({ url, auth }))).toEqual([
      { url: 'https://api.test/list/42', auth: bearer },
      {
        url: 'https://api.test/user/gian/lists?sort_by=date_created_desc&page=1',
        auth: bearer,
      },
    ]);
  }
});

test('list entries keep separate identity, coordinates, cover, previews and completeness', async () => {
  const season = {
    ...show,
    seasonId: 3572,
    season: { name: 'Season 1', seasonNumber: 1, posterPath: '/season.jpg' },
  };
  const episode = { ...season, episode: { episode_number: 1, name: 'Pilot' } };
  const result = await Effect.runPromise(
    getSerializdList(deps({ ...list, numberOfItems: 3, listItems: [show, season, episode] }), '42'),
  );
  expect(new Set(result.entries.map((entry) => entry.id)).size).toBe(3);
  expect(result.entries[0].item.id).toBe('tmdb-tv-1396');
  expect(result.entries[1]).toMatchObject({
    season: 1,
    subtitle: 'Season 1',
    item: { coverImage: 'https://image.tmdb.org/t/p/w342/season.jpg' },
  });
  expect(result.entries[2]).toMatchObject({
    season: 1,
    episode: 1,
    subtitle: 'Season 1 · Episode 1 · Pilot',
  });
  expect(result.complete).toBe(true);

  const bareSeason = { ...show, season: { seasonNumber: 1, name: 'Season 1' } };
  const withBareSeason = await Effect.runPromise(
    getSerializdList(deps({ ...list, numberOfItems: 3, listItems: [show, bareSeason] }), '42'),
  );
  expect(withBareSeason.entries.map((entry) => entry.id)).toEqual(['1396//', '1396/1/']);
  expect(withBareSeason.entries[1]).toMatchObject({ season: 1 });

  const special = {
    ...show,
    season: { seasonNumber: 0, name: 'Specials' },
    episode: { episode_number: 0, name: 'OVA' },
  };
  const specials = await Effect.runPromise(
    getSerializdList(deps({ ...list, numberOfItems: 1, listItems: [special] }), '42'),
  );
  expect(specials.entries).toEqual([
    expect.objectContaining({ id: '1396/0/0', season: 0, episode: 0 }),
  ]);

  for (const count of [0, 2]) {
    const empty = await Effect.runPromise(
      getSerializdList(deps({ ...list, numberOfItems: count, listItems: [] }), '42'),
    );
    expect(empty.complete).toBe(count === 0);
    expect(empty.entries).toEqual([]);
  }

  const bare = { showId: 1396, showName: 'Breaking Bad' };
  const bareResult = await Effect.runPromise(
    getSerializdList(deps({ ...list, numberOfItems: 1, listItems: [bare] }), '42'),
  );
  expect(bareResult.entries).toStrictEqual([
    {
      id: '1396//',
      subtitle: 'Series',
      item: {
        id: 'tmdb-tv-1396',
        title: 'Breaking Bad',
        coverImage: '',
        type: 'TV',
        currentProgress: 0,
        progressUnit: 'episode',
        lastUpdated: expect.any(String),
        externalIds: { tmdb: 1396 },
      },
    },
  ]);

  const items = Array.from({ length: 6 }, (_, index) => ({ ...show, showId: index + 1 }));
  const six = await Effect.runPromise(
    getSerializdList(deps({ ...list, numberOfItems: 6, listItems: items }), '42'),
  );
  expect(six.previews.map((item) => item.externalIds.tmdb)).toEqual([1, 2, 3, 4, 5]);
  expect(six.entries).toHaveLength(6);
});

test('malformed responses fail the decode and unsafe addresses never reach the transport', async () => {
  const malformed = deps({ message: 'not list data' });
  const offline = deps({});
  offline.fetch = async () => {
    throw new Error('unexpected request');
  };
  const reads: Effect.Effect<unknown, ProviderError>[] = [
    getSerializdList(malformed, '42'),
    getSerializdListsPage(malformed, { username: 'gian', kind: 'created', page: 1 }),
    ...[
      [{ ...show, showId: 0 }],
      [{ showId: 1396 }],
      [{ ...show, season: { seasonNumber: -1 } }],
      [{ ...show, episode: { name: 'Pilot' } }],
    ].map((listItems) => getSerializdList(deps({ ...list, listItems }), '42')),
    getSerializdList(deps({ ...list, owner: { username: 'a..b' } }), '42'),
    getSerializdList(offline, '42/likes/add'),
    deleteSerializdList(offline, '42/x'),
    getSerializdListLiked(offline, '42/x'),
    setSerializdListLiked(offline, { id: '42/x', liked: true }),
    getSerializdListLiked(malformed, '42'),
    getSerializdListsPage(offline, { username: '../login', kind: 'created', page: 1 }),
    getSerializdListsPage(offline, { username: 'john..doe', kind: 'created', page: 1 }),
    getSerializdListsPage(offline, { username: 'gian', kind: 'created', page: 0 }),
  ];
  for (const read of reads) {
    expect((await failure(read))._tag).toBe('ProviderDecodeError');
  }

  expect(serializdListsUrl('gian.p-1_')).toBe('https://www.serializd.com/user/gian.p-1_/lists');
  expect(serializdListUrl('7')).toBe('https://www.serializd.com/list/7');
  expect(serializdListUrl('123')).toBe('https://www.serializd.com/list/123');
  for (const bad of ['gian/x', 'a'.repeat(101), 'a..b', '']) {
    expect(serializdListsUrl(bad)).toBeNull();
  }
  for (const bad of ['a42', '042', '42a', '1'.repeat(16)]) expect(serializdListUrl(bad)).toBeNull();
});

test('writes refuse a foreign session or bad input before any request', async () => {
  const item = (await Effect.runPromise(getSerializdList(deps(list), '42'))).entries[0].item;
  const draft = {
    name: 'Pilots',
    description: '',
    isPrivate: false,
    isRanked: false,
    allowsComments: false,
    items: [item],
  };
  for (const session of [null, { accessToken: 'tok', username: 'someone-else' }]) {
    const { d, calls } = recording(() => list, session);
    for (const write of [
      renameSerializdList(d, { id: '42', username: 'gian', name: 'New' }),
      createSerializdList(d, { ...draft, username: 'gian' }),
      setSerializdListMembership(d, {
        id: '42',
        username: 'gian',
        item,
        present: true,
      }),
    ] as Effect.Effect<unknown, ProviderError>[]) {
      expect(await failure(write)).toMatchObject({
        _tag: 'ProviderAuthError',
        provider: 'serializd',
        refreshFailed: true,
      });
    }
    expect(calls).toEqual([]);
  }

  const { d, calls } = recording(() => editable);
  for (const params of [
    { id: '42', name: ' ' },
    { id: '42/x', name: 'New' },
  ]) {
    expect(await failure(renameSerializdList(d, { ...params, username: 'gian' }))).toMatchObject({
      _tag: 'ProviderDecodeError',
      detail: 'Give the list a name.',
    });
  }

  const tv = {
    id: 'tmdb-tv-1',
    title: 'A',
    coverImage: '',
    type: 'TV',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '',
    externalIds: { tmdb: 1 },
  } as const;
  const createDraft = { ...draft, username: 'gian', items: [tv] };
  const createCases: [Partial<typeof createDraft>, string][] = [
    [{ name: ' ' }, 'Give the list a name.'],
    [
      { items: Array.from({ length: 501 }, () => tv) },
      'Serializd lists need between 1 and 500 shows.',
    ],
    [{ items: [] }, 'Serializd lists need between 1 and 500 shows.'],
    [
      { items: [tv, { ...tv, type: 'MOVIE' }] } as Partial<typeof createDraft>,
      'Only shows can be added to a Serializd list.',
    ],
    [
      { items: [{ ...tv, type: 'ANIME', isFilm: true }] } as unknown as Partial<typeof createDraft>,
      'Only shows can be added to a Serializd list.',
    ],
  ];
  for (const [change, detail] of createCases) {
    expect(await failure(createSerializdList(d, { ...createDraft, ...change }))).toMatchObject({
      _tag: 'ProviderDecodeError',
      detail,
    });
  }

  const show1396 = { ...tv, id: 'tmdb-tv-1396', externalIds: { tmdb: 1396 } };
  for (const params of [
    { id: 'x', item: show1396 },
    { id: '42', item: { ...show1396, type: 'MOVIE' as const } },
    { id: '42', item: { ...show1396, externalIds: {} } },
  ]) {
    expect(
      await failure(setSerializdListMembership(d, { ...params, username: 'gian', present: true })),
    ).toMatchObject({
      _tag: 'ProviderDecodeError',
      detail: 'Choose a show to edit this list.',
    });
  }
  expect(calls).toEqual([]);
});

test('delete and like post the list id with the bearer, and a like is read back', async () => {
  let upstreamLiked = false;
  const { d, calls } = recording(({ url }) => {
    if (url.endsWith('/likes/add')) upstreamLiked = true;
    return { doesUserHaveLike: upstreamLiked };
  });
  const auth = 'Bearer tok';
  const read = { method: 'GET', url: 'https://api.test/mobile/page/list_part_2/42', auth };
  const post = (path: string, body: unknown) => ({
    method: 'POST',
    url: `https://api.test/list/${path}`,
    auth,
    body,
  });

  expect(await Effect.runPromise(setSerializdListLiked(d, { id: '42', liked: true }))).toBe(true);
  expect(await failure(setSerializdListLiked(d, { id: '42', liked: false }))).toMatchObject({
    _tag: 'ProviderDecodeError',
    detail: 'Could not confirm the like. Open Serializd before retrying.',
  });
  await Effect.runPromise(deleteSerializdList(d, '42'));
  expect(calls).toEqual([
    post('likes/add', { show_list_id: 42 }),
    read,
    post('likes/remove', { show_list_id: 42 }),
    read,
    post('delete', { list_id: 42 }),
  ]);

  const signedOut = recording(() => ({}), null);
  for (const write of [
    deleteSerializdList(signedOut.d, '42'),
    setSerializdListLiked(signedOut.d, { id: '42', liked: true }),
  ] as Effect.Effect<unknown, ProviderError>[])
    expect((await failure(write))._tag).toBe('ProviderAuthError');
  expect(signedOut.calls).toEqual([]);
});

test('a failed delete counts as done only when the list is gone', async () => {
  const offline = () => Promise.reject(new Error('connection lost'));
  const status = (code: number) => () => Promise.resolve(Response.json({}, { status: code }));
  const run = (remove: () => Promise<Response>, read: () => Promise<Response>) => {
    const calls: string[] = [];
    const fetch: SerializdDeps['fetch'] = (url, init) => {
      calls.push(`${init?.method} ${String(url)}`);
      return init?.method === 'POST' ? remove() : read();
    };
    return { calls, effect: deleteSerializdList({ ...deps({}), fetch }, '42') };
  };

  for (const remove of [status(500), offline]) {
    const { calls, effect } = run(remove, status(404));
    await Effect.runPromise(effect);
    expect(calls).toEqual(['POST https://api.test/list/delete', 'GET https://api.test/list/42']);
  }
  for (const read of [status(200), status(500), status(401), offline])
    expect(await failure(run(status(500), read).effect)).toMatchObject({
      _tag: 'ProviderNetworkError',
      status: 500,
    });

  const refused = run(status(401), status(404));
  expect((await failure(refused.effect))._tag).toBe('ProviderAuthError');
  expect(refused.calls).toHaveLength(1);
});

test('a missing delete route only succeeds when the list is gone', async () => {
  for (const status of [404, 200]) {
    const effect = deleteSerializdList(
      {
        ...deps({}),
        fetch: async (_, init) =>
          Response.json({}, { status: init?.method === 'POST' ? 404 : status }),
      },
      '42',
    );
    if (status === 404) await Effect.runPromise(effect);
    else expect((await failure(effect))._tag).toBe('ProviderGoneError');
  }
});

describe('createSerializdList', () => {
  test('posts the trimmed editor payload with the bearer, then confirms the new list is ours', async () => {
    const item = (await Effect.runPromise(getSerializdList(deps(list), '42'))).entries[0].item;
    const draft = {
      username: 'gian',
      name: ' Pilots ',
      description: ' Firsts ',
      isPrivate: true,
      isRanked: false,
      allowsComments: true,
      items: [item],
    };
    for (const owner of ['gian', 'someone-else']) {
      const { d, calls } = recording((call) =>
        call.method === 'POST'
          ? { listId: 42 }
          : { ...list, owner: { username: owner }, numberOfItems: 1 },
      );
      if (owner === 'gian') {
        expect((await Effect.runPromise(createSerializdList(d, draft))).id).toBe('42');
        expect(calls.map(({ method, url, auth }) => [method, url, auth])).toEqual([
          ['POST', 'https://api.test/list/create', 'Bearer tok'],
          ['GET', 'https://api.test/list/42', 'Bearer tok'],
        ]);
        expect(calls[0].body).toEqual({
          list_name: 'Pilots',
          list_description: 'Firsts',
          list_items: [{ show_id: 1396, season_id: null, position: 0, description: '' }],
          list_collaborators: [],
          is_private: true,
          is_ranked: false,
          allows_comments: true,
          banner_image_path: '',
        });
      } else {
        expect(await failure(createSerializdList(d, draft))).toMatchObject({
          _tag: 'ProviderDecodeError',
          detail: 'Serializd returned a different list. Check your lists before retrying.',
        });
      }
    }

    const unconfirmed = recording((call) => (call.method === 'POST' ? {} : list));
    expect(await failure(createSerializdList(unconfirmed.d, draft))).toMatchObject({
      detail: 'Serializd did not confirm the new list. Check your lists before retrying.',
    });

    const { d, calls } = recording((call) =>
      call.method === 'POST' ? { listId: 42 } : { ...list, numberOfItems: 1, listItems: [show] },
    );
    const anime = { ...item, type: 'ANIME' as const, externalIds: { tmdb: 2 } };
    await Effect.runPromise(createSerializdList(d, { ...draft, items: [anime] }));
    await Effect.runPromise(
      createSerializdList(d, { ...draft, items: Array.from({ length: 500 }, () => item) }),
    );
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(2);
  });
});

describe('renameSerializdList', () => {
  test('keeps every editor setting and entry, saves with the bearer, and confirms the new name', async () => {
    const season = {
      ...show,
      seasonId: 3572,
      season: { name: 'Season 1', seasonNumber: 1 },
      description: 'Keep this note',
    };
    let current = { ...editable, numberOfItems: 2, listItems: [show, season] };
    const { d, calls } = recording((call) => {
      if (call.method === 'POST') current = { ...current, listName: 'Pilots, ranked' };
      return call.method === 'POST' ? {} : current;
    });
    const renamed = await Effect.runPromise(
      renameSerializdList(d, { id: '42', username: 'GIAN', name: ' Pilots, ranked ' }),
    );
    expect(renamed.title).toBe('Pilots, ranked');
    expect(calls.map(({ method, url, auth }) => [method, url, auth])).toEqual([
      ['GET', 'https://api.test/list/42', 'Bearer tok'],
      ['POST', 'https://api.test/list/edit', 'Bearer tok'],
      ['GET', 'https://api.test/list/42', 'Bearer tok'],
    ]);
    expect(calls[1].body).toEqual({
      list_id: 42,
      list_name: 'Pilots, ranked',
      list_description: 'My favourites',
      list_items: [
        { show_id: 1396, season_id: null, position: 0, description: '' },
        { show_id: 1396, season_id: 3572, position: 1, description: 'Keep this note' },
      ],
      list_collaborators: ['friend'],
      is_private: false,
      is_ranked: true,
      allows_comments: false,
      banner_image_path: null,
    });
  });

  test('explains each refusal without writing, and an unconfirmed read-back fails', async () => {
    const cases: [unknown, string][] = [
      [{ message: 'nope' }, 'Could not read the list before editing.'],
      [{ ...editable, listId: 43 }, 'You can only edit your own lists.'],
      [{ ...editable, owner: { username: 'someone-else' } }, 'You can only edit your own lists.'],
      [
        { ...editable, numberOfItems: 2 },
        'Serializd returned only part of this list. Rename it on Serializd to keep the other entries safe.',
      ],
      ...[
        { ...list, numberOfItems: 1 },
        { ...editable, listDescription: undefined },
        { ...editable, listCollaborators: [{}] },
        { ...editable, listItems: [{ ...show, description: 5 }] },
      ].map((payload): [unknown, string] => [
        payload,
        'Serializd did not return the full editor settings. Open the list on Serializd.',
      ]),
    ];
    for (const [payload, detail] of cases) {
      const { d, calls } = recording(() => payload);
      expect(
        await failure(renameSerializdList(d, { id: '42', username: 'gian', name: 'New' })),
      ).toMatchObject({
        _tag: 'ProviderDecodeError',
        provider: 'serializd',
        detail,
      });
      expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    }

    for (const readBack of [editable, { ...editable, listName: 'New', numberOfItems: 2 }]) {
      let saved = false;
      const { d } = recording((call) => {
        if (call.method === 'POST') saved = true;
        return saved ? readBack : editable;
      });
      expect(
        await failure(renameSerializdList(d, { id: '42', username: 'gian', name: 'New' })),
      ).toMatchObject({
        detail: 'Could not confirm the new name. Open Serializd before retrying.',
      });
    }
  });
});

describe('setSerializdListMembership', () => {
  const item = {
    id: 'tmdb-tv-1396',
    title: 'Breaking Bad',
    coverImage: '',
    type: 'TV',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '',
    externalIds: { tmdb: 1396 },
  } as const;
  const other = { ...show, showId: 7 };

  function server(initial: unknown, afterWrite: unknown = initial) {
    let written = false;
    const recorder = recording((call) => {
      if (call.method === 'POST') written = true;
      return call.method === 'POST' ? {} : written ? afterWrite : initial;
    });
    const set = (present: boolean) =>
      setSerializdListMembership(recorder.d, {
        id: '42',
        username: 'gian',
        item,
        present,
      });
    return { ...recorder, set };
  }

  test('adds once with the bearer and requires read-back evidence, not a successful POST', async () => {
    for (const persisted of [true, false]) {
      const { set, calls } = server(
        { ...list, numberOfItems: 0, listItems: [] },
        persisted ? { ...list, numberOfItems: 1 } : { ...list, numberOfItems: 0, listItems: [] },
      );
      if (persisted) {
        expect((await Effect.runPromise(set(true))).entries).toHaveLength(1);
        await Effect.runPromise(set(true));
      } else expect((await failure(set(true)))._tag).toBe('ProviderDecodeError');
      const posts = calls.filter((call) => call.method === 'POST');
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({
        url: 'https://api.test/list/add_item',
        auth: 'Bearer tok',
        body: { list_id: 42, show_id: 1396 },
      });
      expect(calls.slice(0, 3).map(({ method, url, auth }) => [method, url, auth])).toEqual([
        ['GET', 'https://api.test/list/42', 'Bearer tok'],
        ['POST', 'https://api.test/list/add_item', 'Bearer tok'],
        ['GET', 'https://api.test/list/42', 'Bearer tok'],
      ]);
    }

    const partial = server({ ...list, numberOfItems: 3, listItems: [show, other] });
    expect((await Effect.runPromise(partial.set(true))).complete).toBe(false);
    expect(partial.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  test('removal preserves editor settings and the other entries of the same show', async () => {
    const season = {
      ...show,
      seasonId: 3572,
      season: { name: 'Season 1', seasonNumber: 1 },
      description: 'Keep this note',
    };
    const episode = { ...season, episode: { episode_number: 1, name: 'Pilot' } };
    const original = {
      ...list,
      numberOfItems: 3,
      listItems: [show, season, episode],
      listDescription: 'My favourites',
      listCollaborators: [{ username: 'friend' }],
      isPrivate: true,
      isRanked: false,
      allowsComments: true,
      bannerImagePath: '/banner.jpg',
    };
    let current = original;
    const d = deps(current);
    d.fetch = async (url, init) => {
      if (init?.method === 'POST') {
        expect(String(url)).toBe('https://api.test/list/edit');
        expect(JSON.parse(String(init.body))).toEqual({
          list_id: 42,
          list_name: 'Pilots',
          list_description: 'My favourites',
          list_items: [
            { show_id: 1396, season_id: null, position: 0, description: '' },
            {
              show_id: 1396,
              season_id: 3572,
              position: 1,
              episode_number: 1,
              description: 'Keep this note',
            },
          ],
          list_collaborators: ['friend'],
          is_private: true,
          is_ranked: false,
          allows_comments: true,
          banner_image_path: '/banner.jpg',
        });
        current = { ...original, numberOfItems: 2, listItems: [show, episode] };
        return Response.json({});
      }
      return Response.json(current);
    };
    const listed = (await Effect.runPromise(getSerializdList(d, '42'))).entries[0].item;
    const result = await Effect.runPromise(
      setSerializdListMembership(d, {
        id: '42',
        username: 'gian',
        item: listed,
        entryId: '1396/3572/',
        present: false,
      }),
    );
    expect(result.entries.map((entry) => entry.id)).toEqual(['1396//', '1396/3572/1']);

    const first = server(
      { ...editable, numberOfItems: 2, listItems: [show, other] },
      { ...editable, listItems: [other] },
    );
    await Effect.runPromise(first.set(false));
    expect(first.calls[1]).toMatchObject({
      method: 'POST',
      url: 'https://api.test/list/edit',
      auth: 'Bearer tok',
      body: { list_items: [{ show_id: 7, position: 0 }] },
    });

    const absent = server({ ...editable, listItems: [other] });
    await Effect.runPromise(absent.set(false));
    expect(absent.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  test('explains each refusal and writes nothing it cannot verify', async () => {
    const partial = { ...editable, numberOfItems: 3, listItems: [other] };
    const cases: [boolean, unknown, unknown, string][] = [
      [true, { message: 'nope' }, undefined, 'Could not read the list before editing.'],
      [true, { ...list, listId: 43 }, undefined, 'You can only edit your own lists.'],
      [
        true,
        { ...list, owner: { username: 'someone-else' } },
        undefined,
        'You can only edit your own lists.',
      ],
      [
        true,
        partial,
        undefined,
        'Could not check membership in the incomplete list. Add this show on Serializd to avoid a duplicate.',
      ],
      [
        false,
        { ...partial, listItems: [show] },
        undefined,
        'Serializd returned only part of this list. Remove this item on Serializd to keep the other entries safe.',
      ],
      [
        false,
        partial,
        undefined,
        'Could not locate this entry in the incomplete list. Open Serializd before retrying.',
      ],
      [
        false,
        { ...editable, numberOfItems: 2, listItems: [show, other] },
        { ...editable, numberOfItems: 2, listItems: [other] },
        'Could not confirm the change. Open Serializd before retrying.',
      ],
    ];
    for (const [present, initial, afterWrite, detail] of cases) {
      const { set, calls } = server(initial, afterWrite ?? initial);
      expect(await failure(set(present))).toMatchObject({
        _tag: 'ProviderDecodeError',
        detail,
      });
      if (afterWrite === undefined) {
        expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
      }
    }
  });
});
