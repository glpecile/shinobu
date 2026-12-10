import * as Effect from 'effect/Effect';

import {
  ProviderAuthError,
  ProviderDecodeError,
  ProviderNetworkError,
  ProviderRateLimitError,
  type ProviderError,
} from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { NormalizedDiaryEntry, NormalizedMediaItem } from '@/types/media';
import type { LetterboxdDeps, LetterboxdWebResponse } from './deps';

const provider = Provider.Letterboxd;

export interface LetterboxdLogOptions {
  /** ISO instant; the diary date is its *local* calendar day. Omitted = today. */
  watchedAt?: string;
  /** Diary tags (the app's Letterboxd-only log field, plan 0012). */
  tags?: string[];
  liked?: boolean;
  /** Parity rewatch, set by the fan-out's reconcile step (plan 0011). */
  rewatch?: boolean;
}

/** `letterboxd.com`-local YYYY-MM-DD for the diary date — the user's calendar day. */
function localDateStr(iso?: string): string {
  const date = iso != null ? new Date(iso) : new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * The film page a write loads: its Letterboxd slug page, or the external-id
 * redirect `/tmdb/{id}/` → `/film/{slug}/` for a Trakt/TMDB movie with no
 * Letterboxd identity. `null` when neither id is present.
 */
export function filmPathFor(item: NormalizedMediaItem): string | null {
  const slug = item.externalIds.letterboxd;
  const tmdb = item.externalIds.tmdb;
  return slug != null && slug !== '' ? `/film/${slug}/` : tmdb != null ? `/tmdb/${tmdb}/` : null;
}

/**
 * The injected scripts' own `status: 0` failure markers (webview-bridge.ts),
 * or null when `response` carries a real HTTP status. A page without the
 * `production:identifier` meta is Letterboxd's "TMDB Import Result" page for an
 * id it has no film for (it answers 200, not 404). `no-csrf` only happens
 * signed-out. `challenge` is Cloudflare walling the in-page request. Anything
 * else is the in-page fetch failing, which is not a dead session.
 */
export function scriptFailure(
  response: LetterboxdWebResponse,
  filmPath: string,
): ProviderError | null {
  if (response.status !== 0) return null;
  switch (response.body) {
    case 'no-production-lid':
      return new ProviderDecodeError({ provider, detail: `Letterboxd has no film at ${filmPath}` });
    case 'no-csrf':
      return new ProviderAuthError({ provider, refreshFailed: true });
    case 'no-viewing':
      return new ProviderDecodeError({
        provider,
        detail: 'Could not read the Letterboxd log. Nothing was sent.',
      });
    case 'challenge':
      // Not a dead session, and not safe to replay blindly: the user checks
      // Letterboxd, through the outcome's item link, before retrying.
      return new ProviderNetworkError({
        provider,
        status: 403,
        retryable: false,
        cause: new Error(
          'Letterboxd needs verification. Check the film on Letterboxd before retrying.',
        ),
      });
    default:
      return new ProviderNetworkError({
        provider,
        cause: new Error(`Letterboxd write script failed: ${response.body}`),
      });
  }
}

/** Trimmed, non-empty diary tags (the app's Letterboxd-only log field). The
 * `/api/v0` write takes a JSON string array. */
function tagList(options: LetterboxdLogOptions): string[] {
  return (options.tags ?? []).map((tag) => tag.trim()).filter((tag) => tag !== '');
}

/** A `messages` entry in the `/api/v0` response — the site treats any
 * `type === 'Error'` as a failure even on a 2xx. */
interface ApiMessage {
  type?: string;
  title?: string;
  text?: string;
}

/** A useful human string out of an API message, whatever field it carries. */
function messageText(message: ApiMessage): string {
  return message.title ?? message.text ?? message.type ?? 'error';
}

/**
 * Reads the `/api/v0/production-log-entries` outcome. Success is `200
 * { logEntry, messages }`; a validation failure is `400 { message | messages }`;
 * `401`/`403` is an unauthenticated/expired session we treat
 * as a dead session ("reconnect Letterboxd"). Even a 200 can carry a
 * `messages: [{ type: 'Error' }]`, which the site itself treats as a failure.
 * `status`/`body` come from the WebView `fetch` relayed over the postMessage
 * bridge, not a `Response` object.
 */
function interpretDiaryResponse(
  response: LetterboxdWebResponse,
  filmPath: string,
): Effect.Effect<void, ProviderError> {
  return Effect.gen(function* () {
    const failure = scriptFailure(response, filmPath);
    if (failure != null) return yield* failure;
    // A Cloudflare wall already returned as `challenge`, so a 403 here is a
    // CSRF/session rejection — same reconnect move as 401.
    if (response.status === 401 || response.status === 403) {
      return yield* new ProviderAuthError({ provider, refreshFailed: true });
    }
    if (response.status === 429) {
      return yield* new ProviderRateLimitError({ provider });
    }

    let parsed: { message?: string; messages?: ApiMessage[] } | null;
    try {
      parsed = JSON.parse(response.body) as {
        message?: string;
        messages?: ApiMessage[];
      };
    } catch {
      parsed = null;
    }

    // A 4xx with a documented error body — surface the message.
    if (response.status < 200 || response.status >= 300) {
      if (parsed != null) {
        const errors = (parsed.messages ?? []).filter((m) => m.type === 'Error');
        const detail =
          errors.length > 0
            ? errors.map(messageText).join('; ')
            : (parsed.message ?? `Letterboxd responded ${response.status} saving the diary entry`);
        return yield* new ProviderDecodeError({ provider, detail });
      }
      // A non-JSON body on a non-2xx = the session isn't logged in (Letterboxd
      // served a page, not the API).
      return yield* new ProviderAuthError({ provider, refreshFailed: true });
    }

    // Non-JSON body on a 2xx = the session isn't logged in (Letterboxd served a
    // page instead of the API response).
    if (parsed == null) {
      return yield* new ProviderAuthError({ provider, refreshFailed: true });
    }
    // Even a 200 can carry error messages the site treats as a failure.
    const errors = (parsed.messages ?? []).filter((m) => m.type === 'Error');
    if (errors.length > 0) {
      return yield* new ProviderDecodeError({
        provider,
        detail: errors.map(messageText).join('; '),
      });
    }
  });
}

/** Write the diary entry inside the signed-in page and return the provider's outcome. */
export function logToLetterboxd(
  deps: LetterboxdDeps,
  item: NormalizedMediaItem,
  options: LetterboxdLogOptions = {},
): Effect.Effect<void, ProviderError> {
  const session = deps.session;
  const webFetch = deps.userscriptFetch ?? deps.webFetch;
  if (
    webFetch == null ||
    (deps.userscriptFetch == null && (session == null || session.cookie === ''))
  ) {
    return Effect.fail(new ProviderAuthError({ provider, refreshFailed: true }));
  }

  const isMovie = item.type === 'MOVIE' || (item.type === 'ANIME' && item.isFilm === true);
  if (!isMovie) {
    return Effect.fail(
      new ProviderDecodeError({
        provider,
        detail: `media type ${item.type} does not route to Letterboxd (routing.ts should have filtered it)`,
      }),
    );
  }

  const filmPath = filmPathFor(item);
  if (filmPath == null) {
    return Effect.fail(
      new ProviderDecodeError({
        provider,
        detail: `"${item.title}" has no Letterboxd slug or tmdb id to resolve a film id`,
      }),
    );
  }

  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        webFetch({
          filmPath,
          viewingDateStr: localDateStr(options.watchedAt),
          tags: tagList(options),
          liked: options.liked === true,
          rewatch: options.rewatch === true,
        }),
      catch: (cause) => new ProviderNetworkError({ provider, cause }),
    });
    yield* interpretDiaryResponse(response, filmPath);
  });
}

