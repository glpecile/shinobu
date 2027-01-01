import * as Effect from 'effect/Effect';

import {
  ProviderAuthError,
  ProviderDecodeError,
  ProviderNetworkError,
  ProviderRateLimitError,
  type ProviderError,
} from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { NormalizedDiaryEntry } from '@/types/media';
import { LETTERBOXD_BASE_URL } from './config';
import type { LetterboxdDeps } from './deps';
import { hasNextPage, readPage } from './lists';
import { normalizeWatchlistFilm } from './normalize';
import { parseWatchlistPage } from './watchlist';

/**
 * One diary `<item>` scraped off the public RSS feed: the latest logs, with the
 * TMDB ids that the HTML diary rows lack.
 */
export interface LetterboxdDiaryItem {
  /** RSS guid (`letterboxd-watch-{n}` / `letterboxd-review-{n}`) — the log id. */
  guid: string;
  /** Film URL slug — Shinobu's Letterboxd external id. */
  slug: string;
  title: string;
  year?: number;
  /** Bare `YYYY-MM-DD` diary date (no time — see plan 0016 KTD4). */
  watchedDate: string;
  rewatch: boolean;
  liked?: boolean;
  /** `tmdb:movieId` — the cross-provider identity that lets a fanned-out log collapse. */
  tmdbId?: number;
  /** Poster URL lifted from the entry's CDATA `<img>`; '' when absent. */
  posterUrl?: string;
}

/** Minimal entity decoding for the handful RSS emits in text nodes. */
function decodeEntities(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#039;', "'")
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .trim();
}

/** Value of `<name>…</name>` (namespaced names' `:` is matched literally). */
function tagText(block: string, name: string): string | null {
  const match = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(block);
  if (match == null) return null;
  // Strip a CDATA wrapper if present, then decode entities.
  const raw = match[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1');
  return decodeEntities(raw);
}

/**
 * Parses the diary RSS feed into raw items. Pure for fixture testing. The
 * `<title>`/`<link>` fall through per Letterboxd's namespaced fields
 * (`letterboxd:filmTitle`, the `/film/{slug}/` link); an item missing both a
 * slug and a title is skipped rather than emitting a junk row.
 */
export function parseDiaryFeed(xml: string): LetterboxdDiaryItem[] {
  const blocks = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];

  const items: LetterboxdDiaryItem[] = [];
  for (const block of blocks) {
    const guid = tagText(block, 'guid');
    const link = tagText(block, 'link');
    const slug = link != null ? /\/film\/([^/]+)\//.exec(link)?.[1] : null;
    const title = tagText(block, 'letterboxd:filmTitle');
    const watchedDate = tagText(block, 'letterboxd:watchedDate');
    if (guid == null || slug == null || title == null || watchedDate == null) {
      continue;
    }

    const yearText = tagText(block, 'letterboxd:filmYear');
    const year = yearText != null ? Number(yearText) : NaN;
    const tmdbText = tagText(block, 'tmdb:movieId');
    const tmdbId = tmdbText != null ? Number(tmdbText) : NaN;
    const description = tagText(block, 'description') ?? '';
    const posterUrl = /<img[^>]*\bsrc="([^"]+)"/.exec(description)?.[1];

    items.push({
      guid,
      slug,
      title,
      ...(Number.isFinite(year) ? { year } : {}),
      watchedDate,
      rewatch: tagText(block, 'letterboxd:rewatch')?.toLowerCase() === 'yes',
      liked: tagText(block, 'letterboxd:memberLike')?.toLowerCase() === 'yes',
      ...(Number.isFinite(tmdbId) ? { tmdbId } : {}),
      ...(posterUrl != null ? { posterUrl } : {}),
    });
  }
  return items;
}

/**
 * One diary RSS item → a diary entry. Movies carry no episode detail. The entry
 * is date-only (`dateOnly: true`, `watchedAt` the bare diary date) so grouping
 * parses it as local midnight and orders it after instant entries the same day
 * (plan 0016 KTD4). `fetchedAt` is injected so the embedded item's
 * `lastUpdated` (a true instant per the contract) stays deterministic in tests.
 */
