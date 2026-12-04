import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { serializdRoutes } from '@/lib/http/worker-api/serializd';
import type { ProviderError } from '@/lib/providers/errors';
import { optionalNullable } from '@/lib/providers/schema';
import type { SerializdDeps } from './deps';
import { decodeSerializdJson, serializdHttp } from './http';

/** The watchlist joins season numbers to Serializd ids. Rows without either cannot be used. */
const ShowResponse = Schema.Struct({
  seasons: optionalNullable(
    Schema.Array(
      Schema.Struct({
        id: optionalNullable(Schema.Number),
        seasonNumber: optionalNullable(Schema.Number),
      }),
    ),
  ),
});

/** Read the show's season identities for the season-scoped watchlist writes. */
export function getSerializdShow(
  deps: SerializdDeps,
  params: { tmdbId: number },
): Effect.Effect<typeof ShowResponse.Type, ProviderError> {
  return serializdHttp(deps, serializdRoutes.show.request(params.tmdbId)).pipe(
    Effect.flatMap(decodeSerializdJson(ShowResponse, 'unrecognized show details')),
  );
}
