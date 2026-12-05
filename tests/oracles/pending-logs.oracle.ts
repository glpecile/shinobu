/**
 * This oracle owns the pending-log queue's promise to keep a log that may have
 * landed from being sent twice, to leave the queue alone when it refuses a log,
 * and to stay a coherent store. It is checked over generated histories of the
 * queue's public calls, and it owns `src/features/log-media/pending-logs.ts`.
 *
 * ```ts
 * takePendingLegs(v, ['trakt']) // → maybeLanded: ['trakt'] when that leg may have landed
 * beginReplay(id, ['trakt']); settleReplay(id, prior, [{ status: 'skipped', reason: 'r' }])
 *   // → the leg stays 'uncertain', or 'failed' with sent: true
 * queuePendingLog(v, ['trakt'], 'unsent') // → false leaves the saved queue as it was
 * sendablePendingLog(id, usable) // → sends no stopped, other-session or older-than-7-days leg
 * every stored JSON value // → the five calls return without throwing
 * ```
 *
 * Why does a replay that ends in "skipped, with a reason" matter? `beginReplay`
 * saves the leg as `uncertain` before the send, so a crash forces a check on
 * the next replay. If the replay then settles it as `failed` with `sent: false`,
 * Try again would rewatch an episode the provider may already hold.
 *
 * Three parts carry this. The queue is a list of records, one per accepted log,
 * and each record holds one leg per provider. A leg is marked may-have-landed
 * when it is `uncertain`, or `failed` with `sent: true`. The mark is the only
 * thing `takePendingLegs` and Try again read to avoid a rewatch. A replay is a
 * `beginReplay` that marks its legs `uncertain`, then a `settleReplay` that
 * settles each one by the outcome the provider gave.
 *
 * B1. For every leg that may have landed before a replay begins (queued
 * `uncertain`, left `uncertain` by an earlier replay, or failed with `sent: true`
 * and retried), the leg stays marked as may-have-landed (state `uncertain`, or
 * `failed` with `sent: true`) after the replay settles, unless the outcome is
 * `ok`, an in-sync skip (skipped with no reason), or a network error on a
 * provider whose read proves absence; and `takePendingLegs` reports every
 * may-have-landed leg in `maybeLanded`. A leg that was `unsent` before the
 * replay keeps today's rules: an outcome that proves the write did not land
 * (`queued`, rate-limit, permanent error, no outcome, skip with a reason)
 * returns it to `unsent` or `failed` with `sent: false`; a network error marks
 * it may-have-landed. An app that stops between `beginReplay` and `settleReplay`
 * leaves the leg `uncertain`. Authority: `pending-logs.ts` "An uncertain leg can replay
 * only after a fresh read proves the write missed", and the `takePendingLegs`
 * doc "Returns the removed providers whose writes may have landed ... Never
 * rewatch those." A break shows as a leg that is `unsent`, or `failed` with
 * `sent: false`, where the model holds a mark, or as a missing provider. The
 * edge is a leg that was `uncertain` before the replay and then gets no outcome.
 *
 * B2. For every `queuePendingLog` call that returns `false`, the saved queue is
 * unchanged. Authority: Decision by Gian (GitHub glpecile), 2026-12-05: a log
 * the cap refuses leaves the queue as it was. The edge is a full queue where the
 * new log takes over legs of a record that has other legs.
 *
 * B3. For every stopped leg, the message matches what happened: a leg stopped
 * with `sent: true` never says it was not sent. Authority: Decision by Gian
 * (GitHub glpecile), 2026-12-05. The edge is the 7-day message on an uncertain leg.
 *
 * B4. For every stored value that parses as JSON, `queuePendingLog`,
 * `takePendingLegs`, `sendablePendingLog`, `discardPendingLog` and
 * `pendingLogs` do not throw. Authority: Decision by Gian (GitHub glpecile),
 * 2026-12-05. The values are `null`, `{}`, `5`, `[null]` and records without
 * `legs`.
 *
 * B5. After every step, storage equals the snapshot `pendingLogs()` returns,
 * subscribers fire exactly when it changes, the queue never exceeds
 * `MAX_PENDING_LOGS`, no record with empty legs is kept, and every leg
 * `sendablePendingLog` returns has the provider's current session epoch, is at
 * most 7 days old, and is in the `usable` list. Authority: `pending-logs.test.ts`
 * and the module docs.
 *
 * How the oracle knows. The model keeps one set: the legs that are marked, keyed
 * by watch and provider. It adds a key when a log is queued `uncertain`, when a
 * taken leg was marked, when `beginReplay` reports a leg whose `prior` state was
 * `uncertain`, and when a network error settles a leg that was `unsent`. It drops
 * a key on a take, a discard, or a settling outcome. A second set holds the legs
 * of a replay in flight, which stay marked until `settleReplay`. It also keeps the clock and
 * the session epoch of each provider, which the driver sets. It reads from the
 * trace only facts the driver saw before the call: which record a target names,
 * the `prior` that `beginReplay` returned, and whether `queuePendingLog` refused.
 * The driver records the saved snapshot and the raw storage before and after
 * every step, the subscriber count, and any thrown error. Each property's check
 * judges only its own law.
 *
 * Limits.
 * - A replay that settles a leg a manual log took mid-flight re-creates it. The
 *   UI marks the item busy during a replay (`trackBusy`), so the driver makes
 *   every call on a busy watch a no-op.
 * - Try again after a sign-out and sign-in sends to the new account. Decision by
 *   Gian (GitHub glpecile), 2026-12-05: not a priority.
 * - Failed legs never expire.
 * - A record whose `variables` has no `item` is out of the B4 domain: it is
 *   data from an old version.
 * - `retryOf` and `firstSend` are not generated, so the queue's send-time
 *   bookkeeping is not judged.
 */
