import { describe, expect, mock, test } from 'bun:test';
import * as fc from 'fast-check';

import type { NormalizedMediaItem } from '@/types/media';

const react = await import('react');
mock.module('react', () => ({
  ...react,
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
}));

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

globalThis.fetch = (() => {
  throw new Error('network is blocked');
}) as unknown as typeof fetch;
(globalThis as { window?: unknown }).window ??= globalThis;

const pl = await import('./pending-logs');
const tokens = await import('@/state/session/tokens');

const platform = process.env.EXPO_OS;
process.env.EXPO_OS = 'web';
pl.pendingLogs();
if (platform == null) delete process.env.EXPO_OS;
else process.env.EXPO_OS = platform;

const PROVS = ['trakt', 'simkl', 'anilist', 'serializd'] as const;
type Prov = (typeof PROVS)[number];
const READ_PROVES_ABSENCE: Record<Prov, boolean> = {
  trakt: true,
  simkl: false,
  anilist: true,
  serializd: true,
};
const OUTS = [
  'ok',
  'queued',
  'skipInSync',
  'skipReason',
  'errPerm',
  'errNet',
  'errRate',
  'missing',
] as const;
type Out = (typeof OUTS)[number];
type Outs = readonly [Out, Out, Out, Out];

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const START = Date.UTC(2026, 10, 24);
const CAP = pl.MAX_PENDING_LOGS;
const TRAKT = 1;
const SIMKL = 2;
const ALL = 15;

const RECORD = `"id":"a","queuedAt":1,"variables":{"item":{"id":"trakt-1"},"watchedAt":"2026-11-01T00:00:00.000Z","episodes":[{"season":1,"number":0}]}`;
const CORRUPT: Record<string, string> = {
  null: 'null',
  'empty object': '{}',
  number: '5',
  string: '"x"',
  boolean: 'true',
  'array with null': '[null]',
  'array with number': '[5]',
  'record without legs': `[{${RECORD}}]`,
  'record with null legs': `[{${RECORD},"legs":null}]`,
  'record with null leg': `[{${RECORD},"legs":{"trakt":null}}]`,
  'empty array': '[]',
  'object with records': '{"records":[]}',
};
const RAWS = Object.values(CORRUPT);
const EVENT_KEYS: readonly (string | null)[] = [null, 'pending-logs\\records'];

type Step =
  | { t: 'queue'; w: number; mask: number; st: 'unsent' | 'uncertain' }
  | { t: 'take'; w: number; mask: number }
  | { t: 'begin'; w: number; p: number; mask: number }
  | { t: 'settle'; n: number; o: Outs }
  | { t: 'retry'; w: number; p: number }
  | { t: 'discard'; w: number; p: number }
  | { t: 'epoch'; p: number }
  | { t: 'time'; ms: number }
  | { t: 'sendable'; w: number; p: number; mask: number }
  | { t: 'fill'; n: number }
  | { t: 'external'; kind: number; raw: number; key: number };
interface Plan {
  raw: number | null;
  steps: Step[];
}

const providersOf = (mask: number): Prov[] => PROVS.filter((_, i) => (mask & (1 << i)) !== 0);

