import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { NormalizedMediaItem } from '@/types/media';
import { transientKind } from '@/lib/core/log/fan-out';
import type { HardcoverDeps } from './deps';

const {
  addToHardcoverReadingList,
  editHardcoverJournalDate,
  logToHardcover,
  removeFromHardcoverReadingList,
  setHardcoverTrackingStatus,
} = await import('./writes');

const BOOK: NormalizedMediaItem = {
  id: 'hardcover-427578',
  title: 'No Longer Human',
  coverImage: '',
  type: 'BOOK',
  currentProgress: 0,
  progressUnit: 'page',
  lastUpdated: '',
  externalIds: { hardcover: 427578 },
};

interface Read {
  id: number;
  finished_at: string | null;
  progress_pages: number | null;
}
interface Entry {
  id: number;
  status_id: number;
  rating?: number | null;
  user_book_reads: Read[];
}
interface Mutation {
  name: string;
  variables: Record<string, unknown>;
}

function library(
  initial: Entry | null,
  options: { mutationError?: string; readFails?: boolean } = {},
) {
  let entry = initial;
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
      if (query.startsWith('query BookEntry')) {
        if (options.readFails === true) return new Response('', { status: 500 });
        return Response.json({ data: { me: [{ user_books: entry == null ? [] : [entry] }] } });
      }
      const name = /^mutation \w+[^{]*\{\s*(\w+)/.exec(query)?.[1] ?? '';
      mutations.push({ name, variables });
      if (options.mutationError != null) {
        return Response.json({ data: { [name]: { error: options.mutationError, id: null } } });
      }
      const object = (variables.object ?? {}) as { status_id?: number };
      if (name === 'insert_user_book' || name === 'update_user_book') {
        entry = {
          id: entry?.id ?? 900,
          status_id: object.status_id ?? entry?.status_id ?? 1,
          user_book_reads:
            object.status_id === 2
              ? [
                  { id: 77, finished_at: null, progress_pages: null },
                  ...(entry?.user_book_reads ?? []),
                ]
              : (entry?.user_book_reads ?? []),
        };
      }
      return Response.json({ data: { [name]: { id: 900 } } });
    },
  };
  return { deps, mutations };
}

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(Effect.result(effect));
const PAST = { date: '2024-03-09', at: '2024-03-10T01:30:00.000Z' };

describe('logToHardcover — finished', () => {
  test('a book in progress is set to Read on its own entry, and a Read book takes a second read only as a reread', async () => {
    const { deps, mutations } = library({
      id: 456,
      status_id: 2,
      user_book_reads: [{ id: 12, finished_at: null, progress_pages: 140 }],
    });

    await run(logToHardcover(deps, BOOK, { reading: { finished: true }, date: '2026-11-12' }));

    expect(mutations).toEqual([
      {
        name: 'update_user_book',
        variables: { id: 456, object: { status_id: 3, user_date: '2026-11-12' } },
      },
    ]);

    const read: Entry = {
      id: 456,
      status_id: 3,
      user_book_reads: [{ id: 12, finished_at: '2020-01-01', progress_pages: 300 }],
    };
    const repeated = library(read);
    const sameDay = library(read);
    const reread = library(read);

    const skipped = await run(
      logToHardcover(repeated.deps, BOOK, { reading: { finished: true }, ...PAST }),
    );
    const sentBefore = await run(
      logToHardcover(sameDay.deps, BOOK, {
        reading: { finished: true },
        date: '2020-01-01',
        reread: true,
      }),
    );
    await run(
      logToHardcover(reread.deps, BOOK, { reading: { finished: true }, ...PAST, reread: true }),
    );

    expect(skipped).toMatchObject({ success: { status: 'skipped' } });
    expect(sentBefore).toMatchObject({ success: { status: 'skipped' } });
    expect([...repeated.mutations, ...sameDay.mutations]).toEqual([]);
    expect(reread.mutations).toEqual([
      {
        name: 'insert_user_book_read',
        variables: { userBookId: 456, read: { finished_at: '2024-03-09', action_at: PAST.at } },
      },
    ]);
  });
});

describe('logToHardcover — page reached', () => {
  test('a page starts a read when needed, lands on the open read, and page 0 on a Read book opens a reread', async () => {
    const absent = library(null);
    await run(
      logToHardcover(absent.deps, BOOK, { reading: { finished: false, page: 42 }, ...PAST }),
    );
    expect(absent.mutations).toEqual([
      {
        name: 'insert_user_book',
        variables: {
          object: { book_id: 427578, status_id: 2, user_date: '2024-03-09', action_at: PAST.at },
        },
      },
      {
        name: 'update_user_book_read',
        variables: { id: 77, object: { progress_pages: 42, action_at: PAST.at } },
      },
    ]);

    const reading = library({
      id: 456,
      status_id: 2,
      user_book_reads: [{ id: 12, finished_at: null, progress_pages: 140 }],
    });
    await run(
      logToHardcover(reading.deps, BOOK, {
        reading: { finished: false, page: 142 },
        date: '2026-11-12',
      }),
    );
    expect(reading.mutations).toEqual([
      { name: 'update_user_book_read', variables: { id: 12, object: { progress_pages: 142 } } },
    ]);

    const finished = library({
      id: 456,
      status_id: 3,
      user_book_reads: [
        { id: 12, finished_at: '2020-01-01', progress_pages: 300 },
        { id: 11, finished_at: null, progress_pages: null },
      ],
    });
    await run(
      logToHardcover(finished.deps, BOOK, {
        reading: { finished: false, page: 0 },
        date: '2026-11-12',
      }),
    );
    expect(finished.mutations).toEqual([
      {
        name: 'update_user_book',
        variables: { id: 456, object: { status_id: 2, user_date: '2026-11-12' } },
      },
    ]);
  });
});

