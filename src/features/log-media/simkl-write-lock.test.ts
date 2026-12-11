import { describe, expect, mock, test } from 'bun:test';

import { ProviderRateLimitError } from '@/lib/providers/errors';
import type { SimklLogEntry } from '@/lib/providers/simkl/writes';
import type { NormalizedMediaItem } from '@/types/media';

import { SIMKL_WRITE_GAP_MS, createSimklLogQueue, type QueueClock } from './simkl-write-lock';

const item: NormalizedMediaItem = {
  id: 'simkl-1',
  title: 'Show',
  coverImage: '',
  type: 'TV',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-09-01T00:00:00.000Z',
  externalIds: { simkl: 1 },
};

const entry = (number: number): SimklLogEntry => ({
  item,
  episode: { season: 1, number },
});

function fakeClock() {
  let now = 0;
  const timers: Array<{ at: number; run: () => void }> = [];
  const clock: QueueClock = {
    now: () => now,
    schedule: (run, ms) => {
      timers.push({ at: now + ms, run });
    },
  };
  async function advance(ms: number) {
    const target = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (next == null || next.at > target) break;
      timers.shift();
      now = next.at;
      next.run();
      await Promise.resolve();
      await Promise.resolve();
    }
    now = target;
  }
  return { clock, advance, timers };
}

const ok = { status: 'ok' as const };

const settle = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

describe('createSimklLogQueue', () => {
  test('writes inside the lock coalesce into one POST, unbatchable writes go alone, each gets its own result', async () => {
    {
      const send = mock(async (entries: SimklLogEntry[]) => entries.map(() => ok));
      const { clock, advance } = fakeClock();
      const queue = createSimklLogQueue(send, clock);

      const first = queue.log(entry(1));
      await settle();
      const second = queue.log(entry(2));
      const third = queue.log(entry(3));
      await advance(SIMKL_WRITE_GAP_MS / 2);
      const fourth = queue.log(entry(4));
      expect(send).toHaveBeenCalledTimes(1);

      await advance(SIMKL_WRITE_GAP_MS);
      await settle();
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1][0]).toEqual([entry(2), entry(3), entry(4)]);
      await expect(Promise.all([first, second, third, fourth])).resolves.toEqual([ok, ok, ok, ok]);
    }
    {
      const send = mock(async (entries: SimklLogEntry[]) => entries.map(() => ok));
      const { clock, advance } = fakeClock();
      const alone = entry(9);
      const queue = createSimklLogQueue(send, clock, (sent) => sent !== alone);
      const writes = [queue.log(entry(1))];
      await settle();
      writes.push(queue.log(entry(2)), queue.log(alone), queue.log(entry(3)));
      for (const sent of [2, 3, 4]) {
        await advance(SIMKL_WRITE_GAP_MS);
        await settle();
        expect(send).toHaveBeenCalledTimes(sent);
      }
      await expect(Promise.all(writes)).resolves.toEqual([ok, ok, ok, ok]);
      expect(send.mock.calls.map(([sent]) => sent)).toEqual([
        [entry(1)],
        [entry(2)],
        [alone],
        [entry(3)],
      ]);
    }
    {
      const send = mock(async (entries: SimklLogEntry[]) =>
        entries.map((sent) =>
          sent.episode?.number === 3 ? { status: 'skipped' as const, reason: 'no match' } : ok,
        ),
      );
      const { clock, advance } = fakeClock();
      const queue = createSimklLogQueue(send, clock);
      const first = queue.log(entry(1));
      await settle();
      const rest = [queue.log(entry(2)), queue.log(entry(3))];
      await advance(SIMKL_WRITE_GAP_MS);
      await expect(Promise.all([first, ...rest])).resolves.toEqual([
        ok,
        ok,
        { status: 'skipped', reason: 'no match' },
      ]);
    }
  });

  test('a write that arrives during an in-flight POST waits for the lock after it', async () => {
    let release: (() => void) | undefined;
    const send = mock(
      (_entries: SimklLogEntry[]) =>
        new Promise<Array<typeof ok>>((resolve) => {
          release = () => resolve([ok]);
        }),
    );
    const { clock, advance } = fakeClock();
    const queue = createSimklLogQueue(send, clock);

    const first = queue.log(entry(1));
    const second = queue.log(entry(2));
    expect(send).toHaveBeenCalledTimes(1);
    release?.();
    await settle();
    await expect(first).resolves.toEqual(ok);
    await advance(SIMKL_WRITE_GAP_MS - 1);
    expect(send).toHaveBeenCalledTimes(1);
    await advance(1);
    await settle();
    expect(send).toHaveBeenCalledTimes(2);
    release?.();
    await expect(second).resolves.toEqual(ok);
  });

  test('a lock bounce retries five times with backoff; other errors and quota fail only their own POST', async () => {
    {
      const bounce = new ProviderRateLimitError({ provider: 'simkl' });
      let calls = 0;
      const send = mock(async () => {
        calls += 1;
        throw bounce;
      });
      const { clock, advance } = fakeClock();
      const queue = createSimklLogQueue(send, clock);

      const outcome = queue.log(entry(1)).then(
        () => 'resolved',
        (error: unknown) => error,
      );
      await settle();
      expect(calls).toBe(1);
      for (const wait of [2_000, 4_000, 8_000, 16_000]) {
        await advance(wait);
        await settle();
      }
      expect(calls).toBe(5);
      await expect(outcome).resolves.toBe(bounce);
    }
    {
      const boom = new Error('ProviderNetworkError: offline');
      const send = mock(async (entries: SimklLogEntry[]) => {
        if (entries[0]?.episode?.number === 1) throw boom;
        return [ok];
      });
      const { clock, advance } = fakeClock();
      const queue = createSimklLogQueue(send, clock);

      const first = queue.log(entry(1)).then(
        () => 'resolved',
        (error: unknown) => error,
      );
      await settle();
      const second = queue.log(entry(2));
      await expect(first).resolves.toBe(boom);
      await advance(SIMKL_WRITE_GAP_MS);
      await settle();
      await expect(second).resolves.toEqual(ok);
      expect(send).toHaveBeenCalledTimes(2);
    }
    {
      const quota = new ProviderRateLimitError({
        provider: 'simkl',
        retryAfterMs: 45_000_000,
      });
      const send = mock(async () => {
        throw quota;
      });
      const { clock, advance } = fakeClock();
      const queue = createSimklLogQueue(send, clock);
      const outcome = queue.log(entry(1)).catch((error: unknown) => error);
      await settle();
      await advance(60_000);
      expect(send).toHaveBeenCalledTimes(1);
      await expect(outcome).resolves.toBe(quota);
    }
  });
});
