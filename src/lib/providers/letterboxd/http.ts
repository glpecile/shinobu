import * as Effect from 'effect/Effect';

import {
  ProviderAuthError,
  ProviderBlockedError,
  ProviderDecodeError,
  ProviderNetworkError,
  ProviderRateLimitError,
  responseFailure,
  type ProviderError,
} from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { LetterboxdDeps, LetterboxdWebResponse } from './deps';

const provider = Provider.Letterboxd;

/** A Cloudflare wall: 403 from Letterboxd, 502 from the web relay. */
export function isWalled({ status }: { status: number }): boolean {
  return status === 403 || status === 502;
}

/** One public GET. A manual redirect answers the 3xx itself. */
export const readResponse = Effect.fnUntraced(function* (
  deps: Pick<LetterboxdDeps, 'fetch'>,
  url: string,
  redirect?: 'manual',
): Effect.fn.Return<Response, ProviderError> {
  const response = yield* Effect.tryPromise({
    try: (signal) => deps.fetch(url, { signal, redirect }),
    catch: (cause) => new ProviderNetworkError({ provider, cause }),
  });
  const { ok, status } = response;
  if (ok || (redirect === 'manual' && status >= 300 && status < 400)) return response;
  if (status === 429) return yield* new ProviderRateLimitError({ provider });
  const cause = new Error(
    `Letterboxd responded ${status} loading this page. Open it on Letterboxd or try again later.`,
  );
  if (isWalled(response)) return yield* new ProviderBlockedError({ provider, cause });
  return yield* responseFailure({ provider, status, cause });
});

export const readText = (response: Response) =>
  Effect.tryPromise({
    try: () => response.text(),
    catch: () => new ProviderDecodeError({ provider, detail: 'unreadable page' }),
  });

export const readPage = Effect.fn('letterboxd.readPage')(function* (
  deps: Pick<LetterboxdDeps, 'fetch'>,
  url: string,
) {
  return yield* readText(yield* readResponse(deps, url));
});

/** `readPage` for a page that every member has: a gone page is a renamed or deleted account. */
export const readMemberPage = (deps: Pick<LetterboxdDeps, 'fetch'>, url: string) =>
  readPage(deps, url).pipe(
    Effect.catchTag('ProviderGoneError', () =>
      Effect.fail(new ProviderAuthError({ provider, refreshFailed: true })),
    ),
  );

/**
 * The failure in a page script's answer, or null for a 2xx. `script` maps the
 * script's own error text, and `rejected` any other status.
 */
export function receiptFailure(
  { status, body }: LetterboxdWebResponse,
  on: { script: (body: string) => ProviderError; rejected: () => ProviderError },
): ProviderError | null {
  if (status === 0) return on.script(body);
  if (status >= 200 && status < 300) return null;
  if (status === 401 || status === 403) {
    return new ProviderAuthError({ provider, refreshFailed: true });
  }
  if (status === 429) return new ProviderRateLimitError({ provider });
  return on.rejected();
}
