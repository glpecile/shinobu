import * as Effect from 'effect/Effect';

import { searchReadingWorks } from '@/lib/providers/anilist/reads';
import {
  bridgeQueries,
  pickBridgeMatch,
  type BridgeCandidate,
  type BridgeMatch,
} from '@/lib/providers/reading-bridge';
import type { NormalizedMediaItem } from '@/types/media';

import { orNull, type ShinobuEnv } from './env';
import { mediaDetailsRead } from './media-details';

/**
 * The AniList entry a Hardcover book is a volume of (plan 0117 B5), or null.
 * Reads the book's title, authors and series from the details cache, then
 * searches AniList for each of `bridgeQueries`. Each search is cached for
 * the session, misses included.
 */
export function cachedReadingBridge(
  env: ShinobuEnv,
  item: NormalizedMediaItem,
): Effect.Effect<BridgeMatch | null, unknown> {
  return orNull(
    Effect.gen(function* () {
      const details = yield* env.cache.getOrFetch(mediaDetailsRead(env, item));
      const book = {
        title: details.catalogue?.title ?? item.title,
        authors: details.crew.map((person) => person.name),
        ...(details.series != null ? { series: details.series } : {}),
      };
      const results: BridgeCandidate[] = [];
      // One at a time: AniList allows 30 a minute.
      for (const query of bridgeQueries(book)) {
        results.push(
          ...(yield* env.cache.getOrFetch({
            key: ['mapping', 'anilist-reading-search', query],
            run: () => searchReadingWorks(env.anilist, { query }),
            staleMs: Number.POSITIVE_INFINITY,
            gcMs: Number.POSITIVE_INFINITY,
            retry: false,
          })),
        );
      }
      return pickBridgeMatch(book, results);
    }),
  );
}
