import {
  infiniteQueryOptions,
  keepPreviousData,
  useQuery,
  useSuspenseInfiniteQuery,
  useSuspenseQuery,
  type QueryClient,
} from '@tanstack/react-query';
import * as Effect from 'effect/Effect';

import { hardcoverQueryKeys } from '@/lib/core/query-keys';
import {
  hardcoverBookEntryRead,
  hardcoverShelvesRead,
  hardcoverViewerRead,
  LIBRARY_STALE_MS,
} from '@/lib/core/reads';
import {
  exchangeHardcoverCode as exchangeHardcoverCodeForSession,
  revokeHardcoverSession,
} from '@/lib/providers/hardcover/auth';
import { getHardcoverListMembership } from '@/lib/providers/hardcover/list-writes';
import {
  getHardcoverBookLists,
  getHardcoverList,
  getHardcoverLists,
  type HardcoverListKind,
} from '@/lib/providers/hardcover/lists';
import type { HardcoverLibraryEntry } from '@/lib/providers/hardcover/normalize';
import {
  getAuthor,
  getBookIdBySlug,
  getBooks,
  HardcoverStatus,
  searchBooks,
  type HardcoverAuthorKey,
  type HardcoverBookHit,
} from '@/lib/providers/hardcover/reads';
import { Provider } from '@/lib/providers/types';
import { hardcoverAuthFlow } from '@/state/session/auth-flows';
import { connectProviderSession, getProviderSession } from '@/state/session/tokens';
import type { NormalizedMediaItem } from '@/types/media';
import type { ProviderSession } from '@/types/session';

import { SEARCH_MIN_QUERY_LENGTH } from './trakt';
import { hardcoverDeps, hardcoverTokenStore } from '@/state/deps';
import { appDeps, toQuery } from '@/state/env';

export { hardcoverDeps };

/** Authorization-code exchange at the Effect boundary. Success stores the session. */
export function exchangeHardcoverCode(params: {
  code: string;
  state: string;
  iss: string | null;
  redirectUri: string;
}): Promise<ProviderSession> {
  const tokens = {
    ...hardcoverTokenStore,
    set: (session: ProviderSession) => connectProviderSession(Provider.Hardcover, session),
  };
  return Effect.runPromise(
    exchangeHardcoverCodeForSession({ ...hardcoverDeps(), tokens }, hardcoverAuthFlow, params),
  );
}

/**
 * Ends the stored session on Hardcover. Call it before the session is
 * cleared. A failure is dropped: disconnect must work offline, and the member
 * can still end the session from Hardcover's Authorized Apps page.
 */
export function revokeHardcover(): void {
  const session = getProviderSession(Provider.Hardcover);
  if (session == null) return;
  void Effect.runPromise(revokeHardcoverSession(hardcoverDeps(), session)).catch(() => {});
}

export { hardcoverQueryKeys };

/** Catalog records change rarely, and each read costs the per-token budget. */
const CATALOG_STALE_MS = 24 * 60 * 60_000;

export function useSuspenseHardcoverBooksQuery(ids: readonly number[]) {
  return useSuspenseQuery({
    queryKey: hardcoverQueryKeys.books(ids),
    queryFn: ({ signal }) => Effect.runPromise(getBooks(hardcoverDeps(), ids), { signal }),
    staleTime: CATALOG_STALE_MS,
    gcTime: CATALOG_STALE_MS,
  });
}

export function useSuspenseHardcoverAuthorQuery(key: HardcoverAuthorKey) {
  return useSuspenseQuery({
    queryKey: hardcoverQueryKeys.author(key),
    queryFn: ({ signal }) => Effect.runPromise(getAuthor(hardcoverDeps(), key), { signal }),
    staleTime: CATALOG_STALE_MS,
    gcTime: CATALOG_STALE_MS,
  });
}

export function hardcoverBookEntryQuery(bookId: number) {
  return toQuery(hardcoverBookEntryRead(appDeps, bookId));
}

export function useHardcoverBookEntryQuery(params: {
  bookId: number | undefined;
  enabled?: boolean;
}) {
  const { bookId, enabled = true } = params;
  return useQuery({
    ...hardcoverBookEntryQuery(bookId ?? 0),
    enabled: enabled && bookId != null,
  });
}

/**
 * The connected member. Cached forever, like the other providers' viewer
 * reads: disconnect purges the `['hardcover']` root.
 */
export function hardcoverViewerQuery() {
  return toQuery(hardcoverViewerRead(appDeps));
}

export function useHardcoverViewerQuery(options: { enabled?: boolean } = {}) {
  return useQuery({ ...hardcoverViewerQuery(), enabled: options.enabled });
}

/** Currently Reading books for Continue Reading. */
export async function fetchHardcoverReading(
  queryClient: QueryClient,
): Promise<NormalizedMediaItem[]> {
  const entries = await queryClient.fetchQuery(toQuery(hardcoverShelvesRead(appDeps)));
  return entries.flatMap((entry) =>
    entry.statusId === HardcoverStatus.Reading ? [entry.item] : [],
  );
}