const watch = fc.oneof(
  { weight: 8, arbitrary: fc.integer({ min: 0, max: 2 }) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: 59 }) },
);
const mask = fc.integer({ min: 1, max: 15 });
const index = fc.integer({ min: 0, max: 3 });
const outcome = fc.constantFrom(...OUTS, 'skipReason', 'errPerm', 'missing');
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('queue'),
      w: watch,
      mask,
      st: fc.constantFrom('unsent' as const, 'uncertain' as const),
    }),
  },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('take'), w: watch, mask }) },
  {
    weight: 3,
    arbitrary: fc.record({ t: fc.constant('begin'), w: watch, p: index, mask }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('settle'),
      n: fc.integer({ min: 0, max: 4 }),
      o: fc.tuple(outcome, outcome, outcome, outcome),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ t: fc.constant('retry'), w: watch, p: index }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ t: fc.constant('discard'), w: watch, p: index }),
  },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('epoch'), p: index }) },
  {
    weight: 3,
    arbitrary: fc.record({
      t: fc.constant('time'),
      ms: fc.constantFrom(1, DAY, WEEK, WEEK + 1, WEEK + 1),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({ t: fc.constant('sendable'), w: watch, p: index, mask }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ t: fc.constant('fill'), n: fc.constantFrom(49, 50) }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant('external'),
      kind: fc.integer({ min: 0, max: 2 }),
      raw: fc.integer({ min: 0, max: RAWS.length - 1 }),
      key: fc.integer({ min: 0, max: EVENT_KEYS.length - 1 }),
    }),
  },
);
const plans: fc.Arbitrary<Plan> = fc.record({
  raw: fc.option(fc.integer({ min: 0, max: RAWS.length - 1 }), { nil: null, freq: 8 }),
  steps: fc.array(step, { minLength: 30, maxLength: 60 }),
});

interface Leg {
  state: string;
  epoch?: number;
  message?: string;
  sent?: boolean;
}
interface Rec {
  id: string;
  queuedAt: number;
  variables: { episodes?: { number: number }[] };
  legs: Record<string, Leg>;
}
type Variables = Parameters<typeof pl.takePendingLegs>[0];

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
const episode = (w: number) => ({ item, episodes: [{ season: 1, number: w }] }) as Variables;
const watchOf = (record: Rec) => record.variables.episodes?.[0]?.number ?? -1;
const mayHaveLanded = (leg: Leg) =>
  leg.state === 'uncertain' || (leg.state === 'failed' && leg.sent === true);

const outcomeOf = (provider: Prov, kind: Out) =>
  ({
    ok: { provider, status: 'ok' },
    queued: { provider, status: 'queued' },
    skipInSync: { provider, status: 'skipped' },
    skipReason: { provider, status: 'skipped', reason: 'r' },
    errPerm: { provider, status: 'error', message: 'm' },
    errNet: { provider, status: 'error', message: 'm', transient: 'network' },
    errRate: { provider, status: 'error', message: 'm', transient: 'rate-limit' },
    missing: undefined,
  })[kind];

const records = () => pl.pendingLogs() as unknown as readonly Rec[];
const rawNow = () => store.get('records') ?? '[]';
const snapshotNow = () => JSON.stringify(pl.pendingLogs());
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function storageEvent(key: string | null) {
  const event = new Event('storage');
  Object.defineProperty(event, 'key', { value: key });
  globalThis.dispatchEvent(event);
}

function legsOf(snapshot: string) {
  const found = new Map<string, Leg>();
  for (const record of JSON.parse(snapshot) as Rec[])
    for (const [p, leg] of Object.entries(record.legs)) found.set(`${watchOf(record)}|${p}`, leg);
  return found;
}

function reset() {
  store.clear();
  storageEvent(null);
}

interface Obs {
  i: number;
  s: Step;
  busy: boolean;
  result: Record<string, unknown> | null;
  pre: string;
  post: string;
  hook: string;
  preRaw: string;
  postRaw: string;
  calls: number;
  marked: string[];
  required: string[];
  epochs: Record<Prov, number>;
  clock: number;
  usable: Prov[];
}
interface Run {
  steps: Obs[];
  corrupt: Record<string, string | null>;
  crash: string | null;
}

function corruptPhase(raw: string): Record<string, string | null> {
  const errors: Record<string, string | null> = {};
  const attempt = (name: string, call: () => unknown) => {
    store.set('records', raw);
    try {
      call();
      errors[name] = null;
    } catch (error) {
      errors[name] = message(error);
    }
  };
  attempt('queuePendingLog', () => pl.queuePendingLog(episode(0), ['trakt'], 'unsent'));
  attempt('takePendingLegs', () => pl.takePendingLegs(episode(0), ['trakt']));
  attempt('sendablePendingLog', () => pl.sendablePendingLog('a', ['trakt']));
  attempt('discardPendingLog', () => pl.discardPendingLog('a'));
  attempt('pendingLogs', () => pl.pendingLogs());
  return errors;
}

