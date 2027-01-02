import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import {
  createList,
  getListFilmsPage,
  getListsPage,
  renameList,
  setListLiked,
  setListMembership,
} from './lists';

// Public page markup captured 2026-10-06, reduced to the read contract.
const POSTER = `<div data-component-class="LazyPoster" data-item-name="21 Grams (2003)" data-item-slug="21-grams" data-postered-identifier='{&quot;uid&quot;:&quot;film:51632&quot;}'></div>`;
const SUMMARY = `<div class="list-summary-list"><article class="list-summary js-list-summary js-list" data-person="jack">
  <a class="poster-list-link" href="/jack/list/classics/">${POSTER}</a>
  <h2 class="name prettify"><a href="/jack/list/classics/">Jack&#039;s <i>Classics</i> &amp; Favorites</a></h2>
  <span class="value">1,250&nbsp;films</span>
  <p><a href="/other/list/not-a-summary/">Description link</a></p>
</article></div>`;
const NEXT =
  '<div class="pagination"><a class="next" href="/jack/likes/lists/page/2/">Older</a></div>';
const FILMS = `<h1 class="title-1 prettify">Classics</h1><ul class="poster-list -p125 -grid">${POSTER}</ul>
  <aside><div data-component-class="LazyPoster" data-item-name="Not in this list" data-item-slug="sidebar"></div></aside>`;
const readList = (html: string) =>
  getListFilmsPage(
    { fetch: async () => new Response(html) },
    { owner: 'jack', slug: 'empty', page: 1 },
  );
const poster = (slug: string) =>
  `<div data-component-class="LazyPoster" data-item-name="${slug} (2003)" data-item-slug="${slug}"></div>`;
const flip = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));
const film = {
  id: 'tmdb-movie-550',
  title: 'Fight Club',
  coverImage: '',
  type: 'MOVIE' as const,
  currentProgress: 0,
  progressUnit: 'episode' as const,
  lastUpdated: '',
  externalIds: { tmdb: 550 },
};
const animeFilm = { ...film, type: 'ANIME' as const, isFilm: true };
const animeSeries = { ...film, type: 'ANIME' as const };
const tvFilm = { ...film, type: 'TV' as const, isFilm: true };

const like = (
  response: { status: number; body: string } | Error,
  deps: Partial<Parameters<typeof setListLiked>[0]> = {},
) =>
  flip(
    setListLiked(
      {
        fetch: async () => new Response(),
        username: 'gian',
        userscriptListLikeFetch: async () => {
          if (response instanceof Error) throw response;
          return response;
        },
        ...deps,
      },
      { owner: 'jack', slug: 'classics', liked: true },
    ),
  );
const change = (
  item: typeof film | typeof animeFilm | typeof animeSeries | typeof tvFilm,
  response: { status: number; body: string } | Error = { status: 200, body: membershipReceipt({}) },
) =>
  setListMembership(
    {
      username: 'gian',
      fetch: async () => new Response(),
      listMembershipFetch: async () => {
        if (response instanceof Error) throw response;
        return response;
      },
    },
    { owner: 'gian', slug: 'classics', item, present: true },
  );

const membershipReceipt = (fields: Record<string, unknown>) =>
  JSON.stringify({ result: true, present: true, filmSlug: 'fight-club', ...fields });

test('created and liked lists retain the creator, collection metadata and film previews', async () => {
  for (const [kind, page, path] of [
    ['created', 1, '/jack/lists/'],
    ['created', 2, '/jack/lists/page/2/'],
    ['liked', 1, '/jack/likes/lists/page/1/'],
    ['liked', 3, '/jack/likes/lists/page/3/'],
  ] as const) {
    const result = await Effect.runPromise(
      getListsPage(
        {
          username: 'jack',
          fetch: async (url, init) => {
            expect(String(url)).toBe(`https://letterboxd.com${path}`);
            expect(init?.signal).toBeInstanceOf(AbortSignal);
            return new Response(SUMMARY + NEXT);
          },
        },
        { kind, page },
      ),
    );
    expect(result.lists).toHaveLength(1);
    expect(result.lists[0]).toMatchObject({
      id: 'jack/classics',
      owner: 'jack',
      slug: 'classics',
      title: "Jack's Classics & Favorites",
      filmCount: 1250,
      previews: [{ id: 'letterboxd-21-grams', title: '21 Grams', year: 2003 }],
    });
    expect(result.hasNextPage).toBe(true);
  }
});

