/**
 * This oracle owns the AniList write queue's promise to callers of `submit()`:
 * every write settles once with the outcome of the run that carried it, waiting
 * writes of one entry fold into their highest rank, runs keep their spacing, and
 * AniList never receives a lower progress after a higher one in one burst. It
 * owns `src/features/log-media/anilist-write-queue.ts`.
 *
 * ```ts
 * queue.submit('1:false', 5, run) // → settles once with the outcome of the run that carried it, even if `run` throws before returning a promise
 * queue.submit('1:false', 3, run) // → shares the outcome of the one run sent for the writes waiting on '1:false', and that run has rank 5
 * queue.submit(null, 0, run) // → always its own run: a null key never folds
 * queue.submit('1:false', 3, run) // → a run starts at least 5 s after the last one settled, at most 35 s when other keys keep restarting the window
 * queue.submit('1:false', 3, run) // → resolves with the outcome of the successful rank 5 run of the same burst; `run` never runs, unless a successful '1:true' write (resets '1:false') ran after the rank 5 run
 * ```
 *
 * Why does a write for progress 3 wait, or vanish, behind progress 5? AniList
 * keeps one overwritten counter per entry. Sending 3 after 5 erases episodes 4
 * and 5. The write for 3 can arrive while 5 is in flight, or inside the settle
 * window after 5 succeeded. Neither is a folding case: 5 is no longer waiting.
 *
 * Three parts decide the timing. The settle window opens when a run settles and
 * lasts 5 s. A submit inside the window restarts it, unless the hold cap (30 s
 * after the settle) has passed. A burst is the stretch of time from the first
 * write until the queue is idle: nothing pending, nothing in flight, window
 * closed.
 *
 * C1. For every schedule of submits, every `submit()` promise settles exactly
 * once, with the outcome of a run that actually ran, and no accepted write
 * waits forever, also after a run that throws before it returns a promise
 * ("Serializes AniList writes", and the test "a rejection does not wedge the
 * queue"). When it breaks, one throwing run wedges every later write.
 *
 * C2. For every group of writes waiting with the same non-null key, the run
 * sent has the highest rank of the group, and every caller of the group shares
 * its outcome. A null key never folds (the doc of `submit`). Which of several
 * runs with equal top rank is sent is free: any is accepted.
 *
 * C3. For every schedule, runs never overlap. A run starts exactly when the
 * settle window closes (5 s after the settle, restarted by each submit that
 * arrives before 30 s after the settle) or when its oldest waiting write
 * arrives, whichever is later. A submit at 4999, 5000 and 5001 ms, and at 29999,
 * 30000 and 30001 ms after a settle, are the edges.
 *
 * C4. For every burst of writes to one non-null key, the queue never sends a
 * lower rank after a higher rank was sent successfully in that burst. The lower
 * write's callers resolve with that higher run's outcome. Decision by Gian
 * (GitHub glpecile), 2026-12-05: AniList must not lose logs. Exception, also
 * Decision by Gian (GitHub glpecile), 2026-12-05: a write that resets that key
 * (a rewatch of the same entry) and succeeded after the higher run lifts the ban.
 *
 * How the oracle knows. The driver runs the real queue on a discrete-event clock
 * and fake runs. At one instant, submits go first, run completions second, queue
 * timers last: a submit at the very instant the window closes is still inside
 * it. Each fake run resolves, rejects, or throws as the history decides, and
 * every event gets a sequence number. The model reads the plan and which run
 * carried which caller from the trace, and derives the settle window from the
 * settle times and submit times alone. It is a relation check, not a second
 * queue: it does not predict which of several legal groups goes next.
 *
 * Limits. Writes of unrelated keys can restart the window and delay a write up
 * to the hold cap. A burst is the memory of C4: across bursts the planner's
 * AniList read decides (`planLogWrite`). When a higher run fails, the lower
 * write may be sent or may share the failure. Ranks are integers from 0 to 5,
 * runs last up to 3 s, and a history has at most 10 submits.
 */
import fc from "fast-check";
import {
  oracleProperty,
  pass,
  violation,
  type Observation,
  type Verdict,
} from "@tanstack/oracles";

import { createAniListWriteQueue } from "@/features/log-media/anilist-write-queue";

globalThis.fetch = (() => {
  throw new Error("oracle: the AniList queue never sends a request");
}) as unknown as typeof fetch;

