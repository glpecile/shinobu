import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { serializdRoutes } from '@/lib/http/worker-api/serializd';
import type { ProviderError } from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { NormalizedRating } from '@/types/media';
import type { SerializdDeps } from './deps';
import { decodeSerializdJson, serializdHttp } from './http';

const ShowPage = Schema.Struct({
  averageRating: Schema.Number,
  ratings: Schema.Array(Schema.Struct({ ratingCount: Schema.Number })),
});

/** A show's average, out of 5 as serializd.com shows it. Null before anyone rates the show. */
export function getSerializdScore(
  deps: SerializdDeps,
  tmdbId: number,
): Effect.Effect<NormalizedRating | null, ProviderError> {
  return serializdHttp(deps, serializdRoutes.showPage.request(tmdbId)).pipe(
    Effect.flatMap(decodeSerializdJson(ShowPage, 'unrecognized show page')),
    Effect.map(({ averageRating, ratings }) => {
      const votes = ratings.reduce((sum, { ratingCount }) => sum + ratingCount, 0);
      return votes === 0
        ? null
        : { source: Provider.Serializd, value: averageRating / 2, scale: 5, votes };
    }),
  );
}