test('empty created and liked pages terminate, but unknown markup is an error', async () => {
  for (const [html, error] of [
    ['<span>No  lists yet</span>', false],
    ['<div class="list-summary-list"></div>', false],
    ['<html>Unrelated page</html>', true],
  ] as const) {
    const effect = getListsPage(
      { username: 'jack', fetch: async () => new Response(html) },
      { kind: 'liked', page: 1 },
    );
    if (error)
      expect((await Effect.runPromise(Effect.flip(effect)))._tag).toBe('ProviderDecodeError');
    else expect(await Effect.runPromise(effect)).toEqual({ lists: [], hasNextPage: false });
  }
});

test('list films exclude sidebar posters, end on the pagination signal, and need a list title', async () => {
  for (const [page, suffix, next] of [
    [1, '', NEXT],
    [2, 'page/2/', ''],
  ] as const) {
    const result = await Effect.runPromise(
      getListFilmsPage(
        {
          fetch: async (url) => {
            expect(String(url)).toBe(`https://letterboxd.com/jack/list/classics/${suffix}`);
            return new Response(FILMS + next);
          },
        },
        { owner: 'jack', slug: 'classics', page },
      ),
    );
    expect(result.title).toBe('Classics');
    expect(result.items.map((item) => item.id)).toEqual(['letterboxd-21-grams']);
    expect(result.hasNextPage).toBe(page === 1);
  }
  expect(await Effect.runPromise(readList('<h1 class="title-1 prettify">Empty</h1>'))).toEqual({
    title: 'Empty',
    items: [],
    hasNextPage: false,
  });
  expect((await flip(readList('<h1>Sign in</h1>')))._tag).toBe('ProviderDecodeError');
});

test('malformed list addresses, accounts and page numbers never reach the network', async () => {
  const deps = {
    fetch: async () => {
      throw new Error('must not fetch');
    },
  };
  for (const params of [
    { owner: '../film', slug: 'classics', page: 1 },
    { owner: 'jack', slug: 'classics/edit', page: 1 },
    { owner: 'jack', slug: 'classics', page: 0 },
    { owner: 'jack', slug: 'classics', page: 10000 },
  ])
    expect((await Effect.runPromise(Effect.flip(getListFilmsPage(deps, params))))._tag).toBe(
      'ProviderDecodeError',
    );
  expect(
    (
      await Effect.runPromise(
        Effect.flip(getListsPage({ ...deps, username: null }, { kind: 'created', page: 1 })),
      )
    )._tag,
  ).toBe('ProviderAuthError');
  expect(
    await flip(getListsPage({ ...deps, username: 'jack!' }, { kind: 'created', page: 1 })),
  ).toMatchObject({ _tag: 'ProviderAuthError', provider: 'letterboxd', refreshFailed: true });
  expect(
    await flip(getListsPage({ ...deps, username: 'jack' }, { kind: 'created', page: 0 })),
  ).toMatchObject({ _tag: 'ProviderDecodeError', provider: 'letterboxd' });
  for (const [owner, username, session, tag] of [
    ['../settings', 'gian', { cookie: 'session', csrf: 'csrf' }, 'ProviderDecodeError'],
    ['gian', 'gian', { cookie: 'session', csrf: 'csrf' }, 'ProviderDecodeError'],
    ['jack', 'gian', null, 'ProviderAuthError'],
    ['jack', null, { cookie: 'session', csrf: 'csrf' }, 'ProviderAuthError'],
  ] as const) {
    let writes = 0;
    const effect = setListLiked(
      {
        ...deps,
        username,
        session,
        listLikeWebFetch: async () => {
          writes += 1;
          return { status: 200, body: '{"result":true,"liked":true}' };
        },
      },
      { owner, slug: 'classics', liked: true },
    );
    expect((await Effect.runPromise(Effect.flip(effect)))._tag).toBe(tag);
    expect(writes).toBe(0);
  }
});

