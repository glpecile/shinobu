import { expect, test } from 'bun:test';

import { parseTags, toggleTag } from '@/features/log-media/parse-tags';
import type { MergedDiaryEntry, NormalizedDiaryEntry, NormalizedMediaItem } from '@/types/media';

import {
  editTargets,
  isDeviceOnly,
  likedOn,
  movedInstant,
  nativeLogId,
  noonInstant,
  providerEdit,
  remoteProviders,
  simklEpisode,
  tagChanges,
  tagsField,
} from './edit-log';

const item: NormalizedMediaItem = {
  id: 'tmdb-1',
  title: 'Film',
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-12-01T00:00:00.000Z',
  externalIds: { tmdb: 1 },
};

function log(over: Partial<NormalizedDiaryEntry> & Pick<NormalizedDiaryEntry, 'id' | 'provider'>) {
  return { watchedAt: '2026-12-01T20:30:00.000Z', item, ...over } satisfies NormalizedDiaryEntry;
}

function entry(logs: NormalizedDiaryEntry[]): MergedDiaryEntry {
  return {
    id: logs[0].id,
    providers: logs.map((l) => l.provider),
    item,
    sourceIds: [item.id],
    logs,
    episodes: [],
    watchedAt: logs[0].watchedAt,
    dateOnly: false,
  };
}

test('movedInstant keeps the local time on the new day, capped at now', () => {
  const now = new Date(2026, 11, 9, 12, 0, 0);
  const at = new Date(2026, 11, 1, 20, 30);
  expect(movedInstant({ watchedAt: at.toISOString() }, '2026-12-01', now)).toBeNull();

  const precise = new Date(2026, 11, 1, 20, 30, 15, 500);
  const moved = new Date(
    movedInstant({ watchedAt: precise.toISOString() }, '2026-11-20', now) ?? '',
  );
  expect([moved.getMonth(), moved.getDate(), moved.getHours(), moved.getMinutes()]).toEqual([
    10, 20, 20, 30,
  ]);
  expect(moved.getMilliseconds()).toBe(0);

  expect(movedInstant({ watchedAt: at.toISOString() }, '2026-12-09', now)).toBe(now.toISOString());

  expect(movedInstant({ watchedAt: '2026-12-01' }, '2026-12-01', now)).toBeNull();
  expect(movedInstant({ watchedAt: '2026-12-01' }, '2026-12-02', now)).toBe(
    new Date(2026, 11, 2).toISOString(),
  );
});

test('noonInstant is local noon on the day, capped at now', () => {
  const now = new Date(2026, 11, 9, 9, 0, 0);
  expect(noonInstant('2026-11-25', now)).toBe(new Date(2026, 10, 25, 12).toISOString());
  expect(noonInstant('2026-12-09', now)).toBe(now.toISOString());
});

test('an edit goes only to providers that hold the log and keep it remotely', () => {
  expect(
    editTargets(
      entry([
        log({ id: 'trakt-9', provider: 'trakt' }),
        log({ id: 'serializd:1:2:3:2026-12-01', provider: 'serializd' }),
        log({ id: 'hardcover-5', provider: 'hardcover' }),
        log({ id: 'letterboxd-letterboxd-watch-7', provider: 'letterboxd' }),
      ]),
    ),
  ).toEqual(['trakt', 'hardcover', 'letterboxd']);

  const film = { ...item, isFilm: true };
  expect(isDeviceOnly(log({ id: 'anilist-1', provider: 'anilist', item: film }))).toBe(false);
  expect(
    isDeviceOnly(log({ id: 'anilist-2', provider: 'anilist', item: film, rewatch: true })),
  ).toBe(true);

  const episode = log({ id: 'anilist-1', provider: 'anilist', item: { ...item, type: 'ANIME' } });
  const firstWatch = log({ id: 'anilist-2', provider: 'anilist', item: film });
  expect(remoteProviders(entry([episode]), ['anilist'])).toEqual([]);
  expect(remoteProviders(entry([firstWatch]), ['anilist'])).toEqual(['anilist']);

  expect(nativeLogId(log({ id: 'trakt-123', provider: 'trakt' }))).toBe(123);
  expect(nativeLogId(log({ id: 'letterboxd-letterboxd-review-77', provider: 'letterboxd' }))).toBe(
    77,
  );
  expect(simklEpisode(log({ id: 'simkl-5-s2e10', provider: 'simkl' }))).toEqual({
    season: 2,
    number: 10,
  });
  expect(simklEpisode(log({ id: 'simkl-5', provider: 'simkl' }))).toBeNull();
});

test('providerEdit sends a like only where it changes, tags only to tag providers, and a capped move', () => {
  const merged = entry([
    log({ id: 'trakt-9', provider: 'trakt' }),
    log({ id: 'serializd-4', provider: 'serializd', liked: true }),
  ]);
  const tags = { add: ['a'], remove: [] };
  const variables = {
    entry: merged,
    day: '2026-12-01',
    now: new Date(2026, 11, 9, 12),
    liked: true,
    tags,
  };
  expect(providerEdit(variables, 'serializd')).toMatchObject({ tags });
  expect(providerEdit(variables, 'serializd')?.liked).toBeUndefined();
  expect(providerEdit(variables, 'trakt')?.tags).toBeUndefined();
  expect(providerEdit({ ...variables, liked: false }, 'serializd')?.liked).toBe(false);

  const now = new Date(2026, 11, 1, 12, 0, 0);
  const late = entry([
    log({
      id: 'trakt-9',
      provider: 'trakt',
      watchedAt: new Date(2026, 10, 20, 23, 59).toISOString(),
    }),
  ]);
  expect(providerEdit({ entry: late, day: '2026-12-01', now }, 'trakt')?.watchedAt).toBe(
    now.toISOString(),
  );

  const liked = entry([
    log({ id: 'letterboxd-letterboxd-review-7', provider: 'letterboxd', liked: true }),
    log({ id: 'serializd-4', provider: 'serializd' }),
  ]);
  expect(likedOn(liked, ['letterboxd', 'serializd'])).toBe(true);
  expect(likedOn(liked, ['serializd'])).toBe(false);
});

test('tag changes hold only what the user added or removed, after the prefill too', () => {
  expect(tagChanges(['imax', 'cinema'], ['imax', 'cosy'])).toEqual({
    add: ['cosy'],
    remove: ['cinema'],
  });
  expect(tagChanges([], ['cosy'])).toEqual({ add: ['cosy'], remove: [] });
  expect(tagChanges([], [])).toBeUndefined();
  expect(tagChanges(['imax'], ['imax'])).toBeUndefined();
  const shown = tagsField(['cosy', 'rewatch']);
  expect(tagChanges(parseTags(shown), parseTags(toggleTag(shown, 'imax')))).toEqual({
    add: ['imax'],
    remove: [],
  });
});