function run({ raw, steps }: Plan): Run {
  const realNow = Date.now;
  const realRandom = Math.random;
  let clock = START;
  let draws = 0;
  Date.now = () => clock;
  Math.random = () => (draws += 1) / 1e6;
  const out: Run = { steps: [], corrupt: {}, crash: null };
  let calls = 0;
  let unsubscribe: (() => void) | undefined;
  let at = '';
  try {
    reset();
    if (raw != null) {
      out.corrupt = corruptPhase(RAWS[raw]!);
      reset();
    }
    for (const provider of PROVS) {
      tokens.clearProviderSession(provider);
      tokens.setProviderSession(provider, { accessToken: 't' } as never);
    }
    unsubscribe = pl.subscribePendingLogs(() => {
      calls += 1;
    });
    const inflight = new Map<number, { id: string; prior: Record<string, never> }>();
    const marked = new Set<string>();
    const priorState = new Map<string, string>();
    const epochs = Object.fromEntries(PROVS.map((p) => [p, START])) as Record<Prov, number>;
    let preRaw = rawNow();
    let pre = snapshotNow();
    for (const [i, s] of steps.entries()) {
      at = `step ${i} ${s.t}`;
      calls = 0;
      let busy = false;
      let result: Record<string, unknown> | null = null;
      let required: string[] = [];
      const find = (w: number, p: number) => {
        busy = inflight.has(w);
        const found = busy
          ? undefined
          : records().find((r) => watchOf(r) === w && r.legs[PROVS[p]!] != null);
        return found;
      };
      switch (s.t) {
        case 'queue': {
          busy = inflight.has(s.w);
          if (busy) break;
          const ps = providersOf(s.mask);
          const ok = pl.queuePendingLog(episode(s.w), ps, s.st);
          result = { ok };
          if (ok) {
            required = ps.filter((p) => marked.has(`${s.w}|${p}`));
            for (const p of ps) marked.delete(`${s.w}|${p}`);
            for (const p of ps)
              if (s.st === 'uncertain' || required.includes(p)) marked.add(`${s.w}|${p}`);
          }
          break;
        }
        case 'take': {
          busy = inflight.has(s.w);
          if (busy) break;
          const ps = providersOf(s.mask);
          const taken = pl.takePendingLegs(episode(s.w), ps);
          result = { maybeLanded: [...taken.maybeLanded].sort() };
          required = ps.filter((p) => marked.has(`${s.w}|${p}`));
          for (const p of ps) marked.delete(`${s.w}|${p}`);
          break;
        }
        case 'begin': {
          const record = find(s.w, s.p);
          if (record == null) break;
          const prior = pl.beginReplay(record.id, providersOf(s.mask));
          result = {
            prior: Object.fromEntries(Object.entries(prior).map(([p, l]) => [p, l.state])),
          };
          if (Object.keys(prior).length > 0)
            inflight.set(s.w, {
              id: record.id,
              prior: prior as Record<string, never>,
            });
          for (const [p, leg] of Object.entries(prior)) {
            priorState.set(`${s.w}|${p}`, leg.state);
            marked.add(`${s.w}|${p}`);
          }
          break;
        }
        case 'settle': {
          const entries = [...inflight.entries()];
          const entry = entries[s.n % Math.max(entries.length, 1)];
          if (entry == null) break;
          const [w, { id, prior }] = entry;
          const settled = Object.keys(prior).sort() as Prov[];
          const outcomes = settled.flatMap((p) => {
            const made = outcomeOf(p, s.o[PROVS.indexOf(p)]!);
            return made == null ? [] : [made];
          });
          pl.settleReplay(id, prior, outcomes as never);
          inflight.delete(w);
          result = { w, settled };
          for (const p of settled) {
            const kind = s.o[PROVS.indexOf(p)]!;
            const key = `${w}|${p}`;
            const wasUnsent = priorState.get(key) === 'unsent';
            const stays = kind === 'errNet' ? wasUnsent || !READ_PROVES_ABSENCE[p] : !wasUnsent;
            if (kind === 'ok' || kind === 'skipInSync' || !stays) marked.delete(key);
          }
          break;
        }
        case 'retry': {
          const record = find(s.w, s.p);
          if (record != null) pl.retryPendingLog(record.id);
          break;
        }
        case 'discard': {
          const record = find(s.w, s.p);
          if (record == null) break;
          pl.discardPendingLog(record.id);
          for (const p of Object.keys(record.legs)) marked.delete(`${s.w}|${p}`);
          break;
        }
        case 'epoch': {
          const provider = PROVS[s.p]!;
          tokens.clearProviderSession(provider);
          clock += 1;
          tokens.setProviderSession(provider, { accessToken: 't' } as never);
          epochs[provider] = clock;
          break;
        }
        case 'time':
          clock += s.ms;
          break;
        case 'fill':
          for (let k = 0; k < s.n; k += 1)
            pl.queuePendingLog(episode(100 + k), ['trakt'], 'unsent');
          break;
        case 'external': {
          if (s.kind === 0) store.set('records', JSON.stringify(records().slice(1)));
          else if (s.kind === 1) store.delete('records');
          else store.set('records', RAWS[s.raw]!);
          storageEvent(EVENT_KEYS[s.key]!);
          const present = legsOf(snapshotNow());
          for (const key of marked) if (!present.has(key)) marked.delete(key);
          for (const [w, entry] of inflight)
            if (!records().some((record) => record.id === entry.id)) inflight.delete(w);
          break;
        }
        case 'sendable': {
          const record = find(s.w, s.p);
          if (record == null) break;
          const res = pl.sendablePendingLog(record.id, providersOf(s.mask));
          const offered = res == null ? [] : [...res.unsent, ...res.uncertain];
          result = {
            offered:
              res == null
                ? null
                : {
                    unsent: [...res.unsent],
                    uncertain: [...res.uncertain],
                    queuedAt: res.record.queuedAt,
                    epochs: Object.fromEntries(
                      offered.map((p) => [p, (res.record.legs[p] as Leg).epoch ?? null]),
                    ),
                  },
          };
          break;
        }
      }
      const postRaw = rawNow();
      const post = snapshotNow();
      out.steps.push({
        i,
        s,
        busy,
        result,
        pre,
        post,
        hook: JSON.stringify(pl.usePendingLogs()),
        preRaw,
        postRaw,
        calls,
        marked: [...marked],
        required,
        epochs: { ...epochs },
        clock,
        usable: s.t === 'sendable' ? providersOf(s.mask) : [],
      });
      preRaw = postRaw;
      pre = post;
    }
  } catch (caught) {
    out.crash = `${at} threw: ${message(caught)}`;
  } finally {
    unsubscribe?.();
    Date.now = realNow;
    Math.random = realRandom;
  }
  return out;
}

