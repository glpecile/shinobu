import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { ProviderError } from '@/lib/providers/errors';
import type { NormalizedMediaItem } from '@/types/media';
import type {
  LetterboxdDeps,
  LetterboxdEditWebRequest,
  LetterboxdSession,
  LetterboxdWebRequest,
  LetterboxdWebResponse,
} from './deps';
import { editLetterboxdLog, logToLetterboxd, viewingLid } from './writes';

const SESSION: LetterboxdSession = {
  cookie: 'letterboxd.signed.in.as=gian; com.xk72.webparts.csrf=csrf-token-123',
  csrf: 'csrf-token-123',
};

function movie(externalIds: NormalizedMediaItem['externalIds']): NormalizedMediaItem {
  return {
    id: 'letterboxd-tuner',
    title: 'Tuner',
    coverImage: '',
    year: 2025,
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-16T00:00:00.000Z',
    externalIds,
  };
}

/**
 * Fakes `webFetch`, the authenticated diary write that (on device) loads the
 * film page and posts inside the login WebView. `fetch` throws: the WebView
 * reads the LID itself, so a write never downloads the film page first.
 */
function fakeDeps(options: {
  webResponse?: LetterboxdWebResponse;
  withWebFetch?: boolean;
  onWrite?: (request: LetterboxdWebRequest) => void;
}): LetterboxdDeps {
  const withWebFetch = options.withWebFetch ?? true;
  return {
    username: 'gian',
    session: SESSION,
    fetch: async () => {
      throw new Error('Native writes must not fetch the film page');
    },
    webFetch: withWebFetch
      ? async (request) => {
          options.onWrite?.(request);
          return options.webResponse ?? { status: 200, body: '{"result":true}' };
        }
      : undefined,
  };
}

describe('logToLetterboxd', () => {
  test('auth and rate limits survive malformed messages', async () => {
    for (const [status, tag] of [[401, 'ProviderAuthError'], [429, 'ProviderRateLimitError']] as const) {
      const webResponse = { status, body: '{"messages":"Unauthorized"}' };
      const error = await Effect.runPromise(
        Effect.flip(logToLetterboxd(fakeDeps({ webResponse }), movie({ letterboxd: 'tuner' }))),
      );
      expect(error._tag).toBe(tag);
    }
  });

  test('routes the diary write through the userscript or the WebView with its options', async () => {
    let captured: LetterboxdWebRequest | undefined;
    const userscript: LetterboxdDeps = {
      username: 'gian',
      fetch: async () => {
        throw new Error('Web film fetch must not run');
      },
      userscriptFetch: async (request) => {
        captured = request;
        return { status: 200, body: '{"logEntry":{"id":"abc"}}' };
      },
    };
    await Effect.runPromise(
      logToLetterboxd(userscript, movie({ tmdb: 999 }), { tags: ['spike'], liked: true }),
    );
    expect(captured?.filmPath).toBe('/tmdb/999/');
    expect(captured?.tags).toEqual(['spike']);
    expect(captured?.liked).toBe(true);

    const native = fakeDeps({ onWrite: (r) => (captured = r) });
    await Effect.runPromise(
      logToLetterboxd(native, movie({ letterboxd: 'tuner' }), {
        watchedAt: '2026-07-15T20:00:00.000Z',
        tags: ['rewatch-night', ' imax '],
        liked: true,
        rewatch: true,
      }),
    );
    expect(captured?.filmPath).toBe('/film/tuner/');
    expect(captured?.viewingDateStr).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(captured?.tags).toEqual(['rewatch-night', 'imax']);
    expect(captured?.liked).toBe(true);
    expect(captured?.rewatch).toBe(true);

    await Effect.runPromise(logToLetterboxd(native, movie({ tmdb: 999 })));
    expect(captured?.filmPath).toBe('/tmdb/999/');
    expect(captured?.rewatch).toBe(false);
    expect(captured?.liked).toBe(false);
  });

  test('fails as a dead session without a transport and as a decode error without an id', async () => {
    const noTransport = await Effect.runPromise(
      Effect.flip(
        logToLetterboxd(fakeDeps({ withWebFetch: false }), movie({ letterboxd: 'tuner' })),
      ),
    );
    expect(noTransport._tag).toBe('ProviderAuthError');
    const noId = await Effect.runPromise(
      Effect.flip(logToLetterboxd(fakeDeps({}), movie({ trakt: 42 }))),
    );
    expect(noId._tag).toBe('ProviderDecodeError');
  });

  test('maps write responses to tagged errors that keep the reason', async () => {
    const missing = await Effect.runPromise(
      Effect.flip(
        logToLetterboxd(
          fakeDeps({ webResponse: { status: 0, body: 'no-production-lid' } }),
          movie({ tmdb: 999 }),
        ),
      ),
    );
    expect(missing._tag).toBe('ProviderDecodeError');
    expect((missing as { detail: string }).detail).toContain('/tmdb/999/');

    const challenge = await Effect.runPromise(
      Effect.flip(
        logToLetterboxd(
          fakeDeps({ webResponse: { status: 0, body: 'challenge' } }),
          movie({ letterboxd: 'parasite-2019' }),
        ),
      ),
    );
    expect(challenge._tag).toBe('ProviderBlockedError');

    const cases: [LetterboxdWebResponse, ProviderError['_tag'], string | null][] = [
      [
        { status: 200, body: '{"messages":[{"type":"Error","title":"Already logged"}]}' },
        'ProviderDecodeError',
        'Already logged',
      ],
      [
        { status: 400, body: '{"messages":[{"type":"Error","title":"Invalid production"}]}' },
        'ProviderDecodeError',
        'Invalid production',
      ],
      [{ status: 403, body: '' }, 'ProviderAuthError', null],
      [{ status: 200, body: '<html>Sign in</html>' }, 'ProviderAuthError', null],
    ];
    for (const [webResponse, tag, detail] of cases) {
      const outcome = await Effect.runPromise(
        Effect.flip(logToLetterboxd(fakeDeps({ webResponse }), movie({ letterboxd: 'tuner' }))),
      );
      expect(outcome._tag).toBe(tag);
      if (detail) expect((outcome as { detail: string }).detail).toContain(detail);
    }
  });
});

