import { describe, expect, mock, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import {
  ProviderDecodeError,
  ProviderNetworkError,
  type ProviderError,
} from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { HardcoverDeps } from './deps';

mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({ getString: () => undefined, set: () => {}, remove: () => {} }),
}));

const {
  getAuthor,
  getBook,
  getBookEntry,
  getBookIdBySlug,
  getBooks,
  getLibrary,
  getReadingJournal,
  getViewer,
  searchBooks,
} = await import('./reads');

function deps(data: unknown): HardcoverDeps {
  return {
    clientId: 'cid',
    tokens: { get: () => ({ accessToken: 'at' }), set: () => {}, clear: () => {} },
    refreshLock: (run) => run(),
    fetch: async () => new Response(JSON.stringify({ data })),
  };
}

function recorded(data: unknown) {
  const bodies: Array<{ query: string; variables: Record<string, unknown> }> = [];
  const recordingDeps: HardcoverDeps = {
    ...deps(data),
    fetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ data }));
    },
  };
  return { deps: recordingDeps, bodies };
}

function failure<A>(effect: Effect.Effect<A, ProviderError>) {
  return Effect.runPromise(Effect.flip(effect));
}

function entryRow(overrides: Record<string, unknown> = {}) {
  return { id: 30, status_id: 2, user_book_reads: [], ...overrides };
}

describe('searchBooks', () => {
  test('same-title hits stay separate with their own authors, id-less hits drop, and an error beside a 200 fails', async () => {
    const hits = await Effect.runPromise(
      searchBooks(
        deps({
          search: {
            error: null,
            results: {
              hits: [
                {
                  document: {
                    id: '61',
                    title: 'No Longer Human',
                    author_names: ['Osamu Dazai'],
                    release_year: 1948,
                  },
                },
                {
                  document: {
                    id: '902',
                    title: 'No Longer Human',
                    author_names: ['Junji Ito', 'Osamu Dazai'],
                    release_year: 2019,
                  },
                },
              ],
            },
          },
        }),
        { query: 'No Longer Human', perPage: 20 },
      ),
    );
    expect(hits.map(({ item, authors }) => [item.id, item.year, authors])).toEqual([
      ['hardcover-61', 1948, ['Osamu Dazai']],
      ['hardcover-902', 2019, ['Junji Ito', 'Osamu Dazai']],
    ]);

    const { deps: d, bodies } = recorded({
      search: {
        error: '',
        results: {
          hits: [{ document: { title: 'No id' } }, { document: { id: 5, title: 'Five' } }],
        },
      },
    });
    const sparse = await Effect.runPromise(searchBooks(d, { query: 'five', perPage: 10 }));
    expect(sparse.map(({ item, authors }) => [item.id, authors])).toEqual([['hardcover-5', []]]);
    expect(bodies[0].variables).toEqual({ query: 'five', perPage: 10 });
    expect(bodies[0].query).toContain('query_type: "book"');

    for (const search of [{ results: null }, null]) {
      expect(
        await Effect.runPromise(searchBooks(deps({ search }), { query: 'q', perPage: 1 })),
      ).toEqual([]);
    }

    const error = await failure(
      searchBooks(deps({ search: { error: 'index offline' } }), { query: 'q', perPage: 1 }),
    );
    expect(error).toBeInstanceOf(ProviderNetworkError);
    expect(error).toMatchObject({ provider: Provider.Hardcover, retryable: false });
    expect(error.message).toContain('index offline');
  });
});