const play = (steps: Step[]) => {
  const result = run({ raw: null, steps });
  expect(result.crash).toBeNull();
  for (const check of [checkB1, checkB2, checkB3, checkB4, checkB5])
    expect(check(result)).toBeUndefined();
  return result;
};
const q = (w: number, providers: number, st: 'unsent' | 'uncertain'): Step => ({
  t: 'queue',
  w,
  mask: providers,
  st,
});
const sendable = (w: number): Step => ({ t: 'sendable', w, p: 0, mask: ALL });
const begin = (w: number, p: number): Step => ({ t: 'begin', w, p, mask: 1 << p });
const settle = (first: Out, o: Outs = [first, 'ok', 'ok', 'ok']): Step => ({
  t: 'settle',
  n: 0,
  o,
});
const simklNet = settle('errNet', ['ok', 'errNet', 'ok', 'ok']);
const fill = (count: number, from: number): Step[] =>
  Array.from({ length: count }, (_, k) => q(from + k, TRAKT, 'unsent'));
const snapshot = () => JSON.parse(snapshotNow()) as Rec[];
const brief = () =>
  snapshot()
    .map((r) =>
      Object.entries(r.legs)
        .map(
          ([p, l]) =>
            `${p} ${l.state === 'failed' ? `failed ${l.sent ? 'sent' : 'unsent'}` : l.state}`,
        )
        .join(', '),
    )
    .join(' | ');