import * as fc from 'fast-check';
import { vi } from 'vitest';
import {
  differs,
  oracleProperty,
  pass,
  violation,
  type Observation,
  type Verdict,
} from '@tanstack/oracles';

process.env.EXPO_OS = 'web';
const storageListeners: Array<(event: { key: string | null }) => void> = [];
(globalThis as unknown as { addEventListener: unknown }).addEventListener = (
  type: string,
  listener: (event: { key: string | null }) => void,
) => {
  if (type === 'storage') storageListeners.push(listener);
};

// No network: a write adapter must never run. This module is pure state over storage.
globalThis.fetch = (() => {
  throw new Error('oracle: network is blocked');
}) as unknown as typeof fetch;
(globalThis as { window?: unknown }).window ??= globalThis;

const { stores } = vi.hoisted(() => ({ stores: new Map<string, Map<string, string>>() }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  // Called outside a component: the hook is the snapshot it was given.
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
}));
vi.mock('react-native-mmkv', () => ({
  createMMKV: ({ id }: { id: string }) => {
    const map = stores.get(id) ?? new Map<string, string>();
    stores.set(id, map);
    return {
      getString: (key: string) => map.get(key),
      set: (key: string, value: string) => map.set(key, value),
      remove: (key: string) => map.delete(key),
      getAllKeys: () => [...map.keys()],
      addOnValueChangedListener: () => ({ remove() {} }),
    };
  },
}));

const pl = await import('@/features/log-media/pending-logs');
const tok = await import('@/state/session/tokens');
pl.pendingLogs();

const PROVS = ['trakt', 'simkl', 'anilist', 'serializd'] as const;
type Prov = (typeof PROVS)[number];
// logReadProvesAbsence: Trakt, AniList and Serializd read back what they hold. Simkl does not.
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
const CAP = 50;

const RECORD = `"id":"a","queuedAt":1,"variables":{"item":{"id":"trakt-1"},"watchedAt":"2026-11-01T00:00:00.000Z","episodes":[{"season":1,"number":0}]}`;
const RAWS: readonly string[] = [
  'null',
  '{}',
  '5',
  '"x"',
  'true',
  '[null]',
  '[5]',
  `[{${RECORD}}]`,
  `[{${RECORD},"legs":null}]`,
  `[{${RECORD},"legs":{"trakt":null}}]`,
  '[]',
  '{"records":[]}',
];
const CLEAN_RAW = 10;
// A storage event's key: absent (all keys cleared), or this store's own key.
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