describe('getBook', () => {
  test('maps authors with each role once, characters, series and similar books, and a missing book is a 404', async () => {
    const roles = await Effect.runPromise(
      getBook(
        deps({
          books_by_pk: {
            id: 902,
            title: 'No Longer Human',
            contributions: [
              { contribution: null, author: { id: 1, name: 'Junji Ito' } },
              { contribution: '', author: { id: 1, name: 'Junji Ito' } },
              { contribution: 'Illustrator', author: { id: 1, name: 'Junji Ito' } },
              { contribution: 'Translator', author: { id: 2, name: 'Jocelyne Allen' } },
            ],
            featured_book_series: { position: '1.5', series: { name: 'No Longer Human' } },
          },
        }),
        902,
      ),
    );
    expect(roles.authors.map(({ name, job }) => [name, job])).toEqual([
      ['Junji Ito', 'Author, Illustrator'],
      ['Jocelyne Allen', 'Translator'],
    ]);
    expect(roles.series).toEqual({ name: 'No Longer Human', position: 1.5 });

    const { deps: d, bodies } = recorded({
      books_by_pk: {
        id: 902,
        title: 'Book',
        contributions: [
          { contribution: null, author: null },
          {
            contribution: 'Author',
            author: { id: 1, name: 'A', image: { url: 'https://img/a.png' } },
          },
          { contribution: 'Editor', author: { id: 2, name: 'B' } },
        ],
        featured_book_series: { series: { name: 'Saga' } },
        book_characters: [
          { only_mentioned: true, character: { id: 3, name: 'Yozo' } },
          { only_mentioned: false, character: { id: '4', name: 'Horiki' } },
          { character: null },
        ],
        cached_similar_book_ids: [7, '8'],
      },
    });
    const book = await Effect.runPromise(getBook(d, 902));
    expect(book.authors).toEqual([
      {
        id: 'hardcover-person-1',
        name: 'A',
        job: 'Author',
        headshot: 'https://img/a.png',
        hardcoverId: 1,
      },
      { id: 'hardcover-person-2', name: 'B', job: 'Editor', headshot: '', hardcoverId: 2 },
    ]);
    expect(book.characters).toEqual([
      { id: 'hardcover-character-3', name: 'Yozo', role: 'Mentioned', image: '' },
      { id: 'hardcover-character-4', name: 'Horiki', role: '', image: '' },
    ]);
    expect(book.series).toStrictEqual({ name: 'Saga' });
    expect(book.similarBookIds).toEqual([7, 8]);
    expect(book.item.id).toBe('hardcover-902');
    expect(bodies[0].variables).toEqual({ id: 902 });
    expect(bodies[0].query).toContain('books_by_pk(id: $id)');
    expect(bodies[0].query).toContain('book_characters(where: { spoiler: { _eq: false } }');

    const bare = await Effect.runPromise(
      getBook(deps({ books_by_pk: { id: 1, featured_book_series: { series: null } } }), 1),
    );
    expect(bare).not.toHaveProperty('series');
    const plain = await Effect.runPromise(getBook(deps({ books_by_pk: { id: 1 } }), 1));
    expect(plain).not.toHaveProperty('series');
    expect(bare.characters).toEqual([]);
    expect(bare.authors).toEqual([]);
    expect(bare.similarBookIds).toEqual([]);

    const error = await failure(getBook(deps({ books_by_pk: null }), 404404));
    expect(error).toBeInstanceOf(ProviderNetworkError);
    expect(error).toMatchObject({ status: 404, retryable: false });
    expect(error.message).toContain('404404');
  });
});

