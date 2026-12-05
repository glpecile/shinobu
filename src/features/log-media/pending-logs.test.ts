import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

// Import-time stub: MMKV doesn't load under bun. API-identical to the other
// suites' stubs, because `mock.module` is process-wide
// (docs/solutions/bun-mock-module-leaks-across-suites.md).
const store = new Map<string, string>();
const storageIds: unknown[] = [];
mock.module('react-native-mmkv', () => ({
  createMMKV: (config: { id?: unknown }) => {
    storageIds.push(config.id);
    return {
      getString: (key: string) => store.get(key),
      set: (key: string, value: string) => store.set(key, value),
      remove: (key: string) => store.delete(key),
      getAllKeys: () => [...store.keys()],
      addOnValueChangedListener: () => ({ remove() {} }),
    };
  },
}));

// The store never touches storage during a server render, which is what bun looks like.
(globalThis as { window?: unknown }).window ??= globalThis;

const {
  beginReplay,
  checkLegs,
  discardPendingLog,
  pendingLogs,
  pendingOutcomes,
  queuePendingLog,
  retryPendingLog,
  sendablePendingLog,
  settleLeg,
  settleReplay,
  subscribePendingLogs,
  takePendingLegs,
  usePendingLogs,
  MAX_PENDING_LOGS,
} = await import('./pending-logs');
const { setProviderSession, clearProviderSession, providerSessionEpoch } =
  await import('@/state/session/tokens');
type PendingLog = import('./pending-logs').PendingLog;

// The web build listens for other tabs' writes; the platform is read once, when storage opens.
const platform = process.env.EXPO_OS;
process.env.EXPO_OS = 'web';
pendingLogs();
if (platform == null) delete process.env.EXPO_OS;
else process.env.EXPO_OS = platform;

const item: NormalizedMediaItem = {
  id: 'trakt-1',
  title: 'Frieren',
  coverImage: '',
  type: 'TV',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '',
  externalIds: { trakt: 1 },
};
const episode5 = { item, episodes: [{ season: 1, number: 5 }] };
const NOW = Date.UTC(2026, 10, 24);
const DAY = 24 * 60 * 60_000;

beforeEach(() => {
  for (const record of pendingLogs()) discardPendingLog(record.id);
  clearProviderSession('trakt');
  clearProviderSession('simkl');
});

const onlyId = () => pendingLogs()[0]?.id ?? '';
const legsOf = (record: PendingLog | undefined) => record?.legs ?? {};

function storageEvent(key: string | null) {
  const event = new Event('storage');
  Object.defineProperty(event, 'key', { value: key });
  globalThis.dispatchEvent(event);
}

describe('storage', () => {
  test('persists records under the pending-logs store, and removes the key when none are left', () => {
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);

    expect(storageIds).toContain('pending-logs');
    expect(JSON.parse(store.get('records') ?? '[]')).toEqual(pendingLogs());

    discardPendingLog(onlyId());

    expect(store.has('records')).toBe(false);
    expect(pendingLogs()).toEqual([]);
  });

  test('a record with no legs left is not kept', () => {
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
    takePendingLegs(episode5, ['trakt']);

    expect(pendingLogs()).toEqual([]);
  });

  test('another tab’s write to this store reloads the records; other keys do not', () => {
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
    const saved = store.get('records') ?? '';
    store.delete('records');

    storageEvent('session.trakt');
    expect(pendingLogs()).toHaveLength(1);
    storageEvent('pending-logs\\records');
    expect(pendingLogs()).toEqual([]);

    store.set('records', saved);
    storageEvent(null);
    expect(pendingLogs()).toHaveLength(1);
  });

  test('a corrupt store reads as empty', () => {
    store.set('records', '{not json');
    storageEvent(null);

    expect(pendingLogs()).toEqual([]);
  });

  test('subscribers hear changes until they unsubscribe, and nothing for a no-op', () => {
    let calls = 0;
    const unsubscribe = subscribePendingLogs(() => {
      calls += 1;
    });
    discardPendingLog('missing');
    expect(calls).toBe(0);
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
    expect(calls).toBe(1);
    unsubscribe();
    discardPendingLog(onlyId());
    expect(calls).toBe(1);
  });

  test('a server render sees no pending logs', async () => {
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
    const { createElement } = await import('react');
    const { renderToString } = await import('react-dom/server');
    function Count() {
      return createElement('span', null, usePendingLogs().length);
    }

    expect(renderToString(createElement(Count))).toBe('<span>0</span>');
  });
});