interface History {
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
const outcome = fc.constantFrom(...OUTS);
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('queue' as const),
      w: watch,
      mask,
      st: fc.constantFrom('unsent' as const, 'uncertain' as const),
    }),
  },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('take' as const), w: watch, mask }) },
  {
    weight: 3,
    arbitrary: fc.record({ t: fc.constant('begin' as const), w: watch, p: index, mask }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('settle' as const),
      n: fc.integer({ min: 0, max: 4 }),
      o: fc.tuple(outcome, outcome, outcome, outcome),
    }),
  },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('retry' as const), w: watch, p: index }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('discard' as const), w: watch, p: index }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('epoch' as const), p: index }) },
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant('time' as const),
      ms: fc.constantFrom(1, DAY, WEEK, WEEK + 1),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({ t: fc.constant('sendable' as const), w: watch, p: index, mask }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant('fill' as const),
      n: fc.constantFrom(5, 25, 49, 50),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant('external' as const),
      kind: fc.integer({ min: 0, max: 2 }),
      raw: fc.integer({ min: 0, max: RAWS.length - 1 }),
      key: fc.integer({ min: 0, max: EVENT_KEYS.length - 1 }),
    }),
  },
);
const history: fc.Arbitrary<History> = fc.record({
  raw: fc.option(fc.integer({ min: 0, max: RAWS.length - 1 }), { nil: null, freq: 8 }),
  steps: fc.array(step, { maxLength: 60 }),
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

const item = {
  id: 'trakt-1',
  title: 'Frieren',
  coverImage: '',
  type: 'TV',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '',
  externalIds: { trakt: 1 },
};
const episode = (w: number) =>
  ({ item, episodes: [{ season: 1, number: w }] }) as unknown as Parameters<
    typeof pl.takePendingLegs
  >[0];
const watchOf = (record: Rec) => record.variables.episodes?.[0]?.number ?? -1;
const mayHaveLanded = (leg: Leg) => leg.state === 'uncertain' || (leg.state === 'failed' && leg.sent === true);

function outcomeOf(provider: Prov, kind: Out): Record<string, unknown> | undefined {
  switch (kind) {
    case 'ok':
      return { provider, status: 'ok' };
    case 'queued':
      return { provider, status: 'queued' };
    case 'skipInSync':
      return { provider, status: 'skipped' };
    case 'skipReason':
      return { provider, status: 'skipped', reason: 'r' };
    case 'errPerm':
      return { provider, status: 'error', message: 'm' };
    case 'errNet':
      return { provider, status: 'error', message: 'm', transient: 'network' };
    case 'errRate':
      return { provider, status: 'error', message: 'm', transient: 'rate-limit' };
    case 'missing':
      return undefined;
  }
}

interface StepObs {
  i: number;
  t: Step['t'];
  busy: boolean;
  target: string[] | null;
  result: Record<string, unknown> | null;
  preRaw: string;
  postRaw: string;
  hook: string;
  pre: string;
  post: string;
  calls: number;
  error: string | null;
}
interface CorruptObs {
  raw: number;
  errors: Record<string, string | null>;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const memory = () => stores.get('pending-logs') ?? stores.set('pending-logs', new Map()).get('pending-logs')!;
const rawNow = () => memory().get('records') ?? '[]';
const snapshotNow = () => JSON.stringify(pl.pendingLogs());
const recordsNow = () => pl.pendingLogs() as unknown as readonly Rec[];

function reset() {
  for (const record of recordsNow()) pl.discardPendingLog(record.id);
  for (const map of stores.values()) map.clear();
}

/** Run each call against a stored JSON value that production did not write. */
function corruptPhase(raw: number, observe: (checkpoint: string, value: unknown) => void) {
  const errors: Record<string, string | null> = {};
  const attempt = (name: string, call: () => unknown) => {
    memory().set('records', RAWS[raw]!);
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
  observe('corrupt', { raw, errors } satisfies CorruptObs);
  observe('reach', 'corrupt-storage');
  memory().set('records', '[]');
  pl.discardPendingLog('none');
}

function drive(plan: History, observe: (checkpoint: string, value: unknown) => void) {
  const realNow = Date.now;
  const realRandom = Math.random;
  let clock = START;
  let draws = 0;
  Date.now = () => clock;
  // Record ids come from Math.random: a counter keeps every run of a history identical.
  Math.random = () => (draws += 1) / 1e6;
  const reached = new Set<string>();
  const reach = (name: string) => {
    if (reached.has(name)) return;
    reached.add(name);
    observe('reach', name);
  };
  let calls = 0;
  let unsubscribe: (() => void) | undefined;
  try {
    reset();
    if (plan.raw != null) {
      corruptPhase(plan.raw, (checkpoint, value) =>
        checkpoint === 'reach' ? reach(value as string) : observe(checkpoint, value),
      );
      reset();
    }
    for (const provider of PROVS) {
      tok.clearProviderSession(provider);
      tok.setProviderSession(provider, { accessToken: 't' } as never);
    }
    unsubscribe = pl.subscribePendingLogs(() => {
      calls += 1;
    });
    const inflight = new Map<number, { id: string; prior: Record<string, never> }>();
    let preRaw = rawNow();
    let pre = snapshotNow();
    for (const [i, s] of plan.steps.entries()) {
      calls = 0;
      let busy = false;
      let target: string[] | null = null;
      let result: Record<string, unknown> | null = null;
      let error: string | null = null;
      const targetOf = (w: number, p: number) =>
        recordsNow().find((record) => watchOf(record) === w && record.legs[PROVS[p]!] != null);
      try {
        switch (s.t) {
          case 'queue': {
            busy = inflight.has(s.w);
            if (busy) break;
            const ps = providersOf(s.mask);
            const before = recordsNow();
            if (before.length >= CAP) reach('queue-at-cap');
            const ok = pl.queuePendingLog(episode(s.w), ps, s.st);
            result = { ok };
            const tookOver = before.some(
              (record) => watchOf(record) === s.w && ps.some((p) => record.legs[p] != null),
            );
            if (!ok && tookOver) reach('cap-refusal-with-takeover');
            break;
          }
          case 'take': {
            busy = inflight.has(s.w);
            if (busy) break;
            const taken = pl.takePendingLegs(episode(s.w), providersOf(s.mask));
            result = { maybeLanded: [...taken.maybeLanded].sort() };
            if (taken.maybeLanded.length > 0) reach('uncertain-leg-taken');
            break;
          }
          case 'begin': {
            busy = inflight.has(s.w);
            const record = busy ? undefined : targetOf(s.w, s.p);
            if (record == null) break;
            target = Object.keys(record.legs);
            const prior = pl.beginReplay(record.id, providersOf(s.mask));
            if (Object.keys(prior).length === 0) reach('begin-finds-nothing-waiting');
            result = {
              prior: Object.fromEntries(
                Object.entries(prior)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([p, leg]) => [p, (leg as Leg).state]),
              ),
            };
            if (Object.keys(prior).length > 0)
              inflight.set(s.w, { id: record.id, prior: prior as Record<string, never> });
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
            const kinds = settled.map((p) => s.o[PROVS.indexOf(p)]!);
            if (kinds.some((k) => k === 'missing' || k === 'skipReason' || k === 'errPerm'))
              reach('replay-stopped-by-outcome');
            if (kinds.includes('ok')) reach('replay-settled-by-ok');
            if (kinds.includes('queued')) reach('replay-queued');
            if (kinds.includes('errRate')) reach('replay-rate-limited');
            if (settled.some((p) => s.o[PROVS.indexOf(p)] === 'errNet'))
              reach(
                settled.some((p) => s.o[PROVS.indexOf(p)] === 'errNet' && !READ_PROVES_ABSENCE[p])
                  ? 'replay-network-no-proof'
                  : 'replay-network-proves-absence',
              );
            break;
          }
          case 'retry': {
            busy = inflight.has(s.w);
            const record = busy ? undefined : targetOf(s.w, s.p);
            if (record == null) break;
            target = Object.keys(record.legs);
            if (Object.values(record.legs).some((leg) => leg.state === 'failed' && leg.sent))
              reach('failed-sent-leg-retried');
            pl.retryPendingLog(record.id);
            break;
          }
          case 'discard': {
            busy = inflight.has(s.w);
            const record = busy ? undefined : targetOf(s.w, s.p);
            if (record == null) break;
            target = Object.keys(record.legs);
            pl.discardPendingLog(record.id);
            break;
          }
          case 'epoch': {
            const provider = PROVS[s.p]!;
            tok.clearProviderSession(provider);
            clock += 1;
            tok.setProviderSession(provider, { accessToken: 't' } as never);
            break;
          }
          case 'time':
            clock += s.ms;
            break;
          case 'fill': {
            for (let k = 0; k < s.n; k += 1) {
              if (recordsNow().length >= CAP) reach('queue-at-cap');
              pl.queuePendingLog(episode(100 + k), ['trakt'], 'unsent');
            }
            result = { filled: s.n };
            break;
          }
          case 'external': {
            const records = recordsNow();
            if (s.kind === 0) memory().set('records', JSON.stringify(records.slice(1)));
            else if (s.kind === 1) memory().delete('records');
            else memory().set('records', RAWS[s.raw]!);
            for (const listener of storageListeners) listener({ key: EVENT_KEYS[s.key]! });
            // A record another tab removed has no replay left to settle.
            for (const [w, entry] of inflight)
              if (!recordsNow().some((record) => record.id === entry.id)) inflight.delete(w);
            reach(EVENT_KEYS[s.key] == null ? 'external-write' : 'external-write-keyed');
            break;
          }
          case 'sendable': {
            busy = inflight.has(s.w);
            const record = busy ? undefined : targetOf(s.w, s.p);
            if (record == null) break;
            target = Object.keys(record.legs);
            const waitingBefore = Object.values(record.legs).some((l) => l.state === 'uncertain');
            if (Object.values(record.legs).some((l) => l.state === 'failed')) reach('failed-leg-rechecked');
            if (clock - record.queuedAt === WEEK) reach('sendable-at-7-days');
            const expired = clock - record.queuedAt > WEEK;
            const res = pl.sendablePendingLog(record.id, providersOf(s.mask));
            const offered = res == null ? [] : [...res.unsent, ...res.uncertain];
            result =
              res == null
                ? { offered: null }
                : {
                    offered: {
                      unsent: [...res.unsent],
                      uncertain: [...res.uncertain],
                      queuedAt: res.record.queuedAt,
                      epochs: Object.fromEntries(
                        offered.map((p) => [p, (res.record.legs[p] as Leg).epoch ?? null]),
                      ),
                    },
                  };
            if (res != null) reach('sendable-offers-legs');
            const stopped = recordsNow()
              .find((r) => r.id === record.id)
              ?.legs;
            if (
              waitingBefore &&
              stopped != null &&
              Object.values(stopped).some((leg) => leg.state === 'failed' && leg.sent)
            ) {
              reach('sent-leg-stopped');
              if (expired) reach('sent-leg-expired');
            }
            break;
          }
        }
      } catch (caught) {
        error = message(caught);
      }
      const postRaw = rawNow();
      const post = snapshotNow();
      observe('step', {
        i,
        t: s.t,
        busy,
        target,
        result,
        preRaw,
        postRaw,
        hook: JSON.stringify(pl.usePendingLogs()),
        pre,
        post,
        calls,
        error,
      } satisfies StepObs);
      if (error != null) return;
      preRaw = postRaw;
      pre = post;
    }
  } catch (caught) {
    observe('crash', message(caught));
  } finally {
    unsubscribe?.();
    Date.now = realNow;
    Math.random = realRandom;
  }
}

const stepsOf = (trace: ReadonlyArray<Observation>) =>
  trace.filter((o) => o.checkpoint === 'step').map((o) => o.value as StepObs);
const corruptOf = (trace: ReadonlyArray<Observation>) =>
  trace.find((o) => o.checkpoint === 'corrupt')?.value as CorruptObs | undefined;
const legsOf = (snapshot: string) => {
  const found = new Map<string, Leg>();
  for (const record of JSON.parse(snapshot) as Rec[])
    for (const [p, leg] of Object.entries(record.legs)) found.set(`${watchOf(record)}|${p}`, leg);
  return found;
};

interface Expect {
  /** The keys (`watch|provider`) the model holds as may-have-landed after this step. */
  marked: string[];
  /** Providers a take (or the take inside a queue) must report in `maybeLanded`. */
  required: string[];
  epochs: Record<Prov, number>;
  clock: number;
}

/** B1 and B5 rules: each branch is one sentence of the laws above. */
function model(plan: History, trace: ReadonlyArray<Observation>): Expect[] {
  const marked = new Set<string>();
  const begun = new Set<string>();
  const priorState = new Map<string, string>();
  let clock = START;
  const epochs = Object.fromEntries(PROVS.map((p) => [p, START])) as Record<Prov, number>;
  return stepsOf(trace).map((o) => {
    const s = plan.steps[o.i]!;
    let required: string[] = [];
    if (!o.busy) {
      switch (s.t) {
        case 'queue': {
          const ps = providersOf(s.mask);
          if (o.result?.ok === true) {
            required = ps.filter((p) => marked.has(`${s.w}|${p}`));
            for (const p of ps) marked.delete(`${s.w}|${p}`);
            for (const p of ps)
              if (s.st === 'uncertain' || required.includes(p)) marked.add(`${s.w}|${p}`);
          } else {
            // A refused log is B2's: B1 only follows the legs that still exist.
            const present = legsOf(o.post);
            for (const key of marked) if (!present.has(key)) marked.delete(key);
          }
          break;
        }
        case 'take': {
          const ps = providersOf(s.mask);
          required = ps.filter((p) => marked.has(`${s.w}|${p}`));
          for (const p of ps) marked.delete(`${s.w}|${p}`);
          break;
        }
        case 'begin':
          for (const [p, state] of Object.entries(
            (o.result?.prior as Record<string, string> | undefined) ?? {},
          )) {
            const key = `${s.w}|${p}`;
            begun.add(key);
            priorState.set(key, state);
            if (state === 'uncertain') marked.add(key);
          }
          break;
        case 'settle': {
          const w = o.result?.w as number;
          for (const p of (o.result?.settled as Prov[] | undefined) ?? []) {
            const kind = s.o[PROVS.indexOf(p)]!;
            const key = `${w}|${p}`;
            begun.delete(key);
            if (kind === 'ok' || kind === 'skipInSync') marked.delete(key);
            else if (kind === 'errNet' && priorState.get(key) === 'unsent') marked.add(key);
            else if (kind === 'errNet' && READ_PROVES_ABSENCE[p]) marked.delete(key);
          }
          break;
        }
        case 'discard':
          for (const p of o.target ?? []) marked.delete(`${s.w}|${p}`);
          break;
        case 'retry':
        case 'sendable':
          break;
        case 'external': {
          const present = legsOf(o.post);
          for (const key of [...marked, ...begun])
            if (!present.has(key)) {
              marked.delete(key);
              begun.delete(key);
            }
          break;
        }
        case 'fill':
          break;
        case 'epoch':
          clock += 1;
          epochs[PROVS[s.p]!] = clock;
          break;
        case 'time':
          clock += s.ms;
          break;
      }
    }
    return { marked: [...new Set([...marked, ...begun])], required, epochs: { ...epochs }, clock };
  });
}

const law = (
  id: string,
  check: (steps: StepObs[], expected: Expect[], plan: History) => Verdict | undefined,
) =>
  (plan: History, trace: ReadonlyArray<Observation>, expected: Expect[]): Verdict => {
    const crash = trace.find((o) => o.checkpoint === 'crash');
    if (crash != null) return violation('driver', `a call threw: ${String(crash.value)}`, id);
    const steps = stepsOf(trace);
    for (const o of steps)
      if (o.error != null) return violation(`step ${o.i}`, `${o.t} threw: ${o.error}`, id);
    return check(steps, expected, plan) ?? pass;
  };

const checkB1 = law('B1', (steps, expected) => {
  for (const [n, o] of steps.entries()) {
    const want = expected[n]!;
    const taken = (o.result?.maybeLanded as string[] | undefined) ?? [];
    const lost = o.t === 'take' ? want.required.filter((p) => !taken.includes(p)) : [];
    if (lost.length > 0)
      return violation(`step ${o.i} take`, `maybeLanded lacks ${lost.join(',')}`, 'B1', {
        actual: taken,
        expected: want.required,
      });
    const legs = legsOf(o.post);
    for (const key of want.marked) {
      const leg = legs.get(key);
      if (leg == null || !mayHaveLanded(leg))
        return violation(`step ${o.i} ${o.t}`, `${key} lost its may-have-landed mark`, 'B1', {
          actual: leg ?? null,
          expected: 'uncertain, or failed with sent: true',
        });
    }
  }
  return undefined;
});

const checkB2 = law('B2', (steps) => {
  for (const o of steps)
    if (o.t === 'queue' && !o.busy && o.result?.ok === false)
      return (
        differs(`step ${o.i} queue refused`, 'B2', o.postRaw, o.preRaw) ??
        differs(`step ${o.i} queue refused snapshot`, 'B2', o.post, o.pre)
      );
  return undefined;
});

/** What a stopped leg's message claims, read from its words. */
const CLAIMS = {
  age: /more than 7 days/i,
  epoch: /disconnected or connected again/i,
  usable: /must be connected again/i,
};

/** A leg a sendable step stopped: the message must name a cause that held at that step. */
function checkStopCause(o: StepObs, want: Expect, plan: History): Verdict | undefined {
  const s = plan.steps[o.i];
  if (s?.t !== 'sendable' || o.busy) return undefined;
  const usable = providersOf(s.mask);
  const before = new Map((JSON.parse(o.pre) as Rec[]).map((record) => [record.id, record]));
  for (const record of JSON.parse(o.post) as Rec[]) {
    for (const [p, leg] of Object.entries(record.legs)) {
      const was = before.get(record.id)?.legs[p];
      if (leg.state !== 'failed' || was == null || was.state === 'failed') continue;
      const text = leg.message ?? '';
      const wrong = CLAIMS.age.test(text) && want.clock - record.queuedAt <= WEEK
        ? 'the log was not older than 7 days'
        : CLAIMS.epoch.test(text) && want.epochs[p as Prov] === was.epoch
          ? 'the session had not changed'
          : CLAIMS.usable.test(text) && usable.includes(p as Prov)
            ? 'the provider was usable'
            : undefined;
      if (wrong != null)
        return violation(`step ${o.i} ${o.t}`, `${p} stopped for a cause that did not hold: ${wrong}`, 'B3', {
          actual: text,
          expected: 'a message that names what happened',
        });
    }
  }
  return undefined;
}

const checkB3 = law('B3', (steps, expected, plan) => {
  for (const [n, o] of steps.entries()) {
    for (const [key, leg] of legsOf(o.post)) {
      if (leg.state !== 'failed') continue;
      const text = leg.message ?? '';
      if (leg.sent === true && /\bnot sent\b/i.test(text))
        return violation(`step ${o.i} ${o.t}`, `${key} says it was not sent`, 'B3', {
          actual: leg.message,
          expected: 'a message that fits a leg that may have landed',
        });
      if (leg.sent === false && /may have been sent/i.test(text))
        return violation(`step ${o.i} ${o.t}`, `${key} says it may have been sent`, 'B3', {
          actual: leg.message,
          expected: 'a message that fits a leg that was not sent',
        });
    }
    const bad = checkStopCause(o, expected[n]!, plan);
    if (bad != null) return bad;
  }
  return undefined;
});

const checkB4 = (_plan: History, trace: ReadonlyArray<Observation>): Verdict => {
  const crash = trace.find((o) => o.checkpoint === 'crash');
  if (crash != null) return violation('driver', `a call threw: ${String(crash.value)}`, 'B4');
  const corrupt = corruptOf(trace);
  for (const [name, error] of Object.entries(corrupt?.errors ?? {}))
    if (error != null)
      return violation(`stored ${RAWS[corrupt!.raw]}`, `${name} threw: ${error}`, 'B4', {
        actual: error,
        expected: 'a return',
      });
  return pass;
};

const checkB5 = law('B5', (steps, expected) => {
  for (const [n, o] of steps.entries()) {
    const at = `step ${o.i} ${o.t}`;
    const records = JSON.parse(o.post) as Rec[];
    const bad =
      differs(`${at} storage`, 'B5', o.postRaw, o.post) ??
      differs(`${at} hook`, 'B5', o.hook, o.post) ??
      differs(`${at} subscribers`, 'B5', o.calls > 0, o.pre !== o.post) ??
      (records.length > CAP
        ? violation(`${at} cap`, `the queue holds ${records.length}`, 'B5')
        : undefined) ??
      (records.some((r) => Object.keys(r.legs).length === 0)
        ? violation(`${at} empty record`, 'a record with no legs is kept', 'B5')
        : undefined);
    if (bad != null) return bad;
    const offered = o.result?.offered as
      | { unsent: Prov[]; uncertain: Prov[]; queuedAt: number; epochs: Record<string, number> }
      | null
      | undefined;
    if (offered == null) continue;
    const want = expected[n]!;
    for (const p of [...offered.unsent, ...offered.uncertain]) {
      if (offered.epochs[p] !== want.epochs[p])
        return violation(`${at} epoch`, `${p} offered with another session's epoch`, 'B5', {
          actual: offered.epochs[p],
          expected: want.epochs[p],
        });
      if (want.clock - offered.queuedAt > WEEK)
        return violation(`${at} age`, `${p} offered after 7 days`, 'B5', {
          actual: want.clock - offered.queuedAt,
          expected: `at most ${WEEK}`,
        });
    }
  }
  return undefined;
});

/** The usable list a sendable step was given, for the B5 check of `usable`. */
const usableOf = (plan: History, o: StepObs): Prov[] => {
  const s = plan.steps[o.i];
  return s?.t === 'sendable' ? providersOf(s.mask) : [];
};

const checkB5Usable = (plan: History, trace: ReadonlyArray<Observation>): Verdict | undefined => {
  for (const o of stepsOf(trace)) {
    const offered = o.result?.offered as { unsent: Prov[]; uncertain: Prov[] } | null | undefined;
    if (offered == null) continue;
    const usable = usableOf(plan, o);
    for (const p of [...offered.unsent, ...offered.uncertain])
      if (!usable.includes(p))
        return violation(`step ${o.i} usable`, `${p} offered but not usable`, 'B5', {
          actual: p,
          expected: usable,
        });
  }
  return undefined;
};

const q = (w: number, providers: number, st: 'unsent' | 'uncertain'): Step => ({
  t: 'queue',
  w,
  mask: providers,
  st,
});
const TRAKT = 1;
const ALL = 15;
const sendable = (w: number): Step => ({ t: 'sendable', w, p: 0, mask: ALL });
const outs = (first: Out): Outs => [first, 'ok', 'ok', 'ok'];
const constructedHistory = (name: string, enters: string[], steps: Step[]) => ({
  name,
  enters,
  build: (): History => ({ raw: null, steps }),
});
const fill = (count: number, from: number): Step[] =>
  Array.from({ length: count }, (_, k) => q(from + k, TRAKT, 'unsent'));

const common = {
  histories: {
    arbitrary: history,
    states: [
      'uncertain-leg-taken',
      'replay-stopped-by-outcome',
      'sent-leg-stopped',
      'sent-leg-expired',
      'cap-refusal-with-takeover',
      'queue-at-cap',
      'sendable-offers-legs',
      'failed-sent-leg-retried',
      'corrupt-storage',
      'replay-settled-by-ok',
      'replay-queued',
      'replay-rate-limited',
      'replay-network-proves-absence',
      'replay-network-no-proof',
      'failed-leg-rechecked',
      'begin-finds-nothing-waiting',
      'sendable-at-7-days',
      'external-write',
      'external-write-keyed',
    ],
    measured: [],
    runs: 100,
    fixedSeeds: [1],
    bases: 1,
    constructed: [
      constructedHistory('uncertain-queued-then-taken', ['uncertain-leg-taken'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'take', w: 1, mask: TRAKT },
      ]),
      constructedHistory('replay-stopped-by-missing-outcome', ['replay-stopped-by-outcome'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'begin', w: 1, p: 0, mask: TRAKT },
        { t: 'settle', n: 0, o: outs('missing') },
      ]),
      constructedHistory('replay-stopped-by-skip-reason', ['replay-stopped-by-outcome'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'begin', w: 1, p: 0, mask: TRAKT },
        { t: 'settle', n: 0, o: outs('skipReason') },
      ]),
      constructedHistory('replay-stopped-by-permanent-error', ['replay-stopped-by-outcome'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'begin', w: 1, p: 0, mask: TRAKT },
        { t: 'settle', n: 0, o: outs('errPerm') },
      ]),
      constructedHistory('sent-leg-expired', ['sent-leg-stopped', 'sent-leg-expired'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'time', ms: WEEK + 1 },
        sendable(1),
      ]),
      constructedHistory('sent-leg-stopped-by-epoch', ['sent-leg-stopped'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'epoch', p: 0 },
        sendable(1),
      ]),
      constructedHistory('cap-refusal-with-takeover', ['cap-refusal-with-takeover', 'queue-at-cap'], [
        q(0, TRAKT | 2, 'unsent'),
        ...fill(49, 1),
        q(0, TRAKT, 'uncertain'),
      ]),
      constructedHistory('cap-refusal-without-takeover', ['queue-at-cap'], [
        ...fill(50, 0),
        q(50, TRAKT, 'unsent'),
      ]),
      constructedHistory('sendable-offers-legs', ['sendable-offers-legs'], [
        q(1, TRAKT, 'uncertain'),
        sendable(1),
      ]),
      constructedHistory('failed-sent-leg-retried', ['sent-leg-stopped', 'failed-sent-leg-retried'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'epoch', p: 0 },
        sendable(1),
        { t: 'retry', w: 1, p: 0 },
      ]),
      constructedHistory('replay-settled-by-ok', ['replay-settled-by-ok'], [
        q(1, TRAKT, 'unsent'),
        { t: 'begin', w: 1, p: 0, mask: TRAKT },
        { t: 'settle', n: 0, o: outs('ok') },
      ]),
      constructedHistory('replay-queued', ['replay-queued'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'begin', w: 1, p: 0, mask: TRAKT },
        { t: 'settle', n: 0, o: outs('queued') },
      ]),
      constructedHistory('replay-rate-limited', ['replay-rate-limited'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'begin', w: 1, p: 0, mask: TRAKT },
        { t: 'settle', n: 0, o: outs('errRate') },
      ]),
      constructedHistory('replay-network-proves-absence', ['replay-network-proves-absence'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'begin', w: 1, p: 0, mask: TRAKT },
        { t: 'settle', n: 0, o: outs('errNet') },
      ]),
      constructedHistory('replay-network-no-proof', ['replay-network-no-proof'], [
        q(1, 2, 'uncertain'),
        { t: 'begin', w: 1, p: 1, mask: 2 },
        { t: 'settle', n: 0, o: ['ok', 'errNet', 'ok', 'ok'] },
      ]),
      constructedHistory('failed-leg-rechecked', ['failed-leg-rechecked', 'sent-leg-expired', 'sent-leg-stopped'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'time', ms: WEEK + 1 },
        sendable(1),
        sendable(1),
      ]),
      constructedHistory('begin-finds-nothing-waiting', ['begin-finds-nothing-waiting', 'sent-leg-expired', 'sent-leg-stopped'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'time', ms: WEEK + 1 },
        sendable(1),
        { t: 'begin', w: 1, p: 0, mask: TRAKT },
      ]),
      constructedHistory('sendable-at-exactly-7-days', ['sendable-at-7-days', 'sendable-offers-legs'], [
        q(1, TRAKT, 'uncertain'),
        { t: 'time', ms: WEEK },
        sendable(1),
      ]),
      constructedHistory('unsent-sendable-at-exactly-7-days', ['sendable-at-7-days', 'sendable-offers-legs'], [
        q(1, TRAKT, 'unsent'),
        { t: 'time', ms: WEEK },
        sendable(1),
      ]),
      constructedHistory('external-removal-without-key', ['external-write'], [
        q(1, TRAKT, 'uncertain'),
        q(2, TRAKT, 'unsent'),
        { t: 'external', kind: 0, raw: 0, key: 0 },
      ]),
      constructedHistory('external-removal-with-key', ['external-write-keyed'], [
        q(1, TRAKT, 'uncertain'),
        q(2, TRAKT, 'unsent'),
        { t: 'external', kind: 0, raw: 0, key: 1 },
      ]),
      constructedHistory('external-clear-with-key', ['external-write-keyed'], [
        q(1, TRAKT, 'unsent'),
        { t: 'external', kind: 1, raw: 0, key: 1 },
      ]),
      constructedHistory('external-junk-with-key', ['external-write-keyed'], [
        q(1, TRAKT, 'unsent'),
        { t: 'external', kind: 2, raw: 5, key: 1 },
      ]),
      constructedHistory('external-removal-mid-replay', ['external-write'], [
        q(1, TRAKT, 'uncertain'),
        q(2, TRAKT, 'unsent'),
        { t: 'begin', w: 1, p: 0, mask: TRAKT },
        { t: 'external', kind: 0, raw: 0, key: 0 },
        { t: 'settle', n: 0, o: outs('errNet') },
      ]),
      constructedHistory('cap-filled-by-burst', ['queue-at-cap'], [
        { t: 'fill', n: 50 },
        q(0, TRAKT, 'unsent'),
      ]),
      ...RAWS.map((_, k) => ({
        name: `corrupt-storage-${k}`,
        enters: ['corrupt-storage'],
        build: (): History => ({ raw: k, steps: [] }),
      })),
    ],
  },
  model,
  driver: drive,
} as const;