const FOLD_WINDOW_MS = 5_000;
const MAX_HOLD_MS = 30_000;

type Key = string | null;
type Out = "ok" | "reject" | "throw";
interface Sub {
  gap: number;
  key: Key;
  rank: number;
  dur: number;
  out: Out;
}
type History = Sub[];
type Plan = Array<Sub & { at: number }>;

const sub = (
  gap: number,
  key: Key,
  rank: number,
  dur: number,
  out: Out,
): Sub => ({
  gap,
  key,
  rank,
  dur,
  out,
});
const K = "1:false";

const resetOf = (key: Key): string | undefined =>
  key?.endsWith(":true") ? key.replace(/:true$/, ":false") : undefined;

const resolve = (history: History): Plan => {
  let at = 0;
  return history.map((s) => {
    at += s.gap;
    return { ...s, at };
  });
};


interface SubmitObs {
  i: number;
  seq: number;
  time: number;
}
interface StartObs {
  id: number;
  seq: number;
  time: number;
}
interface DoneObs {
  id: number;
  seq: number;
  time: number;
  kind: "value" | "error" | "throw";
}
interface SettledObs {
  i: number;
  seq: number;
  time: number;
  kind: "value" | "error";
  run: number;
}

interface Ev {
  at: number;
  prio: number;
  n: number;
  fn: () => void;
}

async function drive(
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const events: Ev[] = [];
  let n = 0;
  let now = 0;
  let stamp = 0;
  const push = (at: number, prio: number, fn: () => void) =>
    events.push({ at, prio, n: n++, fn });
  const realSetTimeout = globalThis.setTimeout;
  const realNow = Date.now;
  globalThis.setTimeout = ((run: () => void, ms: number) => {
    push(now + ms, 2, run);
  }) as unknown as typeof setTimeout;
  Date.now = () => now;
  try {
    await play();
  } finally {
    globalThis.setTimeout = realSetTimeout;
    Date.now = realNow;
  }

  async function play() {
    const queue = createAniListWriteQueue();

    const runFn = (id: number): Promise<number> => {
      const s = plan[id]!;
      observe("start", { id, seq: ++stamp, time: now } satisfies StartObs);
      if (s.out === "throw") {
        observe("done", {
          id,
          seq: ++stamp,
          time: now,
          kind: "throw",
        } satisfies DoneObs);
        throw new Error(`run:${id}`);
      }
      return new Promise<number>((res, rej) =>
        push(now + s.dur, 1, () => {
          observe("done", {
            id,
            seq: ++stamp,
            time: now,
            kind: s.out === "ok" ? "value" : "error",
          } satisfies DoneObs);
          if (s.out === "ok") res(id);
          else rej(new Error(`run:${id}`));
        }),
      );
    };

    plan.forEach((s, i) =>
      push(s.at, 0, () => {
        observe("submit", { i, seq: ++stamp, time: now } satisfies SubmitObs);
        queue
          .submit(s.key, s.rank, () => runFn(i), resetOf(s.key))
          .then(
            (run) =>
              observe("settled", {
                i,
                seq: ++stamp,
                time: now,
                kind: "value",
                run,
              } satisfies SettledObs),
            (error: unknown) =>
              observe("settled", {
                i,
                seq: ++stamp,
                time: now,
                kind: "error",
                run: Number(String((error as Error).message).slice(4)),
              } satisfies SettledObs),
          );
      }),
    );

    for (let guard = 0; events.length > 0; guard += 1) {
      if (guard > 2_000) throw new Error("driver: event bound passed");
      events.sort((a, b) => a.at - b.at || a.prio - b.prio || a.n - b.n);
      const ev = events.shift()!;
      now = Math.max(now, ev.at);
      try {
        ev.fn();
      } catch (error) {
        observe("escaped", {
          message: String((error as Error).message),
          time: now,
        });
      }
      for (let i = 0; i < 50; i += 1) await Promise.resolve();
    }
  }
}


interface RunRec {
  id: number;
  key: Key;
  rank: number;
  startSeq: number;
  start: number;
  done?: { seq: number; time: number; kind: "value" | "error" | "throw" };
}
interface CallerRec {
  i: number;
  key: Key;
  rank: number;
  at: number;
  seq?: number;
  settled: Array<{ kind: "value" | "error"; run: number; seq: number }>;
}
interface Analysis {
  callers: CallerRec[];
  runs: RunRec[];
  runById: Map<number, RunRec>;
  carrier: Array<number | undefined>;
  windowEnd: Map<number, number>;
  burst: number[];
  expectedStart: Map<number, number>;
  escaped: string[];
}