function expectLaw(check: (r: Run) => string | undefined) {
  return fc.assert(
    fc.property(plans, (p) => {
      const result = run(p);
      expect(result.crash).toBeNull();
      const bad = check(result);
      if (bad != null) throw new Error(bad);
    }),
    { numRuns: 100, seed: 1 },
  );
}

const checkB1 = (r: Run) => {
  for (const o of r.steps) {
    if (o.s.t === 'take') {
      const taken = (o.result?.maybeLanded as string[]) ?? [];
      const lost = o.required.filter((p) => !taken.includes(p));
      if (lost.length > 0) return `step ${o.i} take: maybeLanded lacks ${lost.join(',')}`;
    }
    const legs = legsOf(o.post);
    for (const key of o.marked) {
      const leg = legs.get(key);
      if (leg == null || !mayHaveLanded(leg))
        return `step ${o.i} ${o.s.t}: ${key} lost its mark: ${JSON.stringify(leg ?? null)}`;
    }
  }
};

const checkB2 = (r: Run) => {
  for (const o of r.steps)
    if (
      o.s.t === 'queue' &&
      !o.busy &&
      o.result?.ok === false &&
      (o.postRaw !== o.preRaw || o.post !== o.pre)
    )
      return `step ${o.i}: a refused queue call changed the saved queue`;
};

const CLAIMS = {
  age: /more than 7 days/i,
  epoch: /disconnected or connected again/i,
  usable: /must be connected again/i,
};

const checkB3 = (r: Run) => {
  for (const o of r.steps) {
    for (const [key, leg] of legsOf(o.post)) {
      const text = leg.message ?? '';
      if (leg.state !== 'failed') continue;
      if (leg.sent === true && /\bnot sent\b/i.test(text))
        return `step ${o.i} ${o.s.t}: ${key} says it was not sent: ${text}`;
      if (leg.sent === false && /may have been sent/i.test(text))
        return `step ${o.i} ${o.s.t}: ${key} says it may have been sent: ${text}`;
    }
    if (o.s.t !== 'sendable' || o.busy) continue;
    const before = new Map((JSON.parse(o.pre) as Rec[]).map((record) => [record.id, record]));
    for (const record of JSON.parse(o.post) as Rec[])
      for (const [p, leg] of Object.entries(record.legs)) {
        const was = before.get(record.id)?.legs[p];
        if (leg.state !== 'failed' || was == null || was.state === 'failed') continue;
        const text = leg.message ?? '';
        const wrong =
          CLAIMS.age.test(text) && o.clock - record.queuedAt <= WEEK
            ? 'the log was not older than 7 days'
            : CLAIMS.epoch.test(text) && o.epochs[p as Prov] === was.epoch
              ? 'the session had not changed'
              : CLAIMS.usable.test(text) && o.usable.includes(p as Prov)
                ? 'the provider was usable'
                : undefined;
        if (wrong != null)
          return `step ${o.i}: ${p} stopped for a cause that did not hold (${wrong}): ${text}`;
      }
  }
};

const checkB4 = (r: Run) => {
  if (r.crash != null) return r.crash;
  for (const [name, error] of Object.entries(r.corrupt))
    if (error != null) return `${name} threw: ${error}`;
};

