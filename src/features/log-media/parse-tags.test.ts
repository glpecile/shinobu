import { expect, test } from 'bun:test';

import {
  activeTagFragment,
  committedTags,
  filterTagSuggestions,
  isTagSelected,
  mergeTagSuggestions,
  parseTags,
  pinSelectedTags,
  toggleTag,
} from './parse-tags';

test('parsing splits committed tags from the fragment still being typed', () => {
  expect(parseTags('xgimi, shinobu')).toEqual(['xgimi', 'shinobu']);
  expect(parseTags('  imax  ,rewatch-night')).toEqual(['imax', 'rewatch-night']);
  expect(parseTags('')).toEqual([]);
  expect(parseTags(' , , ')).toEqual([]);

  expect(committedTags('shinobu, net')).toEqual(['shinobu']);
  expect(committedTags('net')).toEqual([]);
  expect(committedTags('shinobu, netflix, ')).toEqual(['shinobu', 'netflix']);
  expect(committedTags('shinobu, netflix,')).toEqual(['shinobu', 'netflix']);

  expect(activeTagFragment('shinobu, net')).toBe('net');
  expect(activeTagFragment('net')).toBe('net');
  expect(activeTagFragment('shinobu,')).toBe('');
  expect(activeTagFragment('shinobu, ')).toBe('');
  expect(activeTagFragment('')).toBe('');

  expect(isTagSelected('shinobu, Horror, ', 'horror')).toBe(true);
  expect(isTagSelected('shinobu, horror, ', 'Horror')).toBe(true);
  expect(isTagSelected('shinobu, horror-night, ', 'horror')).toBe(false);
  expect(isTagSelected('', 'horror')).toBe(false);
  expect(isTagSelected('horror', 'horror')).toBe(false);
});

test('toggleTag adds or removes a tag and always leaves a trailing separator', () => {
  for (const input of ['', 'imax', 'imax, rewatch-night', 'shinobu, ']) {
    expect(activeTagFragment(toggleTag(input, 'horror'))).toBe('');
  }
  const cases: [string, string, string][] = [
    ['', 'horror', 'horror, '],
    ['imax', 'horror', 'horror, '],
    ['imax, ', 'horror', 'imax, horror, '],
    ['horror, ', 'horror', ''],
    ['horror', 'horror', 'horror, '],
    ['  imax  ,Horror, ', 'horror', 'imax, '],
    [' , shinobu , ,horror , ', 'shinobu', 'horror, '],
    ['shinobu, net', 'netflix', 'shinobu, netflix, '],
    ['net', 'netflix', 'netflix, '],
    ['shinobu, netfl', 'netflix', 'shinobu, netflix, '],
    ['shinobu, netflix, net', 'netflix', 'shinobu, '],
  ];
  for (const [input, tag, output] of cases) {
    expect(toggleTag(input, tag)).toBe(output);
  }
  for (const prefill of ['shinobu, ', 'imax, ']) {
    expect(toggleTag(toggleTag(prefill, 'horror'), 'horror')).toBe(prefill);
  }
});

test('filterTagSuggestions ranks prefix matches above substring matches', () => {
  const all = ['netflix', 'cinepolis-recoleta', 'sped up', 'p', 'imax'];
  expect(filterTagSuggestions(all, '')).toEqual(all);
  expect(filterTagSuggestions(all, '   ')).toEqual(all);
  expect(filterTagSuggestions(all, 'p')).toEqual(['p', 'cinepolis-recoleta', 'sped up']);
  expect(filterTagSuggestions(all, 'NET')).toEqual(['netflix']);
  expect(filterTagSuggestions(['ab', 'ac', 'xa'], 'a')).toEqual(['ab', 'ac', 'xa']);
});

test('pinSelectedTags pins field tags first, once each, in field order', () => {
  const pool = ['netflix', 'xgimi', 'p', 'cinepolis-recoleta', 'shinobu'];
  const pinned = ['p', 'netflix', 'xgimi', 'cinepolis-recoleta', 'shinobu'];
  expect(pinSelectedTags(pool, 'p, netflix, ')).toEqual(pinned);
  expect(pinSelectedTags(pool, 'p, P, ')).toEqual(pinned);
  expect(pinSelectedTags(pool, 'rewatch, ')[0]).toBe('rewatch');
  expect(pinSelectedTags(pool, 'rewatch, ')).toHaveLength(pool.length + 1);
  expect(pinSelectedTags(['Netflix'], 'netflix, ')).toEqual(['Netflix']);
});

test('suggestions add up the trackers, fold case, and put unused recent tags last', () => {
  const letterboxd = [
    { name: 'Cinema', count: 5 },
    { name: 'home', count: 3 },
  ];
  const serializd = [
    { name: 'HOME', count: 4 },
    { name: 'couch', count: 6 },
  ];
  expect(mergeTagSuggestions([...letterboxd, ...serializd], ['Couch', 'new'])).toEqual([
    'home',
    'couch',
    'Cinema',
    'new',
  ]);
});
