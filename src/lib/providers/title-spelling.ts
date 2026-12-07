import { TITLE_WORDS } from './title-words';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

const rankByWord = new Map(TITLE_WORDS.split(' ').map((word, rank) => [word, rank]));

export function isTitleWord(word: string): boolean {
  return rankByWord.has(word);
}

/** 0 is the most common title word; a word in no popular title ranks last. */
export function titleWordRank(word: string): number {
  return rankByWord.get(word) ?? rankByWord.size;
}

/** Title words one edit away, or two words that lost their space, most common first. */
export function suggestWords(word: string): string[] {
  const found = new Map<string, number>();
  const consider = (suggestion: string) => {
    const rank = rankByWord.get(suggestion);
    if (rank != null) found.set(suggestion, rank);
  };
  for (let index = 0; index <= word.length; index++) {
    const before = word.slice(0, index);
    const after = word.slice(index);
    consider(before + after.slice(1));
    if (after.length > 1) consider(before + after.charAt(1) + after.charAt(0) + after.slice(2));
    for (const letter of ALPHABET) {
      consider(before + letter + after);
      consider(before + letter + after.slice(1));
    }
    const ranks = [rankByWord.get(before), rankByWord.get(after)];
    if (before.length > 2 && after.length > 2 && ranks[0] != null && ranks[1] != null) {
      found.set(`${before} ${after}`, Math.max(ranks[0], ranks[1]));
    }
  }
  return [...found].sort((a, b) => a[1] - b[1]).map(([suggestion]) => suggestion);
}
