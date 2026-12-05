import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';

import { createAniListWriteQueue } from './anilist-write-queue';

globalThis.fetch = (() => {
  throw new Error('the AniList queue never sends a request');
}) as unknown as typeof fetch;

const FOLD_WINDOW_MS = 5_000;
const MAX_HOLD_MS = 30_000;
const K = '1:false';

type Key = string | null;
type Out = 'ok' | 'reject' | 'throw';
interface Sub {
  gap: number;
  key: Key;
  rank: number;
  dur: number;
  out: Out;
}
type Plan = Array<Sub & { at: number }>;
type Kind = 'value' | 'error' | 'throw';

const sub = (gap: number, key: Key, rank: number, dur: number, out: Out): Sub => ({
  gap,
  key,
  rank,
  dur,
  out,
});

const resetOf = (key: Key): string | undefined =>
  key?.endsWith(':true') ? key.replace(/:true$/, ':false') : undefined;

const resolvePlan = (history: Sub[]): Plan => {
  let at = 0;
  return history.map((s) => {
    at += s.gap;
    return { ...s, at };
  });
};

interface Trace {
  submits: Array<{ i: number; seq: number }>;
  starts: Array<{ id: number; seq: number; time: number }>;
  dones: Array<{ id: number; seq: number; time: number; kind: Kind }>;
  settled: Array<{
    i: number;
    seq: number;
    kind: 'value' | 'error';
    run: number;
  }>;
  escaped: string[];
}

interface Ev {
  at: number;
  prio: number;
  n: number;
  fn: () => void;
}

// Discrete-event clock. At one instant: submits, then run completions, then queue timers.
async function drive(plan: Plan): Promise<Trace> {
  const trace: Trace = {
    submits: [],
    starts: [],
    dones: [],
    settled: [],
    escaped: [],
  };
  const events: Ev[] = [];
  let n = 0;
  let now = 0;
  let stamp = 0;
  const push = (at: number, prio: number, fn: () => void) => events.push({ at, prio, n: n++, fn });
  const queue = createAniListWriteQueue({
    schedule: (run, ms) => push(now + ms, 2, run),
    now: () => now,
  });
  const runFn = (id: number): Promise<number> => {
    const s = plan[id]!;
    trace.starts.push({ id, seq: ++stamp, time: now });
    if (s.out === 'throw') {
      trace.dones.push({ id, seq: ++stamp, time: now, kind: 'throw' });
      throw new Error(`run:${id}`);
    }
    return new Promise<number>((res, rej) =>
      push(now + s.dur, 1, () => {
        trace.dones.push({
          id,
          seq: ++stamp,
          time: now,
          kind: s.out === 'ok' ? 'value' : 'error',
        });
        if (s.out === 'ok') res(id);
        else rej(new Error(`run:${id}`));
      }),
    );
  };
  plan.forEach((s, i) =>
    push(s.at, 0, () => {
      trace.submits.push({ i, seq: ++stamp });
      queue
        .submit(s.key, s.rank, () => runFn(i), resetOf(s.key))
        .then(
          (run) => trace.settled.push({ i, seq: ++stamp, kind: 'value', run }),
          (error: unknown) =>
            trace.settled.push({
              i,
              seq: ++stamp,
              kind: 'error',
              run: Number((error as Error).message.slice(4)),
            }),
        );
    }),
  );
  for (let guard = 0; events.length > 0; guard += 1) {
    if (guard > 2_000) throw new Error('driver: event bound passed');
    events.sort((a, b) => a.at - b.at || a.prio - b.prio || a.n - b.n);
    const ev = events.shift()!;
    now = Math.max(now, ev.at);
    try {
      ev.fn();
    } catch (error) {
      trace.escaped.push((error as Error).message);
    }
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
  }
  return trace;
}

interface RunRec {
  id: number;
  key: Key;
  rank: number;
  startSeq: number;
  start: number;
  done?: { seq: number; time: number; kind: Kind };
}
interface CallerRec {
  i: number;
  key: Key;
  rank: number;
  at: number;
  seq?: number;
  settled: Array<{ kind: 'value' | 'error'; run: number; seq: number }>;
}
interface Analysis {
  callers: CallerRec[];
  runs: RunRec[];
  runById: Map<number, RunRec>;
  carrier: Array<number | undefined>;
  burst: number[];
  expectedStart: Map<number, number>;
  escaped: string[];
}