describe('getAuthor', () => {
  test('maps the person, groups books by role with the author row first, looks up by id or slug, and a missing author is a 404', async () => {
    const grouped = await Effect.runPromise(
      getAuthor(
        deps({
          authors: [{ id: 1, name: 'Junji Ito', slug: 'junji-ito' }],
          books: [
            { id: 10, title: 'Narrated', contributions: [{ contribution: 'Narrator' }] },
            {
              id: 11,
              title: 'Written',
              contributions: [{ contribution: null }, { contribution: '' }],
            },
          ],
        }),
        { id: 1 },
      ),
    );
    expect(grouped.rows.map(({ role, items }) => [role, items.map((item) => item.id)])).toEqual([
      ['Author', ['hardcover-11']],
      ['Narrator', ['hardcover-10']],
    ]);

    const bySlug = recorded({
      authors: [
        {
          id: 1,
          name: 'Junji Ito',
          slug: 'junji-ito',
          bio: '  Horror mangaka.  ',
          born_date: '1963-07-31',
          death_date: '2099-01-01',
          location: 'Gifu',
          image: { url: 'https://img/ito.png' },
        },
      ],
      books: [{ id: 10, title: 'Narrated', contributions: [{ contribution: 'Narrator' }] }],
    });
    const author = await Effect.runPromise(getAuthor(bySlug.deps, { slug: 'junji-ito' }));
    expect(author.person).toEqual({
      hardcoverId: 1,
      hardcoverSlug: 'junji-ito',
      name: 'Junji Ito',
      headshot: 'https://img/ito.png',
      headshotFull: 'https://img/ito.png',
      biography: 'Horror mangaka.',
      birthday: '1963-07-31',
      deathday: '2099-01-01',
      birthplace: 'Gifu',
    });
    expect(author.rows.map((row) => row.role)).toEqual(['Narrator']);
    expect(bySlug.bodies[0].variables).toEqual({
      author: { slug: { _eq: 'junji-ito' } },
      limit: 100,
    });
    expect(bySlug.bodies[0].query).toContain('authors(where: $author, limit: 1)');

    const byId = recorded({
      authors: [{ id: 1, name: 'Anon', bio: '   ', location: '' }],
      books: [],
    });
    const anon = await Effect.runPromise(getAuthor(byId.deps, { id: 1 }));
    const basics = { hardcoverId: 1, name: 'Anon', headshot: '', headshotFull: '' };
    expect(anon.person).toStrictEqual(basics);
    const bare = await Effect.runPromise(
      getAuthor(deps({ authors: [{ id: 1, name: 'Anon' }], books: [] }), { id: 1 }),
    );
    expect(bare.person).toStrictEqual(basics);
    expect(anon.rows).toEqual([]);
    expect(byId.bodies[0].variables).toEqual({ author: { id: { _eq: 1 } }, limit: 100 });

    const missingId = await failure(getAuthor(deps({ authors: [], books: [] }), { id: 4242 }));
    expect(missingId.message).toContain('4242');
    const missingSlug = await failure(
      getAuthor(deps({ authors: [], books: [] }), { slug: 'nobody' }),
    );
    expect(missingSlug).toMatchObject({
      _tag: 'ProviderNetworkError',
      status: 404,
      retryable: false,
    });
    expect(missingSlug.message).toContain('nobody');
  });
});

describe('getViewer', () => {
  test('reads the viewer with an avatar only when the url is set, and no viewer row is a decode error', async () => {
    const { deps: d, bodies } = recorded({
      me: [{ id: 7, username: 'reader', image: { url: 'https://img/7.png' } }],
    });
    expect(await Effect.runPromise(getViewer(d))).toEqual({
      id: 7,
      username: 'reader',
      avatar: 'https://img/7.png',
    });
    expect(bodies[0].query).toBe('query Viewer { me { id username image { url } } }');

    for (const image of [{ url: '' }, { url: null }, null]) {
      const viewer = await Effect.runPromise(
        getViewer(deps({ me: [{ id: 7, username: 'reader', image }] })),
      );
      expect(viewer).not.toHaveProperty('avatar');
    }

    const error = await failure(getViewer(deps({ me: [] })));
    expect(error).toBeInstanceOf(ProviderDecodeError);
    expect(error).toMatchObject({ provider: Provider.Hardcover });
  });
});

