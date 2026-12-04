import type { NormalizedMediaItem } from '@/types/media';

/** What a screen reader hears for a watched mark. A series with one episode seen is not "watched". */
export function watchedLabel(item: NormalizedMediaItem): string {
  switch (item.type) {
    case 'MOVIE':
      return 'Watched';
    case 'ANIME':
      return item.isFilm === true ? 'Watched' : 'Series watch history';
    case 'TV':
      return 'Series watch history';
    case 'MANGA':
    case 'BOOK':
      return 'Reading history';
  }
}