test('list likes acknowledge only the requested state, through either authenticated transport', async () => {
  for (const liked of [true, false]) {
    for (const userscript of [true, false]) {
      const transport = async (request: { listPath: string; username: string; liked: boolean }) => {
        expect(request).toEqual({ listPath: '/jack/list/classics/', username: 'gian', liked });
        return { status: 200, body: JSON.stringify({ result: true, liked }) };
      };
      expect(
        await Effect.runPromise(
          setListLiked(
            {
              fetch: async () => {
                throw new Error('must not use public fetch');
              },
              username: 'gian',
              ...(userscript
                ? { userscriptListLikeFetch: transport }
                : { session: { cookie: 'session', csrf: 'csrf' }, listLikeWebFetch: transport }),
            },
            { owner: 'jack', slug: 'classics', liked },
          ),
        ),
      ).toBe(liked);
    }
  }
});

test('membership changes require ownership and acknowledge only the requested state', async () => {
  for (const present of [true, false]) {
    let writes = 0;
    const deps = {
      username: 'Gian',
      fetch: async () => new Response(),
      listMembershipFetch: async (request: {
        username: string;
        listPath: string;
        filmPath: string;
        present: boolean;
      }) => {
        writes += 1;
        expect(request).toEqual({
          username: 'Gian',
          listPath: '/gian/list/classics/',
          filmPath: '/tmdb/550/',
          present,
        });
        return {
          status: 200,
          body: JSON.stringify({ result: true, present, filmSlug: 'fight-club' }),
        };
      },
    };
    const params = { owner: 'gian', slug: 'classics', item: film, present };
    expect(await Effect.runPromise(setListMembership(deps, params))).toMatchObject({
      present,
      filmSlug: 'fight-club',
    });
    expect(
      (await Effect.runPromise(Effect.flip(setListMembership(deps, { ...params, owner: 'jack' }))))
        ._tag,
    ).toBe('ProviderAuthError');
    expect(writes).toBe(1);
    const rejected = {
      ...deps,
      listMembershipFetch: async () => ({
        status: 200,
        body: JSON.stringify({ result: true, present: !present, filmSlug: 'fight-club' }),
      }),
    };
    expect((await Effect.runPromise(Effect.flip(setListMembership(rejected, params))))._tag).toBe(
      'ProviderDecodeError',
    );
    for (const body of [
      'Letterboxd needs verification.',
      '{"message":"Letterboxd needs verification."}',
    ]) {
      const failure = await Effect.runPromise(
        Effect.flip(
          setListMembership(
            { ...deps, listMembershipFetch: async () => ({ status: 0, body }) },
            params,
          ),
        ),
      );
      expect(failure).toMatchObject({
        _tag: 'ProviderDecodeError',
        detail: 'Letterboxd needs verification.',
      });
    }
  }
});

test('creation sends films only and accepts a receipt for a list the account owns', async () => {
  const draft = {
    name: ' Classics ',
    description: '',
    tags: ['top 10'],
    sharing: 'Friends' as const,
    ranked: true,
    items: [film],
  };
  for (const [listPath, created] of [
    ['/gian/list/classics/', true],
    ['/jack/list/classics/', false],
  ] as const) {
    const deps = {
      username: 'Gian',
      fetch: async () => new Response(),
      listCreateFetch: async (request: unknown) => {
        expect(request).toEqual({
          username: 'Gian',
          name: 'Classics',
          description: '',
          tags: ['top 10'],
          sharing: 'Friends',
          ranked: true,
          filmPaths: ['/tmdb/550/'],
        });
        return { status: 200, body: JSON.stringify({ result: true, listPath }) };
      },
    };
    if (created)
      expect(await Effect.runPromise(createList(deps, draft))).toEqual({
        owner: 'gian',
        slug: 'classics',
      });
    else
      expect((await Effect.runPromise(Effect.flip(createList(deps, draft))))._tag).toBe(
        'ProviderDecodeError',
      );
  }
});

