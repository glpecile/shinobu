import { FORMAT_OPTIONS, matchesFormat, type FormatFilter } from '@/features/credit-timeline/group';
import type { NormalizedMediaItem } from '@/types/media';

export type DiaryFormat = FormatFilter | 'READING';

export const DIARY_FORMAT_OPTIONS = [
  ...FORMAT_OPTIONS,
  { value: 'READING', label: 'Reading' },
] as const satisfies readonly { value: DiaryFormat; label: string }[];

export function matchesDiaryFormat(item: NormalizedMediaItem, format: DiaryFormat): boolean {
  switch (format) {
    case 'READING':
      return item.type === 'MANGA' || item.type === 'BOOK';
    case 'ALL':
    case 'MOVIE':
    case 'TV':
      return matchesFormat(item, format);
  }
}