describe('takePendingLegs', () => {
  test('takes only the asked providers of the same watch, and reports the ones that may have landed', () => {
    const firstSend = { at: NOW, backdate: NOW };
    queuePendingLog(episode5, ['trakt', 'simkl', 'anilist'], 'uncertain', NOW, firstSend);
    queuePendingLog({ item, episodes: [{ season: 1, number: 6 }] }, ['trakt'], 'uncertain', NOW);
    queuePendingLog({ ...episode5, item: { ...item, id: 'trakt-2' } }, ['trakt'], 'uncertain', NOW);

    expect(takePendingLegs(episode5, ['trakt', 'simkl'])).toEqual({
      maybeLanded: ['trakt', 'simkl'],
      firstSend,
    });
    expect(pendingLogs().map((record) => Object.keys(record.legs))).toEqual([
      ['anilist'],
      ['trakt'],
      ['trakt'],
    ]);
  });

  test('a failed leg may have landed only when it was sent; an unsent leg never did', () => {
    queuePendingLog(episode5, ['trakt', 'simkl', 'anilist'], 'unsent', NOW, {
      at: NOW,
      backdate: NOW,
    });
    const id = onlyId();
    settleReplay(id, beginReplay(id, ['trakt', 'simkl'], NOW), [
      { provider: 'trakt', status: 'error', message: 'boom' },
      {
        provider: 'simkl',
        status: 'error',
        message: 'timeout',
        transient: 'network',
      },
    ]);

    expect(takePendingLegs(episode5, ['trakt', 'simkl', 'anilist']).maybeLanded).toEqual(['simkl']);
  });

  test('a leg that may have landed at an unrecorded time leaves the first send unknown', () => {
    queuePendingLog(episode5, ['simkl'], 'uncertain', NOW);
    queuePendingLog(episode5, ['trakt'], 'uncertain', NOW, {
      at: NOW,
      backdate: NOW,
    });
    expect(takePendingLegs(episode5, ['trakt', 'simkl'])).toEqual({
      maybeLanded: ['simkl', 'trakt'],
      firstSend: undefined,
    });
  });
});