test('list and film pages tolerate extra attributes and entities, and skip summaries that are not lists', async () => {
  const html = `<div class="list-summary-list">
    <article data-id="1" class="js-list list-summary">
      <h2 class="name">
        <span class="label">List</span> <a class="link" href="/jack/list/top-six/" title="Top">Top Six</a>
      </h2>
      <span class="value">1 film</span>
      ${['a', 'b', 'c', 'd', 'e', 'f'].map(poster).join('')}
    </article>
    <article class="list-summary"><h2><a href="/jack/list/spread/">Spread</a></h2><span class="value">12
      films</span></article>
    <article class="list-summary"><h2><a href="/jack/list/uncounted/">Uncounted</a></h2></article>
    <article class="list-summary"><p>No heading</p></article>
    <article class="list-summary"><h2><a href="/ja.ck/list/bad-owner/">Bad owner</a></h2></article>
    <article class="list-summary"><h2><a href="/jack/list/untitled/"><img alt=""></a></h2></article>
  </div>
  <a rel="next" class="pager next button" title="Older" href="/jack/lists/page/12/">Older</a>`;

  const result = await Effect.runPromise(
    getListsPage(
      { username: 'jack', fetch: async () => new Response(html) },
      { kind: 'created', page: 1 },
    ),
  );

  expect(
    result.lists.map(({ slug, title, filmCount, previews }) => ({
      slug,
      title,
      filmCount,
      previews: previews.length,
    })),
  ).toEqual([
    { slug: 'top-six', title: 'Top Six', filmCount: 1, previews: 5 },
    { slug: 'spread', title: 'Spread', filmCount: 12, previews: 0 },
    { slug: 'uncounted', title: 'Uncounted', filmCount: undefined, previews: 0 },
  ]);
  expect('filmCount' in (result.lists[2] ?? {})).toBe(false);
  expect(result.hasNextPage).toBe(true);

  const films = await Effect.runPromise(
    getListFilmsPage(
      {
        fetch: async () =>
          new Response(`<h1 data-x="1" class="prettify title-1" id="t">
    &quot;Jack&#39;s&quot; &apos;Best&apos;&nbsp;&lt;3&gt; &amp; more
  </h1><ul data-x="1" class="films poster-list -grid" id="g">${poster('21-grams')}</ul>`),
      },
      { owner: 'jack', slug: 'best', page: 1 },
    ),
  );
  expect(films.title).toBe(`"Jack's" 'Best' <3> & more`);
  expect(films.items.map((item) => item.id)).toEqual(['letterboxd-21-grams']);
});

test('list page failures name Letterboxd, and say if the page is blocked or gone', async () => {
  const read = (fetch: () => Promise<Response>) =>
    flip(getListFilmsPage({ fetch }, { owner: 'jack', slug: 'classics', page: 1 }));

  expect(
    await read(async () => {
      throw new Error('offline');
    }),
  ).toMatchObject({ _tag: 'ProviderNetworkError', provider: 'letterboxd' });
  for (const [status, _tag] of [
    [403, 'ProviderBlockedError'],
    [502, 'ProviderBlockedError'],
    [404, 'ProviderGoneError'],
    [410, 'ProviderGoneError'],
    [500, 'ProviderNetworkError'],
  ] as const)
    expect(await read(async () => new Response('', { status }))).toMatchObject({
      _tag,
      provider: 'letterboxd',
    });
  expect(await read(async () => new Response('', { status: 429 }))).toMatchObject({
    _tag: 'ProviderRateLimitError',
    provider: 'letterboxd',
  });
  expect(
    await read(
      async () =>
        ({
          ok: true,
          status: 200,
          text: async () => {
            throw new Error('aborted');
          },
        }) as unknown as Response,
    ),
  ).toMatchObject({ _tag: 'ProviderDecodeError', provider: 'letterboxd' });
  expect(await read(async () => new Response('<h1>Sign in</h1>'))).toMatchObject({
    provider: 'letterboxd',
  });
  expect(
    await flip(
      getListFilmsPage(
        { fetch: async () => new Response() },
        { owner: 'jack', slug: 'classics', page: 0 },
      ),
    ),
  ).toMatchObject({ provider: 'letterboxd' });
});

