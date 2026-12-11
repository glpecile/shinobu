import { describe, expect, mock, test } from 'bun:test';

import type { UpNextInputs } from '@/features/up-next/types';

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
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));

const { refreshNotifications } = await import('./refresh');
type RefreshNotificationsDeps = Parameters<typeof refreshNotifications>[0];

const EMPTY_INPUTS: UpNextInputs = {
  progress: [],
  calendar: [],
  releases: [],
  anilist: [],
  errors: [],
};

function makeDeps(overrides: Partial<RefreshNotificationsDeps> = {}) {
  const calls = { gather: 0, schedule: 0 };
  let throttled = false;
  const deps: RefreshNotificationsDeps = {
    isEnabled: () => true,
    mutedKinds: () => new Set(),
    isWeb: () => false,
    gatherInputs: async () => {
      calls.gather += 1;
      return EMPTY_INPUTS;
    },
    schedule: async () => {
      calls.schedule += 1;
      return 'replaced';
    },
    now: () => new Date('2026-07-23T12:00:00.000Z'),
    throttle: {
      isThrottled: () => throttled,
      record: () => {
        throttled = true;
      },
    },
    ...overrides,
  };
  return { deps, calls };
}

describe('refreshNotifications', () => {
  test('never schedules when off, on web, turned off mid-gather, or after a failed empty gather', async () => {
    const off = makeDeps({ isEnabled: () => false });
    await refreshNotifications(off.deps);
    expect(off.calls.gather).toBe(0);

    const web = makeDeps({ isWeb: () => true });
    await refreshNotifications(web.deps);
    expect(web.calls.gather).toBe(0);

    let enabled = true;
    const toggled = makeDeps({
      isEnabled: () => enabled,
      gatherInputs: async () => {
        enabled = false;
        return EMPTY_INPUTS;
      },
    });
    await refreshNotifications(toggled.deps, { throttle: false });
    expect(toggled.calls.schedule).toBe(0);

    const failed = makeDeps({
      gatherInputs: async () => ({
        ...EMPTY_INPUTS,
        errors: [{ provider: 'trakt', message: 'offline' }],
      }),
    });
    await refreshNotifications(failed.deps, { throttle: false });
    expect(failed.calls.schedule).toBe(0);
  });

  test('foreground triggers within the throttle window run once; the background path bypasses it', async () => {
    const foreground = makeDeps();
    await refreshNotifications(foreground.deps);
    await refreshNotifications(foreground.deps);
    expect(foreground.calls.gather).toBe(1);
    expect(foreground.calls.schedule).toBe(1);

    const background = makeDeps();
    await refreshNotifications(background.deps, { throttle: false });
    await refreshNotifications(background.deps, { throttle: false });
    expect(background.calls.gather).toBe(2);
  });
});
