import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';

import {
  RATE_LIMIT_DEFAULT_RETRY_AFTER_MS,
  RATE_LIMIT_MAX_RETRY_DELAY_MS,
} from '@/lib/providers/rate-limits';
import type { ProviderError } from '@/lib/providers/errors';
import { coalescedRefreshSession } from './auth';
import type { TraktDeps } from './deps';
import { traktHttp, type TraktHttpOptions } from './http';

function withRateLimitRetry<A>(
  effect: Effect.Effect<A, ProviderError>,
): Effect.Effect<A, ProviderError> {
  return effect.pipe(
    Effect.catchTag('ProviderRateLimitError', (error) => {
      const delay = error.retryAfterMs ?? RATE_LIMIT_DEFAULT_RETRY_AFTER_MS;
      if (delay > RATE_LIMIT_MAX_RETRY_DELAY_MS) return Effect.fail(error);
      return Effect.sleep(Duration.millis(delay)).pipe(Effect.andThen(effect));
    }),
  );
}

/**
 * A public (unauthenticated) Trakt call: client-id headers + one rate-limit
 * retry honoring Retry-After.
 */
export function traktRequest<A>(
  deps: TraktDeps,
  path: string,
  options: Omit<TraktHttpOptions, 'accessToken'> = {},
): Effect.Effect<A, ProviderError> {
  return withRateLimitRetry(traktHttp<A>(deps, path, options));
}

/**
 * An authenticated Trakt call implementing the AGENTS.md query convention:
 * a 401 triggers the refresh flow once (coalesced — concurrent 401s share a
 * single token grant, since Trakt rotates refresh tokens and parallel
 * refreshes would race), then the request retries with the new token; if the
 * refresh itself is rejected the session is dead and the error carries
 * `refreshFailed: true`.
 */
export function traktAuthedRequest<A>(
  deps: TraktDeps,
  path: string,
  options: Omit<TraktHttpOptions, 'accessToken'> = {},
): Effect.Effect<A, ProviderError> {
  const send = (accessToken: string | undefined) =>
    traktHttp<A>(deps, path, { ...options, accessToken });

  // Suspended so the token is read when the effect *runs*, not when it is composed.
  return withRateLimitRetry(
    Effect.suspend(() => {
      const accessToken = deps.tokens.get()?.accessToken;
      return send(accessToken).pipe(
        Effect.catchTag('ProviderAuthError', (error) =>
          error.refreshFailed
            ? Effect.fail(error)
            : coalescedRefreshSession(deps, accessToken).pipe(
                Effect.flatMap((session) => send(session.accessToken)),
              ),
        ),
      );
    }),
  );
}
