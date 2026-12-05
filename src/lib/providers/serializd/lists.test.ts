import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';
import type { ProviderError } from '@/lib/providers/errors';

import type { SerializdDeps } from './deps';
import {
  createSerializdList,
  getSerializdList,
  renameSerializdList,
  getSerializdListsPage,
  serializdListUrl,
  serializdListsUrl,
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

test.each(['created', 'liked'] as const)(
  '%s lists use the verified sort and paginate without fetching each list',
  async (kind) => {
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
  },
);

test('show, season, and episode entries of the same show retain separate identity and coordinates', async () => {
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
});

test('a season entry without seasonId never collapses onto the show entry', async () => {
  const bareSeason = { ...show, season: { seasonNumber: 1, name: 'Season 1' } };
  const result = await Effect.runPromise(
    getSerializdList(deps({ ...list, numberOfItems: 3, listItems: [show, bareSeason] }), '42'),
  );
  expect(result.entries.map((entry) => entry.id)).toEqual(['1396//', '1396/1/']);
  expect(result.entries[1]).toMatchObject({ season: 1 });
});

test('episode 0 entries decode instead of failing the whole list', async () => {
  const special = {
    ...show,
    season: { seasonNumber: 0, name: 'Specials' },
    episode: { episode_number: 0, name: 'OVA' },
  };
  const result = await Effect.runPromise(
    getSerializdList(deps({ ...list, numberOfItems: 1, listItems: [special] }), '42'),
  );
  expect(result.entries).toEqual([
    expect.objectContaining({ id: '1396/0/0', season: 0, episode: 0 }),
  ]);
});

test.each([0, 2])(
  'an empty or partial list is distinguished from a complete list (count=%s)',
  async (count) => {
    const result = await Effect.runPromise(
      getSerializdList(deps({ ...list, numberOfItems: count, listItems: [] }), '42'),
    );
    expect(result.complete).toBe(count === 0);
    expect(result.entries).toEqual([]);
  },
);

test('malformed successful responses fail instead of becoming empty lists', async () => {
  const d = deps({ message: 'not list data' });
  const reads: Effect.Effect<unknown, ProviderError>[] = [
    getSerializdList(d, '42'),
    getSerializdListsPage(d, { username: 'gian', kind: 'created', page: 1 }),
  ];
  for (const read of reads) {
    expect((await Effect.runPromise(Effect.flip(read)))._tag).toBe('ProviderDecodeError');
  }
});

test('invalid addresses and paging never reach the transport', async () => {
  const d = deps({});
  d.fetch = async () => {
    throw new Error('unexpected request');
  };
  const reads: Effect.Effect<unknown, ProviderError>[] = [
    getSerializdList(d, '42/likes/add'),
    getSerializdListsPage(d, { username: '../login', kind: 'created', page: 1 }),
    getSerializdListsPage(d, { username: 'john..doe', kind: 'created', page: 1 }),
    getSerializdListsPage(d, { username: 'gian', kind: 'created', page: 0 }),
  ];
  for (const read of reads) {
    expect((await Effect.runPromise(Effect.flip(read)))._tag).toBe('ProviderDecodeError');
  }
});

test('membership removal preserves editor settings and the other entries of the same show', async () => {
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
  const item = (await Effect.runPromise(getSerializdList(d, '42'))).entries[0].item;
  const result = await Effect.runPromise(
    setSerializdListMembership(d, {
      id: '42',
      username: 'gian',
      item,
      entryId: '1396/3572/',
      present: false,
    }),
  );
  expect(result.entries.map((entry) => entry.id)).toEqual(['1396//', '1396/3572/1']);
});

test('membership refuses other owners and uncertain membership before submitting', async () => {
  for (const [payload, present] of [
    [{ ...list, owner: { username: 'someone-else' } }, false],
    [list, false],
    [list, true],
  ] as const) {
    const d = deps(payload);
    let writes = 0;
    d.fetch = async (_url, init) => {
      if (init?.method === 'POST') writes += 1;
      return Response.json(payload);
    };
    const item = (await Effect.runPromise(getSerializdList(d, '42'))).entries[0].item;
    expect(
      (
        await Effect.runPromise(
          Effect.flip(
            setSerializdListMembership(d, {
              id: '42',
              username: 'gian',
              item: present ? { ...item, externalIds: { tmdb: 1438 } } : item,
              present,
            }),
          ),
        )
      )._tag,
    ).toBe('ProviderDecodeError');
    expect(writes).toBe(0);
  }
});

test('membership adds once and requires read-back evidence rather than trusting a successful POST', async () => {
  for (const persisted of [true, false]) {
    let current = { ...list, numberOfItems: 0, listItems: [] as typeof list.listItems };
    let writes = 0;
    const d = deps(current);
    d.fetch = async (url, init) => {
      if (init?.method === 'POST') {
        writes += 1;
        expect(String(url)).toBe('https://api.test/list/add_item');
        expect(JSON.parse(String(init.body))).toEqual({ list_id: 42, show_id: 1396 });
        if (persisted) current = { ...list, numberOfItems: 1 };
        return Response.json({});
      }
      return Response.json(current);
    };
    const item = (await Effect.runPromise(getSerializdList(deps(list), '42'))).entries[0].item;
    const write = () =>
      setSerializdListMembership(d, { id: '42', username: 'gian', item, present: true });
    if (persisted) {
      expect((await Effect.runPromise(write())).entries).toHaveLength(1);
      await Effect.runPromise(write());
    } else expect((await Effect.runPromise(Effect.flip(write())))._tag).toBe('ProviderDecodeError');
    expect(writes).toBe(1);
  }
});

test('creation posts the editor payload, then confirms the new list belongs to the account', async () => {
  const item = (await Effect.runPromise(getSerializdList(deps(list), '42'))).entries[0].item;
  const draft = {
    username: 'gian',
    name: ' Pilots ',
    description: 'Firsts',
    isPrivate: true,
    isRanked: false,
    allowsComments: true,
    items: [item],
  };
  for (const owner of ['gian', 'someone-else']) {
    const d = deps(list);
    d.fetch = async (url, init) => {
      if (init?.method !== 'POST')
        return Response.json({ ...list, owner: { username: owner }, numberOfItems: 1 });
      expect(String(url)).toBe('https://api.test/list/create');
      expect(JSON.parse(String(init.body))).toEqual({
        list_name: 'Pilots',
        list_description: 'Firsts',
        list_items: [{ show_id: 1396, season_id: null, position: 0, description: '' }],
        list_collaborators: [],
        is_private: true,
        is_ranked: false,
        allows_comments: true,
        banner_image_path: '',
      });
      return Response.json({ listId: 42 });
    };
    if (owner === 'gian')
      expect((await Effect.runPromise(createSerializdList(d, draft))).id).toBe('42');
    else
      expect((await Effect.runPromise(Effect.flip(createSerializdList(d, draft))))._tag).toBe(
        'ProviderDecodeError',
      );
  }
  const d = deps({});
  d.fetch = async () => {
    throw new Error('unexpected request');
  };
  for (const invalid of [
    { ...draft, items: [] },
    { ...draft, name: ' ' },
    { ...draft, items: [{ ...item, type: 'MOVIE' as const }] },
  ]) {
    expect((await Effect.runPromise(Effect.flip(createSerializdList(d, invalid))))._tag).toBe(
      'ProviderDecodeError',
    );
  }
});

test('rename keeps every editor setting and entry, and refuses a partial list', async () => {
  const season = {
    ...show,
    seasonId: 3572,
    season: { name: 'Season 1', seasonNumber: 1 },
    description: 'Keep this note',
  };
  const editor = {
    listDescription: 'My favourites',
    listCollaborators: [],
    isPrivate: true,
    isRanked: false,
    allowsComments: true,
    bannerImagePath: null,
  };
  for (const complete of [true, false]) {
    let current = {
      ...list,
      ...editor,
      numberOfItems: complete ? 2 : 3,
      listItems: [show, season],
    };
    let writes = 0;
    const d = deps(current);
    d.fetch = async (url, init) => {
      if (init?.method !== 'POST') return Response.json(current);
      writes += 1;
      expect(String(url)).toBe('https://api.test/list/edit');
      expect(JSON.parse(String(init.body))).toEqual({
        list_id: 42,
        list_name: 'Pilots, ranked',
        list_description: 'My favourites',
        list_items: [
          { show_id: 1396, season_id: null, position: 0, description: '' },
          { show_id: 1396, season_id: 3572, position: 1, description: 'Keep this note' },
        ],
        list_collaborators: [],
        is_private: true,
        is_ranked: false,
        allows_comments: true,
        banner_image_path: null,
      });
      current = { ...current, listName: 'Pilots, ranked' };
      return Response.json({});
    };
    const rename = renameSerializdList(d, { id: '42', username: 'gian', name: ' Pilots, ranked ' });
    if (complete) expect((await Effect.runPromise(rename)).title).toBe('Pilots, ranked');
    else expect((await Effect.runPromise(Effect.flip(rename)))._tag).toBe('ProviderDecodeError');
    expect(writes).toBe(complete ? 1 : 0);
  }
});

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

test('list URLs accept only plain usernames and numeric ids', () => {
  expect(serializdListsUrl('gian.p-1_')).toBe('https://www.serializd.com/user/gian.p-1_/lists');
  expect(serializdListUrl('7')).toBe('https://www.serializd.com/list/7');
  expect(serializdListUrl('123')).toBe('https://www.serializd.com/list/123');
  for (const bad of ['gian/x', 'a'.repeat(101), 'a..b', '']) {
    expect(serializdListsUrl(bad)).toBeNull();
  }
  for (const bad of ['a42', '042', '42a', '1'.repeat(16)]) expect(serializdListUrl(bad)).toBeNull();
});

test('a bare show entry has the default subtitle and no coordinates or cover', async () => {
  const bare = { showId: 1396, showName: 'Breaking Bad' };
  const result = await Effect.runPromise(
    getSerializdList(deps({ ...list, numberOfItems: 1, listItems: [bare] }), '42'),
  );
  expect(result.entries).toStrictEqual([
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
});

test('a list preview shows only its first five entries', async () => {
  const items = Array.from({ length: 6 }, (_, index) => ({
    ...show,
    showId: index + 1,
  }));
  const result = await Effect.runPromise(
    getSerializdList(deps({ ...list, numberOfItems: 6, listItems: items }), '42'),
  );
  expect(result.previews.map((item) => item.externalIds.tmdb)).toEqual([1, 2, 3, 4, 5]);
  expect(result.entries).toHaveLength(6);
});

test('reads send the bearer token only when signed in', async () => {
  for (const session of [deps({}).session, null]) {
    const { d, calls } = recording(
      (call) => (call.url.includes('/user/') ? { lists: [], totalPages: 0 } : list),
      session,
    );
    await Effect.runPromise(getSerializdList(d, '42'));
    await Effect.runPromise(
      getSerializdListsPage(d, { username: 'gian', kind: 'created', page: 1 }),
    );
    const auth = session == null ? null : 'Bearer tok';
    expect(calls.map(({ url, auth }) => ({ url, auth }))).toEqual([
      { url: 'https://api.test/list/42', auth },
      {
        url: 'https://api.test/user/gian/lists?sort_by=date_created_desc&page=1',
        auth,
      },
    ]);
  }
});

test('malformed list items and owners fail the decode', async () => {
  for (const listItems of [
    [{ ...show, showId: 0 }],
    [{ showId: 1396 }],
    [{ ...show, season: { seasonNumber: -1 } }],
    [{ ...show, episode: { name: 'Pilot' } }],
  ]) {
    const error = await failure(getSerializdList(deps({ ...list, listItems }), '42'));
    expect(error._tag).toBe('ProviderDecodeError');
  }
  const error = await failure(
    getSerializdList(deps({ ...list, owner: { username: 'a..b' } }), '42'),
  );
  expect(error._tag).toBe('ProviderDecodeError');
});

test('writes refuse a missing session or another account before any request', async () => {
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
});

test('rename refuses a blank name or a bad id before any request', async () => {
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
  expect(calls).toEqual([]);
});

test('rename reads and saves with the bearer token, then confirms the new name', async () => {
  let current = editable;
  const { d, calls } = recording((call) => {
    if (call.method === 'POST') current = { ...current, listName: 'New' };
    return call.method === 'POST' ? {} : current;
  });
  await Effect.runPromise(renameSerializdList(d, { id: '42', username: 'GIAN', name: 'New' }));
  expect(calls.map(({ method, url, auth }) => [method, url, auth])).toEqual([
    ['GET', 'https://api.test/list/42', 'Bearer tok'],
    ['POST', 'https://api.test/list/edit', 'Bearer tok'],
    ['GET', 'https://api.test/list/42', 'Bearer tok'],
  ]);
  expect(calls[1].body).toMatchObject({
    list_name: 'New',
    list_collaborators: ['friend'],
    is_private: false,
    is_ranked: true,
    allows_comments: false,
  });
});

test('rename explains each refusal', async () => {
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
});

test('rename fails when the read-back keeps the old name or comes back partial', async () => {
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

describe('createSerializdList', () => {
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
  const draft = {
    username: 'gian',
    name: 'Pilots',
    description: ' Firsts ',
    isPrivate: false,
    isRanked: false,
    allowsComments: false,
    items: [tv],
  };

  function server(receipt: unknown = { listId: 42 }) {
    return recording((call) =>
      call.method === 'POST' ? receipt : { ...list, numberOfItems: 1, listItems: [show] },
    );
  }

  test('posts with the bearer token, trims the description, and reads the new list back', async () => {
    const { d, calls } = server();
    await Effect.runPromise(createSerializdList(d, draft));
    expect(calls.map(({ method, url, auth }) => [method, url, auth])).toEqual([
      ['POST', 'https://api.test/list/create', 'Bearer tok'],
      ['GET', 'https://api.test/list/42', 'Bearer tok'],
    ]);
    expect(calls[0].body).toMatchObject({ list_description: 'Firsts' });
  });

  test('accepts an anime series and exactly 500 shows', async () => {
    const anime = { ...tv, type: 'ANIME' as const, externalIds: { tmdb: 2 } };
    const { d, calls } = server();
    await Effect.runPromise(createSerializdList(d, { ...draft, items: [anime] }));
    await Effect.runPromise(
      createSerializdList(d, {
        ...draft,
        items: Array.from({ length: 500 }, () => tv),
      }),
    );
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(2);
  });

  test('explains each refusal before any request', async () => {
    const { d, calls } = server();
    const cases: [Partial<typeof draft>, string][] = [
      [{ name: ' ' }, 'Give the list a name.'],
      [
        { items: Array.from({ length: 501 }, () => tv) },
        'Serializd lists need between 1 and 500 shows.',
      ],
      [{ items: [] }, 'Serializd lists need between 1 and 500 shows.'],
      [
        { items: [tv, { ...tv, type: 'MOVIE' }] } as Partial<typeof draft>,
        'Only shows can be added to a Serializd list.',
      ],
      [
        { items: [{ ...tv, type: 'ANIME', isFilm: true }] } as unknown as Partial<typeof draft>,
        'Only shows can be added to a Serializd list.',
      ],
    ];
    for (const [change, detail] of cases) {
      expect(await failure(createSerializdList(d, { ...draft, ...change }))).toMatchObject({
        _tag: 'ProviderDecodeError',
        detail,
      });
    }
    expect(calls).toEqual([]);
  });

  test('explains an unconfirmed or foreign new list', async () => {
    expect(await failure(createSerializdList(server({}).d, draft))).toMatchObject({
      detail: 'Serializd did not confirm the new list. Check your lists before retrying.',
    });
    const { d } = recording((call) =>
      call.method === 'POST' ? { listId: 42 } : { ...list, owner: { username: 'other' } },
    );
    expect(await failure(createSerializdList(d, draft))).toMatchObject({
      detail: 'Serializd returned a different list. Check your lists before retrying.',
    });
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

  test('refuses a bad id or a non-show before any request', async () => {
    const { d, calls } = recording(() => list);
    for (const params of [
      { id: 'x', item },
      { id: '42', item: { ...item, type: 'MOVIE' as const } },
      { id: '42', item: { ...item, externalIds: {} } },
    ]) {
      expect(
        await failure(
          setSerializdListMembership(d, {
            ...params,
            username: 'gian',
            present: true,
          }),
        ),
      ).toMatchObject({
        _tag: 'ProviderDecodeError',
        detail: 'Choose a show to edit this list.',
      });
    }
    expect(calls).toEqual([]);
  });

  test('adds with the bearer token on every request', async () => {
    const { set, calls } = server(
      { ...list, numberOfItems: 0, listItems: [] },
      { ...list, numberOfItems: 1 },
    );
    await Effect.runPromise(set(true));
    expect(calls.map(({ method, url, auth }) => [method, url, auth])).toEqual([
      ['GET', 'https://api.test/list/42', 'Bearer tok'],
      ['POST', 'https://api.test/list/add_item', 'Bearer tok'],
      ['GET', 'https://api.test/list/42', 'Bearer tok'],
    ]);
  });

  test('a show already in a partial list counts as present without a write', async () => {
    const { set, calls } = server({
      ...list,
      numberOfItems: 3,
      listItems: [show, other],
    });
    expect((await Effect.runPromise(set(true))).complete).toBe(false);
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  test('removing an absent show from a complete list writes nothing', async () => {
    const { set, calls } = server({ ...editable, listItems: [other] });
    await Effect.runPromise(set(false));
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  test('removes the first entry through the editor', async () => {
    const { set, calls } = server(
      { ...editable, numberOfItems: 2, listItems: [show, other] },
      { ...editable, listItems: [other] },
    );
    await Effect.runPromise(set(false));
    expect(calls[1]).toMatchObject({
      method: 'POST',
      url: 'https://api.test/list/edit',
      auth: 'Bearer tok',
      body: { list_items: [{ show_id: 7, position: 0 }] },
    });
  });

  test('explains each refusal', async () => {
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
      const { set } = server(initial, afterWrite ?? initial);
      expect(await failure(set(present))).toMatchObject({
        _tag: 'ProviderDecodeError',
        detail,
      });
    }
  });
});
