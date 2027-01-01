import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import type { HttpFetch } from '@/lib/http/types';
import type { AniListDeps } from '@/lib/providers/anilist/deps';
import type { HardcoverDeps } from '@/lib/providers/hardcover/deps';
import type { LetterboxdDeps } from '@/lib/providers/letterboxd/deps';
import type { SerializdDeps } from '@/lib/providers/serializd/deps';
import type { SimklDeps } from '@/lib/providers/simkl/deps';
import type { TmdbDeps } from '@/lib/providers/tmdb/deps';
import type { TraktDeps } from '@/lib/providers/trakt/deps';
import type { NormalizedDiaryEntry } from '@/types/media';

/** One read and how long its answer may be reused. Milliseconds; unset uses the cache's default. */
export interface CachedRead<A> {
  readonly key: readonly unknown[];
  readonly run: () => Effect.Effect<A, unknown>;
  readonly staleMs?: number | ((data: A | undefined) => number);
  readonly gcMs?: number;
  readonly retry?: false;
  /** Runs without a network connection instead of waiting for one. */
  readonly offline?: true;
  /** Keeps running when the last reader leaves. */
  readonly detached?: true;
  /** A caller holds a reader until its read settles. The last reader to leave stops the read. */
  readonly linked?: true;
}

/** A read whose pages share one key. Pages count from 1. */
export interface CachedPages<A> {
  readonly key: readonly unknown[];
  readonly page: (page: number) => Effect.Effect<A, unknown>;
  readonly hasNext: (last: A) => boolean;
  readonly staleMs?: number;
}

export interface MappingCache {
  /** The stored answer while it is fresh, else the result of `read.run()`, stored. Failures are not stored. */
  getOrFetch<A>(read: CachedRead<A>): Effect.Effect<A, unknown>;
  /** The pages read so far, refreshed when stale. At least the first page. */
  getOrFetchPages<A>(read: CachedPages<A>): Effect.Effect<readonly A[], unknown>;
  /** The stored answer, fresh or stale. Never fetches. */
  peek<A>(key: readonly unknown[]): A | undefined;
}

export interface ProviderDeps {
  /** Transport for ani.zip and Wikidata. */
  readonly http: HttpFetch;
  readonly trakt: TraktDeps;
  readonly anilist: AniListDeps;
  readonly simkl: SimklDeps;
  readonly letterboxd: LetterboxdDeps;
  readonly serializd: SerializdDeps;
  readonly hardcover: HardcoverDeps;
  readonly tmdb: TmdbDeps;
}

/** Everything a core function needs from its host. */
export interface ShinobuEnv extends ProviderDeps {
  readonly cache: MappingCache;
  /** `web`, `ios` or `android` in the app. Other hosts have no Letterboxd write transport. */
  readonly platform: string;
  readonly letterboxdUserscript: (capability: 'log' | 'watchlist' | 'watchlist-remove') => boolean;
  /** Changes with the AniList session. Part of the key of the viewer's entry reads. */
  readonly anilistRevision: () => number;
  /** Diary entries the host already holds, as evidence of a watch. */
  readonly loadedDiary: () => readonly NormalizedDiaryEntry[];
}

/** The host cancelled a cached read. `cause` is the host's own error. */
export class ReadCancelled extends Data.TaggedError('ReadCancelled')<{ cause: unknown }> {}

/** Turns every failure except a cancelled read into null. */
export function orNull<A>(effect: Effect.Effect<A, unknown>): Effect.Effect<A | null, unknown> {
  return effect.pipe(
    Effect.catch((error) =>
      error instanceof ReadCancelled ? Effect.fail(error) : Effect.succeed(null),
    ),
  );
}

/** A promise as an Effect that fails with the promise's own error. */
export function fromPromise<A>(
  run: (signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, unknown> {
  return Effect.tryPromise({ try: run, catch: (error) => error });
}
