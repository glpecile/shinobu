import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';

import { committedTags, isTagSelected, toggleTag } from '@/features/log-media/parse-tags';
import { sortMediaEntries, type MediaSort } from '@/lib/media-sort';
import type { NormalizedMediaItem } from '@/types/media';

import { mergeCreditRows, roleCounts, timelineRows, type FormatFilter } from './group';

const NOW = new Date(2026, 6, 15);
const ROLES = ['Acting', 'Directing', 'Writing'];

const itemsArb = fc.uniqueArray(
  fc
    .record({
      id: fc.integer({ min: 1, max: 30 }),
      title: fc.constantFrom('Heat', 'heat', 'Ran', 'Dune 2', 'Dune 10', 'Élite'),
      year: fc.option(fc.integer({ min: 2000, max: 2030 }), { nil: undefined }),
      kind: fc.constantFrom('MOVIE' as const, 'TV' as const, 'FILM' as const, 'ANIME' as const),
    })
    .map(({ id, title, year, kind }): NormalizedMediaItem => ({
      id: `tmdb-${id}`,
      title,
      coverImage: '',
      type: kind === 'FILM' ? 'ANIME' : kind,
      ...(kind === 'FILM' ? { isFilm: true } : {}),
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: '2026-01-01T00:00:00Z',
      ...(year == null ? {} : { year }),
      externalIds: {},
    })),
  { maxLength: 15, selector: ({ id }) => id },
);

const filmographyArb = itemsArb.chain((items) =>
  fc.array(fc.subarray(items), { minLength: ROLES.length, maxLength: ROLES.length }).map((groups) =>
    mergeCreditRows(
      groups.map((group, index) => ({
        role: ROLES[index],
        items: group,
        details: {},
        roles: Object.fromEntries(group.map(({ id }) => [id, `${ROLES[index]} job`])),
      })),
    ),
  ),
);

const shownIds = (rows: ReturnType<typeof timelineRows>) =>
  rows.flatMap((row) =>
    row.kind === 'entry'
      ? [row.credit.item.id]
      : row.kind === 'posters'
        ? row.entries.map(({ credit }) => credit.item.id)
        : [],
  );

describe('C1: the filters split a filmography and lose no title (#179, #181, #267)', () => {
  test('movies and series together are the full list, in rows or in posters', () => {
    fc.assert(
      fc.property(filmographyArb, fc.integer({ min: 2, max: 6 }), ({ credits }, columns) => {
        const list = (format: FormatFilter, wide?: number) =>
          timelineRows(credits, { format, role: null, folded: new Set(), now: NOW, columns: wide });
        const all = credits.map(({ item }) => item.id).toSorted();
        expect(shownIds(list('ALL')).toSorted()).toEqual(all);
        expect(shownIds(list('ALL', columns)).toSorted()).toEqual(all);
        expect([...shownIds(list('MOVIE')), ...shownIds(list('TV'))].toSorted()).toEqual(all);
        const keys = list('ALL').map(({ key }) => key);
        expect(new Set(keys).size).toBe(keys.length);
      }),
    );
  });

  test('a role filter shows as many titles as its count says', () => {
    fc.assert(
      fc.property(
        filmographyArb,
        fc.constantFrom<FormatFilter>('ALL', 'MOVIE', 'TV'),
        (film, format) => {
          for (const { role, count } of roleCounts(film, format)) {
            const rows = timelineRows(film.credits, { format, role, folded: new Set(), now: NOW });
            expect(shownIds(rows)).toHaveLength(count);
          }
        },
      ),
    );
  });
});

describe('C2: a sort keeps every title and puts unknown years last (#265)', () => {
  test('generated lists', () => {
    fc.assert(
      fc.property(
        itemsArb,
        fc.constantFrom<MediaSort>('default', 'title-asc', 'title-desc', 'year-desc', 'year-asc'),
        (items, sort) => {
          const entries = items.map((item) => ({ id: item.id, item }));
          const before = [...entries];
          const sorted = sortMediaEntries(entries, sort);
          expect(entries).toEqual(before);
          expect(sorted.map(({ id }) => id).toSorted()).toEqual(
            items.map(({ id }) => id).toSorted(),
          );
          expect(sortMediaEntries(entries.toReversed(), sort)).toEqual(
            sort === 'default' ? entries.toReversed() : sorted,
          );
          if (!sort.startsWith('year')) return;
          const years = sorted.map(({ item }) => item.year);
          const known = years.filter((year) => year != null);
          expect(years.slice(0, known.length)).toEqual(known);
          const ascending = known.toSorted((a, b) => a - b);
          expect(known).toEqual(sort === 'year-asc' ? ascending : ascending.toReversed());
        },
      ),
    );
  });
});

describe('C3: a tag tap adds or removes that tag and keeps the others (#29, #36)', () => {
  const tagArb = fc.constantFrom('IMAX', 'imax', 'with Ana', '4k', 'rewatch');

  test('generated taps', () => {
    fc.assert(
      fc.property(fc.array(tagArb, { maxLength: 10 }), tagArb, (taps, tag) => {
        const input = taps.reduce(toggleTag, '');
        const others = (text: string) =>
          committedTags(text).filter((kept) => kept.toLowerCase() !== tag.toLowerCase());
        const tapped = toggleTag(input, tag);
        expect(isTagSelected(tapped, tag)).toBe(!isTagSelected(input, tag));
        expect(others(tapped)).toEqual(others(input));
      }),
    );
  });
});