describe('getBookEntry', () => {
  test('reads the open read, finished days, page fallbacks and bareness; no entry is null', async () => {
    const { deps: d, bodies } = recorded({
      me: [
        {
          user_books: [
            entryRow({
              edition: { pages: 250 },
              book: { pages: 200 },
              user_book_reads: [
                { id: 12, finished_at: null, progress_pages: 40, edition: { pages: 300 } },
                { id: 11, finished_at: '2024-05-01' },
                { id: 10, finished_at: '2023-02-03' },
              ],
            }),
          ],
        },
      ],
    });
    expect(await Effect.runPromise(getBookEntry(d, 5))).toEqual({
      id: 30,
      statusId: 2,
      openRead: { id: 12, progressPages: 40 },
      finishedOn: ['2024-05-01', '2023-02-03'],
      pages: 300,
      bare: false,
    });
    expect(bodies[0].variables).toEqual({ bookId: 5 });
    expect(bodies[0].query).toContain('user_books(where: { book_id: { _eq: $bookId } }, limit: 1)');

    const entryOf = async (row: Record<string, unknown>) =>
      Effect.runPromise(getBookEntry(deps({ me: [{ user_books: [entryRow(row)] }] }), 5));
    const open = (pages: number | null) => [{ id: 1, edition: { pages } }];
    expect(
      (
        await entryOf({
          user_book_reads: open(0),
          edition: { pages: 250 },
          book: { pages: 200 },
        })
      )?.pages,
    ).toBe(250);
    expect(
      (await entryOf({ user_book_reads: open(0), edition: { pages: 0 }, book: { pages: 200 } }))
        ?.pages,
    ).toBe(200);
    expect((await entryOf({ user_book_reads: open(null), book: { pages: 0 } }))?.pages).toBeNull();

    const unstarted = await entryOf({
      user_book_reads: [{ id: 4, finished_at: '2024-01-01' }, { id: 3 }],
    });
    expect(unstarted?.openRead).toEqual({ id: 3, progressPages: 0 });
    expect(unstarted?.finishedOn).toEqual(['2024-01-01']);

    expect(
      (await entryOf({ private_notes: '  ', has_review: false, owned: false, starred: false }))
        ?.bare,
    ).toBe(true);
    expect((await entryOf({}))?.bare).toBe(true);
    for (const row of [
      { rating: 4 },
      { has_review: true },
      { owned: true },
      { starred: true },
      { private_notes: 'Loved it' },
      { user_book_reads: [{ id: 1, finished_at: '2024-01-01' }] },
    ]) {
      expect((await entryOf(row))?.bare).toBe(false);
    }

    expect(await Effect.runPromise(getBookEntry(deps({ me: [{ user_books: [] }] }), 5))).toBeNull();
    expect(await Effect.runPromise(getBookEntry(deps({ me: [] }), 5))).toBeNull();
  });
});

describe('getLibrary', () => {
  test('asks for want-to-read and reading books, drops undated rows, and no viewer row is empty', async () => {
    const row = {
      status_id: 2,
      created_at: '2024-01-02T03:04:05.123456+00:00',
      book: { id: 61, title: 'No Longer Human' },
      user_book_reads: [{ progress_pages: 12 }],
    };
    const { deps: d, bodies } = recorded({
      me: [{ user_books: [row, { ...row, created_at: 'not a date' }] }],
    });
    const library = await Effect.runPromise(getLibrary(d));
    expect(library.map((entry) => [entry.statusId, entry.addedAt, entry.item.id])).toEqual([
      [2, '2024-01-02T03:04:05.123Z', 'hardcover-61'],
    ]);
    expect(library[0].item.currentProgress).toBe(12);
    expect(bodies[0].variables).toEqual({ statuses: [1, 2] });
    expect(bodies[0].query).toContain('user_books(where: { status_id: { _in: $statuses } })');

    expect(await Effect.runPromise(getLibrary(deps({ me: [] })))).toEqual([]);
  });
});

describe('getReadingJournal', () => {
  const journalRow = (id: number, event: string) => ({
    id,
    event,
    action_at: '2024-03-04T05:06:07Z',
    journal_date: '2024-03-04',
    book: { id: 61, title: 'No Longer Human' },
  });

  test('pages by offset, counts dropped rows toward a full page, and a short page is the last', async () => {
    const { deps: d, bodies } = recorded({
      reading_journals: [journalRow(1, 'status_read'), journalRow(2, 'rated')],
    });
    const page = await Effect.runPromise(getReadingJournal(d, { userId: 9, page: 3, perPage: 2 }));
    expect(page.entries.map((entry) => [entry.id, entry.readingEvent])).toEqual([
      ['hardcover-1', 'finished'],
    ]);
    expect(page.hasNextPage).toBe(true);
    expect(bodies[0].variables).toEqual({
      userId: 9,
      events: ['status_currently_reading', 'progress_updated', 'status_read'],
      limit: 2,
      offset: 4,
    });
    expect(bodies[0].query).toContain('reading_journals(');

    const last = await Effect.runPromise(
      getReadingJournal(deps({ reading_journals: [journalRow(1, 'status_read')] }), {
        userId: 9,
        page: 1,
        perPage: 2,
      }),
    );
    expect(last.hasNextPage).toBe(false);
  });
});