describe('refusals', () => {
  test('a mutation error fails the write, and no Hardcover id or a failed library read sends nothing', async () => {
    const errored = library(null, { mutationError: 'Book not found' });
    const result = await run(
      logToHardcover(errored.deps, BOOK, { reading: { finished: true }, ...PAST }),
    );
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { _tag: 'ProviderNetworkError', retryable: false },
    });

    const noId = library(null);
    const unmapped = await run(
      logToHardcover(
        noId.deps,
        { ...BOOK, externalIds: {} },
        { reading: { finished: true }, ...PAST },
      ),
    );
    expect(unmapped._tag).toBe('Failure');
    expect(noId.mutations).toEqual([]);

    const unread = library(null, { readFails: true });
    const added = await run(addToHardcoverReadingList(unread.deps, BOOK));
    const removed = await run(removeFromHardcoverReadingList(unread.deps, BOOK));
    expect([added._tag, removed._tag]).toEqual(['Failure', 'Failure']);
    expect(unread.mutations).toEqual([]);
  });
});

describe('editHardcoverJournalDate', () => {
  test('sends only the new action_at for the journal id, and an errors array fails the write', async () => {
    const sent: unknown[] = [];
    const journal = (answer: unknown): HardcoverDeps => ({
      ...library(null).deps,
      fetch: async (_input, init) => {
        sent.push(JSON.parse(String(init?.body)).variables);
        return Response.json({ data: { update_reading_journal: answer } });
      },
    });

    const saved = await run(editHardcoverJournalDate(journal({ errors: [], id: 55 }), 55, PAST.at));
    expect(saved).toMatchObject({ _tag: 'Success', success: { status: 'ok' } });
    expect(sent).toEqual([{ id: 55, object: { action_at: PAST.at } }]);

    const refused = await run(
      editHardcoverJournalDate(journal({ errors: ['Not yours'], id: null }), 55, PAST.at),
    );
    expect(refused).toMatchObject({
      _tag: 'Failure',
      failure: { _tag: 'ProviderNetworkError', retryable: false },
    });
  });
});

describe('the reading list', () => {
  test('Want to Read is added only for a book not in the library, and removed only when bare', async () => {
    const absent = library(null);
    const reading = library({ id: 456, status_id: 2, user_book_reads: [] });

    await run(addToHardcoverReadingList(absent.deps, BOOK));
    const refused = await run(addToHardcoverReadingList(reading.deps, BOOK));

    expect(absent.mutations).toEqual([
      { name: 'insert_user_book', variables: { object: { book_id: 427578, status_id: 1 } } },
    ]);
    expect(refused).toMatchObject({
      success: { status: 'skipped', reason: 'Hardcover already tracks this as Currently Reading' },
    });
    expect(reading.mutations).toEqual([]);

    const bare = library({ id: 456, status_id: 1, user_book_reads: [] });
    const rated = library({ id: 456, status_id: 1, rating: 4.5, user_book_reads: [] });
    const read = library({
      id: 456,
      status_id: 3,
      user_book_reads: [{ id: 12, finished_at: '2020-01-01', progress_pages: 300 }],
    });

    await run(removeFromHardcoverReadingList(bare.deps, BOOK));
    const keptRating = await run(removeFromHardcoverReadingList(rated.deps, BOOK));
    const keptRead = await run(removeFromHardcoverReadingList(read.deps, BOOK));

    expect(bare.mutations).toEqual([{ name: 'delete_user_book', variables: { id: 456 } }]);
    expect(keptRating).toMatchObject({ success: { status: 'skipped' } });
    expect(keptRead).toMatchObject({
      success: { status: 'skipped', reason: 'Hardcover tracks this as Read' },
    });
    expect([...rated.mutations, ...read.mutations]).toEqual([]);
  });
});

describe('pause and drop', () => {
  test('a book in progress changes only its status, and a Read book is a skip', async () => {
    const reading = library({
      id: 456,
      status_id: 2,
      user_book_reads: [{ id: 12, finished_at: null, progress_pages: 140 }],
    });
    const read = library({
      id: 456,
      status_id: 3,
      user_book_reads: [{ id: 12, finished_at: '2020-01-01', progress_pages: 300 }],
    });

    await run(setHardcoverTrackingStatus(reading.deps, BOOK, 'dropped'));
    const skipped = await run(setHardcoverTrackingStatus(read.deps, BOOK, 'paused'));

    expect(reading.mutations).toEqual([
      { name: 'update_user_book', variables: { id: 456, object: { status_id: 5 } } },
    ]);
    expect(skipped).toMatchObject({
      success: { status: 'skipped', reason: 'Hardcover tracks this as Read' },
    });
    expect(read.mutations).toEqual([]);
  });
});

test('a Hardcover refusal is permanent', async () => {
  const errored = library(null, { mutationError: 'Book not found' });
  const result = await run(
    logToHardcover(errored.deps, BOOK, { reading: { finished: true }, ...PAST }),
  );
  expect(result._tag === 'Failure' && transientKind(result.failure)).toBeUndefined();
});