test('list likes fail closed without a transport, on your own list, and on unconfirmed receipts', async () => {
  const receipt = '{"result":true,"liked":true}';

  expect(
    await like(
      { status: 200, body: receipt },
      { userscriptListLikeFetch: undefined, session: { cookie: 'c', csrf: 'x' } },
    ),
  ).toMatchObject({ _tag: 'ProviderAuthError', provider: 'letterboxd', refreshFailed: true });
  expect(await like({ status: 200, body: receipt }, { username: 'Jack' })).toMatchObject({
    _tag: 'ProviderDecodeError',
    provider: 'letterboxd',
    detail: 'You cannot like your own list.',
  });
  const unconfirmed = { detail: 'Letterboxd did not confirm the requested like state.' };
  for (const [response, error] of [
    [new Error('offline'), { _tag: 'ProviderNetworkError' }],
    [
      { status: 401, body: '' },
      { _tag: 'ProviderAuthError', refreshFailed: true },
    ],
    [
      { status: 403, body: '' },
      { _tag: 'ProviderAuthError', refreshFailed: true },
    ],
    [{ status: 429, body: '' }, { _tag: 'ProviderRateLimitError' }],
    [{ status: 0, body: 'Verification required' }, { detail: 'Verification required' }],
    [
      { status: 199, body: receipt },
      { detail: 'Letterboxd responded 199. Check the list before retrying.' },
    ],
    [
      { status: 300, body: receipt },
      { detail: 'Letterboxd responded 300. Check the list before retrying.' },
    ],
    [
      { status: 500, body: receipt },
      { detail: 'Letterboxd responded 500. Check the list before retrying.' },
    ],
    [
      { status: 200, body: '{"result":"yes","liked":true}' },
      { detail: 'No confirmed like receipt. Check Letterboxd before retrying.' },
    ],
    [{ status: 200, body: '{"result":false,"liked":true}' }, unconfirmed],
    [{ status: 200, body: '{"result":true,"liked":false}' }, unconfirmed],
  ] as const)
    expect(await like(response)).toMatchObject({ provider: 'letterboxd', ...error });
});

describe('setListMembership', () => {
  test('only films and anime films reach the list, through a signed-in transport', async () => {
    expect(await Effect.runPromise(change(animeFilm))).toEqual({
      result: true,
      present: true,
      filmSlug: 'fight-club',
    });
    for (const item of [
      animeSeries,
      tvFilm,
      { ...film, externalIds: {} } as unknown as typeof film,
    ])
      expect(await flip(change(item, new Error('must not write')))).toMatchObject({
        _tag: 'ProviderDecodeError',
        provider: 'letterboxd',
        detail: 'Choose a film to edit this list.',
      });
    expect(
      await flip(
        setListMembership(
          { username: 'gian', fetch: async () => new Response() },
          { owner: 'gian', slug: 'classics', item: film, present: true },
        ),
      ),
    ).toMatchObject({ _tag: 'ProviderAuthError', provider: 'letterboxd', refreshFailed: true });
  });

  test('unconfirmed membership receipts fail', async () => {
    const fallback = 'Could not confirm the change. Open Letterboxd before retrying.';
    const noReceipt = 'No confirmed list receipt. Open Letterboxd before retrying.';
    for (const [response, error] of [
      [new Error('offline'), { _tag: 'ProviderNetworkError' }],
      [{ status: 199, body: membershipReceipt({}) }, { detail: fallback }],
      [{ status: 300, body: membershipReceipt({}) }, { detail: fallback }],
      [{ status: 500, body: 'oops' }, { detail: fallback }],
      [{ status: 0, body: '{"message":5}' }, { detail: '{"message":5}' }],
      [{ status: 200, body: membershipReceipt({ result: false }) }, { detail: noReceipt }],
      [
        { status: 200, body: membershipReceipt({ filmSlug: 'fight-club!' }) },
        { detail: noReceipt },
      ],
      [
        { status: 200, body: membershipReceipt({ filmSlug: '!fight-club' }) },
        { detail: noReceipt },
      ],
      [
        { status: 200, body: membershipReceipt({ present: false }) },
        { detail: 'Letterboxd did not confirm the requested membership.' },
      ],
    ] as const)
      expect(await flip(change(film, response))).toMatchObject({
        provider: 'letterboxd',
        ...error,
      });
  });

  test('reports expired sessions and rate limits', async () => {
    for (const [status, _tag] of [
      [403, 'ProviderAuthError'],
      [429, 'ProviderRateLimitError'],
    ] as const) {
      const response = { status, body: '' };
      expect(await flip(change(film, response))).toMatchObject({ provider: 'letterboxd', _tag });
    }
  });
});

