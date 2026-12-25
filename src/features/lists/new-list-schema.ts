import * as Schema from 'effect/Schema';

import { parseTags } from '@/features/log-media/parse-tags';
import { MAX_NEW_HARDCOVER_LIST_BOOKS } from '@/lib/providers/hardcover/config';
import type { HardcoverListDraft } from '@/lib/providers/hardcover/list-writes';
import { MAX_NEW_LIST_FILMS } from '@/lib/providers/letterboxd/lists';
import { MAX_SERIALIZD_LIST_ITEMS } from '@/lib/providers/serializd/lists';
import { listProviderFor } from '@/lib/providers/routing';
import { Provider } from '@/lib/providers/types';
import type { NewList } from '@/state/queries/list-membership';
import type { NormalizedMediaItem } from '@/types/media';

export type ListProvider = NewList['provider'];

export function fitsProvider(provider: ListProvider, item: NormalizedMediaItem) {
  return listProviderFor(item, [provider]) === provider;
}

/** Hardcover's `privacy_setting_id` values. */
const HARDCOVER_PRIVACY = { Public: 1, Friends: 2, You: 3 } as const satisfies Record<
  string,
  HardcoverListDraft['privacy']
>;

const Item = Schema.declare((item): item is NormalizedMediaItem => typeof item === 'object');

const NewListFields = Schema.Struct({
  provider: Schema.Literals([Provider.Letterboxd, Provider.Serializd, Provider.Hardcover]),
  name: Schema.Trim,
  description: Schema.Trim,
  tags: Schema.String,
  sharing: Schema.Literals(['Public', 'Anyone', 'Friends', 'You']),
  isPrivate: Schema.Boolean,
  ranked: Schema.Boolean,
  allowsComments: Schema.Boolean,
  items: Schema.mutable(Schema.Array(Item)),
});

export type NewListForm = typeof NewListFields.Type;

function uniqueTags(input: string) {
  return [...new Set(parseTags(input).map((tag) => tag.toLowerCase()))];
}

function listIssues(form: NewListForm) {
  const issues: { path: [keyof NewListForm]; issue: string }[] = [];
  const add = (field: keyof NewListForm, issue: string) => issues.push({ path: [field], issue });
  if (form.name === '') add('name', 'Give the list a name.');
  if (form.name.length > 500) add('name', 'Keep the name under 500 characters.');
  if (form.description.length > 10_000)
    add('description', 'Keep the description under 10,000 characters.');
  const items = form.items.filter((item) => fitsProvider(form.provider, item));
  switch (form.provider) {
    case Provider.Letterboxd: {
      const tags = uniqueTags(form.tags);
      if (tags.length > 100) add('tags', 'Use up to 100 tags.');
      if (tags.some((tag) => tag.length > 200)) add('tags', 'Keep each tag under 200 characters.');
      if (form.sharing === 'Public' && items.length === 0)
        add('items', 'Public Letterboxd lists start with at least one film.');
      if (items.length > MAX_NEW_LIST_FILMS)
        add(
          'items',
          `Start with up to ${MAX_NEW_LIST_FILMS} films, then add the rest from the list.`,
        );
      break;
    }
    case Provider.Serializd:
      if (items.length === 0) add('items', 'Serializd lists start with at least one show.');
      if (items.length > MAX_SERIALIZD_LIST_ITEMS)
        add('items', `Serializd lists hold up to ${MAX_SERIALIZD_LIST_ITEMS} shows.`);
      break;
    case Provider.Hardcover:
      if (form.sharing === 'Anyone')
        add('sharing', 'Hardcover has no link-only lists. Pick another.');
      if (items.length > MAX_NEW_HARDCOVER_LIST_BOOKS)
        add(
          'items',
          `Start with up to ${MAX_NEW_HARDCOVER_LIST_BOOKS} books, then add the rest from the list.`,
        );
  }
  return issues;
}

export const newListSchema = NewListFields.check(Schema.makeFilter(listIssues));

export function toNewList(form: NewListForm): NewList {
  const items = form.items.filter((item) => fitsProvider(form.provider, item));
  switch (form.provider) {
    case Provider.Letterboxd:
      return {
        provider: Provider.Letterboxd,
        draft: {
          name: form.name,
          description: form.description,
          tags: uniqueTags(form.tags),
          sharing: form.sharing,
          ranked: form.ranked,
          items,
        },
      };
    case Provider.Serializd:
      return {
        provider: Provider.Serializd,
        draft: {
          name: form.name,
          description: form.description,
          isPrivate: form.isPrivate,
          isRanked: form.ranked,
          allowsComments: form.allowsComments,
          items,
        },
      };
    case Provider.Hardcover:
      return {
        provider: Provider.Hardcover,
        draft: {
          name: form.name,
          description: form.description,
          privacy:
            form.sharing === 'Anyone' ? HARDCOVER_PRIVACY.Public : HARDCOVER_PRIVACY[form.sharing],
          ranked: form.ranked,
          items,
        },
      };
  }
}
