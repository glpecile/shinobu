import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import * as Effect from 'effect/Effect';

import { ProviderNetworkError, type ProviderError } from '@/lib/providers/errors';
import { titleKey } from '@/lib/providers/pick-movie-match';
import type { NormalizedMediaItem } from '@/types/media';

import { searchFuzzy } from './fuzzy-search';
import { isTitleWord, suggestWords } from './title-spelling';
import { TITLE_WORDS } from './title-words';

const DICTIONARY = TITLE_WORDS.split(' ').filter((word) => /^[a-z]+$/u.test(word));
const LONG_WORDS = DICTIONARY.filter((word) => word.length >= 4);
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

const item = (id: string, title: string, year?: number): NormalizedMediaItem => ({
  id,
  title,
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2020-01-01T00:00:00Z',
  externalIds: {},
  ...(year == null ? {} : { year }),
});

const dictionaryWord = fc.constantFrom(...DICTIONARY);
const longWord = fc.constantFrom(...LONG_WORDS);
const shortWord = fc.stringMatching(/^[a-z]{1,2}$/u);
const unknownWord = fc.stringMatching(/^[a-z]{3,8}$/u);
const letter = fc.constantFrom(...LETTERS);

const typoWord = fc
  .tuple(longWord, fc.nat(), fc.constantFrom('sub', 'del', 'ins', 'swap'), letter)
  .map(([word, at, op, char]) => {
    const i = at % word.length;
    if (op === 'sub') return word.slice(0, i) + char + word.slice(i + 1);
    if (op === 'del') return word.slice(0, i) + word.slice(i + 1);
    if (op === 'ins') return word.slice(0, i) + char + word.slice(i);
    const j = Math.min(i, word.length - 2);
    return word.slice(0, j) + word.charAt(j + 1) + word.charAt(j) + word.slice(j + 2);
  })
  .filter((word) => word.length >= 3 && !isTitleWord(word));

const digitWord = fc
  .tuple(longWord, fc.nat(), fc.integer({ min: 0, max: 9 }))
  .map(
    ([word, at, digit]) =>
      word.slice(0, at % word.length) + digit + word.slice((at % word.length) + 1),
  );

const anyWord = fc.oneof(dictionaryWord, typoWord, shortWord, unknownWord, digitWord);
const mixedQuery = fc
  .array(anyWord, { minLength: 1, maxLength: 4 })
  .map((words) => words.join(' '));

const titleArb = fc.array(dictionaryWord, { minLength: 1, maxLength: 3 }).map((w) => w.join(' '));
const itemArb = fc
  .record({
    n: fc.integer({ min: 0, max: 7 }),
    title: titleArb,
    year: fc.option(fc.integer({ min: 1990, max: 2030 }), { nil: undefined }),
  })
  .map(({ n, title, year }) => item(`p-${n}`, title, year));
const nonEmptyItemsArb = fc.uniqueArray(itemArb, {
  minLength: 1,
  maxLength: 8,
  selector: (entry) => entry.id,
});
const itemsArb = fc.uniqueArray(itemArb, { maxLength: 8, selector: (entry) => entry.id });
const yearArb = fc.integer({ min: 1800, max: 2099 });

const echo = (q: string) => Effect.succeed([item(`echo-${q.length}`, q)]);

const literalError = new ProviderNetworkError({ provider: 'tmdb', cause: 'literal' });

interface World {
  literal?: NormalizedMediaItem[];
  pool?: NormalizedMediaItem[];
  byYear?: NormalizedMediaItem[];
  failOthers?: boolean[];
  failYear?: boolean;
}

function harness(query: string, world: World) {
  const calls: string[] = [];
  let others = 0;
  const search = (q: string): Effect.Effect<NormalizedMediaItem[], ProviderError> => {
    calls.push(q);
    if (q === query.trim()) {
      return world.literal == null ? Effect.fail(literalError) : Effect.succeed(world.literal);
    }
    const failOthers = world.failOthers ?? [];
    const fails = failOthers.length > 0 && failOthers[others++ % failOthers.length];
    return fails
      ? Effect.fail(new ProviderNetworkError({ provider: 'tmdb', cause: q }))
      : Effect.succeed(world.pool ?? []);
  };
  const searchYear = () =>
    world.failYear
      ? Effect.fail(new ProviderNetworkError({ provider: 'tmdb', cause: 'year' }))
      : Effect.succeed(world.byYear ?? []);
  return { calls, search, searchYear };
}

