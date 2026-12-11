import { describe, expect, test } from 'bun:test';

import type { MediaProgress } from '@/lib/media-progress';
import type { NormalizedMediaItem } from '@/types/media';

import { airingNote, seasonRows, seasonShelf, type SeasonShelf } from './season-shelves';

function item(id: string): NormalizedMediaItem {
  return {
    id,
    title: id,
    type: 'ANIME',
    coverImage: '',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-11-07T00:00:00.000Z',
    externalIds: {},
  };
}

const progress = (current: number, completed = false): MediaProgress => ({
  watched: current > 0 || completed,
  completed,
  current,
  unit: 'episode',
});

describe('seasonShelf', () => {
  test('completed wins, then progress or a watching status, then planned, else rest', () => {
    expect(seasonShelf(progress(12, true), 'watching')).toBe('seen');
    expect(seasonShelf(progress(0), 'watching')).toBe('watching');
    expect(seasonShelf(progress(2), 'planned')).toBe('watching');
    expect(seasonShelf(progress(0), 'planned')).toBe('planned');
    expect(seasonShelf(progress(0), undefined)).toBe('rest');
  });
});

describe('seasonRows', () => {
  const items = ['a', 'b', 'c', 'd', 'e'].map(item);
  const shelves: Record<string, SeasonShelf> = {
    a: 'rest',
    b: 'watching',
    c: 'rest',
    d: 'watching',
    e: 'seen',
  };
  const shelfOf = (entry: NormalizedMediaItem) => shelves[entry.id];
  const nextAiring = { d: { episode: 3, airingAt: '2026-11-08T12:00:00.000Z' } };

  test('shelves in order, soonest airing first, folding keeps heads, untracked lists plainly', () => {
    const rows = seasonRows(items, shelfOf, nextAiring, {
      folded: new Set(),
      columns: 2,
      now: new Date('2026-11-07T00:00:00Z'),
    });
    expect(
      rows.map((row) =>
        row.kind === 'posters' ? row.items.map((entry) => entry.id).join('') : row.key,
      ),
    ).toEqual(['watching', 'db', 'seen', 'e', 'rest', 'ac']);
    expect(rows[0]).toMatchObject({ kind: 'head', count: 2, open: true, next: nextAiring.d });
    const folded = seasonRows(items, shelfOf, nextAiring, {
      folded: new Set(['rest']),
      now: new Date('2026-11-07T00:00:00Z'),
    });
    expect(folded.at(-1)).toMatchObject({ kind: 'head', key: 'rest', open: false });

    const expired = seasonRows(
      [items[1], items[3]],
      shelfOf,
      {
        b: { episode: 1, airingAt: '2026-11-07T10:00:00.000Z' },
        d: nextAiring.d,
      },
      { folded: new Set(['watching']), now: new Date('2026-11-07T12:00:00.000Z') },
    );
    expect(expired[0]).toMatchObject({ key: 'watching', next: nextAiring.d });

    const untracked = seasonRows(
      items,
      () => 'rest',
      {},
      { folded: new Set(['rest']), now: new Date('2026-11-07T00:00:00Z') },
    );
    expect(untracked.map((row) => row.kind)).toEqual(['entry', 'entry', 'entry', 'entry', 'entry']);
  });
});

const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 30).toISOString();

describe('airingNote', () => {
  const now = new Date(2026, 10, 7, 12, 0);

  test('relative day and local time within the week, a date beyond, nothing once aired', () => {
    expect(airingNote({ episode: 7, airingAt: at(7, 21) }, now)).toBe('E7 · Today 21:30');
    expect(airingNote({ episode: 1, airingAt: at(8, 9) }, now)).toBe('Premiere · Tomorrow 09:30');
    expect(airingNote({ episode: 2, airingAt: at(11, 9) }, now)).toBe('E2 · Wed 09:30');
    expect(airingNote({ episode: 8, airingAt: at(14, 9) }, now)).toBe('E8 · Sat, Nov 14');
    expect(airingNote({ episode: 6, airingAt: at(7, 9) }, now)).toBeUndefined();
  });
});
