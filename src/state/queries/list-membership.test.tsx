import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, expect, mock, spyOn, test } from 'bun:test';
import * as Effect from 'effect/Effect';
import type { ReactNode } from 'react';

import { Provider } from '@/lib/providers/types';
import type { ListEditTarget } from './list-membership';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
mock.module('react-native', () => ({ Platform: { OS: 'web' } }));
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: () => undefined,
    getAllKeys: () => [],
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));
mock.module('@/lib/http/client', () => ({
  httpFetch: () => Promise.reject(new Error('No network')),
}));
const hardcoverWrites = await import('@/lib/providers/hardcover/list-writes');
mock.module('@/lib/providers/hardcover/list-writes', () => ({
  ...hardcoverWrites,
  updateHardcoverList: () => Effect.succeed({ id: '1', name: 'New title' }),
}));
const serializdLists = await import('@/lib/providers/serializd/lists');
const readLiked = mock(() => Effect.runPromise(Effect.succeed(false)));
const upstream = mock(() => Promise.resolve());
mock.module('@/lib/providers/serializd/lists', () => ({
  ...serializdLists,
  deleteSerializdList: () => Effect.promise(upstream),
  getSerializdListLiked: () => Effect.promise(readLiked),
  setSerializdListLiked: () => Effect.promise(upstream),
}));
const { serializdQueryKeys } = await import('@/lib/core/query-keys');
const { act, renderHook, waitFor } = await import('@testing-library/react');
const { useDeleteList, useRenameList } = await import('./list-membership');
const { useSerializdListLike } = await import('./serializd');

test('a Hardcover rename still confirms when its refreshed title changes its URL', async () => {
  const client = new QueryClient();
  const invalidation = Promise.withResolvers<void>();
  const invalidate = spyOn(client, 'invalidateQueries').mockImplementation(
    () => invalidation.promise,
  );
  const confirmed = mock(() => {});
  const target: ListEditTarget = {
    provider: Provider.Hardcover,
    id: '1',
    username: 'reader',
    title: 'Old title',
    url: 'https://hardcover.app/@reader/lists/old-title',
  };
  const view = renderHook(({ current }: { current: ListEditTarget }) => useRenameList(current), {
    initialProps: { current: { ...target } },
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  try {
    act(() => view.result.current.mutate({ name: 'New title' }, { onSuccess: confirmed }));
    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    view.rerender({
      current: {
        ...target,
        title: 'New title',
        url: 'https://hardcover.app/@reader/lists/new-title',
      },
    });
    await act(async () => invalidation.resolve());
    await waitFor(() => expect(confirmed).toHaveBeenCalledTimes(1));
  } finally {
    await act(async () => view.unmount());
    invalidate.mockRestore();
    client.clear();
  }
});

function render<T>(client: QueryClient, hook: () => T) {
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

test('a delete keeps the open list until the index refetches, and a failed one marks it stale', async () => {
  const client = new QueryClient();
  const refetched = Promise.withResolvers<void>();
  const invalidate = spyOn(client, 'invalidateQueries').mockImplementation(() => refetched.promise);
  const detail = serializdQueryKeys.list('reader', '42');
  client.setQueryData(detail, {});
  const view = render(client, () =>
    useDeleteList({
      provider: Provider.Serializd,
      id: '42',
      username: 'reader',
      title: 'Pilots',
      url: 'https://www.serializd.com/list/42',
    }),
  );
  const index = { queryKey: serializdQueryKeys.listsRoot() };
  try {
    upstream.mockRejectedValueOnce(new Error('Timed out'));
    act(() => view.result.current.mutate());
    await waitFor(() => expect(view.result.current.isError).toBe(true));
    expect(invalidate.mock.calls).toEqual([[{ queryKey: detail }], [index]]);
    expect(client.getQueryData(detail)).toBeDefined();

    const confirmed = mock(() => {});
    act(() => view.result.current.mutate(undefined, { onSuccess: confirmed }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(3));
    expect(invalidate.mock.lastCall).toEqual([index]);
    expect(client.getQueryData(detail)).toBeDefined();
    await act(async () => refetched.resolve());
    await waitFor(() => expect(confirmed).toHaveBeenCalledTimes(1));
    expect(client.getQueryData(detail)).toBeUndefined();
  } finally {
    await act(async () => view.unmount());
    client.clear();
  }
});

test('an unconfirmed like goes unknown until a recheck, and refreshes Liked Lists', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const liked = serializdQueryKeys.lists('reader', 'liked');
  client.setQueryData(liked, {});
  const view = render(client, () => useSerializdListLike('reader', '42'));
  try {
    await waitFor(() => expect(view.result.current.liked).toBe(false));
    upstream.mockRejectedValueOnce(new Error('Timed out'));
    readLiked.mockRejectedValueOnce(new Error('Timed out'));
    await act(() => view.result.current.setLiked(true).catch(() => {}));
    await waitFor(() =>
      expect(view.result.current).toMatchObject({ liked: undefined, isPending: false }),
    );
    expect(client.getQueryState(liked)?.isInvalidated).toBe(true);

    readLiked.mockResolvedValueOnce(true);
    await act(() => view.result.current.recheck());
    await waitFor(() => expect(view.result.current.liked).toBe(true));
  } finally {
    await act(async () => view.unmount());
    client.clear();
  }
});
