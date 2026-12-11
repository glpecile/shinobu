import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { ProviderError } from '@/lib/providers/errors';
import type { NormalizedMediaItem } from '@/types/media';
import type {
  LetterboxdDeps,
  LetterboxdSession,
  LetterboxdWatchlistWebRequest,
  LetterboxdWebResponse,
} from './deps';
import { addToLetterboxdWatchlist, removeFromLetterboxdWatchlist } from './watchlist-writes';

const SESSION: LetterboxdSession = {
  cookie: 'letterboxd.signed.in.as=gian; com.xk72.webparts.csrf=csrf-token-123',
  csrf: 'csrf-token-123',
};

function movie(externalIds: NormalizedMediaItem['externalIds']): NormalizedMediaItem {
  return {
    id: 'letterboxd-the-thing',
    title: 'The Thing',
    coverImage: '',
    year: 1982,
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-29T00:00:00.000Z',
    externalIds,
  };
}

function fakeDeps(options: {
  webResponse?: LetterboxdWebResponse;
  withTransport?: boolean;
  onWrite?: (request: LetterboxdWatchlistWebRequest) => void;
}): LetterboxdDeps {
  const withTransport = options.withTransport ?? true;
  return {
    username: 'gian',
    session: SESSION,
    fetch: async () => {
      throw new Error('Native writes must not fetch the film page');
    },
    watchlistWebFetch: withTransport
      ? async (request) => {
          options.onWrite?.(request);
          return options.webResponse ?? { status: 204, body: '' };
        }
      : undefined,
  };
}

describe('setLetterboxdWatchlist (plan 0033 R3/R4)', () => {
  test('sets the watchlist state through the userscript or the WebView, never a toggle', async () => {
    let captured: LetterboxdWatchlistWebRequest | undefined;
    const userscript: LetterboxdDeps = {
      username: 'gian',
      fetch: async () => {
        throw new Error('Web film fetch must not run');
      },
      userscriptWatchlistFetch: async (request) => {
        captured = request;
        return { status: 204, body: '' };
      },
    };
    expect(
      await Effect.runPromise(addToLetterboxdWatchlist(userscript, movie({ tmdb: 348 }))),
    ).toEqual({ status: 'ok' });
    expect(captured).toEqual({ filmPath: '/tmdb/348/', inWatchlist: true });
    expect(
      await Effect.runPromise(removeFromLetterboxdWatchlist(userscript, movie({ tmdb: 348 }))),
    ).toEqual({ status: 'ok' });
    expect(captured).toEqual({ filmPath: '/tmdb/348/', inWatchlist: false });

    const native = fakeDeps({ onWrite: (r) => (captured = r) });
    await Effect.runPromise(addToLetterboxdWatchlist(native, movie({ letterboxd: 'the-thing' })));
    expect(captured?.filmPath).toBe('/film/the-thing/');
    expect(captured?.inWatchlist).toBe(true);
    await Effect.runPromise(
      removeFromLetterboxdWatchlist(native, movie({ letterboxd: 'the-thing' })),
    );
    expect(captured?.inWatchlist).toBe(false);
  });

  test('fails without a transport, a resolvable film, or a movie item', async () => {
    const cases = [
      [fakeDeps({ withTransport: false }), movie({ letterboxd: 'the-thing' }), 'ProviderAuthError'],
      [fakeDeps({}), movie({ trakt: 42 }), 'ProviderDecodeError'],
      [
        fakeDeps({}),
        { ...movie({ letterboxd: 'the-thing' }), type: 'TV' as const },
        'ProviderDecodeError',
      ],
    ] as const;
    for (const [row, [deps, item, tag]] of cases.entries()) {
      const outcome = await Effect.runPromise(Effect.flip(addToLetterboxdWatchlist(deps, item)));
      expect({ row, tag: outcome._tag }).toEqual({ row, tag });
    }
  });

  test('maps write responses to tagged provider errors', async () => {
    const cases: [LetterboxdWebResponse, ProviderError['_tag']][] = [
      [{ status: 403, body: '' }, 'ProviderAuthError'],
      [{ status: 0, body: 'no-csrf' }, 'ProviderAuthError'],
      [{ status: 0, body: 'fetch-error: TypeError' }, 'ProviderNetworkError'],
      [{ status: 429, body: '' }, 'ProviderRateLimitError'],
      [{ status: 500, body: 'oops' }, 'ProviderDecodeError'],
    ];
    for (const [row, [webResponse, tag]] of cases.entries()) {
      const outcome = await Effect.runPromise(
        Effect.flip(
          addToLetterboxdWatchlist(fakeDeps({ webResponse }), movie({ letterboxd: 'the-thing' })),
        ),
      );
      expect({ row, tag: outcome._tag }).toEqual({ row, tag });
      if (webResponse.status === 500) {
        expect((outcome as { detail: string }).detail).toContain('500');
      }
    }
  });
});
