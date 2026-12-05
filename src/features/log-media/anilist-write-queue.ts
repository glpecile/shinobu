/**
 * AniList's rate limit is 30 req/min (docs/solutions/web-cors-anilist.md),
 * each log costs two requests (`getEntryState` + `SaveMediaListEntry`), and
 * progress is a single overwritten counter per entry. Coalesce queued writes
 * per entry instead of retrying on 429 (docs/solutions/anilist-rate-limit-retry-storm.md).
 * Within a burst, a write is never sent with a lower rank than one already sent
 * successfully for its key: its callers share that earlier outcome instead,
 * unless a later successful write named that key in `resets` (a rewatch).
 */

const FOLD_WINDOW_MS = 5_000;

const MAX_HOLD_MS = 30_000;

export interface FoldClock {
  schedule: (run: () => void, ms: number) => void;
  now: () => number;
}

const REAL_CLOCK: FoldClock = {
  schedule: (run, ms) => {
    setTimeout(run, ms);
  },
  now: () => Date.now(),
};

interface Waiter<T> {
  key: string | null;
  rank: number;
  resets?: string;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

export interface AniListWriteQueue {
  /**
   * Serializes AniList writes. Waiting calls with the same non-null `key`
   * collapse into the highest `rank` (all callers share its outcome); `null`
   * never folds (e.g. film rewatches, where `repeat` increments). When a run
   * succeeds, the memory of the key named in `resets` is dropped.
   */
  submit: <T>(
    key: string | null,
    rank: number,
    run: () => Promise<T>,
    resets?: string,
  ) => Promise<T>;
}

export function createAniListWriteQueue(clock: FoldClock = REAL_CLOCK): AniListWriteQueue {
  let inFlight = false;
  let settling = false;
  let holdStartedAt = 0;
  let window = 0;
  const pending: Waiter<unknown>[] = [];
  const sent = new Map<string, { rank: number; value: unknown }>();

  function endBurstIfIdle(): void {
    if (!inFlight && !settling && pending.length === 0) sent.clear();
  }

  function drain(): void {
    if (inFlight || settling || pending.length === 0) return;
    const head = pending.shift()!;
    const batch = [head];
    if (head.key != null) {
      for (let i = pending.length - 1; i >= 0; i -= 1) {
        if (pending[i]!.key === head.key) batch.unshift(...pending.splice(i, 1));
      }
    }
    const winner = batch.reduce((best, waiter) => (waiter.rank > best.rank ? waiter : best));

    const done = winner.key == null ? undefined : sent.get(winner.key);
    if (done && winner.rank < done.rank) {
      for (const waiter of batch) waiter.resolve(done.value);
      drain();
      endBurstIfIdle();
      return;
    }

    inFlight = true;
    void new Promise<unknown>((resolve) => resolve(winner.run())).then(
      (value) => {
        if (winner.key != null && winner.rank > (sent.get(winner.key)?.rank ?? -Infinity)) {
          sent.set(winner.key, { rank: winner.rank, value });
        }
        for (const waiter of batch) {
          if (waiter.resets !== undefined) sent.delete(waiter.resets);
          waiter.resolve(value);
        }
        settle();
      },
      (error: unknown) => {
        for (const waiter of batch) {
          const covered = waiter.key == null ? undefined : sent.get(waiter.key);
          if (covered && waiter.rank < covered.rank) waiter.resolve(covered.value);
          else waiter.reject(error);
        }
        settle();
      },
    );
  }

  function settle(): void {
    inFlight = false;
    settling = true;
    holdStartedAt = clock.now();
    restartWindow();
  }

  function restartWindow(): void {
    const current = ++window;
    clock.schedule(() => {
      if (current !== window) return;
      settling = false;
      drain();
      endBurstIfIdle();
    }, FOLD_WINDOW_MS);
  }

  return {
    submit(key, rank, run, resets) {
      return new Promise((resolve, reject) => {
        pending.push({ key, rank, resets, run, resolve, reject } as unknown as Waiter<unknown>);
        if (settling && clock.now() - holdStartedAt < MAX_HOLD_MS) restartWindow();
        drain();
      });
    },
  };
}