const checkB5 = (r: Run) => {
  for (const o of r.steps) {
    const at = `step ${o.i} ${o.s.t}`;
    const saved = JSON.parse(o.post) as Rec[];
    if (o.postRaw !== o.post) return `${at}: storage differs from the snapshot`;
    if (o.hook !== o.post) return `${at}: hook differs from the snapshot`;
    if (o.calls > 0 !== (o.pre !== o.post)) return `${at}: subscribers did not match the change`;
    if (saved.length > CAP) return `${at}: the queue holds ${saved.length}`;
    if (saved.some((rec) => Object.keys(rec.legs).length === 0))
      return `${at}: a record with no legs is kept`;
    const offered = o.result?.offered as
      | {
          unsent: Prov[];
          uncertain: Prov[];
          queuedAt: number;
          epochs: Record<string, number>;
        }
      | null
      | undefined;
    if (offered == null) continue;
    for (const p of [...offered.unsent, ...offered.uncertain]) {
      if (offered.epochs[p] !== o.epochs[p])
        return `${at}: ${p} offered with another session's epoch`;
      if (o.clock - offered.queuedAt > WEEK) return `${at}: ${p} offered after 7 days`;
      if (!o.usable.includes(p)) return `${at}: ${p} offered but not usable`;
    }
  }
};

const stops = (...steps: Step[]) => [q(1, TRAKT, 'uncertain'), ...steps];
const replayUncertain = stops(begin(1, 0));
const replayUnsent = [q(1, TRAKT, 'unsent'), begin(1, 0)];
const afterWeek = { t: 'time', ms: WEEK + 1 } as const;
const external = (kind: number, key: number): Step => ({ t: 'external', kind, raw: 5, key });

describe('B1: a leg that may have landed keeps its mark unless ok, an in-sync skip, or a network error on a provider whose read proves absence', () => {
  test('generated histories', () => expectLaw(checkB1));

  test('each replay outcome moves the leg to the state that keeps its mark', () => {
    const cases: [string, Step[], string][] = [
      [
        'replay stopped by a missing outcome keeps an uncertain leg marked',
        [...replayUncertain, settle('missing')],
        'trakt failed sent',
      ],
      [
        'replay stopped by a skip with a reason keeps an uncertain leg marked',
        [...replayUncertain, settle('skipReason')],
        'trakt failed sent',
      ],
      [
        'replay stopped by a permanent error keeps an uncertain leg marked',
        [...replayUncertain, settle('errPerm')],
        'trakt failed sent',
      ],
      [
        'a queued outcome leaves an uncertain leg uncertain',
        [...replayUncertain, settle('queued')],
        'trakt uncertain',
      ],
      [
        'a rate limit leaves an uncertain leg uncertain',
        [...replayUncertain, settle('errRate')],
        'trakt uncertain',
      ],
      [
        'a network error where the read proves absence returns the leg to uncertain',
        [...replayUncertain, settle('errNet')],
        'trakt uncertain',
      ],
      [
        'a network error where the read proves nothing fails the leg as sent',
        [q(1, SIMKL, 'uncertain'), begin(1, 1), simklNet],
        'simkl failed sent',
      ],
      ['an in-sync skip removes an uncertain leg', [...replayUncertain, settle('skipInSync')], ''],
      ['ok removes an unsent leg', [...replayUnsent, settle('ok')], ''],
      [
        'a queued outcome returns an unsent leg to unsent',
        [...replayUnsent, settle('queued')],
        'trakt unsent',
      ],
      [
        'a permanent error fails an unsent leg as not sent',
        [...replayUnsent, settle('errPerm')],
        'trakt failed unsent',
      ],
      [
        'a network error marks an unsent leg may have landed',
        [q(1, SIMKL, 'unsent'), begin(1, 1), simklNet],
        'simkl failed sent',
      ],
      [
        'a stopped leg is retried as uncertain',
        stops({ t: 'epoch', p: 0 }, sendable(1), { t: 'retry', w: 1, p: 0 }),
        'trakt uncertain',
      ],
      [
        'begin finds nothing waiting on a stopped leg',
        stops(afterWeek, sendable(1), begin(1, 0)),
        'trakt failed sent',
      ],
    ];
    for (const [name, steps, expected] of cases) {
      play(steps);
      expect([name, brief()]).toEqual([name, expected]);
    }

    const { steps } = play(stops({ t: 'take', w: 1, mask: TRAKT }));
    expect(steps[1]!.result).toEqual({ maybeLanded: ['trakt'] });
    expect(snapshot()).toEqual([]);
  });
});