const BASE62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** A viewing's boxd.it code: base62 of `id * 10 + 1`. */
export function viewingLid(viewingId: number): string {
  let rest = viewingId * 10 + 1;
  let lid = '';
  while (rest > 0) {
    lid = BASE62[rest % 62] + lid;
    rest = Math.floor(rest / 62);
  }
  return lid;
}

/** Edit one diary entry inside the signed-in page. A null `watchedAt` keeps its date. */
export function editLetterboxdLog(
  deps: LetterboxdDeps,
  params: {
    log: NormalizedDiaryEntry;
    watchedAt: string | null;
    day: string;
    liked?: boolean;
    tags?: { add: readonly string[]; remove: readonly string[] };
    viewingId: number;
  },
): Effect.Effect<void, ProviderError> {
  const webFetch = deps.userscriptEditFetch ?? deps.editWebFetch;
  if (
    webFetch == null ||
    (deps.userscriptEditFetch == null && (deps.session == null || deps.session.cookie === ''))
  ) {
    return Effect.fail(new ProviderAuthError({ provider, refreshFailed: true }));
  }
  const filmPath = filmPathFor(params.log.item);
  if (filmPath == null) {
    return Effect.fail(
      new ProviderDecodeError({
        provider,
        detail: `"${params.log.item.title}" has no Letterboxd film`,
      }),
    );
  }
  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        webFetch({
          filmPath,
          viewingId: params.viewingId,
          viewingLid: viewingLid(params.viewingId),
          diaryDate: params.watchedAt == null ? null : params.day,
          ...(params.liked != null ? { liked: params.liked } : {}),
          ...(params.tags != null
            ? {
                addTags: tagList({ tags: [...params.tags.add] }),
                removeTags: tagList({ tags: [...params.tags.remove] }),
              }
            : {}),
        }),
      catch: (cause) => new ProviderNetworkError({ provider, cause }),
    });
    yield* interpretDiaryResponse(response, filmPath);
  });
}
