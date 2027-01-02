import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { HttpFetch } from '@/lib/http/types';
import {
  ProviderDecodeError,
  ProviderNetworkError,
  ProviderRateLimitError,
  responseFailure,
  type ProviderError,
} from '@/lib/providers/errors';

const SPARQL_URL = 'https://query-next.wikidata.org/sparql';

// Wikidata's user-agent policy; browsers can't set `User-Agent`, so the header
// it reads in its place rides on every platform.
const API_USER_AGENT = 'Shinobu (https://github.com/glpecile/shinobu)';

/** One bound variable of a result row, absent when an `OPTIONAL` did not match. */
export const SparqlValue = Schema.optional(Schema.Struct({ value: Schema.String }));

/** The result rows of one keyless SPARQL query. */
export const querySparql = Effect.fnUntraced(function* <A>(
  deps: { fetch: HttpFetch },
  query: string,
  binding: Schema.ConstraintDecoder<A>,
): Effect.fn.Return<readonly A[], ProviderError> {
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      deps.fetch(`${SPARQL_URL}?${new URLSearchParams({ query }).toString()}`, {
        signal,
        headers: { Accept: 'application/sparql-results+json', 'Api-User-Agent': API_USER_AGENT },
      }),
    catch: (cause) => new ProviderNetworkError({ provider: 'wikidata', cause }),
  });
  if (response.status === 429) return yield* new ProviderRateLimitError({ provider: 'wikidata' });
  if (!response.ok) {
    return yield* responseFailure({
      provider: 'wikidata',
      status: response.status,
      cause: new Error('SPARQL query failed'),
    });
  }
  const body = yield* Effect.tryPromise({
    try: (): Promise<unknown> => response.json(),
    catch: () =>
      new ProviderDecodeError({ provider: 'wikidata', detail: 'unreadable SPARQL response' }),
  });
  const decoded = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ results: Schema.Struct({ bindings: Schema.Array(binding) }) }),
  )(body).pipe(
    Effect.mapError(
      () => new ProviderDecodeError({ provider: 'wikidata', detail: 'unexpected SPARQL response' }),
    ),
  );
  return decoded.results.bindings;
});
