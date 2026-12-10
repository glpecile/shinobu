import type { ProviderWriteResult } from '@/lib/providers/types';
import { ProviderNetworkError, ProviderRateLimitError } from '@/lib/providers/errors';

/** The pause between two Simkl history POSTs, from the end of the first one. */
export const SIMKL_WRITE_GAP_MS = 2_000;

interface Waiter<E> {
  entry: E;
  resolve: (result: ProviderWriteResult) => void;
  reject: (error: unknown) => void;
  attempts: number;
}

export interface SimklLogQueue<E> {
  log: (entry: E) => Promise<ProviderWriteResult>;
}

export interface QueueClock {
  now: () => number;
  schedule: (run: () => void, ms: number) => void;
}

const REAL_CLOCK: QueueClock = {
  now: () => Date.now(),
  schedule: (run, ms) => {
    setTimeout(run, ms);
  },
};

/** Simkl's own guidance: give up on a transient failure after 5 attempts. */
const MAX_ATTEMPTS = 5;

/**
 * What Simkl's docs say to retry: its write lock (`400 RATE_LIMIT`, "your
 * previous write is still running"), the per-second `429`, and `500`/`502`/
 * `503` (api.simkl.org/resources/rate-limits). Anything else may have landed
 * or never will, so it isn't replayed.
 */
function isTransient(error: unknown): boolean {
  // A Retry-After delay signals a quota limit, not the transient write lock.
  if (error instanceof ProviderRateLimitError) return error.retryAfterMs == null;
  return (
    error instanceof ProviderNetworkError &&
    (error.status === 500 || error.status === 502 || error.status === 503)
  );
}

function backoffMs(attempts: number): number {
  return 1_000 * 2 ** attempts;
}

/**
 * Coalesces Simkl writes that arrive within the gap into one POST, and
 * retries only transient failures. An entry that is not `batchable` goes out
 * alone, in its turn.
 */
export function createSimklLogQueue<E>(
  send: (entries: E[]) => Promise<ProviderWriteResult[]>,
  clock: QueueClock = REAL_CLOCK,
  batchable: (entry: E) => boolean = () => true,
): SimklLogQueue<E> {
  let lockedUntil = 0;
  let inFlight = false;
  let flushScheduled = false;
  let pending: Waiter<E>[] = [];

  function scheduleFlush() {
    if (flushScheduled || inFlight || pending.length === 0) return;
    flushScheduled = true;
    clock.schedule(flush, Math.max(0, lockedUntil - clock.now()));
  }

  function flush() {
    flushScheduled = false;
    if (inFlight || pending.length === 0) return;
    if (clock.now() < lockedUntil) {
      scheduleFlush();
      return;
    }
    let size = 1;
    if (batchable(pending[0].entry)) {
      while (size < pending.length && batchable(pending[size].entry)) size += 1;
    }
    const batch = pending.slice(0, size);
    pending = pending.slice(size);
    void fire(batch);
  }

  async function fire(batch: Waiter<E>[]) {
    inFlight = true;
    let wait = SIMKL_WRITE_GAP_MS;
    try {
      const results = await send(batch.map((waiter) => waiter.entry));
      batch.forEach((waiter, index) => waiter.resolve(results[index]));
    } catch (error) {
      for (const waiter of batch) waiter.attempts += 1;
      const retry = isTransient(error)
        ? batch.filter((waiter) => waiter.attempts < MAX_ATTEMPTS)
        : [];
      for (const waiter of batch) {
        if (!retry.includes(waiter)) waiter.reject(error);
      }
      pending = [...retry, ...pending];
      if (retry.length > 0) {
        wait = backoffMs(Math.max(...retry.map((waiter) => waiter.attempts)));
      }
    } finally {
      inFlight = false;
      lockedUntil = clock.now() + wait;
      scheduleFlush();
    }
  }

  return {
    log(entry) {
      return new Promise<ProviderWriteResult>((resolve, reject) => {
        const waiter: Waiter<E> = { entry, resolve, reject, attempts: 0 };
        if (!inFlight && clock.now() >= lockedUntil && pending.length === 0) {
          void fire([waiter]);
          return;
        }
        pending.push(waiter);
        scheduleFlush();
      });
    },
  };
}