const lastStep = (trace: ReadonlyArray<Observation>) => stepsOf(trace).length - 1;
function editStep(
  trace: ReadonlyArray<Observation>,
  n: number,
  change: (o: StepObs) => StepObs,
): Observation[] | undefined {
  let seen = -1;
  return trace.map((observation) => {
    if (observation.checkpoint !== 'step') return observation;
    seen += 1;
    return seen === n ? { checkpoint: 'step', value: change(observation.value as StepObs) } : observation;
  });
}
const editPost = (post: string, change: (leg: Leg) => Leg) => {
  const records = JSON.parse(post) as Rec[];
  for (const record of records) for (const p of Object.keys(record.legs)) record.legs[p] = change(record.legs[p]!);
  return JSON.stringify(records);
};

oracleProperty<History, Expect[]>({
  ...common,
  id: 'pending-logs/B1-may-have-landed-stays-marked',
  owns: ['src/features/log-media/pending-logs.ts'],
  law: {
    statement:
      'For every leg that may have landed before a replay begins — queued uncertain, left uncertain by an earlier replay, or failed with sent: true and retried — the leg stays marked as may-have-landed (state uncertain, or failed with sent: true) after the replay settles, unless the outcome is ok, an in-sync skip (skipped with no reason), or a network error on a provider whose read proves absence; and takePendingLegs reports every may-have-landed leg in maybeLanded. A leg that was unsent before the replay keeps today\'s rules: an outcome that proves the write did not land (queued, rate-limit, permanent error, no outcome, skip with a reason) returns it to unsent or failed with sent: false; a network error marks it may-have-landed. An app that stops between beginReplay and settleReplay leaves the leg uncertain.',
    authority:
      'pending-logs.ts: "An uncertain leg can replay only after a fresh read proves the write missed."; the takePendingLegs doc: "Returns the removed providers whose writes may have landed ... Never rewatch those."',
    limits:
      'A replay settling a leg that a manual log took mid-flight is out of the domain (the UI marks the item busy). Sendable-time expiry and Try again keep the mark by the same rule. The mark is checked on the saved snapshot, not on a rewatch.',
  },
  check: checkB1,
  calibrations: [
    {
      name: 'take omits a provider that may have landed',
      law: 'B1',
      history: { constructed: 'uncertain-queued-then-taken' },
      corrupt: (trace) =>
        editStep(trace, 1, (o) => ({ ...o, result: { ...o.result, maybeLanded: [] } })),
    },
    {
      name: 'a leg that may have landed is saved unsent',
      law: 'B1',
      history: { constructed: 'sendable-offers-legs' },
      corrupt: (trace) =>
        editStep(trace, lastStep(trace), (o) => ({
          ...o,
          post: editPost(o.post, () => ({ state: 'unsent', epoch: 0 })),
        })),
    },
  ],
});