describe('queuePendingLog', () => {
  test('saves each provider’s leg under its current session, and keeps records apart', () => {
    setProviderSession('trakt', { accessToken: 'tok' });
    expect(queuePendingLog(episode5, ['trakt', 'simkl'], 'unsent', NOW)).toBe(true);
    queuePendingLog({ item, episodes: [{ season: 1, number: 6 }] }, ['trakt'], 'unsent', NOW);

    expect(pendingLogs()[0]?.legs).toEqual({
      trakt: { state: 'unsent', epoch: providerSessionEpoch('trakt') ?? -1 },
      simkl: { state: 'unsent', epoch: 0 },
    });
    discardPendingLog(onlyId());
    expect(pendingLogs()).toHaveLength(1);
  });

  test('a retry with no unanswered target queues every leg as given', () => {
    queuePendingLog({ ...episode5, retryOf: { rewatch: false } }, ['trakt'], 'unsent', NOW);

    expect(pendingLogs()[0]?.legs.trakt).toMatchObject({ state: 'unsent' });
  });

  test('taking over a leg sent at an unrecorded time leaves the first send unknown', () => {
    queuePendingLog(episode5, ['simkl'], 'uncertain', NOW);
    queuePendingLog(episode5, ['simkl'], 'unsent', NOW, { at: NOW, backdate: NOW });

    expect(pendingLogs()[0]?.legs.simkl).toMatchObject({ state: 'uncertain' });
    expect(pendingLogs()[0]?.firstSend).toBeUndefined();
  });

  test('refuses a log past the limit', () => {
    for (let index = 0; index < MAX_PENDING_LOGS - 1; index += 1) {
      queuePendingLog(
        { item, episodes: [{ season: 1, number: 100 + index }] },
        ['trakt'],
        'unsent',
        NOW,
      );
    }
    expect(queuePendingLog(episode5, ['trakt'], 'unsent', NOW)).toBe(true);
    expect(queuePendingLog({ item }, ['trakt'], 'unsent', NOW)).toBe(false);
    expect(pendingLogs()).toHaveLength(MAX_PENDING_LOGS);
  });

  test('a retried leg whose first send went unrecorded leaves the first send unknown', () => {
    queuePendingLog(
      { ...episode5, retryOf: { rewatch: false, unanswered: ['trakt'] } },
      ['trakt'],
      'unsent',
      NOW,
      { at: NOW, backdate: NOW },
    );
    queuePendingLog(
      { item, retryOf: { rewatch: false, unanswered: ['simkl'] } },
      ['trakt'],
      'unsent',
      NOW,
      { at: NOW, backdate: NOW },
    );

    expect(pendingLogs().map((record) => record.firstSend)).toEqual([
      undefined,
      { at: NOW, backdate: NOW },
    ]);
  });

  test('pins the watch time, so a replay days later keeps the day it was watched', () => {
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);

    expect(pendingLogs()[0]?.variables.watchedAt).toBe(new Date(NOW).toISOString());
  });

  test('the same watch queued twice is one record, and a leg that may have landed stays uncertain', () => {
    const firstSend = { at: NOW - 1, backdate: NOW - DAY };
    queuePendingLog(episode5, ['trakt', 'simkl'], 'uncertain', NOW, firstSend);
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW + 1);

    expect(
      pendingLogs().map((record) =>
        Object.entries(record.legs).map(([id, leg]) => [id, leg.state]),
      ),
    ).toEqual([[['simkl', 'uncertain']], [['trakt', 'uncertain']]]);
    expect(pendingLogs()[1]?.firstSend).toEqual(firstSend);
  });

  test('an offline retry queues a leg its last try sent with no answer as uncertain, keeping the first send', () => {
    const firstSend = { at: NOW - 1, backdate: NOW - DAY };
    queuePendingLog(
      {
        ...episode5,
        retryOf: { rewatch: false, unanswered: ['serializd'], firstSend },
      },
      ['serializd', 'trakt'],
      'unsent',
      NOW,
    );

    expect(
      Object.entries(pendingLogs()[0]?.legs ?? {}).map(([id, leg]) => [id, leg.state]),
    ).toEqual([
      ['serializd', 'uncertain'],
      ['trakt', 'unsent'],
    ]);
    expect(pendingLogs()[0]?.firstSend).toEqual(firstSend);
  });
});

