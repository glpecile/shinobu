import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { HttpFetch } from '@/lib/http/types';
import type { ProviderError } from '@/lib/providers/errors';
import { querySparql, SparqlValue } from './sparql';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A film's Letterboxd slug (`P6127`) by its TMDB id. Null when Wikidata records none, or more than one. */
export const getWikidataLetterboxdSlug = Effect.fnUntraced(function* (
  deps: { fetch: HttpFetch },
  tmdbId: number,
): Effect.fn.Return<string | null, ProviderError> {
  const rows = yield* querySparql(
    deps,
    `SELECT DISTINCT ?slug WHERE { ?item wdt:P4947 "${tmdbId}" ; wdt:P6127 ?slug . }`,
    Schema.Struct({ slug: SparqlValue }),
  );
  const slug = rows.length === 1 ? rows[0].slug?.value : undefined;
  return slug != null && SLUG.test(slug) ? slug : null;
});