oracleProperty<History, Expect[]>({
  ...common,
  id: 'pending-logs/B2-refused-log-leaves-the-queue',
  owns: ['src/features/log-media/pending-logs.ts'],
  law: {
    statement: 'For every queuePendingLog call that returns false, the saved queue is unchanged.',
    authority:
      'Decision by Gian (GitHub glpecile), 2026-12-05: a log the cap refuses leaves the queue as it was.',
    limits:
      'Only the stored string and the snapshot are compared. Which call the cap refuses is not predicted: the cap itself is B5.',
  },
  check: checkB2,
  calibrations: [
    {
      name: 'a refused log changes the saved queue',
      law: 'B2',
      history: { constructed: 'cap-refusal-without-takeover' },
      corrupt: (trace) =>
        editStep(trace, lastStep(trace), (o) => ({ ...o, postRaw: `${o.postRaw} ` })),
    },
  ],
});

oracleProperty<History, Expect[]>({
  ...common,
  id: 'pending-logs/B3-stopped-message-matches-what-happened',
  owns: ['src/features/log-media/pending-logs.ts'],
  law: {
    statement:
      'For every stopped leg, the message matches what happened: a leg stopped with sent: true never says it was not sent.',
    authority: 'Decision by Gian (GitHub glpecile), 2026-12-05.',
    limits:
      'Only the sent: true direction is judged. A leg stopped with sent: false may say anything.',
  },
  check: checkB3,
  calibrations: [
    {
      name: 'an uncertain leg stopped by a new session says it was not sent',
      law: 'B3',
      history: { constructed: 'sent-leg-stopped-by-epoch' },
      corrupt: (trace) =>
        editStep(trace, lastStep(trace), (o) => ({
          ...o,
          post: editPost(o.post, (leg) =>
            leg.state === 'failed' ? { ...leg, message: 'It waited, so it was not sent.' } : leg,
          ),
        })),
    },
  ],
});