describe('createList', () => {
  const draft = {
    name: 'Classics',
    description: '  Old favourites  ',
    tags: [],
    sharing: 'Anyone' as const,
    ranked: false,
    items: [film, animeFilm],
  };
  const create = (
    overrides: Partial<typeof draft> | { items: unknown[] } = {},
    response: { status: number; body: string } | Error = {
      status: 200,
      body: '{"result":true,"listPath":"/gian/list/classics/"}',
    },
    deps: Record<string, unknown> = {},
  ) => {
    const requests: unknown[] = [];
    const effect = createList(
      {
        username: 'gian',
        fetch: async () => new Response(),
        listCreateFetch: async (request) => {
          requests.push(request);
          if (response instanceof Error) throw response;
          return response;
        },
        ...deps,
      },
      { ...draft, ...overrides } as typeof draft,
    );
    return { effect, requests };
  };

  test('sends a trimmed description and anime films, up to fifty', async () => {
    const { effect, requests } = create();

    expect(await Effect.runPromise(effect)).toEqual({ owner: 'gian', slug: 'classics' });
    expect(requests).toMatchObject([
      { description: 'Old favourites', filmPaths: ['/tmdb/550/', '/tmdb/550/'] },
    ]);
    expect(
      await Effect.runPromise(create({ items: Array.from({ length: 50 }, () => film) }).effect),
    ).toEqual({ owner: 'gian', slug: 'classics' });
  });

  test('a missing session or an invalid draft is refused before writing', async () => {
    for (const deps of [{ username: null }, { listCreateFetch: undefined }]) {
      const { effect, requests } = create({}, undefined, deps);
      expect(await flip(effect)).toMatchObject({
        _tag: 'ProviderAuthError',
        provider: 'letterboxd',
        refreshFailed: true,
      });
      expect(requests).toEqual([]);
    }
    const refused: Array<[Parameters<typeof create>[0], string]> = [
      [{ name: '   ' }, 'Give the list a name.'],
      [
        { items: Array.from({ length: 51 }, () => film) },
        'Start with up to 50 films, then add the rest from the list.',
      ],
      [{ items: [film, animeSeries] }, 'Only films can be added to a Letterboxd list.'],
      [{ items: [tvFilm] }, 'Only films can be added to a Letterboxd list.'],
    ];
    for (const [overrides, detail] of refused) {
      const { effect, requests } = create(overrides);
      expect(await flip(effect)).toMatchObject({
        _tag: 'ProviderDecodeError',
        provider: 'letterboxd',
        detail,
      });
      expect(requests).toEqual([]);
    }
  });

  test('unconfirmed or foreign creation receipts fail', async () => {
    const fallback =
      'Could not confirm the new list. Check your lists on Letterboxd before retrying.';
    const valid = '{"result":true,"listPath":"/gian/list/classics/"}';
    for (const [response, error] of [
      [new Error('offline'), { _tag: 'ProviderNetworkError' }],
      [{ status: 199, body: valid }, { detail: fallback }],
      [{ status: 300, body: valid }, { detail: fallback }],
      [{ status: 500, body: valid }, { detail: fallback }],
      [
        { status: 200, body: '{"result":"yes","listPath":"/gian/list/classics/"}' },
        { detail: 'No confirmed list receipt. Check your lists on Letterboxd before retrying.' },
      ],
      [
        { status: 200, body: '{"result":true,"listPath":"/gian/lists/"}' },
        { detail: 'Letterboxd returned a different list. Check your lists before retrying.' },
      ],
    ] as const)
      expect(await flip(create({}, response).effect)).toMatchObject({
        provider: 'letterboxd',
        ...error,
      });
  });

  test('reports expired sessions and rate limits', async () => {
    for (const [status, _tag] of [
      [403, 'ProviderAuthError'],
      [429, 'ProviderRateLimitError'],
    ] as const) {
      const response = { status, body: '' };
      expect(await flip(create({}, response).effect)).toMatchObject({ provider: 'letterboxd', _tag });
    }
  });
});

