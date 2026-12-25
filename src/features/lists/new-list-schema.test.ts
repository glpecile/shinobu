import { expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';
import { schemaResolver } from '@/lib/schema-resolver';
import { newListSchema, toNewList, type NewListForm } from './new-list-schema';

const film = {
  id: 'tmdb-movie-550',
  title: 'Fight Club',
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '',
  externalIds: { tmdb: 550 },
} satisfies NormalizedMediaItem;
const show = {
  ...film,
  id: 'tmdb-tv-1396',
  type: 'TV',
  externalIds: { tmdb: 1396 },
} satisfies NormalizedMediaItem;
const book = {
  ...film,
  id: 'hardcover-427578',
  type: 'BOOK',
  progressUnit: 'page',
  externalIds: { hardcover: 427578 },
} satisfies NormalizedMediaItem;
const form: NewListForm = {
  provider: 'letterboxd',
  name: ' Classics ',
  description: '',
  tags: 'Top 10, top 10, cosy',
  sharing: 'Friends',
  isPrivate: false,
  ranked: true,
  allowsComments: false,
  items: [film, show],
};

async function resolve(values: Partial<NewListForm>) {
  return schemaResolver(newListSchema)({ ...form, ...values }, undefined, {
    fields: {},
    shouldUseNativeValidation: false,
  });
}

async function parse(values: Partial<NewListForm>) {
  const result = await resolve(values);
  expect(result.errors).toEqual({});
  return toNewList(result.values as NewListForm);
}

async function issues(values: Partial<NewListForm>) {
  const { errors } = await resolve(values);
  return Object.fromEntries(Object.entries(errors).map(([name, error]) => [name, error.message]));
}

test('parses each provider into its draft with only the titles it takes, and reports every rule at once', async () => {
  expect(await parse({})).toEqual({
    provider: 'letterboxd',
    draft: {
      name: 'Classics',
      description: '',
      tags: ['top 10', 'cosy'],
      sharing: 'Friends',
      ranked: true,
      items: [film],
    },
  });
  expect(await parse({ provider: 'serializd' })).toEqual({
    provider: 'serializd',
    draft: {
      name: 'Classics',
      description: '',
      isPrivate: false,
      isRanked: true,
      allowsComments: false,
      items: [show],
    },
  });
  expect(await parse({ provider: 'hardcover', items: [film, book] })).toEqual({
    provider: 'hardcover',
    draft: { name: 'Classics', description: '', privacy: 2, ranked: true, items: [book] },
  });

  expect(await issues({ provider: 'serializd', name: ' ', items: [film] })).toEqual({
    name: 'Give the list a name.',
    items: 'Serializd lists start with at least one show.',
  });
  expect(
    await issues({
      provider: 'serializd',
      items: Array.from({ length: 501 }, (_, index) => ({ ...show, id: `tmdb-tv-${index}` })),
    }),
  ).toEqual({ items: 'Serializd lists hold up to 500 shows.' });
  expect(
    await issues({
      items: Array.from({ length: 51 }, (_, index) => ({ ...film, id: `tmdb-movie-${index}` })),
    }),
  ).toEqual({ items: 'Start with up to 50 films, then add the rest from the list.' });
  expect(
    await issues({ name: 'x'.repeat(501), description: 'x'.repeat(10_001), tags: 'x'.repeat(201) }),
  ).toEqual({
    name: 'Keep the name under 500 characters.',
    description: 'Keep the description under 10,000 characters.',
    tags: 'Keep each tag under 200 characters.',
  });
  expect(
    await issues({
      provider: 'hardcover',
      sharing: 'Anyone',
      items: Array.from({ length: 9 }, (_, index) => ({ ...book, id: `hardcover-${index}` })),
    }),
  ).toEqual({
    sharing: 'Hardcover has no link-only lists. Pick another.',
    items: 'Start with up to 8 books, then add the rest from the list.',
  });
  expect(await issues({ sharing: 'Public', items: [show] })).toEqual({
    items: 'Public Letterboxd lists start with at least one film.',
  });
  expect(
    await issues({ tags: Array.from({ length: 101 }, (_, index) => `t${index}`).join(',') }),
  ).toEqual({ tags: 'Use up to 100 tags.' });
});