oracleProperty<History, Expect[]>({
  ...common,
  id: 'pending-logs/B4-stored-json-never-throws',
  owns: ['src/features/log-media/pending-logs.ts'],
  law: {
    statement:
      'For every stored value that parses as JSON, queuePendingLog, takePendingLegs, sendablePendingLog, discardPendingLog and pendingLogs do not throw.',
    authority: 'Decision by Gian (GitHub glpecile), 2026-12-05.',
    limits:
      'A record whose variables has no item is out of the domain: it is data from an old version. Only these five calls are judged, on a stored value that production did not write.',
  },
  check: checkB4,
  calibrations: [
    {
      name: 'queuePendingLog throws on an empty queue',
      law: 'B4',
      history: { constructed: `corrupt-storage-${CLEAN_RAW}` },
      corrupt: (trace) => {
        const corrupt = corruptOf(trace);
        return corrupt == null
          ? undefined
          : trace.map((o) =>
              o.checkpoint === 'corrupt'
                ? {
                    checkpoint: 'corrupt',
                    value: { ...corrupt, errors: { ...corrupt.errors, queuePendingLog: 'TypeError' } },
                  }
                : o,
            );
      },
    },
  ],
});

oracleProperty<History, Expect[]>({
  ...common,
  id: 'pending-logs/B5-the-queue-stays-coherent',
  owns: ['src/features/log-media/pending-logs.ts'],
  law: {
    statement:
      "After every step, storage equals the snapshot pendingLogs() returns, subscribers fire exactly when it changes, the queue never exceeds MAX_PENDING_LOGS, no record with empty legs is kept, and every leg sendablePendingLog returns has the provider's current session epoch, is at most 7 days old, and is in the usable list.",
    authority: 'pending-logs.test.ts; the module docs.',
    limits:
      'Try again after a sign-out and sign-in sends to the new account (not a priority). Failed legs never expire. A returned leg is judged one way: a valid leg that is not returned is not.',
  },
  check: (plan, trace, expected) => {
    const verdict = checkB5(plan, trace, expected);
    return verdict.kind === 'violation' ? verdict : (checkB5Usable(plan, trace) ?? pass);
  },
  calibrations: [
    {
      name: 'storage differs from the snapshot',
      law: 'B5',
      history: { constructed: 'sendable-offers-legs' },
      corrupt: (trace) =>
        editStep(trace, lastStep(trace), (o) => ({ ...o, postRaw: `${o.postRaw} ` })),
    },
    {
      name: 'a change reaches no subscriber',
      law: 'B5',
      history: { constructed: 'sendable-offers-legs' },
      corrupt: (trace) => editStep(trace, 0, (o) => ({ ...o, calls: 0 })),
    },
    {
      name: 'sendable offers a leg of another session',
      law: 'B5',
      history: { constructed: 'sendable-offers-legs' },
      corrupt: (trace) =>
        editStep(trace, lastStep(trace), (o) => {
          const offered = o.result?.offered as { epochs: Record<string, number> } | null | undefined;
          return offered == null
            ? o
            : { ...o, result: { offered: { ...offered, epochs: { trakt: -1 } } } };
        }),
    },
  ],
});
