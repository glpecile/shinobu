import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

// Import-time stub: MMKV doesn't load under bun. API-identical to the other
// suites' stubs, because `mock.module` is process-wide.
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
} = await import('./pending-logs');
const { setProviderSession, clearProviderSession, providerSessionEpoch } =
  await import('@/state/session/tokens');
type PendingLog = import('./pending-logs').PendingLog;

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

function clearQueue() {
  for (const record of pendingLogs()) discardPendingLog(record.id);
}

beforeEach(() => {
  clearQueue();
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
  test('persists under the pending-logs store, reloads on another tab’s write to it, and notifies until unsubscribed', () => {
    let calls = 0;
    const unsubscribe = subscribePendingLogs(() => {
      calls += 1;
    });
    discardPendingLog('missing');
    expect(calls).toBe(0);
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
    expect(calls).toBe(1);
    expect(storageIds).toContain('pending-logs');
    expect(JSON.parse(store.get('records') ?? '[]')).toEqual(pendingLogs());

    const saved = store.get('records') ?? '';
    store.delete('records');
    storageEvent('session.trakt');
    expect(pendingLogs()).toHaveLength(1);
    storageEvent('pending-logs\\records');
    expect(pendingLogs()).toEqual([]);
    store.set('records', saved);
    storageEvent(null);
    expect(pendingLogs()).toHaveLength(1);

    unsubscribe();
    const before = calls;
    discardPendingLog(onlyId());
    expect(calls).toBe(before);
    expect(store.has('records')).toBe(false);
    expect(pendingLogs()).toEqual([]);

    store.set('records', '{not json');
    storageEvent(null);
    expect(pendingLogs()).toEqual([]);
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

test('takePendingLegs takes only the asked providers of the same watch, and reports the ones that may have landed', () => {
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

  clearQueue();
  queuePendingLog(episode5, ['trakt', 'simkl', 'anilist'], 'unsent', NOW, {
    at: NOW,
    backdate: NOW,
  });
  const id = onlyId();
  settleReplay(id, beginReplay(id, ['trakt', 'simkl'], NOW), [
    { provider: 'trakt', status: 'error', message: 'boom' },
    { provider: 'simkl', status: 'error', message: 'timeout', transient: 'network' },
  ]);
  expect(takePendingLegs(episode5, ['trakt', 'simkl', 'anilist']).maybeLanded).toEqual(['simkl']);
});

describe('queuePendingLog', () => {
  test('saves each provider’s leg under its current session with the watch time pinned, and keeps records apart', () => {
    setProviderSession('trakt', { accessToken: 'tok' });
    expect(queuePendingLog(episode5, ['trakt', 'simkl'], 'unsent', NOW)).toBe(true);
    queuePendingLog({ item, episodes: [{ season: 1, number: 6 }] }, ['trakt'], 'unsent', NOW);

    expect(pendingLogs()[0]?.legs).toEqual({
      trakt: { state: 'unsent', epoch: providerSessionEpoch('trakt') ?? -1 },
      simkl: { state: 'unsent', epoch: 0 },
    });
    expect(pendingLogs()[0]?.variables.watchedAt).toBe(new Date(NOW).toISOString());
    discardPendingLog(onlyId());
    expect(pendingLogs()).toHaveLength(1);
  });

  test('an offline retry queues a leg its last try sent with no answer as uncertain, and the rest as given', () => {
    const firstSend = { at: NOW - 1, backdate: NOW - DAY };
    queuePendingLog(
      { ...episode5, retryOf: { rewatch: false, unanswered: ['serializd'], firstSend } },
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

    clearQueue();
    queuePendingLog({ ...episode5, retryOf: { rewatch: false } }, ['trakt'], 'unsent', NOW);
    expect(pendingLogs()[0]?.legs.trakt).toMatchObject({ state: 'unsent' });
  });

  test('the same watch queued twice is one record per leg, and a leg that may have landed stays uncertain', () => {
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
});

describe('first send', () => {
  test('the first replay that sends stamps it, and a later replay or one that sends nothing does not', () => {
    queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
    const id = onlyId();
    beginReplay(id, ['simkl'], NOW + 1);
    expect(pendingLogs()[0]?.firstSend).toBeUndefined();
    expect(legsOf(pendingLogs()[0])).toEqual({ trakt: { state: 'unsent', epoch: 0 } });

    beginReplay(id, ['trakt'], NOW + 1);
    beginReplay(id, ['trakt'], NOW + 2);
    expect(pendingLogs()[0]?.firstSend).toEqual({ at: NOW + 1, backdate: NOW });
  });

  test('stays unknown when an earlier send went unrecorded', () => {
    queuePendingLog(episode5, ['simkl'], 'uncertain', NOW);
    queuePendingLog(episode5, ['trakt'], 'uncertain', NOW, { at: NOW, backdate: NOW });
    expect(takePendingLegs(episode5, ['trakt', 'simkl'])).toEqual({
      maybeLanded: ['simkl', 'trakt'],
      firstSend: undefined,
    });

    clearQueue();
    queuePendingLog(episode5, ['simkl'], 'uncertain', NOW);
    queuePendingLog(episode5, ['simkl'], 'unsent', NOW, { at: NOW, backdate: NOW });
    expect(pendingLogs()[0]?.legs.simkl).toMatchObject({ state: 'uncertain' });
    expect(pendingLogs()[0]?.firstSend).toBeUndefined();

    clearQueue();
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

    clearQueue();
    queuePendingLog(episode5, ['simkl'], 'uncertain', NOW);
    queuePendingLog(episode5, ['simkl', 'trakt'], 'unsent', NOW);
    beginReplay(pendingLogs()[0]?.id ?? '', ['trakt'], NOW + 1);
    expect(pendingLogs()[0]?.firstSend).toBeUndefined();
  });
});

test('a replay marks the legs it sends uncertain, settles each on its own outcome, and drops a record once every leg landed', () => {
  queuePendingLog(episode5, ['trakt', 'simkl', 'anilist'], 'unsent', NOW);
  let id = onlyId();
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

  clearQueue();
  queuePendingLog(episode5, ['trakt', 'simkl', 'anilist'], 'unsent', NOW);
  id = onlyId();
  settleReplay(id, beginReplay(id, ['trakt', 'simkl'], NOW), [
    { provider: 'simkl', status: 'error', message: 'boom' },
    { provider: 'trakt', status: 'ok' },
  ]);
  expect(legsOf(pendingLogs()[0])).toEqual({
    simkl: { state: 'failed', message: 'boom', sent: false },
    anilist: { state: 'unsent', epoch: 0 },
  });

  clearQueue();
  queuePendingLog(episode5, ['trakt'], 'unsent', NOW);
  id = onlyId();
  settleReplay(id, beginReplay(id, ['trakt'], NOW), [{ provider: 'trakt', status: 'ok' }]);
  expect(pendingLogs()).toEqual([]);
});

test('a replayed skip goes away only while the log that saves it still waits', () => {
  const part = (number: number) => ({ item, entryEpisodes: [number] });
  const replayFirst = () => {
    const id = pendingLogs()[0]?.id ?? '';
    settleReplay(id, beginReplay(id, ['simkl'], NOW), [
      {
        provider: 'simkl',
        status: 'skipped',
        reason: 'Log episode 2',
        unfinished: {
          anilist: [1, 2],
          simkl: { episodes: [1], evidence: 'combined release' },
          canonical: { unknown: 'no-rows' },
        },
      },
    ]);
  };
  queuePendingLog(part(1), ['simkl'], 'unsent', NOW);
  queuePendingLog(part(2), ['simkl'], 'unsent', NOW);
  replayFirst();
  expect(pendingLogs().map(({ variables }) => variables.entryEpisodes)).toEqual([[2]]);

  clearQueue();
  queuePendingLog(part(1), ['simkl'], 'unsent', NOW);
  queuePendingLog(part(2), ['trakt'], 'unsent', NOW);
  replayFirst();
  expect(legsOf(pendingLogs()[0])).toEqual({
    simkl: { state: 'failed', message: 'Log episode 2', sent: false },
  });
});

test('checkLegs stops a leg that is too old, from another session or unusable, and remembers whether it was sent', () => {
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
  const both = ['trakt', 'simkl'] as const;

  expect(states(checkLegs(record, NOW + DAY, () => 7, [...both]))).toEqual(['unsent', 'uncertain']);
  expect(states(checkLegs(record, NOW + DAY, (id) => (id === 'trakt' ? 8 : 7), [...both]))).toEqual(
    ['failed', 'uncertain'],
  );
  expect(checkLegs(record, NOW + DAY, () => 7, ['trakt']).legs.simkl).toMatchObject({
    state: 'failed',
    sent: true,
  });
  expect(checkLegs(record, NOW, () => 7, []).legs.trakt).toMatchObject({ sent: false });
  expect(states(checkLegs(record, NOW + 8 * DAY, () => 7, [...both]))).toEqual([
    'failed',
    'failed',
  ]);

  const messages = (checked: PendingLog) =>
    Object.values(checked.legs).map((leg) => (leg.state === 'failed' ? leg.message : leg.state));
  expect(messages(checkLegs(record, NOW + 8 * DAY, () => 7, []))).toEqual([
    'It waited more than 7 days for a connection, so it was not sent.',
    'It waited more than 7 days for a connection. It may have been sent.',
  ]);
  expect(messages(checkLegs(record, NOW, () => 8, []))).toEqual([
    'Trakt was disconnected or connected again after this log was saved.',
    'Simkl was disconnected or connected again after this log was saved.',
  ]);
  expect(messages(checkLegs(record, NOW, () => 7, []))).toEqual([
    'Trakt must be connected again before it can log.',
    'Simkl must be connected again before it can log.',
  ]);

  const failed = { state: 'failed', message: 'no entry', sent: true } as const;
  const checked = checkLegs(
    { ...record, legs: { ...record.legs, anilist: failed } },
    NOW + 7 * DAY,
    () => 7,
    [...both],
  );
  expect(checked.legs).toEqual({ ...record.legs, anilist: failed });
});

test('settleLeg moves a leg by its outcome', () => {
  const unsent = { state: 'unsent', epoch: 7 } as const;
  const lost = { status: 'error', message: 'timeout', transient: 'network' } as const;
  const cases: [string, Parameters<typeof settleLeg>, ReturnType<typeof settleLeg>][] = [
    ['logged', ['trakt', unsent, { provider: 'trakt', status: 'ok' }], undefined],
    ['already recorded', ['trakt', unsent, { provider: 'trakt', status: 'skipped' }], undefined],
    ['saved for later', ['trakt', unsent, { provider: 'trakt', status: 'queued' }], unsent],
    [
      'answered error on a leg that may have landed',
      [
        'trakt',
        { state: 'uncertain', epoch: 7 },
        { provider: 'trakt', status: 'error', message: 'session expired' },
      ],
      { state: 'failed', message: 'session expired', sent: true },
    ],
    [
      'refused write',
      [
        'simkl',
        unsent,
        { provider: 'simkl', status: 'error', message: 'slow down', transient: 'rate-limit' },
      ],
      unsent,
    ],
    [
      'unanswered where a read proves absence',
      ['trakt', unsent, { provider: 'trakt', ...lost }],
      { state: 'uncertain', epoch: 7 },
    ],
    [
      'unanswered where a read proves nothing',
      ['simkl', unsent, { provider: 'simkl', ...lost }],
      { state: 'failed', message: 'timeout', sent: true },
    ],
    [
      'answered error',
      ['trakt', unsent, { provider: 'trakt', status: 'error', message: 'session expired' }],
      { state: 'failed', message: 'session expired', sent: false },
    ],
    [
      'reasoned skip',
      ['anilist', unsent, { provider: 'anilist', status: 'skipped', reason: 'no entry' }],
      { state: 'failed', message: 'no entry', sent: false },
    ],
    [
      'unrouted provider',
      ['anilist', unsent, undefined],
      { state: 'failed', message: 'AniList has no match for this log.', sent: false },
    ],
  ];
  for (const [name, args, expected] of cases)
    expect([name, settleLeg(...args)]).toEqual([name, expected]);
});

test('sendablePendingLog splits the legs still to send by whether they may have landed', () => {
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
  expect(sendablePendingLog(pendingLogs()[1]?.id ?? '', [])).toBeNull();
  expect(sendablePendingLog('missing', ['simkl'])).toBeNull();

  clearQueue();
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

test('retryPendingLog sends a stopped leg again under the current session, as uncertain if it may have landed', () => {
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
    { provider: 'simkl', status: 'error', message: 'timeout', transient: 'network' },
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

test('pendingOutcomes reports a stopped leg’s error and a waiting leg as queued', () => {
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

test('a leg that a manual log takes during its replay stays taken when the replay settles', () => {
  queuePendingLog(episode5, ['trakt', 'anilist'], 'unsent', NOW);
  const id = onlyId();
  const sending = beginReplay(id, ['trakt'], NOW);
  expect(takePendingLegs(episode5, ['trakt']).maybeLanded).toEqual(['trakt']);
  settleReplay(id, sending, [
    { provider: 'trakt', status: 'error', message: 'offline', transient: 'network' },
  ]);
  expect(legsOf(pendingLogs()[0])).toEqual({ anilist: { state: 'unsent', epoch: 0 } });
});
