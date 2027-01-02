import * as Effect from 'effect/Effect';

import {
  ProviderAuthError,
  ProviderDecodeError,
  ProviderNetworkError,
  ProviderRateLimitError,
  responseFailure,
  type ProviderError,
} from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import { TRAKT_API_BASE_URL } from './config';
import type { TraktDeps } from './deps';

export interface TraktHttpOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  accessToken?: string;
}

/**
 * Lowest layer: one Trakt HTTP round-trip mapped into the ProviderError
 * taxonomy. No refresh/retry policy here — that composes on top (api.ts),
 * and auth.ts uses this directly for the token grants themselves.
 */
export function traktHttp<A>(
  deps: TraktDeps,
  path: string,
  options: TraktHttpOptions = {},
): Effect.Effect<A, ProviderError> {
  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        deps.fetch(`${TRAKT_API_BASE_URL}${path}`, {
          signal,
          method: options.method ?? 'GET',
          headers: {
            'Content-Type': 'application/json',
            'trakt-api-version': '2',
            'trakt-api-key': deps.clientId,
            ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
          },
          ...(options.body != null ? { body: JSON.stringify(options.body) } : {}),
        }),
      catch: (cause) => new ProviderNetworkError({ provider: Provider.Trakt, cause }),
    });

    if (response.status === 401) {
      return yield* new ProviderAuthError({ provider: Provider.Trakt, refreshFailed: false });
    }
    if (response.status === 429) {
      const retryAfterSeconds = Number(response.headers.get('Retry-After'));
      return yield* new ProviderRateLimitError({
        provider: Provider.Trakt,
        ...(Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
          ? { retryAfterMs: retryAfterSeconds * 1000 }
          : {}),
      });
    }
    // Trakt 420 is an account limit. Keep the limit and upgrade URL in the error without
    // retrying the write.
    if (response.status === 420) {
      const limit = response.headers.get('X-Account-Limit');
      const upgradeUrl = response.headers.get('X-Upgrade-URL');
      return yield* new ProviderNetworkError({
        provider: Provider.Trakt,
        status: response.status,
        cause: new Error(
          `Trakt account limit exceeded for ${path}${limit != null ? ` (limit ${limit})` : ''}${
            upgradeUrl != null ? ` — upgrade at ${upgradeUrl}` : ''
          }`,
        ),
      });
    }
    if (!response.ok) {
      return yield* responseFailure({
        provider: Provider.Trakt,
        status: response.status,
        cause: new Error(`Trakt responded ${response.status} for ${path}`),
      });
    }
    // No endpoint we call returns 204 (reads are 200, /sync/history is 201,
    // token grants are 200). Returning `undefined as A` here would silently
    // hand a caller expecting JSON a lie — fail loudly instead; if a genuine
    // no-content endpoint is ever added, give it an explicit void-typed path.
    if (response.status === 204) {
      return yield* new ProviderDecodeError({
        provider: Provider.Trakt,
        detail: `unexpected empty 204 response from ${path}`,
      });
    }

    return yield* Effect.tryPromise({
      try: () => response.json() as Promise<A>,
      catch: () =>
        new ProviderDecodeError({
          provider: Provider.Trakt,
          detail: `non-JSON body from ${path}`,
        }),
    });
  });
}