const run = (query: string, world: World) => {
  const h = harness(query, world);
  return Effect.runPromise(searchFuzzy(query, h.search, h.searchYear)).then((out) => ({
    out,
    calls: h.calls,
  }));
};

const check = <T>(arb: fc.Arbitrary<T>, law: (value: T) => Promise<void> | void) =>
  fc.assert(
    fc.asyncProperty(arb, async (value) => law(value)),
    { numRuns: 100, seed: 7 },
  );

const withYear = fc.option(yearArb, { nil: undefined });
const queryAndYear = fc
  .tuple(mixedQuery, withYear)
  .map(([q, year]) => (year == null ? q : `${q} ${year}`));
const ids = (list: NormalizedMediaItem[]) => list.map((entry) => entry.id);

describe('searchFuzzy laws', () => {
  test('every literal result stays in the output', () =>
    check(
      fc.record({
        query: queryAndYear,
        literal: nonEmptyItemsArb,
        pool: itemsArb,
        byYear: itemsArb,
        failOthers: fc.array(fc.boolean(), { maxLength: 4 }),
      }),
      async ({ query, ...world }) => {
        const { out } = await run(query, world);
        for (const entry of world.literal) expect(out.find((e) => e.id === entry.id)).toBe(entry);
      },
    ));

  test('a fallback never replaces a literal item that has the same id', () =>
    check(fc.record({ typo: typoWord, year: withYear }), async ({ typo, year }) => {
      const query = year == null ? typo : `${typo} ${year}`;
      const mine = item('same', 'unrelated');
      const { out } = await run(query, {
        literal: [mine],
        pool: [item('same', typo, year)],
        byYear: [item('same', typo, year)],
      });
      expect(out.filter((entry) => entry.id === 'same')).toEqual([mine]);
    }));

  test('an item id appears at most once', () =>
    check(
      fc.record({ query: queryAndYear, literal: itemsArb, pool: itemsArb, byYear: itemsArb }),
      async ({ query, ...world }) => {
        const out = ids((await run(query, world)).out);
        expect(new Set(out).size).toBe(out.length);
      },
    ));

  test('a failing fallback or year search keeps every literal result', () =>
    check(
      fc.record({
        title: titleArb,
        year: withYear,
        literal: nonEmptyItemsArb,
        failYear: fc.boolean(),
      }),
      async ({ title, year, literal, failYear }) => {
        const query = year == null ? title : `${title} ${year}`;
        const { out } = await run(query, { literal, failOthers: [true], failYear });
        expect(new Set(ids(out))).toEqual(new Set(ids(literal)));
      },
    ));

  test('a failing literal search without a year fails with that same error', () =>
    check(
      fc.record({ query: mixedQuery, pool: itemsArb, failOthers: fc.array(fc.boolean()) }),
      async ({ query, ...world }) => {
        const h = harness(query, world);
        const result = await Effect.runPromise(Effect.result(searchFuzzy(query, h.search)));
        expect(result._tag).toBe('Failure');
        if (result._tag === 'Failure') expect(result.failure).toBe(literalError);
      },
    ));

  test('a correctly spelled word is never replaced in a respelled query', () =>
    check(
      fc.record({
        known: fc.array(fc.oneof(dictionaryWord, shortWord), { minLength: 1, maxLength: 3 }),
        typo: typoWord,
        at: fc.nat(),
      }),
      async ({ known, typo, at }) => {
        const words = known.slice();
        words.splice(at % (words.length + 1), 0, typo);
        const query = words.join(' ');
        const { calls } = await run(query, { literal: [] });
        const allowed = new Set(words);
        for (const suggestion of suggestWords(typo)) {
          for (const part of suggestion.split(' ')) allowed.add(part);
        }
        for (const call of calls.filter((c) => c !== query)) {
          for (const word of call.split(' ')) {
            if (!allowed.has(word)) throw new Error(`"${query}" was respelled to "${call}"`);
          }
        }
      },
    ));

  test('a word with a digit is never respelled', () =>
    check(
      fc.record({
        digit: digitWord,
        known: fc.array(fc.oneof(dictionaryWord, shortWord), { maxLength: 2 }),
        at: fc.nat(),
      }),
      async ({ digit, known, at }) => {
        const words = known.slice();
        words.splice(at % (words.length + 1), 0, digit);
        const query = words.join(' ');
        const { calls } = await run(query, { literal: [] });
        for (const call of calls.filter((c) => c !== query)) {
          if (words.length === 1) expect(digit.startsWith(call)).toBe(true);
          else for (const word of call.split(' ')) expect(words).toContain(word);
        }
      },
    ));

  test('no fallback is shorter than 3 characters or repeats the query', () =>
    check(fc.tuple(mixedQuery, fc.boolean()), async ([base, upper]) => {
      const query = upper ? base.charAt(0).toUpperCase() + base.slice(1) : base;
      const { calls } = await run(query, { literal: [] });
      for (const call of calls.filter((_, index) => index > 0)) {
        expect(call.length).toBeGreaterThanOrEqual(3);
        expect(call).not.toBe(query);
        expect(call).not.toBe(titleKey(query));
      }
    }));

  test('without a year, at most 3 searches run, and 5 literal results run 1', () =>
    check(
      fc.record({ query: mixedQuery, literal: itemsArb, pool: itemsArb }),
      async ({ query, literal, pool }) => {
        const { calls } = await run(query, { literal, pool });
        if (titleKey(query) === '') return expect(calls).toHaveLength(0);
        expect(calls.length).toBeLessThanOrEqual(3);
        if (literal.length >= 5) expect(calls).toHaveLength(1);
      },
    ));

  test('an exact title comes first', () =>
    check(
      fc.record({
        title: fc.array(longWord, { minLength: 1, maxLength: 3 }).map((w) => w.join(' ')),
        before: itemsArb,
        after: itemsArb,
        inPool: fc.boolean(),
      }),
      async ({ title, before, after, inPool }) => {
        const exact = item('exact', title.toUpperCase());
        const mixed = [...before, exact, ...after];
        const { out } = await run(
          title,
          inPool ? { literal: before, pool: mixed } : { literal: mixed },
        );
        if (out.some((entry) => titleKey(entry.title) === titleKey(title))) {
          expect(titleKey(out[0].title)).toBe(titleKey(title));
        }
      },
    ));

  test('a year never lifts an unrelated title above an exact match', () =>
    check(
      fc.record({
        title: fc.array(longWord, { minLength: 1, maxLength: 3 }).map((w) => w.join(' ')),
        year: yearArb,
        exactYear: fc.option(yearArb, { nil: undefined }),
        unrelated: fc.stringMatching(/^[0-9]{5,9}$/u),
        exactFirst: fc.boolean(),
        viaYearSearch: fc.boolean(),
      }),
      async ({ title, year, exactYear, unrelated, exactFirst, viaYearSearch }) => {
        const exact = item('exact', title, exactYear);
        const other = item('other', unrelated, year);
        const list = exactFirst ? [exact, other] : [other, exact];
        const world = viaYearSearch
          ? { literal: [exact], byYear: [other] }
          : { literal: list, pool: list };
        const { out } = await run(`${title} ${year}`, world);
        expect(ids(out).indexOf('exact')).toBeGreaterThanOrEqual(0);
        expect(ids(out).indexOf('exact')).toBeLessThan(
          ids(out).includes('other') ? ids(out).indexOf('other') : Infinity,
        );
      },
    ));

  test('any string finishes, and a string with no letters or digits sends no search', () =>
    check(
      fc.oneof(
        fc.string({ unit: 'grapheme', maxLength: 300 }),
        fc.string({ unit: 'binary', maxLength: 300 }),
        fc.stringMatching(/^[\s!-/:-@[-`{-~]{0,300}$/u),
        fc.string({ unit: fc.constantFrom(...'0123456789 ()[],-'), maxLength: 300 }),
      ),
      async (query) => {
        const calls: string[] = [];
        const out = await Effect.runPromise(
          searchFuzzy(
            query,
            (q) => (calls.push(q), echo(q)),
            (t) => (calls.push(t), echo(t)),
          ),
        );
        expect(Array.isArray(out)).toBe(true);
        if (titleKey(query.trim()) === '') expect(calls).toHaveLength(0);
      },
    ));
});
