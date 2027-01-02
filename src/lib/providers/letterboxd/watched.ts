import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { ProviderAuthError, ProviderDecodeError } from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';
import { LETTERBOXD_BASE_URL } from './config';
import type { LetterboxdDeps } from './deps';
import { readPage, readResponse, readText } from './http';
import { letterboxdPublicReads } from './public-reads';

const Username = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,39}$/));
const Slug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  Schema.isMaxLength(200),
);

const FILM_URL = /^(?:https:\/\/letterboxd\.com)?\/film\/([^/]+)\/$/;

/** The film's Letterboxd slug via its `tmdb/{id}/` redirect; null when Letterboxd has no such film. */
export const resolveFilmSlug = Effect.fnUntraced(function* (
  deps: Pick<LetterboxdDeps, 'fetch'>,
  tmdbId: number,
) {
  if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0)
    return yield* new ProviderDecodeError({
      provider: Provider.Letterboxd,
      detail: 'invalid TMDB film id',
    });
  // Native stops at the 302 and reads its relative `Location` (empty body),
  // so the ~300 KB film page is never downloaded. The web proxy follows the
  // redirect server-side and answers 200 under its own URL, so web reads og:url.
  const redirect = yield* readResponse(
    deps,
    `${LETTERBOXD_BASE_URL}/tmdb/${tmdbId}/`,
    'manual',
  ).pipe(Effect.catchTag('ProviderGoneError', () => Effect.succeed(null)));
  if (redirect == null) return null;
  const slug =
    FILM_URL.exec(redirect.headers.get('location') ?? redirect.url)?.[1] ??
    /<meta\b[^>]*property="og:url"[^>]*content="https:\/\/letterboxd\.com\/film\/([^/]+)\/"/.exec(
      yield* readText(redirect),
    )?.[1];
  if (slug == null)
    return yield* new ProviderDecodeError({
      provider: Provider.Letterboxd,
      detail: 'TMDB redirect has no film identity',
    });
  return slug;
}, letterboxdPublicReads.withPermit);

/** Public viewings supply positive evidence; a missing page does not prove unwatched. Needs the item's slug. */
export const getLetterboxdFilmWatch = Effect.fn('letterboxd.getFilmWatch')(function* (
  deps: LetterboxdDeps,
  item: NormalizedMediaItem,
) {
  if (!Schema.is(Username)(deps.username))
    return yield* new ProviderAuthError({ provider: Provider.Letterboxd, refreshFailed: true });
  const slug = item.externalIds.letterboxd;
  if (slug == null) return null;
  if (!Schema.is(Slug)(slug))
    return yield* new ProviderDecodeError({
      provider: Provider.Letterboxd,
      detail: 'invalid film slug',
    });
  const html = yield* readPage(
    deps,
    `${LETTERBOXD_BASE_URL}/${deps.username}/film/${slug}/`,
  ).pipe(Effect.catchTag('ProviderGoneError', () => Effect.succeed(null)));
  if (html == null) return null;
  const owner = /<body\b[^>]*data-owner="([^"]+)"/.exec(html)?.[1];
  const section =
    /<section\b[^>]*class="[^"]*\bfilm-viewing-info-wrapper\b[^"]*"[^>]*>([\s\S]*?)<\/section>/.exec(
      html,
    )?.[1];
  if (
    owner?.toLowerCase() !== deps.username.toLowerCase() ||
    section == null ||
    !section.includes(`href="/film/${slug}/"`)
  ) {
    return yield* new ProviderDecodeError({
      provider: Provider.Letterboxd,
      detail: 'unrecognized member film viewing',
    });
  }
  return { ...item, externalIds: { ...item.externalIds, letterboxd: slug }, currentProgress: 1 };
}, letterboxdPublicReads.withPermit);