describe('B2: a queue call that returns false leaves the saved queue unchanged', () => {
  test('generated histories', () => expectLaw(checkB2));

  test('a refusal at the cap leaves the queue unchanged', () => {
    const cases: [string, Step[]][] = [
      [
        'cap refusal with takeover',
        [q(0, TRAKT | SIMKL, 'unsent'), ...fill(CAP - 1, 1), q(0, TRAKT, 'uncertain')],
      ],
      ['cap refusal without takeover', [...fill(CAP, 0), q(CAP, TRAKT, 'unsent')]],
      ['a burst that fills the queue', [{ t: 'fill', n: CAP }, q(0, TRAKT, 'unsent')]],
    ];
    for (const [name, steps] of cases) {
      const last = play(steps).steps.at(-1)!;
      expect([name, last.result]).toEqual([name, { ok: false }]);
      expect(last.postRaw).toBe(last.preRaw);
      expect(snapshot()).toHaveLength(CAP);
    }
  });
});

describe('B3: a stopped leg says what happened, and a sent leg never says it was not sent', () => {
  test('generated histories', () => expectLaw(checkB3));

  test('a stopped leg names its cause and whether it may have been sent', () => {
    const cases: [string, Step[], string, RegExp][] = [
      [
        'an expired uncertain leg says it may have been sent',
        stops(afterWeek, sendable(1)),
        'trakt failed sent',
        /may have been sent/,
      ],
      [
        'an expired unsent leg says it was not sent',
        [q(1, TRAKT, 'unsent'), afterWeek, sendable(1)],
        'trakt failed unsent',
        /so it was not sent/,
      ],
      [
        'an uncertain leg stopped by a new session names the session',
        stops({ t: 'epoch', p: 0 }, sendable(1)),
        'trakt failed sent',
        /disconnected or connected again/,
      ],
    ];
    for (const [name, steps, state, text] of cases) {
      play(steps);
      expect([name, brief()]).toEqual([name, state]);
      expect(snapshot()[0]!.legs.trakt!.message).toMatch(text);
    }
  });
});

describe('B4: stored JSON never makes the queue calls throw', () => {
  test('generated histories', () => expectLaw(checkB4));

  test('every corrupt store shape reads without throwing, and external junk reads as empty', () => {
    for (const [name, raw] of Object.entries(CORRUPT)) {
      const errors = corruptPhase(raw);
      reset();
      expect([name, Object.values(errors).filter((error) => error != null)]).toEqual([name, []]);
    }

    play([q(1, TRAKT, 'unsent'), external(2, 1)]);
    expect(snapshot()).toEqual([]);
  });
});

