import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { NormalizedMediaItem } from '@/types/media';
import type { HardcoverDeps } from './deps';

const {
  addBookToHardcoverList,
  createHardcoverList,
  deleteHardcoverList,
  getHardcoverListMembership,
  removeBookFromHardcoverList,
  updateHardcoverList,
} = await import('./list-writes');

const book = (id: number, title: string): NormalizedMediaItem => ({
  id: `hardcover-${id}`,
  title,
  coverImage: '',
  type: 'BOOK',
  currentProgress: 0,
  progressUnit: 'page',
  lastUpdated: '',
  externalIds: { hardcover: id },
});
const BOOK = book(427578, 'No Longer Human');

interface Mutation {
  name: string;
  variables: Record<string, unknown>;
}

function hardcover(
  options: {
    reads?: Record<string, unknown>;
    answer?: (mutation: Mutation) => unknown;
  } = {},
) {
  const mutations: Mutation[] = [];
  const deps: HardcoverDeps = {
    clientId: 'cid',
    refreshLock: (run) => run(),
    tokens: { get: () => ({ accessToken: 'at' }), set: () => {}, clear: () => {} },
    fetch: async (_input, init) => {
      const { query, variables } = JSON.parse(String(init?.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };
      const read = /^query (\w+)/.exec(query)?.[1];
      if (read != null) return Response.json({ data: options.reads?.[read] });
      const mutation = { name: /^mutation \w+[^{]*\{\s*(\w+)/.exec(query)?.[1] ?? '', variables };
      mutations.push(mutation);
      return Response.json({
        data: { [mutation.name]: options.answer?.(mutation) ?? { id: 900 } },
      });
    },
  };
  return { deps, mutations };
}

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(Effect.result(effect));

const DRAFT = { name: 'Dazai', description: '', privacy: 3, ranked: false } as const;

describe('createHardcoverList', () => {
  test('the list is created first, then the books in order; a refused book is reported, and a refused list or bad input adds nothing', async () => {
    const { deps, mutations } = hardcover({
      answer: ({ variables }) =>
        (variables.object as { book_id?: number }).book_id === 2 ? { id: null } : undefined,
    });

    const result = await run(
      createHardcoverList(deps, {
        ...DRAFT,
        items: [book(1, 'One'), book(2, 'Two'), book(3, 'Three')],
      }),
    );

    expect(result).toMatchObject({ success: { id: '900', failed: ['Two'] } });
    expect(mutations).toEqual([
      {
        name: 'insert_list',
        variables: {
          object: { name: 'Dazai', description: '', privacy_setting_id: 3, ranked: false },
        },
      },
      { name: 'insert_list_book', variables: { object: { list_id: 900, book_id: 1 } } },
      { name: 'insert_list_book', variables: { object: { list_id: 900, book_id: 2 } } },
      { name: 'insert_list_book', variables: { object: { list_id: 900, book_id: 3 } } },
    ]);

    const taken = hardcover({ answer: () => ({ errors: ['Name is taken'], id: null }) });
    const takenResult = await run(createHardcoverList(taken.deps, { ...DRAFT, items: [BOOK] }));
    expect(takenResult).toMatchObject({
      _tag: 'Failure',
      failure: { _tag: 'ProviderNetworkError', retryable: false },
    });
    expect(taken.mutations).toHaveLength(1);

    const invalid = hardcover();
    const noId = await run(
      createHardcoverList(invalid.deps, { ...DRAFT, items: [{ ...BOOK, externalIds: {} }] }),
    );
    const tooMany = await run(
      createHardcoverList(invalid.deps, {
        ...DRAFT,
        items: Array.from({ length: 9 }, (_, i) => book(i + 1, 'Book')),
      }),
    );
    expect([noId._tag, tooMany._tag]).toEqual(['Failure', 'Failure']);
    expect(invalid.mutations).toEqual([]);
  });
});

describe('list edits', () => {
  test('an update sends every current field with the new name and description, and a delete that does not succeed fails', async () => {
    const { deps, mutations } = hardcover({
      reads: {
        ListInput: {
          lists: [
            {
              name: 'Old',
              description: null,
              privacy_setting_id: 3,
              ranked: true,
              default_view: 'grid',
              featured_profile: false,
              url: null,
            },
          ],
        },
      },
    });

    const result = await run(
      updateHardcoverList(deps, { id: 7, name: 'New', description: 'Notes' }),
    );

    expect(result).toMatchObject({ success: { name: 'New' } });
    expect(mutations).toEqual([
      {
        name: 'update_list',
        variables: {
          id: 7,
          object: {
            name: 'New',
            description: 'Notes',
            privacy_setting_id: 3,
            ranked: true,
            default_view: 'grid',
            featured_profile: false,
          },
        },
      },
    ]);

    const deletion = hardcover({ answer: () => ({ success: false }) });
    const deleted = await run(deleteHardcoverList(deletion.deps, 7));
    expect(deleted).toMatchObject({
      _tag: 'Failure',
      failure: { _tag: 'ProviderNetworkError', retryable: false },
    });
    expect(deletion.mutations).toEqual([{ name: 'delete_list', variables: { id: 7 } }]);
  });

  test('a refused delete counts as done only when the row is gone', async () => {
    for (const [remove, read, answer, row] of [
      [deleteHardcoverList, 'ListInput', { success: false }, { name: 'Still here' }],
      [removeBookFromHardcoverList, 'ListRow', { errors: ['Not found'] }, { id: 7 }],
    ] as const) {
      const attempt = (rows: unknown[], key = read === 'ListInput' ? 'lists' : 'list_books') =>
        run(remove(hardcover({ answer: () => answer, reads: { [read]: { [key]: rows } } }).deps, 7));
      expect((await attempt([], 'unrelated'))._tag).toBe('Failure');
      expect((await attempt([]))._tag).toBe('Success');
      expect(await attempt([row])).toMatchObject({
        _tag: 'Failure',
        failure: { _tag: 'ProviderNetworkError' },
      });
    }
  });
});

const row = (id: number, membership: { id: number }[]) => ({
  id,
  name: 'Dazai',
  slug: 'dazai',
  description: null,
  books_count: 1,
  likes_count: 0,
  ranked: false,
  privacy_setting_id: 1,
  user_id: 3,
  user: { username: 'gian' },
  previews: [],
  membership,
});

describe('list books', () => {
  test('an add inserts only a book not already listed, a removal sends the row id, and membership carries the row id', async () => {
    const present = hardcover({ reads: { ListEntry: { list_books: [{ id: 55 }] } } });
    const existing = await run(addBookToHardcoverList(present.deps, { listId: 7, item: BOOK }));
    expect(existing).toMatchObject({ success: { entryId: '55' } });
    expect(present.mutations).toEqual([]);

    const absent = hardcover({ reads: { ListEntry: { list_books: [] } } });
    const inserted = await run(addBookToHardcoverList(absent.deps, { listId: 7, item: BOOK }));
    expect(inserted).toMatchObject({ success: { entryId: '900' } });
    expect(absent.mutations).toEqual([
      { name: 'insert_list_book', variables: { object: { list_id: 7, book_id: 427578 } } },
    ]);

    const removal = hardcover();
    await run(removeBookFromHardcoverList(removal.deps, 55));
    expect(removal.mutations).toEqual([{ name: 'delete_list_book', variables: { id: 55 } }]);

    const membership = hardcover({
      reads: { BookMembership: { me: [{ lists: [row(7, [{ id: 55 }]), row(8, [])] }] } },
    });
    const lists = await run(getHardcoverListMembership(membership.deps, 427578));
    expect(lists).toMatchObject({
      success: [
        { id: '7', title: 'Dazai', entryId: '55' },
        { id: '8', entryId: null },
      ],
    });
  });
});
