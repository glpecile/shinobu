import { beforeEach, expect, mock, test } from 'bun:test';

// react-native-mmkv is a native module that can't load under bun — back the
// session store with an in-memory Map so the connect/disconnect flow is testable.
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

const { connectSerializd, getSerializdSession, getSerializdUsername } = await import('./serializd');
const { getProviderSession, onProviderConnected } = await import('./tokens');

beforeEach(() => store.clear());

test('connectSerializd stores a complete session and announces only a first connect', () => {
  const connected: string[] = [];
  onProviderConnected((id) => connected.push(id));
  connectSerializd({ accessToken: 'tok-1', username: 'gian' });
  expect(getProviderSession('serializd')).toMatchObject({
    accessToken: 'tok-1',
    username: 'gian',
  });
  expect(getSerializdUsername()).toBe('gian');
  expect(getSerializdSession()).toEqual({ accessToken: 'tok-1', username: 'gian' });
  connectSerializd({ accessToken: 'tok-2', username: 'gian' });
  expect(connected).toEqual(['serializd']);

  connectSerializd({ accessToken: '', username: 'gian' });
  expect(getSerializdSession()).toBeNull();
});
