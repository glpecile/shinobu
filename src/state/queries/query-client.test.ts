import { expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import {
  ProviderAuthError,
  ProviderBlockedError,
  ProviderGoneError,
  ProviderDecodeError,
  ProviderNetworkError,
  ProviderRateLimitError,
} from '@/lib/providers/errors';

import { isRetryable, retryCountFor, retryDelay } from './query-client';

/**
 * Exercise retry classification through the real Effect.runPromise boundary,
 * so changes to its rejection shape cannot silently enable auth/rate retries.
 */
async function reject(effect: Effect.Effect<never, unknown>): Promise<unknown> {
  try {
    await Effect.runPromise(effect);
    throw new Error('expected rejection');
  } catch (error) {
    return error;
  }
}

test('rate-limit, auth and permanent failures never retry; transient ones retry more than others', async () => {
  const rl = await reject(Effect.fail(new ProviderRateLimitError({ provider: 'trakt' })));
  const auth = await reject(
    Effect.fail(new ProviderAuthError({ provider: 'trakt', refreshFailed: true })),
  );
  expect(isRetryable(rl)).toBe(false);
  expect(retryCountFor(rl)).toBe(0);
  expect(isRetryable(auth)).toBe(false);
  expect(retryCountFor(auth)).toBe(0);
  const rejection = await reject(
    Effect.fail(
      new ProviderNetworkError({
        provider: 'anilist',
        status: 500,
        retryable: false,
        cause: new Error('Bad request'),
      }),
    ),
  );
  expect(isRetryable(rejection)).toBe(false);
  expect(retryCountFor(rejection)).toBe(0);
  const notFound = await reject(
    Effect.fail(
      new ProviderNetworkError({ provider: 'serializd', status: 404, cause: new Error('404') }),
    ),
  );
  expect(retryCountFor(notFound)).toBe(0);

  const net = await reject(
    Effect.fail(
      new ProviderNetworkError({
        provider: 'trakt',
        cause: new TypeError('NetworkError when attempting to fetch resource'),
      }),
    ),
  );
  const decode = await reject(
    Effect.fail(new ProviderDecodeError({ provider: 'trakt', detail: 'non-JSON body' })),
  );
  expect(isRetryable(net)).toBe(true);
  expect(retryCountFor(net)).toBe(3);
  expect(isRetryable(decode)).toBe(true);
  expect(retryCountFor(decode)).toBe(2);
});

test('retryDelay jitters within [floor, backoff] and grows with attempt up to a cap', () => {
  const samples = Array.from({ length: 200 }, () => retryDelay(0));
  for (const ms of samples) {
    expect(ms).toBeGreaterThanOrEqual(500);
    expect(ms).toBeLessThanOrEqual(1_000);
  }
  expect(new Set(samples.map((ms) => Math.round(ms))).size).toBeGreaterThan(10);
  expect(retryDelay(1)).toBeGreaterThanOrEqual(1_000);
  expect(retryDelay(3)).toBeGreaterThanOrEqual(4_000);
  expect(retryDelay(20)).toBeLessThanOrEqual(30_000);
});

test('gone and blocked results never retry', async () => {
  const cause = new Error('refused');
  for (const ErrorType of [ProviderGoneError, ProviderBlockedError]) {
    const error = await reject(Effect.fail(new ErrorType({ provider: 'letterboxd', cause })));
    expect(retryCountFor(error)).toBe(0);
  }
});
