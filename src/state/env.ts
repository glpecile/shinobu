import {
  infiniteQueryOptions,
  isCancelledError,
  QueryObserver,
  type FetchQueryOptions,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import * as Effect from 'effect/Effect';

import {
  ReadCancelled,
  type CachedPages,
  type CachedRead,
  type MappingCache,
  type ProviderDeps,
  type ShinobuEnv,
} from '@/lib/core/env';
import { httpFetch } from '@/lib/http/client';
import { hasLetterboxdUserscript } from '@/lib/providers/letterboxd/userscript-bridge';

import {
  anilistDeps,
  hardcoverDeps,
  letterboxdDeps,
  serializdDeps,
  simklDeps,
  tmdbDeps,
  traktDeps,
} from './deps';
import { cachedDiaryEntries } from './queries/diary-pages';
import { aniListSessionRevision } from './session/anilist-revision';

/** Runs a core effect as a promise that rejects with the read's own error. */
export function runCore<A>(effect: Effect.Effect<A, unknown>, signal?: AbortSignal): Promise<A> {
  return Effect.runPromise(effect, signal == null ? undefined : { signal }).catch(
    (error: unknown) => {
      throw error instanceof ReadCancelled ? error.cause : error;
    },
  );
}

/** A core read as query options. Set `enabled` and `select` beside it. */
export function toQuery<A>(read: CachedRead<A>) {
  const { key, run, staleMs, gcMs, retry, offline, detached } = read;
  return {
    queryKey: key,
    queryFn:
      detached === true
        ? () => runCore(run())
        : ({ signal }: { signal: AbortSignal }) => runCore(run(), signal),
    ...(staleMs == null
      ? {}
      : {
          staleTime:
            typeof staleMs === 'number'
              ? staleMs
              : ({ state }: { state: { data: A | undefined } }) => staleMs(state.data),
        }),
    ...(gcMs == null ? {} : { gcTime: gcMs }),
    ...(retry == null ? {} : { retry }),
    ...(offline === true ? { networkMode: 'always' as const } : {}),
  };
}

/** A core paged read as infinite query options. */
export function toPagesQuery<A>(read: CachedPages<A>) {
  return infiniteQueryOptions({
    queryKey: read.key,
    queryFn: ({ pageParam, signal }) => runCore(read.page(pageParam), signal),
    initialPageParam: 1,
    getNextPageParam: (last: A, _pages, page) => (read.hasNext(last) ? page + 1 : undefined),
    ...(read.staleMs == null ? {} : { staleTime: read.staleMs }),
  });
}

function fromQuery<A>(run: () => Promise<A>): Effect.Effect<A, unknown> {
  return Effect.tryPromise({
    try: run,
    catch: (error) => (isCancelledError(error) ? new ReadCancelled({ cause: error }) : error),
  });
}

function queryCache(queryClient: QueryClient): MappingCache {
  return {
    getOrFetch<A>(read: CachedRead<A>) {
      const options: FetchQueryOptions<A> = toQuery(read);
      const fetch = fromQuery(() => queryClient.fetchQuery(options));
      if (read.linked !== true) return fetch;
      return Effect.acquireUseRelease(
        Effect.sync(() => new QueryObserver(queryClient, options).subscribe(() => {})),
        () => fetch,
        (unsubscribe) => Effect.sync(unsubscribe),
      );
    },
    getOrFetchPages<A>(read: CachedPages<A>) {
      return fromQuery(async () => {
        const loaded = queryClient.getQueryData<InfiniteData<A>>(read.key)?.pages.length ?? 1;
        const data = await queryClient.fetchInfiniteQuery({
          ...toPagesQuery(read),
          pages: Math.max(loaded, 1),
        });
        return data.pages;
      });
    },
    peek: (key) => queryClient.getQueryData(key),
  };
}

/** The app's provider deps, each read when it is used. */
class AppDeps implements ProviderDeps {
  readonly http = httpFetch;
  get trakt() {
    return traktDeps();
  }
  get anilist() {
    return anilistDeps();
  }
  get simkl() {
    return simklDeps();
  }
  get letterboxd() {
    return letterboxdDeps();
  }
  get serializd() {
    return serializdDeps();
  }
  get hardcover() {
    return hardcoverDeps();
  }
  get tmdb() {
    return tmdbDeps();
  }
}

class AppEnv extends AppDeps implements ShinobuEnv {
  readonly cache: MappingCache;
  readonly loadedDiary: ShinobuEnv['loadedDiary'];
  readonly letterboxdUserscript = hasLetterboxdUserscript;
  readonly anilistRevision = aniListSessionRevision;

  constructor(queryClient: QueryClient) {
    super();
    this.cache = queryCache(queryClient);
    this.loadedDiary = () => cachedDiaryEntries(queryClient);
  }

  get platform() {
    return process.env.EXPO_OS ?? '';
  }
}

/** For reads that need no cache of their own. */
export const appDeps: ProviderDeps = new AppDeps();

const envs = new WeakMap<QueryClient, ShinobuEnv>();

/** The core's environment over the app's sessions and this client's cache. */
export function appEnv(queryClient: QueryClient): ShinobuEnv {
  let env = envs.get(queryClient);
  if (env == null) {
    env = new AppEnv(queryClient);
    envs.set(queryClient, env);
  }
  return env;
}