describe('editLetterboxdLog', () => {
  test('encodes the viewing LID the way boxd.it does', () => {
    expect(viewingLid(1621285235)).toBe('hHdtwz');
    expect(viewingLid(1622448507)).toBe('hI0hJ5');
  });

  const log = {
    id: 'letterboxd-letterboxd-watch-1621285235',
    provider: 'letterboxd' as const,
    watchedAt: '2026-11-01',
    dateOnly: true,
    item: movie({ letterboxd: 'tuner' }),
  };

  async function edit(params: {
    watchedAt: string | null;
    liked?: boolean;
    tags?: { add: string[]; remove: string[] };
  }) {
    let captured: LetterboxdEditWebRequest | undefined;
    const deps: LetterboxdDeps = {
      username: 'gian',
      fetch: async () => {
        throw new Error('Edits run in the page');
      },
      userscriptEditFetch: async (request) => {
        captured = request;
        return { status: 200, body: '{"logEntry":{"id":"hHdtwz"},"messages":[]}' };
      },
    };
    await Effect.runPromise(
      editLetterboxdLog(deps, { log, day: '2026-11-02', viewingId: 1621285235, ...params }),
    );
    return captured;
  }

  test('sends only the fields that changed', async () => {
    expect(await edit({ watchedAt: '2026-11-02T20:00:00.000Z' })).toEqual({
      filmPath: '/film/tuner/',
      viewingId: 1621285235,
      viewingLid: 'hHdtwz',
      diaryDate: '2026-11-02',
    });
    expect(
      await edit({
        watchedAt: null,
        liked: false,
        tags: { add: [' cosy ', ''], remove: ['imax'] },
      }),
    ).toMatchObject({
      diaryDate: null,
      liked: false,
      addTags: ['cosy'],
      removeTags: ['imax'],
    });
  });

  test('reports an unreadable log as a decode error and a missing transport as a dead session', async () => {
    const deps: LetterboxdDeps = {
      username: 'gian',
      fetch: async () => {
        throw new Error('unused');
      },
      userscriptEditFetch: async () => ({ status: 0, body: 'no-viewing' }),
    };
    const unreadable = await Effect.runPromiseExit(
      editLetterboxdLog(deps, { log, watchedAt: null, day: '2026-11-01', viewingId: 1 }),
    );
    expect(JSON.stringify(unreadable)).toContain('Could not read the Letterboxd log');

    const exit = await Effect.runPromiseExit(
      editLetterboxdLog(fakeDeps({}), { log, watchedAt: null, day: '2026-11-01', viewingId: 1 }),
    );
    expect(JSON.stringify(exit)).toContain('ProviderAuthError');
  });
});