describe('getBooks and getBookIdBySlug', () => {
  test('books return in the order asked without unknown ids, and a slug resolves to its id or null', async () => {
    const { deps: d, bodies } = recorded({
      books: [
        { id: 2, title: 'Two' },
        { id: 1, title: 'One' },
      ],
    });
    const books = await Effect.runPromise(getBooks(d, [1, 3, 2]));
    expect(books.map((book) => [book.id, book.title])).toEqual([
      ['hardcover-1', 'One'],
      ['hardcover-2', 'Two'],
    ]);
    expect(bodies[0].variables).toEqual({ ids: [1, 3, 2] });
    expect(bodies[0].query).toContain('book_status_id: { _eq: 1 }');

    const slug = recorded({ books: [{ id: 9 }] });
    expect(await Effect.runPromise(getBookIdBySlug(slug.deps, 'no-longer-human'))).toBe(9);
    expect(slug.bodies[0].variables).toEqual({ slug: 'no-longer-human' });
    expect(slug.bodies[0].query).toContain('books(where: { slug: { _eq: $slug } }, limit: 1)');
    expect(await Effect.runPromise(getBookIdBySlug(deps({ books: [] }), 'x'))).toBeNull();
  });
});

test('a malformed response from every read is a decode error', async () => {
  const cases: Array<[(d: HardcoverDeps) => Effect.Effect<unknown, ProviderError>, unknown]> = [
    [getViewer, { me: [{ id: 1, username: 'u', image: { url: 5 } }] }],
    [(d) => getBookEntry(d, 5), { me: [{ user_books: [{ id: 'x' }] }] }],
    [
      (d) => getBookEntry(d, 1),
      {
        me: [{ user_books: [entryRow({ user_book_reads: [{ id: 1, edition: { pages: 'x' } }] })] }],
      },
    ],
    [getLibrary, { me: [{ user_books: [{}] }] }],
    [(d) => getReadingJournal(d, { userId: 9, page: 1, perPage: 2 }), {}],
    [
      (d) => searchBooks(d, { query: 'q', perPage: 1 }),
      { search: { results: { hits: [{ document: { id: 1, author_names: [5] } }] } } },
    ],
    [
      (d) => getBook(d, 1),
      { books_by_pk: { id: 1, contributions: [{ author: { id: 1, name: 5 } }] } },
    ],
    [
      (d) => getBook(d, 1),
      { books_by_pk: { id: 1, featured_book_series: { series: { name: 5 } } } },
    ],
    [
      (d) => getBook(d, 1),
      { books_by_pk: { id: 1, book_characters: [{ character: { id: 1, name: 5 } }] } },
    ],
    [(d) => getBooks(d, [1]), { books: [{ id: 1, title: 5 }] }],
    [(d) => getAuthor(d, { id: 1 }), { authors: [{ id: 1, name: 5 }], books: [] }],
    [
      (d) => getAuthor(d, { id: 1 }),
      { authors: [{ id: 1, name: 'A' }], books: [{ id: 1, contributions: [{ contribution: 5 }] }] },
    ],
    [(d) => getBookIdBySlug(d, 's'), { books: [{ id: 'x' }] }],
  ];

  for (const [read, data] of cases) {
    const error = await failure(read(deps(data)));
    expect(error).toMatchObject({ _tag: 'ProviderDecodeError', provider: Provider.Hardcover });
  }
});
