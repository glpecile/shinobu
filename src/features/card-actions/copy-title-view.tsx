import { alternateTitles, CopyTitleOptions } from '@/features/copy-title/copy-title';
import { WriteSheet } from '@/features/write-sheet/write-sheet';
import { applyPrimaryMetadata, mergeCatalogueMetadata } from '@/lib/providers/merge-metadata';
import { useAnimeByIdQuery } from '@/state/queries/anilist';
import { useMediaDetailsQuery } from '@/state/queries/media-details';
import type { NormalizedMediaItem } from '@/types/media';

export function CopyTitleView({
  item,
  open,
  catalogueLoaded,
  onBack,
  onClose,
}: {
  item: NormalizedMediaItem;
  open: boolean;
  catalogueLoaded: boolean;
  onBack: () => void;
  onClose: () => void;
}) {
  const needsAnime = item.type === 'ANIME' && item.titles?.romaji == null;
  const needsCatalogue =
    !catalogueLoaded &&
    (item.type === 'MOVIE' || item.type === 'TV'
      ? item.titles == null
      : item.type === 'ANIME' &&
        item.isFilm === true &&
        (item.titles?.english == null || item.titles?.native == null));
  const anime = useAnimeByIdQuery(
    needsAnime ? (item.externalIds.anilist ?? null) : null,
    'ANIME',
    open,
  );
  const details = useMediaDetailsQuery(needsCatalogue ? item : undefined, open);
  const withAnime =
    anime.data == null
      ? item
      : mergeCatalogueMetadata(
          { ...item, titles: { ...anime.data.titles, ...item.titles } },
          anime.data,
        );
  const enriched = applyPrimaryMetadata(withAnime, details.data?.catalogue);
  return (
    <WriteSheet.Step>
      <CopyTitleOptions
        alternates={alternateTitles(enriched)}
        onClose={onBack}
        onCopied={onClose}
        title={enriched.title}
        tmdbId={enriched.externalIds.tmdb}
        year={enriched.year}
      />
    </WriteSheet.Step>
  );
}