describe('beginReplay', () => {
  test('marks the waiting legs it sends as uncertain and returns their prior state', () => {
    queuePendingLog(episode5, ['trakt', 'simkl', 'anilist'], 'unsent', NOW);
    const id = onlyId();
    settleReplay(id, beginReplay(id, ['anilist'], NOW), [
      { provider: 'anilist', status: 'error', message: 'no entry' },
    ]);

    expect(beginReplay(id, ['trakt', 'anilist', 'serializd'], NOW)).toEqual({
      trakt: { state: 'unsent', epoch: 0 },
    });
    expect(legsOf(pendingLogs()[0])).toEqual({
      trakt: { state: 'uncertain', epoch: 0 },
      simkl: { state: 'unsent', epoch: 0 },
      anilist: { state: 'failed', message: 'no entry', sent: false },
    });
  });

  test('sending nothing stamps no first send', () => {
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
    beginReplay(onlyId(), ['simkl'], NOW + 1);

    expect(pendingLogs()[0]?.firstSend).toBeUndefined();
    expect(legsOf(pendingLogs()[0])).toEqual({
      trakt: { state: 'unsent', epoch: 0 },
    });
  });

  test('stamps the first send, and a later replay keeps it (plan 0124)', () => {
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
    const id = pendingLogs()[0]?.id ?? '';
    beginReplay(id, ['trakt'], NOW + 1);
    beginReplay(id, ['trakt'], NOW + 2);

    expect(pendingLogs()[0]?.firstSend).toEqual({ at: NOW + 1, backdate: NOW });
  });

  test('never stamps a log an earlier, unrecorded send may have landed', () => {
    queuePendingLog(episode5, ['simkl'], 'uncertain', NOW);
    queuePendingLog(episode5, ['simkl', 'trakt'], 'unsent', NOW);
    beginReplay(pendingLogs()[0]?.id ?? '', ['trakt'], NOW + 1);

    expect(pendingLogs()[0]?.firstSend).toBeUndefined();
  });
});

describe('checkLegs', () => {
  const record: PendingLog = {
    id: 'r1',
    queuedAt: NOW,
    variables: { ...episode5, watchedAt: new Date(NOW).toISOString() },
    legs: {
      trakt: { state: 'unsent', epoch: 7 },
      simkl: { state: 'uncertain', epoch: 7 },
    },
  };
  const states = (checked: PendingLog) => Object.values(checked.legs).map((leg) => leg.state);

  test('a leg under the session it was saved with is still sent', () => {
    expect(states(checkLegs(record, NOW + DAY, () => 7, ['trakt', 'simkl']))).toEqual([
      'unsent',
      'uncertain',
    ]);
  });

  test('a provider connected again since is never sent the old account’s log', () => {
    const checked = checkLegs(record, NOW + DAY, (id) => (id === 'trakt' ? 8 : 7), [
      'trakt',
      'simkl',
    ]);

    expect(states(checked)).toEqual(['failed', 'uncertain']);
  });

  test('a provider that cannot be used stops, and remembers that its write may have landed', () => {
    expect(checkLegs(record, NOW + DAY, () => 7, ['trakt']).legs.simkl).toMatchObject({
      state: 'failed',
      sent: true,
    });
  });

  test('a stopped leg tells the user why, in its provider’s name', () => {
    const messages = (checked: PendingLog) =>
      Object.values(checked.legs).map((leg) => (leg.state === 'failed' ? leg.message : leg.state));

    expect(messages(checkLegs(record, NOW + 8 * DAY, () => 7, []))).toEqual([
      'It waited more than 7 days for a connection, so it was not sent.',
      'It waited more than 7 days for a connection, so it was not sent.',
    ]);
    expect(messages(checkLegs(record, NOW, () => 8, []))).toEqual([
      'Trakt was disconnected or connected again after this log was saved.',
      'Simkl was disconnected or connected again after this log was saved.',
    ]);
    expect(messages(checkLegs(record, NOW, () => 7, []))).toEqual([
      'Trakt must be connected again before it can log.',
      'Simkl must be connected again before it can log.',
    ]);
    expect(checkLegs(record, NOW, () => 7, []).legs.trakt).toMatchObject({
      sent: false,
    });
  });

  test('a stopped leg stays as it was, and exactly 7 days is still in time', () => {
    const failed = {
      state: 'failed',
      message: 'no entry',
      sent: true,
    } as const;
    const checked = checkLegs(
      { ...record, legs: { ...record.legs, anilist: failed } },
      NOW + 7 * DAY,
      () => 7,
      ['trakt', 'simkl'],
    );

    expect(checked.legs).toEqual({ ...record.legs, anilist: failed });
  });

  test('a record older than 7 days is no longer sent', () => {
    expect(states(checkLegs(record, NOW + 8 * DAY, () => 7, ['trakt', 'simkl']))).toEqual([
      'failed',
      'failed',
    ]);
  });
});