function analyze(plan: Plan, trace: Trace): Analysis {
  const callers: CallerRec[] = plan.map((s, i) => ({
    i,
    key: s.key,
    rank: s.rank,
    at: s.at,
    settled: [],
  }));
  for (const o of trace.submits) callers[o.i]!.seq = o.seq;
  const runById = new Map<number, RunRec>();
  for (const o of trace.starts) {
    const s = plan[o.id]!;
    runById.set(o.id, {
      id: o.id,
      key: s.key,
      rank: s.rank,
      startSeq: o.seq,
      start: o.time,
    });
  }
  for (const o of trace.dones) {
    const run = runById.get(o.id);
    if (run) run.done = { seq: o.seq, time: o.time, kind: o.kind };
  }
  for (const o of trace.settled)
    callers[o.i]!.settled.push({ kind: o.kind, run: o.run, seq: o.seq });

  const runs = [...runById.values()].sort((a, b) => a.startSeq - b.startSeq);
  const carrier = callers.map((c) => (c.settled.length === 1 ? c.settled[0]!.run : undefined));
  const startOfCarrier = (c: CallerRec): number | undefined => {
    const id = carrier[c.i];
    return id === undefined ? undefined : runById.get(id)?.startSeq;
  };

  const windowEnd = new Map<number, number>();
  for (const run of runs) {
    if (!run.done) continue;
    const { seq, time } = run.done;
    let end = time + FOLD_WINDOW_MS;
    const later = callers
      .filter((c) => c.seq !== undefined && c.seq > seq)
      .sort((a, b) => a.seq! - b.seq!);
    for (const c of later)
      if (c.at <= end && c.at < time + MAX_HOLD_MS) end = c.at + FOLD_WINDOW_MS;
    windowEnd.set(run.id, end);
  }

  const idleEnds: number[] = [];
  for (const run of runs) {
    const end = windowEnd.get(run.id);
    if (end === undefined) continue;
    const idle = callers.every((c) => {
      if (c.at > end) return true;
      const at = startOfCarrier(c);
      return at !== undefined && at <= run.startSeq;
    });
    if (idle) idleEnds.push(end);
  }
  const burst = callers.map((c) => idleEnds.filter((end) => end < c.at).length);

  const expectedStart = new Map<number, number>();
  runs.forEach((run, k) => {
    const prev = runs[k - 1];
    const from = prev === undefined ? -Infinity : windowEnd.get(prev.id);
    if (from === undefined) return;
    const waiting = callers.filter((c) => {
      if (c.seq === undefined || c.seq >= run.startSeq) return false;
      if (c.i === run.id) return true;
      const at = startOfCarrier(c);
      return at !== undefined && at >= run.startSeq;
    });
    if (waiting.length === 0) return;
    expectedStart.set(run.id, Math.max(from, Math.min(...waiting.map((c) => c.at))));
  });

  return {
    callers,
    runs,
    runById,
    carrier,
    burst,
    expectedStart,
    escaped: trace.escaped,
  };
}

function waitingAt(a: Analysis, run: RunRec): CallerRec[] {
  return a.callers.filter((c) => {
    if (c.seq === undefined || c.seq >= run.startSeq) return false;
    const id = a.carrier[c.i];
    const carrierRun = id === undefined ? undefined : a.runById.get(id);
    return carrierRun === undefined || carrierRun.startSeq >= run.startSeq;
  });
}

const resetBetween = (a: Analysis, key: Key, afterSeq: number, beforeSeq: number): boolean =>
  a.runs.some(
    (z) =>
      z.done?.kind === 'value' &&
      resetOf(z.key) === key &&
      z.done.seq > afterSeq &&
      z.done.seq < beforeSeq,
  );

type Check = (a: Analysis) => string | undefined;

const checkC1: Check = (a) => {
  for (const c of a.callers) {
    if (c.settled.length !== 1) return `submit ${c.i} settled ${c.settled.length} times`;
    const { kind, run } = c.settled[0]!;
    const done = a.runById.get(run)?.done;
    if (done === undefined) return `submit ${c.i} settled with run ${run}, which never finished`;
    if ((kind === 'value') !== (done.kind === 'value'))
      return `submit ${c.i} settled ${kind}, run ${run} ended ${done.kind}`;
  }
  if (a.escaped.length > 0) return `a throw escaped the queue: ${a.escaped[0]}`;
};

