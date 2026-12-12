import { beforeEach, expect, mock, test } from 'bun:test';


const store = new Map<string, string>();
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => store.get(key),
    set: (key: string, value: string) => store.set(key, value),
    remove: (key: string) => store.delete(key),
    getAllKeys: () => [...store.keys()],
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));
mock.module('@/lib/http/client', () => ({
  httpFetch: async () => new Response('{}'),
}));
mock.module('react-native', () => ({
  Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web },
}));

const { mediaDetailsDeps } = await import('@/lib/core/media-details');
const { QueryClient } = await import('@tanstack/react-query');
const { appEnv } = await import('@/state/env');
const env = appEnv(new QueryClient());
const { setProviderClientId, clearProviderClientId } = await import('@/state/session/tokens');

beforeEach(() => {
  store.clear();
  clearProviderClientId('trakt');
});

test('mediaDetailsDeps passes a Trakt leg only when a BYO Trakt client id is stored', () => {
  expect(mediaDetailsDeps(env).trakt).toBeNull();
  setProviderClientId('trakt', 'byo-cid');
  expect(mediaDetailsDeps(env).trakt).not.toBeNull();
});