export function normalizeDiaryItem(
  raw: LetterboxdDiaryItem,
  fetchedAt: string,
): NormalizedDiaryEntry {
  return {
    id: `letterboxd-${raw.guid}`,
    provider: Provider.Letterboxd,
    watchedAt: raw.watchedDate,
    dateOnly: true,
    liked: raw.liked === true,
    item: {
      id: `letterboxd-${raw.slug}`,
      title: raw.title,
      coverImage: raw.posterUrl ?? '',
      ...(raw.year != null ? { year: raw.year } : {}),
      type: 'MOVIE',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: fetchedAt,
      externalIds: {
        letterboxd: raw.slug,
        ...(raw.tmdbId != null ? { tmdb: raw.tmdbId } : {}),
      },
    },
  };
}

/** The RSS window, about 10 logs. `getDiaryPage` reads the whole history where Cloudflare allows it. */
export function getDiary(
  deps: LetterboxdDeps,
): Effect.Effect<NormalizedDiaryEntry[], ProviderError> {
  const username = deps.username;
  if (username == null || username === '') {
    return Effect.fail(
      new ProviderAuthError({ provider: Provider.Letterboxd, refreshFailed: true }),
    );
  }

  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) => deps.fetch(`${LETTERBOXD_BASE_URL}/${username}/rss/`, { signal }),
      catch: (cause) => new ProviderNetworkError({ provider: Provider.Letterboxd, cause }),
    });

    if (response.status === 404) {
      return yield* new ProviderAuthError({
        provider: Provider.Letterboxd,
        refreshFailed: true,
      });
    }
    if (response.status === 429) {
      return yield* new ProviderRateLimitError({ provider: Provider.Letterboxd });
    }
    if (!response.ok) {
      return yield* new ProviderNetworkError({
        provider: Provider.Letterboxd,
        status: response.status,
        cause: new Error(`Letterboxd responded ${response.status} for /${username}/rss/`),
      });
    }

    const xml = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () =>
        new ProviderDecodeError({
          provider: Provider.Letterboxd,
          detail: 'unreadable diary RSS body',
        }),
    });

    // A private/absent profile serves an HTML error page, not a feed — treat
    // the absence of a feed as a tagged error, never a silent empty diary.
    if (!xml.includes('<rss') && !xml.includes('<channel')) {
      return yield* new ProviderDecodeError({
        provider: Provider.Letterboxd,
        detail: 'diary RSS feed absent (private or nonexistent profile)',
      });
    }

    const fetchedAt = new Date().toISOString();
    return parseDiaryFeed(xml).map((item) => normalizeDiaryItem(item, fetchedAt));
  });
}

/**
 * The rows of an HTML diary page. An entry's id is the one that RSS gives the
 * same log. Rows carry no TMDB id.
 */
export function parseDiaryPage(html: string, fetchedAt: string): NormalizedDiaryEntry[] {
  const rows = html.match(/<tr\b[^>]*\bdiary-entry-row\b[^>]*>[\s\S]*?<\/tr>/g) ?? [];
  const entries: NormalizedDiaryEntry[] = [];
  for (const row of rows) {
    const viewingId = /\bdata-viewing-id="([1-9][0-9]*)"/.exec(row)?.[1];
    const date = /\/diary\/films\/for\/(\d{4})\/(\d{2})\/(\d{2})\//.exec(row);
    const film = parseWatchlistPage(row)[0];
    if (viewingId == null || date == null || film == null) continue;
    const reviewCell = /\bclass="([^"]*\bjs-td-review\b[^"]*)"/.exec(row)?.[1];
    const kind =
      reviewCell == null || reviewCell.includes('icon-status-off')
        ? 'letterboxd-watch'
        : 'letterboxd-review';
    entries.push({
      id: `letterboxd-${kind}-${viewingId}`,
      provider: Provider.Letterboxd,
      watchedAt: `${date[1]}-${date[2]}-${date[3]}`,
      dateOnly: true,
      liked: /\bicon-liked\b/.test(row),
      item: normalizeWatchlistFilm(film, fetchedAt),
    });
  }
  return entries;
}

/** One HTML diary page: 50 logs, newest watch first. Cloudflare answers some clients with a 403. */
export const getDiaryPage = Effect.fn('letterboxd.getDiaryPage')(function* (
  deps: LetterboxdDeps,
  page: number,
) {
  if (!deps.username)
    return yield* new ProviderAuthError({ provider: Provider.Letterboxd, refreshFailed: true });
  const html = yield* readPage(
    deps,
    `${LETTERBOXD_BASE_URL}/${deps.username}/diary/films/page/${page}/`,
  );
  return {
    entries: parseDiaryPage(html, new Date().toISOString()),
    hasNextPage: hasNextPage(html),
  };
});
