import { afterAll, beforeEach, expect, mock, test } from 'bun:test';

mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: () => undefined,
    set() {},
    remove() {},
    getAllKeys: () => [],
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));
mock.module('react-native', () => ({
  Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web },
}));
mock.module('@/lib/http/client', () => ({ httpFetch: async () => new Response('{}') }));

const bridge = await import('@/lib/providers/letterboxd/userscript-bridge/index');
let script: 'missing' | 'ready' | 'late' = 'missing';
let scriptReads = 0;
mock.module('@/lib/providers/letterboxd/userscript-bridge', () => ({
  ...bridge,
  readWithLetterboxdUserscript: () => {
    scriptReads++;
    return script === 'ready' || (script === 'late' && scriptReads > 1)
      ? Promise.resolve(new Response('from the script'))
      : undefined;
  },
}));
const { letterboxdWebProxyFetch } = await import('./deps');

const realFetch = globalThis.fetch;
let relayed: string[] = [];
beforeEach(() => {
  scriptReads = 0;
  relayed = [];
  globalThis.fetch = (async (url: string) => {
    relayed.push(url);
    return Response.json({ error: 'upstream challenged' }, { status: 502 });
  }) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

test('a web read uses the script when it is there, even if it attaches during the relay, and else reports the challenge', async () => {
  const read = async () => {
    const response = await letterboxdWebProxyFetch('https://letterboxd.com/gian/lists/');
    return [response.status, relayed.length];
  };
  script = 'ready';
  expect(await read()).toEqual([200, 0]);
  script = 'late';
  scriptReads = 0;
  expect(await read()).toEqual([200, 1]);
  script = 'missing';
  expect(await read()).toEqual([502, 2]);
  expect(relayed[0]).toBe('/api/letterboxd/gian/lists/');
  expect(letterboxdWebProxyFetch('https://evil.test/gian/lists/')).rejects.toThrow('unexpected');
});