describe('renameList', () => {
  const valid = '{"result":true,"listPath":"/gian/list/new-name/"}';
  const rename = (
    params: { owner?: string; slug?: string; name?: string } = {},
    response: { status: number; body: string } | Error = { status: 200, body: valid },
    deps: Record<string, unknown> = {},
  ) => {
    const requests: unknown[] = [];
    const effect = renameList(
      {
        username: 'Gian',
        fetch: async () => new Response(),
        listRenameFetch: async (request) => {
          requests.push(request);
          if (response instanceof Error) throw response;
          return response;
        },
        ...deps,
      },
      { owner: 'gian', slug: 'classics', name: '  New name  ', ...params },
    );
    return { effect, requests };
  };

  test('renames an owned list on any 2xx receipt and answers with its new address', async () => {
    const { effect, requests } = rename();

    expect(await Effect.runPromise(effect)).toEqual({
      owner: 'gian',
      slug: 'new-name',
      name: 'New name',
    });
    expect(requests).toEqual([
      { listPath: '/gian/list/classics/', username: 'Gian', name: 'New name' },
    ]);
    expect(
      await Effect.runPromise(rename({ owner: 'GIAN' }, undefined, { username: 'gian' }).effect),
    ).toMatchObject({ owner: 'gian' });
    expect(await Effect.runPromise(rename({}, { status: 299, body: valid }).effect)).toMatchObject({
      slug: 'new-name',
    });
  });

  test('a rename needs a name, a list and its owner signed in before writing', async () => {
    for (const params of [{ name: '  ' }, { slug: 'Bad Slug' }]) {
      const { effect, requests } = rename(params);
      expect(await flip(effect)).toMatchObject({
        _tag: 'ProviderDecodeError',
        provider: 'letterboxd',
        detail: 'Give the list a name.',
      });
      expect(requests).toEqual([]);
    }
    const unsigned: Array<[Parameters<typeof rename>[0], Parameters<typeof rename>[2]]> = [
      [{}, { username: null }],
      [{ owner: 'jack' }, {}],
      [{}, { listRenameFetch: undefined }],
    ];
    for (const [params, deps] of unsigned) {
      const { effect, requests } = rename(params, undefined, deps);
      expect(await flip(effect)).toMatchObject({
        _tag: 'ProviderAuthError',
        provider: 'letterboxd',
        refreshFailed: true,
      });
      expect(requests).toEqual([]);
    }
  });

  test('unconfirmed or foreign rename receipts fail', async () => {
    const fallback =
      'Could not confirm the new name. Check the list on Letterboxd before retrying.';
    const different = 'Letterboxd returned a different list. Check your lists before retrying.';
    for (const [response, error] of [
      [new Error('offline'), { _tag: 'ProviderNetworkError' }],
      [{ status: 199, body: valid }, { detail: fallback }],
      [{ status: 300, body: valid }, { detail: fallback }],
      [{ status: 500, body: valid }, { detail: fallback }],
      [{ status: 0, body: '{"message":"Verify first."}' }, { detail: 'Verify first.' }],
      [
        { status: 200, body: '{"result":false,"listPath":"/gian/list/new-name/"}' },
        { detail: 'No confirmed list receipt. Check the list on Letterboxd before retrying.' },
      ],
      [
        { status: 200, body: '{"result":true,"listPath":"/jack/list/new-name/"}' },
        { detail: different },
      ],
      [{ status: 200, body: '{"result":true,"listPath":"/gian/lists/"}' }, { detail: different }],
    ] as const)
      expect(await flip(rename({}, response).effect)).toMatchObject({
        provider: 'letterboxd',
        ...error,
      });
  });

  test('reports expired sessions and rate limits', async () => {
    for (const [status, _tag] of [
      [403, 'ProviderAuthError'],
      [429, 'ProviderRateLimitError'],
    ] as const) {
      const response = { status, body: '' };
      expect(await flip(rename({}, response).effect)).toMatchObject({ provider: 'letterboxd', _tag });
    }
  });
});