const checkC2: Check = (a) => {
  for (const c of a.callers) {
    const id = a.carrier[c.i];
    if (c.key === null && id !== undefined && id !== c.i)
      return `null-key submit ${c.i} shared the outcome of run ${id}`;
  }
  for (const r of a.runs) {
    if (r.key === null) continue;
    const group = waitingAt(a, r).filter((c) => c.key === r.key);
    const top = Math.max(r.rank, ...group.map((c) => c.rank));
    if (r.rank !== top) return `run ${r.id} sent rank ${r.rank}, its group held rank ${top}`;
    for (const c of group) {
      const id = a.carrier[c.i];
      if (id !== undefined && id !== r.id)
        return `submit ${c.i} waited with run ${r.id}, got the outcome of run ${id}`;
    }
  }
  return undefined;
};

const checkC3: Check = (a) => {
  for (const [k, r] of a.runs.entries()) {
    const prev = a.runs[k - 1];
    if (prev !== undefined && (prev.done === undefined || prev.done.seq > r.startSeq))
      return `run ${r.id} started before run ${prev.id} settled`;
    if (prev?.done !== undefined && r.start - prev.done.time < FOLD_WINDOW_MS)
      return `run ${r.id} started ${r.start - prev.done.time} ms after the settle`;
    const want = a.expectedStart.get(r.id);
    if (want !== undefined && r.start !== want)
      return `run ${r.id} started at ${r.start}, owed at ${want}`;
  }
  return undefined;
};

const checkC4: Check = (a) => {
  for (const [k, later] of a.runs.entries()) {
    if (later.key === null) continue;
    for (const earlier of a.runs.slice(0, k)) {
      if (
        earlier.key === later.key &&
        earlier.done?.kind === 'value' &&
        earlier.rank > later.rank &&
        a.burst[earlier.id] === a.burst[later.id] &&
        !resetBetween(a, later.key, earlier.done.seq, later.startSeq)
      )
        return `rank ${later.rank} (run ${later.id}) sent after rank ${earlier.rank} succeeded (run ${earlier.id})`;
    }
  }
  for (const c of a.callers) {
    if (c.key === null || c.seq === undefined) continue;
    const id = a.carrier[c.i];
    const given = id === undefined ? undefined : a.runById.get(id);
    if (given !== undefined && given.startSeq < c.seq && a.burst[given.id] !== a.burst[c.i])
      return `submit ${c.i} got the outcome of run ${given.id}, sent in an earlier burst`;
    const settledSeq = c.settled[0]?.seq ?? Infinity;
    if (
      given?.done !== undefined &&
      given.startSeq < c.seq &&
      resetBetween(a, c.key, given.done.seq, settledSeq)
    )
      return `submit ${c.i} (rank ${c.rank}) got run ${given.id}, skipped after a reset of its key`;
    const higher = a.runs.find(
      (r) =>
        r.key === c.key &&
        r.done?.kind === 'value' &&
        r.rank > c.rank &&
        r.startSeq < c.seq! &&
        a.burst[r.id] === a.burst[c.i] &&
        !resetBetween(a, r.key, r.done.seq, settledSeq),
    );
    if (
      higher !== undefined &&
      id !== undefined &&
      (given?.done?.kind !== 'value' || given.rank <= c.rank)
    )
      return `submit ${c.i} (rank ${c.rank}) got run ${id}, not a successful higher run`;
  }
  return undefined;
};

const subArb: fc.Arbitrary<Sub> = fc.record({
  gap: fc.oneof(
    { weight: 4, arbitrary: fc.integer({ min: 0, max: 2_000 }) },
    { weight: 3, arbitrary: fc.integer({ min: 0, max: 9_000 }) },
    { weight: 2, arbitrary: fc.constantFrom(4999, 5000, 5001) },
    { weight: 1, arbitrary: fc.integer({ min: 25_000, max: 40_000 }) },
  ),
  key: fc.constantFrom<Key>('1:false', '1:true', '2:false', null),
  rank: fc.integer({ min: 0, max: 5 }),
  dur: fc.constantFrom(0, 0, 1, 500, 3_000),
  out: fc.constantFrom<Out>('ok', 'ok', 'reject', 'throw'),
});
const historyArb = fc.array(subArb, { minLength: 1, maxLength: 10 });

