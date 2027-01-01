import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';

import type { HttpFetch } from '@/lib/http/types';
import type { ProviderError } from '@/lib/providers/errors';
import type { NormalizedRating } from '@/types/media';
import { querySparql, SparqlValue } from './sparql';

const ROTTEN_TOMATOES = 'Q105584';
const METACRITIC = 'Q150248';
// `P459` determination methods. Rotten Tomatoes also records a /10 average.
const TOMATOMETER = 'Q108403393';
const METASCORE = 'Q106515043';

/** The ids a title is looked up by: TMDB, or MAL and AniList for anime. TMDB wins when both are set. */
export interface WikidataLookup {
  tmdb?: { kind: 'movie' | 'tv'; id: number };
  mal?: number;
  anilist?: number;
}

/** Fixed predicates let Wikidata look up each ID without scanning unrelated statements. */
function lookupPattern(lookup: WikidataLookup): string | null {
  if (lookup.tmdb != null) {
    const property = lookup.tmdb.kind === 'movie' ? 'P4947' : 'P4983';
    return `?item wdt:${property} "${lookup.tmdb.id}" .`;
  }
  const mal = lookup.mal != null ? `?item wdt:P4086 "${lookup.mal}" .` : null;
  const anilist = lookup.anilist != null ? `?item wdt:P8729 "${lookup.anilist}" .` : null;
  return mal != null && anilist != null ? `{ ${mal} } UNION { ${anilist} }` : (mal ?? anilist);
}

const query = (pattern: string) => `SELECT ?score ?source ?method ?date ?rt ?mc WHERE {
  ${pattern}
  OPTIONAL { ?item wdt:P1258 ?rt }
  OPTIONAL { ?item wdt:P1712 ?mc }
  OPTIONAL {
    VALUES ?source { wd:${ROTTEN_TOMATOES} wd:${METACRITIC} }
    ?item p:P444 ?statement .
    ?statement ps:P444 ?score ; pq:P447 ?source .
    OPTIONAL { ?statement pq:P459 ?method }
    OPTIONAL { ?statement pq:P585 ?date }
  }
}`;

const ScoreBinding = Schema.Struct({
  score: SparqlValue,
  source: SparqlValue,
  method: SparqlValue,
  date: SparqlValue,
  rt: SparqlValue,
  mc: SparqlValue,
});

type Binding = typeof ScoreBinding.Type;

const entity = (uri: string | undefined) => uri?.slice(uri.lastIndexOf('/') + 1);

/** The Tomatometer % or the Metascore /100 a statement records, or null for any other kind of score. */
function scoreOf(binding: Binding): Pick<NormalizedRating, 'source' | 'value' | 'scale'> | null {
  const method = entity(binding.method?.value);
  const score = binding.score?.value ?? '';
  switch (entity(binding.source?.value)) {
    case ROTTEN_TOMATOES: {
      const percent = /^(\d{1,3})%$/.exec(score)?.[1];
      return percent != null && (method == null || method === TOMATOMETER)
        ? { source: 'rottenTomatoes', value: Number(percent), scale: '%' }
        : null;
    }
    case METACRITIC: {
      const metascore = /^(\d{1,3})\/100$/.exec(score)?.[1];
      return metascore != null && (method == null || method === METASCORE)
        ? { source: 'metacritic', value: Number(metascore), scale: 100 }
        : null;
    }
    default:
      return null;
  }
}

/** The newest Tomatometer and Metascore, each with its "as of" date and the page id it links to. */
function normalize(bindings: readonly Binding[]): NormalizedRating[] {
  const newest = new Map<NormalizedRating['source'], NormalizedRating>();
  for (const binding of bindings) {
    const score = scoreOf(binding);
    if (score == null) continue;
    const asOf = binding.date?.value.slice(0, 10);
    const current = newest.get(score.source);
    if (current != null && (asOf == null || (current.asOf != null && current.asOf >= asOf)))
      continue;
    const pageId = score.source === 'rottenTomatoes' ? binding.rt?.value : binding.mc?.value;
    newest.set(score.source, {
      ...score,
      ...(asOf != null ? { asOf } : {}),
      ...(pageId != null ? { pageId } : {}),
    });
  }
  return [newest.get('rottenTomatoes'), newest.get('metacritic')].filter(Predicate.isNotUndefined);
}

/**
 * Rotten Tomatoes and Metacritic scores as Wikidata's volunteers recorded them
 * (`P444`, by `P447` source, dated by `P585`). One keyless SPARQL query; a
 * title Wikidata doesn't know, or knows without scores, is an empty list.
 */
export const getWikidataRatings = Effect.fnUntraced(function* (
  deps: { fetch: HttpFetch },
  lookup: WikidataLookup,
): Effect.fn.Return<NormalizedRating[], ProviderError> {
  const pattern = lookupPattern(lookup);
  if (pattern == null) return [];
  const bindings = yield* querySparql(deps, query(pattern), ScoreBinding);
  return normalize(bindings);
});