export function findInHardcoverLibraryCache(
  queryClient: QueryClient,
  id: string,
): NormalizedMediaItem | undefined {
  return queryClient
    .getQueryData<HardcoverLibraryEntry[]>(hardcoverQueryKeys.shelves())
    ?.find((entry) => entry.item.id === id)?.item;
}

/**
 * Books by title for the search tab's Books section. The caller enables it
 * only while Hardcover is connected. Every request counts against the
 * per-token budget, so a cached query string is never refetched.
 */
export function useHardcoverBookSearchQuery(params: { query: string; enabled: boolean }) {
  const query = params.query.trim();
  return useQuery({
    queryKey: hardcoverQueryKeys.search(query),
    queryFn: ({ signal }) =>
      Effect.runPromise(searchBooks(hardcoverDeps(), { query, perPage: 20 }), { signal }),
    enabled: params.enabled && query.length >= SEARCH_MIN_QUERY_LENGTH,
    placeholderData: keepPreviousData,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function findInHardcoverSearchCache(
  queryClient: QueryClient,
  id: string,
): NormalizedMediaItem | undefined {
  for (const [, hits] of queryClient.getQueriesData<HardcoverBookHit[]>({
    queryKey: hardcoverQueryKeys.searchRoot(),
  })) {
    const found = Array.isArray(hits) ? hits.find((hit) => hit?.item?.id === id) : undefined;
    if (found != null) return found.item;
  }
  return undefined;
}

/** The book id behind an incoming `hardcover.app/books/{slug}` link; null when no book has it. */
export function useHardcoverBookIdBySlugQuery(slug: string | null) {
  return useQuery({
    queryKey: hardcoverQueryKeys.bookSlug(slug ?? ''),
    queryFn: ({ signal }) =>
      Effect.runPromise(getBookIdBySlug(hardcoverDeps(), slug ?? ''), { signal }),
    enabled: slug != null,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Covers edits on hardcover.app. Shinobu's own list writes invalidate the list keys. */
const LISTS_STALE_MS = 15 * 60_000;

/** The member's own or liked lists. Home and View all share this. */
export function useSuspenseHardcoverListsQuery(kind: HardcoverListKind) {
  return useSuspenseQuery({
    queryKey: hardcoverQueryKeys.lists(kind),
    queryFn: ({ signal }) =>
      Effect.runPromise(getHardcoverLists(hardcoverDeps(), kind), { signal }),
    staleTime: LISTS_STALE_MS,
  });
}

/** One list's books, 100 a page, each with the viewer's status for it. */
export function hardcoverListQuery(id: number) {
  return infiniteQueryOptions({
    queryKey: hardcoverQueryKeys.list(id),
    queryFn: async ({ client, pageParam, signal }) => {
      const viewer = await client.fetchQuery(hardcoverViewerQuery());
      return Effect.runPromise(
        getHardcoverList(hardcoverDeps(), { id, viewerId: viewer.id, page: pageParam }),
        { signal },
      );
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage, _pages, page) => (lastPage.hasNextPage ? page + 1 : undefined),
    staleTime: LISTS_STALE_MS,
  });
}

export function useSuspenseHardcoverListQuery(id: number) {
  return useSuspenseInfiniteQuery(hardcoverListQuery(id));
}

/** The most-liked public lists that include a book. */
export function useSuspenseHardcoverBookListsQuery(bookId: number) {
  return useSuspenseQuery({
    queryKey: hardcoverQueryKeys.bookLists(bookId),
    queryFn: ({ signal }) =>
      Effect.runPromise(getHardcoverBookLists(hardcoverDeps(), bookId), { signal }),
    staleTime: CATALOG_STALE_MS,
    gcTime: CATALOG_STALE_MS,
  });
}

/** The member's own lists, each with the row that holds `bookId`, for the add and remove toggle. */
export function useSuspenseHardcoverListMembershipQuery(bookId: number) {
  return useSuspenseQuery({
    queryKey: [...hardcoverQueryKeys.listsRoot(), 'membership', bookId] as const,
    queryFn: ({ signal }) =>
      Effect.runPromise(getHardcoverListMembership(hardcoverDeps(), bookId), { signal }),
    staleTime: LIBRARY_STALE_MS,
  });
}

/** Books by title for a list's add search. Shares the search tab's cache. */
export function useSuspenseHardcoverBookSearchQuery(query: string) {
  return useSuspenseQuery({
    queryKey: hardcoverQueryKeys.search(query),
    queryFn: ({ signal }) =>
      Effect.runPromise(searchBooks(hardcoverDeps(), { query, perPage: 20 }), { signal }),
    staleTime: Number.POSITIVE_INFINITY,
    select: (hits) => hits.map((hit) => hit.item),
  });
}
