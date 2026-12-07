import * as Effect from 'effect/Effect';

import type { ProviderError } from '@/lib/providers/errors';
import { titleKey } from '@/lib/providers/pick-movie-match';
import type { NormalizedMediaItem } from '@/types/media';

/** Edit distance to a complete-word span, counting an adjacent swap as one edit. */
function wordSpanDistance(query: string, title: string): number {
  const a = Array.from(query);
  const words = title.split(' ');
  const b = Array.from(words.join(''));
  const boundaries = new Set([0]);
  let end = 0;
  for (const word of words) {
    end += Array.from(word).length;
    boundaries.add(end);
  }
  let previous = Array.from({ length: b.length + 1 }, (_, index) =>
    boundaries.has(index) ? 0 : Infinity,
  );
  let beforePrevious = previous;
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        row[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j], beforePrevious[j - 2] + 1);
      }
    }
    beforePrevious = previous;
    previous = row;
  }
  return Math.min(...[...boundaries].map((index) => previous[index]));
}

function titleScore(query: string, item: NormalizedMediaItem): number {
  const queryLength = Array.from(query).length;
  return Math.max(
    ...[item.title, ...Object.values(item.titles ?? {})].map((title) => {
      const normalized = titleKey(title);
      const key = normalized.replaceAll(' ', '');
      if (key === query) return 1;
      if (key.startsWith(query)) return 0.98;
      if (key.includes(query)) return 0.95;
      if (queryLength < 4) return 0;
      const distance = wordSpanDistance(query, normalized);
      const titleLength = Array.from(key).length;
      // At most two edits; shorter words cannot afford the same ambiguity.
      return distance <= Math.min(2, Math.max(1, Math.floor(queryLength / 5)))
        ? 0.9 -
            distance / queryLength -
            0.05 * (1 - Math.min(queryLength, titleLength) / Math.max(queryLength, titleLength))
        : 0;
    }),
  );
}

const MAX_FALLBACKS = 2;

const fallbackQueries = Effect.fnUntraced(function* (words: string[]) {
  const spelling = yield* Effect.tryPromise(() => import('./title-spelling'));
  const isKnown = (word: string) => word.length < 3 || spelling.isTitleWord(word);
  const suggest = (word: string) =>
    isKnown(word) || /\d/u.test(word) ? [] : spelling.suggestWords(word);
  let queries: string[];
  if (words.length === 1) {
    const characters = Array.from(words[0]);
    const prefix = characters.slice(0, Math.max(4, Math.ceil(characters.length * 0.65)));
    queries = [...suggest(words[0]), prefix.join('')];
  } else {
    const rarestFirst = [...new Set(words)]
      .filter((word) => word.length >= 3)
      .sort((a, b) => spelling.titleWordRank(b) - spelling.titleWordRank(a));
    const disjointHalves = [0, 1].map((half) =>
      rarestFirst.filter((_, index) => index % 2 === half),
    );
    queries = [
      words.map((word) => suggest(word)[0] ?? word),
      words.filter(isKnown),
      ...disjointHalves,
    ].map((kept) => kept.join(' '));
  }
  return [...new Set(queries)]
    .filter((query) => query.length >= 3 && query !== words.join(' '))
    .slice(0, MAX_FALLBACKS);
});

/**
 * ponytail: first-page candidates only; widen retrieval if misses justify more
 * API traffic.
 */
const searchTitleFuzzy = Effect.fnUntraced(function* (
  rawQuery: string,
  search: (query: string) => Effect.Effect<NormalizedMediaItem[], ProviderError>,
): Effect.fn.Return<NormalizedMediaItem[], ProviderError> {
  const query = rawQuery.trim();
  const words = titleKey(query).split(' ').filter(Boolean);
  const key = words.join('');
  if (key === '') return [];
  const direct = yield* search(query);
  const characters = Array.from(key);
  if (characters.length < 4 || characters.length > 120) return direct;

  const ranked = new Map(direct.map((item) => [item.id, { item, score: titleScore(key, item) }]));
  if (direct.length < 5) {
    const fallbacks = yield* fallbackQueries(words).pipe(Effect.catch(() => Effect.succeed([])));
    const supplements = yield* Effect.forEach(
      fallbacks,
      (word) => search(word).pipe(Effect.catch(() => Effect.succeed([]))),
      { concurrency: MAX_FALLBACKS },
    );
    for (const item of supplements.flat()) {
      if (ranked.has(item.id)) continue;
      const score = titleScore(key, item);
      if (score > 0) ranked.set(item.id, { item, score });
    }
  }
  return [...ranked.values()].sort((a, b) => b.score - a.score).map(({ item }) => item);
});

const TRAILING_YEAR = /((?:18|19|20)\d\d)[)\]]?$/u;
const YEAR_SEPARATOR = /[\s,([]/u;

function splitTrailingYear(query: string): { title: string; year: number } | null {
  const match = TRAILING_YEAR.exec(query);
  if (match == null) return null;
  let end = match.index;
  while (end > 0 && YEAR_SEPARATOR.test(query.charAt(end - 1))) end -= 1;
  if (end === match.index || end === 0) return null;
  return { title: query.slice(0, end), year: Number(match[1]) };
}

/**
 * Typo-tolerant title search over a provider's literal `search`, for the
 * search tab only. Discovery suggestions only — never use fuzzy results to
 * resolve an identity.
 */
export const searchFuzzy = Effect.fnUntraced(function* (
  rawQuery: string,
  search: (query: string) => Effect.Effect<NormalizedMediaItem[], ProviderError>,
  searchYear?: (title: string, year: number) => Effect.Effect<NormalizedMediaItem[], ProviderError>,
): Effect.fn.Return<NormalizedMediaItem[], ProviderError> {
  const query = rawQuery.trim();
  const split =
    query.length <= 240 && Array.from(query).length <= 120 ? splitTrailingYear(query) : null;
  if (split == null) return yield* searchTitleFuzzy(query, search);

  const { title, year } = split;
  const key = titleKey(title).replaceAll(' ', '');
  if (key === '') return yield* searchTitleFuzzy(query, search);

  const [literal, bare, byYear] = yield* Effect.all(
    [
      Effect.result(search(query)),
      Effect.result(searchTitleFuzzy(title, search)),
      searchYear?.(title, year).pipe(Effect.catch(() => Effect.succeed([]))) ?? Effect.succeed([]),
    ],
    { concurrency: 3 },
  );
  const items = [
    ...(literal._tag === 'Success' ? literal.success : []),
    ...(bare._tag === 'Success' ? bare.success : []),
    ...byYear,
  ];
  if (items.length === 0) {
    if (literal._tag === 'Failure') return yield* Effect.fail(literal.failure);
    if (bare._tag === 'Failure') return yield* Effect.fail(bare.failure);
  }
  const queryKey = titleKey(query).replaceAll(' ', '');
  const score = (item: NormalizedMediaItem) => {
    const queryScore = titleScore(queryKey, item);
    if (queryScore >= 0.95) return 3 + queryScore;
    const baseScore = titleScore(key, item);
    if (baseScore > 0) return baseScore + (item.year === year ? 2 : 0);
    return item.year === year ? 0.01 : 0;
  };
  const ranked = new Map<string, { item: NormalizedMediaItem; score: number }>();
  for (const item of items) {
    if (!ranked.has(item.id)) ranked.set(item.id, { item, score: score(item) });
  }
  return [...ranked.values()].sort((a, b) => b.score - a.score).map(({ item }) => item);
});