async function play(history: Sub[]) {
  const plan = resolvePlan(history);
  return analyze(plan, await drive(plan));
}

const allLaws = [checkC1, checkC2, checkC3, checkC4];

function lawProperty(check: Check) {
  return fc.asyncProperty(historyArb, async (history) => {
    const failure = check(await play(history));
    if (failure !== undefined) throw new Error(failure);
  });
}

const OPTIONS = { numRuns: 100, seed: 1 };

describe.each([
  [
    'C1: every submit settles once with the outcome of a run that ran, even when a run throws',
    checkC1,
  ],
  [
    'C2: waiting writes of one non-null key fold into the highest rank and share its outcome; null never folds',
    checkC2,
  ],
  [
    'C3: runs never overlap and start when the settle window (5 s, restarted until the 30 s hold cap) closes',
    checkC3,
  ],
  [
    'C4: a lower rank is never sent after a higher one succeeded in a burst, unless a rewatch reset the key',
    checkC4,
  ],
] as const)('%s', (_law, check) => {
  test('generated schedules', () => fc.assert(lawProperty(check), OPTIONS));
});

// Each history states the runs it starts ("id@time") and how every caller settles ("v<run>" or "e<run>").
async function expectHistory(history: Sub[], starts: string[], outcomes: string[]) {
  const a = await play(history);
  for (const check of allLaws) expect(check(a)).toBeUndefined();
  expect(a.runs.map((r) => `${r.id}@${r.start}`)).toEqual(starts);
  expect(
    a.callers.map((c) => `${c.settled[0]?.kind === 'value' ? 'v' : 'e'}${a.carrier[c.i]}`),
  ).toEqual(outcomes);
}

const foldTie = [
  sub(0, K, 1, 3000, 'ok'),
  sub(100, K, 3, 0, 'ok'),
  sub(100, K, 5, 0, 'ok'),
  sub(100, K, 5, 0, 'ok'),
];
const nullPair = [sub(0, K, 1, 3000, 'ok'), sub(100, null, 2, 0, 'ok'), sub(100, null, 3, 0, 'ok')];
const lowerAfterFailedHigher = [sub(0, K, 5, 500, 'reject'), sub(2100, K, 3, 0, 'ok')];
const rewatchReset = [
  sub(0, K, 5, 0, 'ok'),
  sub(2000, '1:true', 1, 0, 'ok'),
  sub(6000, K, 2, 0, 'ok'),
];
const edge = (gap: number): Sub[] => [sub(0, K, 1, 0, 'ok'), sub(gap, K, 2, 0, 'ok')];
const cap = (last: number): Sub[] => [
  sub(0, K, 1, 0, 'ok'),
  ...Array.from({ length: 6 }, () => sub(4999, null, 0, 0, 'ok')),
  sub(last, null, 0, 0, 'ok'),
];