describe('settleLeg', () => {
  const unsent = { state: 'unsent', epoch: 7 } as const;

  test('a logged or already-recorded leg leaves the queue', () => {
    expect(settleLeg('trakt', unsent, { provider: 'trakt', status: 'ok' })).toBeUndefined();
    expect(settleLeg('trakt', unsent, { provider: 'trakt', status: 'skipped' })).toBeUndefined();
  });

  test('a leg saved for later keeps waiting', () => {
    expect(settleLeg('trakt', unsent, { provider: 'trakt', status: 'queued' })).toEqual(unsent);
  });

  test('an answered error on a leg that may have landed remembers it was sent', () => {
    expect(
      settleLeg(
        'trakt',
        { state: 'uncertain', epoch: 7 },
        {
          provider: 'trakt',
          status: 'error',
          message: 'session expired',
        },
      ),
    ).toEqual({ state: 'failed', message: 'session expired', sent: true });
  });

  test('a refused write waits as it was', () => {
    expect(
      settleLeg('simkl', unsent, {
        provider: 'simkl',
        status: 'error',
        message: 'slow down',
        transient: 'rate-limit',
      }),
    ).toEqual(unsent);
  });

  test('an unanswered write is sent again only where a read can prove it did not land', () => {
    const lost = {
      status: 'error',
      message: 'timeout',
      transient: 'network',
    } as const;

    expect(settleLeg('trakt', unsent, { provider: 'trakt', ...lost })).toEqual({
      state: 'uncertain',
      epoch: 7,
    });
    expect(settleLeg('simkl', unsent, { provider: 'simkl', ...lost })).toEqual({
      state: 'failed',
      message: 'timeout',
      sent: true,
    });
  });

  test('an answered error, a reasoned skip and an unrouted provider stop with their reason', () => {
    expect(
      settleLeg('trakt', unsent, {
        provider: 'trakt',
        status: 'error',
        message: 'session expired',
      }),
    ).toEqual({ state: 'failed', message: 'session expired', sent: false });
    expect(
      settleLeg('anilist', unsent, {
        provider: 'anilist',
        status: 'skipped',
        reason: 'no entry',
      }),
    ).toEqual({ state: 'failed', message: 'no entry', sent: false });
    expect(settleLeg('anilist', unsent, undefined)).toEqual({
      state: 'failed',
      message: 'AniList has no match for this log.',
      sent: false,
    });
  });
});

describe('settleReplay', () => {
  test('each sent leg settles on its own outcome, and the rest wait', () => {
    queuePendingLog(episode5, ['trakt', 'simkl', 'anilist'], 'unsent', NOW);
    const id = onlyId();
    settleReplay(id, beginReplay(id, ['trakt', 'simkl'], NOW), [
      { provider: 'simkl', status: 'error', message: 'boom' },
      { provider: 'trakt', status: 'ok' },
    ]);

    expect(legsOf(pendingLogs()[0])).toEqual({
      simkl: { state: 'failed', message: 'boom', sent: false },
      anilist: { state: 'unsent', epoch: 0 },
    });
  });

  test('a record whose every leg landed leaves the queue', () => {
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
    const id = onlyId();
    settleReplay(id, beginReplay(id, ['trakt'], NOW), [{ provider: 'trakt', status: 'ok' }]);

    expect(pendingLogs()).toEqual([]);
  });
});