function analyze(plan: Plan, trace: ReadonlyArray<Observation>): Analysis {
  const callers: CallerRec[] = plan.map((s, i) => ({
    i,
    key: s.key,
    rank: s.rank,
    at: s.at,
    settled: [],
  }));
  const runById = new Map<number, RunRec>();
  const escaped: string[] = [];
  for (const { checkpoint, value } of trace) {
    if (checkpoint === "submit") {
      const o = value as SubmitObs;
      callers[o.i]!.seq = o.seq;
    } else if (checkpoint === "start") {
      const o = value as StartObs;
      const s = plan[o.id]!;
      runById.set(o.id, {
        id: o.id,
        key: s.key,
        rank: s.rank,
        startSeq: o.seq,
        start: o.time,
      });
    } else if (checkpoint === "done") {
      const o = value as DoneObs;
      const run = runById.get(o.id);
      if (run) run.done = { seq: o.seq, time: o.time, kind: o.kind };
    } else if (checkpoint === "settled") {
      const o = value as SettledObs;
      callers[o.i]!.settled.push({ kind: o.kind, run: o.run, seq: o.seq });
    } else if (checkpoint === "escaped")
      escaped.push((value as { message: string }).message);
  }
  const runs = [...runById.values()].sort((a, b) => a.startSeq - b.startSeq);
  const carrier = callers.map((c) =>
    c.settled.length === 1 ? c.settled[0]!.run : undefined,
  );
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
    expectedStart.set(
      run.id,
      Math.max(from, Math.min(...waiting.map((c) => c.at))),
    );
  });

  return {
    callers,
    runs,
    runById,
    carrier,
    windowEnd,
    burst,
    expectedStart,
    escaped,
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

function reachedStates(a: Analysis): string[] {
  const out = new Set<string>();
  for (const r of a.runs) {
    if (r.done?.kind === "throw") {
      out.add("sync-throw-run");
      if (a.callers.some((c) => c.seq !== undefined && c.seq > r.startSeq)) {
        out.add("write-after-sync-throw");
      }
    }
    const waiting = waitingAt(a, r);
    if (r.key !== null && r.done?.kind === "value") {
      for (const s of a.callers) {
        if (
          s.key === r.key &&
          s.rank < r.rank &&
          s.seq !== undefined &&
          resetBetween(a, r.key, r.done.seq, s.seq)
        )
          out.add("rewatch-resets-burst");
      }
    }
    if (r.key !== null) {
      const ranks = waiting.filter((c) => c.key === r.key).map((c) => c.rank);
      if (new Set(ranks).size >= 2) out.add("fold-group");
      if (ranks.filter((x) => x === Math.max(...ranks)).length >= 2)
        out.add("equal-rank-tie");
      for (const s of a.callers) {
        if (
          s.key !== r.key ||
          s.rank >= r.rank ||
          s.seq === undefined ||
          s.seq < r.startSeq
        )
          continue;
        if (r.done === undefined) continue;
        if (r.done.kind !== "value") out.add("lower-after-failed-higher");
        else if (s.seq < r.done.seq) out.add("lower-while-higher-in-flight");
        else if (a.burst[s.i] === a.burst[r.id])
          out.add("lower-in-window-after-ok");
        else out.add("lower-in-later-burst");
      }
    }
    if (waiting.filter((c) => c.key === null).length >= 2)
      out.add("null-pending-pair");
    if (r.done) {
      for (const c of a.callers) {
        if (c.seq === undefined || c.seq <= r.done.seq) continue;
        const d = c.at - r.done.time;
        if (d >= 4999 && d <= 5001) out.add(`edge-${d}`);
        if (d >= 29999 && d <= 30001) out.add(`cap-${d}`);
      }
    }
  }
  return [...out];
}

const resetBetween = (
  a: Analysis,
  key: Key,
  afterSeq: number,
  beforeSeq: number,
): boolean =>
  a.runs.some(
    (z) =>
      z.done?.kind === "value" &&
      resetOf(z.key) === key &&
      z.done.seq > afterSeq &&
      z.done.seq < beforeSeq,
  );

const statesList = [
  "rewatch-resets-burst",
  "sync-throw-run",
  "write-after-sync-throw",
  "fold-group",
  "equal-rank-tie",
  "null-pending-pair",
  "lower-while-higher-in-flight",
  "lower-in-window-after-ok",
  "lower-after-failed-higher",
  "lower-in-later-burst",
  "edge-4999",
  "edge-5000",
  "edge-5001",
  "cap-29999",
  "cap-30000",
  "cap-30001",
];


const subArb: fc.Arbitrary<Sub> = fc.record({
  gap: fc.oneof(
    { weight: 4, arbitrary: fc.integer({ min: 0, max: 2_000 }) },
    { weight: 3, arbitrary: fc.integer({ min: 0, max: 9_000 }) },
    { weight: 2, arbitrary: fc.constantFrom(4999, 5000, 5001) },
    { weight: 1, arbitrary: fc.integer({ min: 25_000, max: 40_000 }) },
  ),
  key: fc.constantFrom<Key>("1:false", "1:true", "2:false", null),
  rank: fc.integer({ min: 0, max: 5 }),
  dur: fc.constantFrom(0, 0, 1, 500, 3_000),
  out: fc.constantFrom<Out>("ok", "ok", "reject", "throw"),
});

const edge = (gap: number): History => [
  sub(0, K, 1, 0, "ok"),
  sub(gap, K, 2, 0, "ok"),
];
const cap = (last: number): History => [
  sub(0, K, 1, 0, "ok"),
  ...Array.from({ length: 6 }, () => sub(4999, null, 0, 0, "ok")),
  sub(last, null, 0, 0, "ok"),
];

const histories = {
  arbitrary: fc.array(subArb, { minLength: 1, maxLength: 10 }),
  states: statesList,
  runs: 60,
  fixedSeeds: [1],
  bases: 1,
  constructed: [
    {
      name: "throw then write",
      enters: ["sync-throw-run", "write-after-sync-throw"],
      build: (): History => [
        sub(0, K, 1, 0, "throw"),
        sub(1000, K, 2, 0, "ok"),
      ],
    },
    {
      name: "fold tie",
      enters: ["fold-group", "equal-rank-tie"],
      build: (): History => [
        sub(0, K, 1, 3000, "ok"),
        sub(100, K, 3, 0, "ok"),
        sub(100, K, 5, 0, "ok"),
        sub(100, K, 5, 0, "ok"),
      ],
    },
    {
      name: "null pair",
      enters: ["null-pending-pair"],
      build: (): History => [
        sub(0, K, 1, 3000, "ok"),
        sub(100, null, 2, 0, "ok"),
        sub(100, null, 3, 0, "ok"),
      ],
    },
    {
      name: "lower while higher in flight",
      enters: ["lower-while-higher-in-flight"],
      build: (): History => [sub(0, K, 5, 3000, "ok"), sub(100, K, 3, 0, "ok")],
    },
    {
      name: "lower in window after ok",
      enters: ["lower-in-window-after-ok"],
      build: (): History => [sub(0, K, 5, 500, "ok"), sub(2100, K, 3, 0, "ok")],
    },
    {
      name: "lower after failed higher",
      enters: ["lower-after-failed-higher"],
      build: (): History => [
        sub(0, K, 5, 500, "reject"),
        sub(2100, K, 3, 0, "ok"),
      ],
    },
    {
      name: "lower in later burst",
      enters: ["lower-in-later-burst"],
      build: (): History => [sub(0, K, 5, 500, "ok"), sub(6000, K, 3, 0, "ok")],
    },
    {
      name: "rewatch resets the burst",
      enters: ["rewatch-resets-burst"],
      build: (): History => [
        sub(0, K, 5, 0, "ok"),
        sub(2000, "1:true", 1, 0, "ok"),
        sub(6000, K, 2, 0, "ok"),
      ],
    },
    {
      name: "submit 4999 after settle",
      enters: ["edge-4999"],
      build: (): History => edge(4999),
    },
    {
      name: "submit 5000 after settle",
      enters: ["edge-5000"],
      build: (): History => edge(5000),
    },
    {
      name: "submit 5001 after settle",
      enters: ["edge-5001"],
      build: (): History => edge(5001),
    },
    {
      name: "submit 29999 after settle",
      enters: ["cap-29999"],
      build: (): History => cap(5),
    },
    {
      name: "submit 30000 after settle",
      enters: ["cap-30000"],
      build: (): History => cap(6),
    },
    {
      name: "submit 30001 after settle",
      enters: ["cap-30001"],
      build: (): History => cap(7),
    },
  ],
};


const bad = (law: string, checkpoint: string, difference: string): Verdict =>
  violation(checkpoint, difference, law);

function checkC1(
  _plan: Plan,
  _trace: ReadonlyArray<Observation>,
  a: Analysis,
): Verdict {
  for (const c of a.callers) {
    if (c.settled.length === 0)
      return bad("C1", "settled", `submit ${c.i} never settled`);
    if (c.settled.length > 1)
      return bad(
        "C1",
        "settled",
        `submit ${c.i} settled ${c.settled.length} times`,
      );
    const { kind, run } = c.settled[0]!;
    const ran = a.runById.get(run);
    if (ran?.done === undefined)
      return bad(
        "C1",
        "settled",
        `submit ${c.i} settled with run ${run}, which never finished`,
      );
    if ((kind === "value") !== (ran.done.kind === "value")) {
      return bad(
        "C1",
        "settled",
        `submit ${c.i} settled ${kind}, run ${run} ended ${ran.done.kind}`,
      );
    }
  }
  const escaped = a.escaped[0];
  return escaped === undefined
    ? pass
    : bad("C1", "escaped", `a throw escaped the queue: ${escaped}`);
}

function checkC2(
  _plan: Plan,
  _trace: ReadonlyArray<Observation>,
  a: Analysis,
): Verdict {
  for (const c of a.callers) {
    const id = a.carrier[c.i];
    if (c.key === null && id !== undefined && id !== c.i) {
      return bad(
        "C2",
        "carrier",
        `null-key submit ${c.i} shared the outcome of run ${id}`,
      );
    }
  }
  for (const r of a.runs) {
    if (r.key === null) continue;
    const group = waitingAt(a, r).filter((c) => c.key === r.key);
    const top = Math.max(r.rank, ...group.map((c) => c.rank));
    if (r.rank !== top)
      return bad(
        "C2",
        "rank",
        `run ${r.id} sent rank ${r.rank}, its group held rank ${top}`,
      );
    for (const c of group) {
      const id = a.carrier[c.i];
      if (id !== undefined && id !== r.id) {
        return bad(
          "C2",
          "carrier",
          `submit ${c.i} waited with run ${r.id}, got the outcome of run ${id}`,
        );
      }
    }
  }
  return pass;
}

function checkC3(
  _plan: Plan,
  _trace: ReadonlyArray<Observation>,
  a: Analysis,
): Verdict {
  for (const [k, r] of a.runs.entries()) {
    const prev = a.runs[k - 1];
    if (
      prev !== undefined &&
      (prev.done === undefined || prev.done.seq > r.startSeq)
    ) {
      return bad(
        "C3",
        "overlap",
        `run ${r.id} started before run ${prev.id} settled`,
      );
    }
    if (prev?.done !== undefined && r.start - prev.done.time < FOLD_WINDOW_MS) {
      return bad(
        "C3",
        "spacing",
        `run ${r.id} started ${r.start - prev.done.time} ms after the settle`,
      );
    }
    const want = a.expectedStart.get(r.id);
    if (want !== undefined && r.start !== want) {
      return bad(
        "C3",
        "start",
        `run ${r.id} started at ${r.start}, owed at ${want}`,
      );
    }
  }
  return pass;
}

function checkC4(
  _plan: Plan,
  _trace: ReadonlyArray<Observation>,
  a: Analysis,
): Verdict {
  for (const [k, later] of a.runs.entries()) {
    if (later.key === null) continue;
    for (const earlier of a.runs.slice(0, k)) {
      if (
        earlier.key === later.key &&
        earlier.done?.kind === "value" &&
        earlier.rank > later.rank &&
        a.burst[earlier.id] === a.burst[later.id] &&
        !resetBetween(a, later.key, earlier.done.seq, later.startSeq)
      ) {
        return bad(
          "C4",
          "sent",
          `rank ${later.rank} (run ${later.id}) sent after rank ${earlier.rank} succeeded (run ${earlier.id})`,
        );
      }
    }
  }
  for (const c of a.callers) {
    if (c.key === null || c.seq === undefined) continue;
    const given =
      a.carrier[c.i] === undefined ? undefined : a.runById.get(a.carrier[c.i]!);
    if (
      given !== undefined &&
      given.startSeq < c.seq &&
      a.burst[given.id] !== a.burst[c.i]
    ) {
      return bad(
        "C4",
        "carrier",
        `submit ${c.i} got the outcome of run ${given.id}, sent in an earlier burst`,
      );
    }
    const settledSeq = c.settled[0]?.seq ?? Infinity;
    if (
      given?.done !== undefined &&
      given.startSeq < c.seq &&
      resetBetween(a, c.key, given.done.seq, settledSeq)
    ) {
      return bad(
        "C4",
        "carrier",
        `submit ${c.i} (rank ${c.rank}) got run ${given.id}, skipped after a reset of its key`,
      );
    }
    const higher = a.runs.find(
      (r) =>
        r.key === c.key &&
        r.done?.kind === "value" &&
        r.rank > c.rank &&
        r.startSeq < c.seq! &&
        a.burst[r.id] === a.burst[c.i] &&
        !resetBetween(a, r.key, r.done.seq, settledSeq),
    );
    if (higher === undefined) continue;
    const id = a.carrier[c.i];
    const carrierRun = id === undefined ? undefined : a.runById.get(id);
    if (
      id !== undefined &&
      (carrierRun?.done?.kind !== "value" || carrierRun.rank <= c.rank)
    ) {
      return bad(
        "C4",
        "carrier",
        `submit ${c.i} (rank ${c.rank}) got run ${id}, not a successful higher run`,
      );
    }
  }
  return pass;
}


type Corrupt = (
  trace: ReadonlyArray<Observation>,
) => ReadonlyArray<Observation>;

const edit =
  (
    fn: (
      checkpoint: string,
      v: Record<string, number | string>,
    ) => Record<string, number | string>,
  ): Corrupt =>
  (trace) =>
    trace.map((o) => ({
      checkpoint: o.checkpoint,
      value: fn(o.checkpoint, {
        ...(o.value as Record<string, number | string>),
      }),
    }));

const renameRuns = (map: (id: number) => number): Corrupt =>
  edit((checkpoint, v) => {
    if (checkpoint === "start" || checkpoint === "done")
      v.id = map(v.id as number);
    if (checkpoint === "settled") v.run = map(v.run as number);
    return v;
  });

const calibration = (
  name: string,
  law: string,
  history: string,
  corrupt: Corrupt,
) => ({
  name,
  law,
  history: { constructed: history },
  corrupt: (trace: ReadonlyArray<Observation>) => corrupt(trace),
});

const setStart = (id: number, field: "time" | "seq", value: number): Corrupt =>
  edit((checkpoint, v) => {
    if (checkpoint === "start" && v.id === id) v[field] = value;
    return v;
  });

const law = (statement: string, authority: string, limits: string) => ({
  statement,
  authority,
  limits,
});

oracleProperty<History, Analysis, Plan>({
  id: "anilist-write-queue/C1 settles once",
  law: law(
    "For every schedule of submits, every submit() promise settles exactly once, with the outcome of a run that ran, and no accepted write waits forever, also after a run that throws before it returns a promise.",
    'anilist-write-queue.ts:34 "Serializes AniList writes"; anilist-write-queue.test.ts:119 "a rejection does not wedge the queue".',
    "Which run carries a write is C2. Ranks 0..5, runs up to 3 s, at most 10 submits.",
  ),
  owns: ["src/features/log-media/anilist-write-queue.ts"],
  histories,
  resolve,
  model: analyze,
  reached: (_plan, _trace, a) => reachedStates(a),
  driver: drive,
  check: checkC1,
  calibrations: [
    calibration("a caller never settles", "C1", "fold tie", (t) =>
      t.filter(
        (o) => !(o.checkpoint === "settled" && (o.value as SettledObs).i === 3),
      ),
    ),
    calibration("a caller settles twice", "C1", "fold tie", (t) => [
      ...t,
      ...t.filter(
        (o) => o.checkpoint === "settled" && (o.value as SettledObs).i === 0,
      ),
    ]),
    calibration("a caller gets the wrong outcome kind", "C1", "fold tie", (t) =>
      edit((checkpoint, v) => {
        if (checkpoint === "settled" && v.i === 1) v.kind = "error";
        return v;
      })(t),
    ),
  ],
});

oracleProperty<History, Analysis, Plan>({
  id: "anilist-write-queue/C2 folds to the highest rank",
  law: law(
    "For every group of writes waiting with the same non-null key, the run sent has the highest rank of the group and every caller of the group shares its outcome; a null key never folds.",
    'anilist-write-queue.ts:27-28 "collapse into the highest `rank` (all callers share its outcome); `null` never folds".',
    "Which of several equal-rank runs is sent is free. Which group goes first is free. Writes that an earlier run already carried are not waiting.",
  ),
  owns: ["src/features/log-media/anilist-write-queue.ts"],
  histories,
  resolve,
  model: analyze,
  reached: (_plan, _trace, a) => reachedStates(a),
  driver: drive,
  check: checkC2,
  calibrations: [
    calibration(
      "the group sends a lower rank",
      "C2",
      "fold tie",
      renameRuns((id) => (id === 2 ? 1 : id)),
    ),
    calibration("a null key shares an outcome", "C2", "null pair", (t) =>
      edit((checkpoint, v) => {
        if (checkpoint === "settled" && v.i === 2) v.run = 1;
        return v;
      })(t),
    ),
  ],
});

oracleProperty<History, Analysis, Plan>({
  id: "anilist-write-queue/C3 spacing and hold cap",
  law: law(
    "For every schedule, runs never overlap, and a run starts at the later of the window end (5 s after the settle, restarted by each submit before 30 s after the settle) and the arrival of its oldest waiting write.",
    "anilist-write-queue.ts FOLD_WINDOW_MS = 5_000 and MAX_HOLD_MS = 30_000; anilist-write-queue.test.ts.",
    "Writes of unrelated keys may restart the window and delay a write up to the hold cap. At one instant a submit goes before the window closes (clock rule of the driver).",
  ),
  owns: ["src/features/log-media/anilist-write-queue.ts"],
  histories,
  resolve,
  model: analyze,
  reached: (_plan, _trace, a) => reachedStates(a),
  driver: drive,
  check: checkC3,
  calibrations: [
    calibration(
      "a run starts 1 ms early",
      "C3",
      "submit 5000 after settle",
      setStart(1, "time", 9999),
    ),
    calibration(
      "a run starts 1 ms late",
      "C3",
      "submit 5000 after settle",
      setStart(1, "time", 10001),
    ),
    calibration(
      "a run starts before the last one settled",
      "C3",
      "submit 5000 after settle",
      setStart(1, "seq", 0),
    ),
  ],
});

oracleProperty<History, Analysis, Plan>({
  id: "anilist-write-queue/C4 never lowers progress in a burst",
  law: law(
    "For every burst of writes to one non-null key, the queue never sends a lower rank after a higher rank for that key was sent successfully in the same burst, unless a write that resets that key (a rewatch of the same entry) succeeded after it; such a lower write's callers resolve with the higher run's outcome.",
    "Decision by Gian (GitHub glpecile), 2026-12-05: AniList must not lose logs (progress 3 after progress 5 erases episodes 4 and 5). Exception, Decision by Gian (GitHub glpecile), 2026-12-05: a rewatch of the same entry resets the key.",
    "A burst is the memory of this law: across bursts the planner's AniList read decides (planLogWrite). After a failed higher run the lower write may be sent or share the failure.",
  ),
  owns: ["src/features/log-media/anilist-write-queue.ts"],
  histories,
  resolve,
  model: analyze,
  reached: (_plan, _trace, a) => reachedStates(a),
  driver: drive,
  check: checkC4,
  calibrations: [
    calibration(
      "a lower rank is sent after a higher one",
      "C4",
      "fold tie",
      renameRuns((id) => (id === 0 ? 2 : id === 2 ? 0 : id)),
    ),
    calibration(
      "a lower rank is skipped after a rewatch reset its key",
      "C4",
      "rewatch resets the burst",
      (t) =>
        edit((checkpoint, v) => {
          if (checkpoint === "settled" && v.i === 2) v.run = 0;
          return v;
        })(
          t.filter(
            (o) =>
              !(
                (o.checkpoint === "start" || o.checkpoint === "done") &&
                (o.value as StartObs).id === 2
              ),
          ),
        ),
    ),
    calibration(
      "a higher run succeeds before the lower one is sent",
      "C4",
      "lower after failed higher",
      (t) =>
        edit((checkpoint, v) => {
          if (
            (checkpoint === "done" && v.id === 0) ||
            (checkpoint === "settled" && v.i === 0)
          )
            v.kind = "value";
          return v;
        })(t),
    ),
  ],
});
