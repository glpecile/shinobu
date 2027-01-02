import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { SerializdRequest } from '@/lib/http/worker-api/serializd';
import {
  ProviderAuthError,
  ProviderDecodeError,
  ProviderNetworkError,
  ProviderRateLimitError,
  responseFailure,
  type ProviderError,
} from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import { serializdRequestUrl } from './config';
import type { SerializdDeps } from './deps';

const provider = Provider.Serializd;

interface SerializdHttpOptions {
  body?: unknown;
  auth?: boolean;
}

/**
 * One Serializd round-trip mapped into the ProviderError taxonomy (R17). The
 * app headers (`Origin`/`Referer`/`X-Requested-With`) are NOT set here — they
 * belong to the transport (native adds them per request; the web proxy adds
 * them server-side, KTD4). No refresh/retry policy: Serializd has no refresh
 * token, so a 401 is a dead session (R7).
 *
 *  - 401 → `ProviderAuthError({ refreshFailed: true })` (never retried)
 *  - 429 → `ProviderRateLimitError`
 *  - other non-2xx → `ProviderNetworkError`
 *  - unparseable JSON → `ProviderDecodeError`
 */
export function serializdHttp(
  deps: SerializdDeps,
  { path, method }: SerializdRequest,
  options: SerializdHttpOptions = {},
): Effect.Effect<unknown, ProviderError> {
  return Effect.gen(function* () {
    const token = options.auth === true ? deps.session?.accessToken : undefined;
    if (options.auth === true && (token == null || token === '')) {
      return yield* new ProviderAuthError({ provider, refreshFailed: true });
    }

    const response = yield* Effect.tryPromise({
      try: (signal) =>
        deps.fetch(serializdRequestUrl(deps.baseUrl, path), {
          signal,
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(token != null && token !== '' ? { Authorization: `Bearer ${token}` } : {}),
          },
          ...(options.body != null ? { body: JSON.stringify(options.body) } : {}),
        }),
      catch: (cause) => new ProviderNetworkError({ provider, cause }),
    });

    if (response.status === 401 || response.status === 403) {
      return yield* new ProviderAuthError({ provider, refreshFailed: true });
    }
    if (response.status === 429) {
      return yield* new ProviderRateLimitError({ provider });
    }
    if (!response.ok) {
      return yield* responseFailure({
        provider,
        cause: new Error(`Serializd responded ${response.status} for ${path}`),
        status: response.status,
      });
    }

    return yield* Effect.tryPromise({
      try: (): Promise<unknown> => response.json(),
      catch: () =>
        new ProviderDecodeError({
          provider,
          detail: `unreadable JSON body for ${path}`,
        }),
    });
  });
}

export function decodeSerializdJson<A>(schema: Schema.ConstraintDecoder<A>, detail: string) {
  return (raw: unknown) =>
    Schema.decodeUnknownEffect(schema)(raw).pipe(
      Effect.mapError(() => new ProviderDecodeError({ provider, detail })),
    );
}