describe('constructed histories', () => {
  test('a synchronous throw does not wedge the queue', () =>
    expectHistory(
      [sub(0, K, 1, 0, 'throw'), sub(1000, K, 2, 0, 'ok')],
      ['0@0', '1@6000'],
      ['e0', 'v1'],
    ));

  test('fold tie: three writes fold into the first rank-5 write', () =>
    expectHistory(foldTie, ['0@0', '2@8000'], ['v0', 'v2', 'v2', 'v2']));

  test('null keys never fold', () =>
    expectHistory(nullPair, ['0@0', '1@8000', '2@13000'], ['v0', 'v1', 'v2']));

  test('lower while higher in flight shares the higher outcome', () =>
    expectHistory([sub(0, K, 5, 3000, 'ok'), sub(100, K, 3, 0, 'ok')], ['0@0'], ['v0', 'v0']));

  test('lower in the window after a successful higher shares the higher outcome', () =>
    expectHistory([sub(0, K, 5, 500, 'ok'), sub(2100, K, 3, 0, 'ok')], ['0@0'], ['v0', 'v0']));

  test('lower after a failed higher is sent', () =>
    expectHistory(lowerAfterFailedHigher, ['0@0', '1@7100'], ['e0', 'v1']));

  test('lower in a later burst is sent', () =>
    expectHistory(
      [sub(0, K, 5, 500, 'ok'), sub(6000, K, 3, 0, 'ok')],
      ['0@0', '1@6000'],
      ['v0', 'v1'],
    ));

  test('rewatch resets the burst', () =>
    expectHistory(rewatchReset, ['0@0', '1@7000', '2@13000'], ['v0', 'v1', 'v2']));

  test('submit 4999 ms after a settle restarts the window', () =>
    expectHistory(edge(4999), ['0@0', '1@9999'], ['v0', 'v1']));

  test('submit 5000 ms after a settle still restarts the window', () =>
    expectHistory(edge(5000), ['0@0', '1@10000'], ['v0', 'v1']));

  test('submit 5001 ms after a settle starts at once', () =>
    expectHistory(edge(5001), ['0@0', '1@5001'], ['v0', 'v1']));

  test('submit 29999 ms after a settle restarts the window', async () => {
    const a = await play(cap(5));
    for (const check of allLaws) expect(check(a)).toBeUndefined();
    expect(a.runs[1]!.start).toBe(34_999);
  });

  test('submit 30000 ms after a settle hits the hold cap', async () => {
    const a = await play(cap(6));
    for (const check of allLaws) expect(check(a)).toBeUndefined();
    expect(a.runs[1]!.start).toBe(34_994);
  });

  test('submit 30001 ms after a settle hits the hold cap', async () => {
    const a = await play(cap(7));
    for (const check of allLaws) expect(check(a)).toBeUndefined();
    expect(a.runs[1]!.start).toBe(34_994);
  });
});

const renameRuns = (t: Trace, map: (id: number) => number) => {
  for (const r of [...t.starts, ...t.dones]) r.id = map(r.id);
  for (const c of t.settled) c.run = map(c.run);
};
const setStart = (field: 'time' | 'seq', value: number) => (t: Trace) => {
  t.starts.find((r) => r.id === 1)![field] = value;
};

describe('calibration: each law check fails on a corrupted run', () => {
  test.each<[string, Check, Sub[], (t: Trace) => void]>([
    [
      'a caller never settles',
      checkC1,
      foldTie,
      (t) => {
        t.settled = t.settled.filter((c) => c.i !== 3);
      },
    ],
    [
      'a caller settles twice',
      checkC1,
      foldTie,
      (t) => {
        t.settled.push(...t.settled.filter((c) => c.i === 0));
      },
    ],
    [
      'a caller gets the wrong outcome kind',
      checkC1,
      foldTie,
      (t) => {
        t.settled.find((c) => c.i === 1)!.kind = 'error';
      },
    ],
    [
      'the group sends a lower rank',
      checkC2,
      foldTie,
      (t) => renameRuns(t, (id) => (id === 2 ? 1 : id)),
    ],
    [
      'a null key shares an outcome',
      checkC2,
      nullPair,
      (t) => {
        t.settled.find((c) => c.i === 2)!.run = 1;
      },
    ],
    ['a run starts 1 ms early', checkC3, edge(5000), setStart('time', 9999)],
    ['a run starts 1 ms late', checkC3, edge(5000), setStart('time', 10001)],
    ['a run starts before the last one settled', checkC3, edge(5000), setStart('seq', 0)],
    [
      'a lower rank is sent after a higher one',
      checkC4,
      foldTie,
      (t) => renameRuns(t, (id) => (id === 0 ? 2 : id === 2 ? 0 : id)),
    ],
    [
      'a lower rank is skipped after a rewatch reset its key',
      checkC4,
      rewatchReset,
      (t) => {
        t.starts = t.starts.filter((r) => r.id !== 2);
        t.dones = t.dones.filter((r) => r.id !== 2);
        t.settled.find((c) => c.i === 2)!.run = 0;
      },
    ],
    [
      'a higher run succeeds before the lower one is sent',
      checkC4,
      lowerAfterFailedHigher,
      (t) => {
        t.dones.find((r) => r.id === 0)!.kind = 'value';
        t.settled.find((c) => c.i === 0)!.kind = 'value';
      },
    ],
  ])('%s', async (_name, check, history, corrupt) => {
    const plan = resolvePlan(history);
    const trace = await drive(plan);
    expect(check(analyze(plan, trace))).toBeUndefined();
    corrupt(trace);
    expect(check(analyze(plan, trace))).toBeString();
  });
});