describe('sendablePendingLog', () => {
  test('splits the legs still to send by whether they may have landed', () => {
    setProviderSession('trakt', { accessToken: 'tok' });
    queuePendingLog(
      { ...episode5, retryOf: { rewatch: false, unanswered: ['trakt'] } },
      ['trakt', 'simkl'],
      'unsent',
      Date.now(),
    );
    queuePendingLog({ item }, ['trakt'], 'unsent', Date.now());
    const [first] = pendingLogs();

    expect(sendablePendingLog(first?.id ?? '', ['trakt'])).toEqual({
      record: pendingLogs()[0]!,
      unsent: [],
      uncertain: ['trakt'],
    });
    expect(pendingLogs()[0]?.legs.simkl).toMatchObject({ state: 'failed' });
    expect(pendingLogs()[1]?.legs.trakt).toEqual({
      state: 'unsent',
      epoch: providerSessionEpoch('trakt') ?? -1,
    });
    expect(sendablePendingLog(pendingLogs()[1]?.id ?? '', ['trakt'])?.unsent).toEqual(['trakt']);
  });

  test('a record with one leg of each kind still has something to send', () => {
    setProviderSession('trakt', { accessToken: 'tok' });
    setProviderSession('simkl', { accessToken: 'tok' });
    queuePendingLog(
      { ...episode5, retryOf: { rewatch: false, unanswered: ['simkl'] } },
      ['trakt', 'simkl'],
      'unsent',
      Date.now(),
    );

    expect(sendablePendingLog(onlyId(), ['trakt', 'simkl'])).toMatchObject({
      unsent: ['trakt'],
      uncertain: ['simkl'],
    });
  });

  test('is null for a record with nothing left to send, or no record at all', () => {
    queuePendingLog(episode5, ['simkl'], 'unsent', Date.now());

    expect(sendablePendingLog(onlyId(), [])).toBeNull();
    expect(sendablePendingLog('missing', ['simkl'])).toBeNull();
  });
});

describe('retryPendingLog', () => {
  test('sends a stopped leg again under the current session, as uncertain if it may have landed', () => {
    setProviderSession('trakt', { accessToken: 'tok' });
    queuePendingLog(
      { ...episode5, retryOf: { rewatch: false, unanswered: ['serializd'] } },
      ['trakt', 'simkl', 'anilist', 'serializd'],
      'unsent',
      NOW,
    );
    const id = onlyId();
    queuePendingLog({ item }, ['trakt'], 'unsent', NOW);
    const other = pendingLogs()[1];
    settleReplay(other?.id ?? '', beginReplay(other?.id ?? '', ['trakt'], NOW), [
      { provider: 'trakt', status: 'error', message: 'boom' },
    ]);
    settleReplay(id, beginReplay(id, ['trakt', 'simkl'], NOW), [
      { provider: 'trakt', status: 'skipped', reason: 'no match' },
      {
        provider: 'simkl',
        status: 'error',
        message: 'timeout',
        transient: 'network',
      },
    ]);
    retryPendingLog(id);

    expect(pendingLogs()[0]?.queuedAt).toBeGreaterThan(NOW);
    expect(legsOf(pendingLogs()[0])).toEqual({
      trakt: { state: 'unsent', epoch: providerSessionEpoch('trakt') ?? -1 },
      simkl: { state: 'uncertain', epoch: 0 },
      anilist: { state: 'unsent', epoch: 0 },
      serializd: { state: 'uncertain', epoch: 0 },
    });
    expect(pendingLogs()[1]?.legs.trakt).toMatchObject({ state: 'failed' });
  });
});

describe('pendingOutcomes', () => {
  test('a stopped leg reports its error, a waiting one reports queued', () => {
    expect(
      pendingOutcomes({
        id: 'r1',
        queuedAt: NOW,
        variables: { ...episode5, watchedAt: '' },
        legs: {
          trakt: { state: 'failed', message: 'no match', sent: false },
          simkl: { state: 'uncertain', epoch: 0 },
        },
      }),
    ).toEqual([
      { provider: 'trakt', status: 'error', message: 'no match' },
      { provider: 'simkl', status: 'queued' },
    ]);
  });
});
