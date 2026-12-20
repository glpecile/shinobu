import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

import type { NormalizedMediaItem } from '@/types/media';

GlobalRegistrator.register();
notifyManager.setScheduler(queueMicrotask);
afterAll(() => GlobalRegistrator.unregister());

const store = new Map<string, string>();
mock.module('react-native-mmkv', () => ({
  createMMKV: ({ id }: { id: string }) => ({
    getString: (key: string) => store.get(`${id}/${key}`),
    set: (key: string, value: string) => store.set(`${id}/${key}`, value),
    remove: (key: string) => store.delete(`${id}/${key}`),
    getAllKeys: () =>
      [...store.keys()].flatMap((key) =>
        key.startsWith(`${id}/`) ? [key.slice(id.length + 1)] : [],
      ),
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));
mock.module('react-native', () => ({
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios },
}));
let respond: (url: string, method: string) => Promise<Response>;
mock.module('@/lib/http/client', () => ({
  httpFetch: (input: RequestInfo | URL, init?: RequestInit) =>
    respond(String(input), init?.method ?? 'GET'),
}));

const { act, cleanup, renderHook } = await import('@testing-library/react');
const { useLogMedia } = await import('./use-log-media');
const { discardPendingLog, pendingLogs, queuePendingLog } = await import('./pending-logs');
const { clearProviderSession, setProviderClientId, setProviderClientSecret, setProviderSession } =
  await import('@/state/session/tokens');

const film: NormalizedMediaItem = {
  id: 'trakt-1',
  title: 'Inception',
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '',
  externalIds: { trakt: 1, tmdb: 27205 },
};

/** Trakt with a gate on the history read and on the post. A post lands when its gate opens. */
function trakt() {
  const reading = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  const posting = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Response>();
  const server = { posts: 0, landed: false, reading, read, posting, answer };
  respond = async (url, method) => {
    if (method === 'POST' && url.includes('/sync/history')) {
      server.posts += 1;
      posting.resolve();
      return answer.promise.finally(() => {
        server.landed = true;
      });
    }
    if (url.includes('/sync/watched/movies')) {
      reading.resolve();
      await read.promise;
      return Response.json(
        server.landed
          ? [
              {
                plays: 1,
                last_watched_at: '2026-11-01T00:00:00.000Z',
                last_updated_at: '2026-11-01T00:00:00.000Z',
                movie: { title: 'Inception', year: 2010, ids: { trakt: 1, tmdb: 27205 } },
              },
            ]
          : [],
      );
    }
    return new Response('{}');
  };
  return server;
}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = () => renderHook(() => useLogMedia(), { wrapper }).result.current.mutateAsync;
  const [log, send] = [hook(), hook()];
  queuePendingLog({ item: film }, ['trakt'], 'unsent');
  const [record] = pendingLogs();
  const replay = () =>
    send({
      ...record.variables,
      providers: ['trakt'],
      retryOf: { rewatch: false, unsent: ['trakt'], unanswered: [] },
      replay: record.id,
    });
  return { id: record.id, log, replay };
}

beforeEach(() => {
  store.clear();
  setProviderSession('trakt', { accessToken: 'tok' });
  setProviderClientId('trakt', 'cid');
  setProviderClientSecret('trakt', 'secret');
});
afterEach(cleanup);

test('a log discarded while its replay reads the watch state is not sent', async () => {
  const server = trakt();
  const { id, replay } = setup();

  await act(async () => {
    const replayed = replay();
    await server.reading.promise;
    discardPendingLog(id);
    server.answer.resolve(Response.json({ added: { movies: 1, episodes: 0 } }));
    server.read.resolve();
    expect((await replayed).outcomes).toEqual([]);
  });

  expect(server.posts).toBe(0);
});

test('a manual log waits for the replay of the same watch, then finds it logged', async () => {
  const server = trakt();
  const { log, replay } = setup();

  await act(async () => {
    server.read.resolve();
    const replayed = replay();
    await server.posting.promise;
    const manual = log({ item: film });
    for (let turn = 0; pendingLogs().length > 0 && turn < 100; turn++) await Bun.sleep(0);
    expect(pendingLogs()).toEqual([]);
    server.answer.reject(new TypeError('Network request failed'));
    await replayed;
    expect((await manual).skipped).toEqual(['trakt']);
  });

  expect(server.posts).toBe(1);
  expect(pendingLogs()).toEqual([]);
});

test('a disconnect during replay planning stops the write', async () => {
  const server = trakt();
  const { replay } = setup();
  await act(async () => {
    const replayed = replay();
    await server.reading.promise;
    clearProviderSession('trakt');
    server.answer.resolve(Response.json({ added: { movies: 1, episodes: 0 } }));
    server.read.resolve();
    await replayed;
  });
  expect(server.posts).toBe(0);
  expect(pendingLogs()[0]?.legs.trakt?.state).toBe('failed');
});