describe('B5: the queue stays coherent', () => {
  test('generated histories', () => expectLaw(checkB5));

  test('a leg is offered through exactly 7 days, and a stopped leg stays stopped', () => {
    const { steps } = play(stops(sendable(1)));
    expect(steps[1]!.result).toMatchObject({ offered: { uncertain: ['trakt'] } });

    for (const st of ['uncertain', 'unsent'] as const) {
      const week = play([q(1, TRAKT, st), { t: 'time', ms: WEEK }, sendable(1)]);
      expect(week.steps[2]!.result).toMatchObject({ offered: { [st]: ['trakt'] } });
    }

    play(stops(afterWeek, sendable(1), sendable(1)));
    expect(brief()).toBe('trakt failed sent');
  });

  test('another tab’s change reloads the queue and notifies once', () => {
    const cases: [string, Step, string][] = [
      ['an external removal without a key reloads the queue', external(0, 0), 'trakt unsent'],
      ['an external removal with the store key reloads the queue', external(0, 1), 'trakt unsent'],
      ['an external clear with the store key empties the queue', external(1, 1), ''],
    ];
    for (const [name, event, expected] of cases) {
      const { steps } = play([q(1, TRAKT, 'uncertain'), q(2, TRAKT, 'unsent'), event]);
      expect([name, brief(), steps[2]!.calls]).toEqual([name, expected, 1]);
    }

    const { steps } = play([q(1, TRAKT, 'unsent'), external(1, 1)]);
    expect(snapshot()).toEqual([]);
    expect(steps[1]!.calls).toBe(1);
  });

  test('an external removal mid replay leaves the settle without effect', () => {
    play([
      q(1, TRAKT, 'uncertain'),
      q(2, TRAKT, 'unsent'),
      begin(1, 0),
      external(0, 0),
      settle('errNet'),
    ]);
    expect(brief()).toBe('trakt unsent');
  });
});

const last = (r: Run) => r.steps.at(-1)!;
const editLegs = (o: Obs, edit: (leg: Leg) => Leg) => {
  const recs = JSON.parse(o.post) as Rec[];
  for (const rec of recs) for (const p of Object.keys(rec.legs)) rec.legs[p] = edit(rec.legs[p]!);
  o.post = JSON.stringify(recs);
};

test('calibration: each law check fails on a corrupted run', () => {
  const take: Step = { t: 'take', w: 1, mask: TRAKT };
  const epoch: Step = { t: 'epoch', p: 0 };
  const offers = [q(1, TRAKT, 'uncertain'), sendable(1)];
  const cases: [string, (r: Run) => string | undefined, Plan, (r: Run) => void][] = [
    [
      'take omits a provider that may have landed',
      checkB1,
      { raw: null, steps: [q(1, TRAKT, 'uncertain'), take] },
      (r) => {
        r.steps[1]!.result = { ...r.steps[1]!.result, maybeLanded: [] };
      },
    ],
    [
      'a leg that may have landed is saved unsent',
      checkB1,
      { raw: null, steps: offers },
      (r) => editLegs(last(r), () => ({ state: 'unsent', epoch: 0 })),
    ],
    [
      'a refused log changes the saved queue',
      checkB2,
      { raw: null, steps: [...fill(50, 0), q(50, TRAKT, 'unsent')] },
      (r) => {
        last(r).postRaw += ' ';
      },
    ],
    [
      'an uncertain leg stopped by a new session says it was not sent',
      checkB3,
      { raw: null, steps: [q(1, TRAKT, 'uncertain'), epoch, sendable(1)] },
      (r) =>
        editLegs(last(r), (leg) =>
          leg.state === 'failed' ? { ...leg, message: 'It waited, so it was not sent.' } : leg,
        ),
    ],
    [
      'queuePendingLog throws on an empty queue',
      checkB4,
      { raw: 10, steps: [] },
      (r) => {
        r.corrupt.queuePendingLog = 'TypeError';
      },
    ],
    [
      'storage differs from the snapshot',
      checkB5,
      { raw: null, steps: offers },
      (r) => {
        last(r).postRaw += ' ';
      },
    ],
    [
      'a change reaches no subscriber',
      checkB5,
      { raw: null, steps: offers },
      (r) => {
        r.steps[0]!.calls = 0;
      },
    ],
    [
      'sendable offers a leg of another session',
      checkB5,
      { raw: null, steps: offers },
      (r) => {
        const o = last(r);
        o.result = { offered: { ...(o.result!.offered as object), epochs: { trakt: -1 } } };
      },
    ],
  ];
  for (const [name, check, plan, corrupt] of cases) {
    const result = run(plan);
    expect([name, result.crash, check(result)]).toEqual([name, null, undefined]);
    corrupt(result);
    expect([name, typeof check(result)]).toEqual([name, 'string']);
  }
});
