import { useIsFocused } from 'expo-router';
import { type ReactNode, useEffect } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useWindowDimensions } from '@/lib/window-dimensions';

import { AnimatedView } from '@/components/animated-view';
import { BlurEnter } from '@/components/blur-enter';
import { ExpandableText } from '@/components/expandable-text';
import { FloatingBackButton } from '@/components/floating-back-button';
import { useLightbox } from '@/components/lightbox/state';
import { ScrolledTitle, useScrolledTitle } from '@/components/scrolled-title';
import { Skeleton, staggerDelay } from '@/components/skeleton';
import { ZoomableImage } from '@/components/zoomable-image';
import { DURATION, fadeOut } from '@/lib/motion';
import { PeopleSectionsSkeleton } from '@/features/person/people-section';
import { RatingsSection } from '@/features/ratings/ratings-section';
import Head from '@/components/head';
import { cn } from '@/lib/cn';
import type { NormalizedMediaItem } from '@/types/media';

import { EpisodeLogButton } from '@/features/episode-details/episode-log-button';
import { DiscussionSection } from '@/features/discussions/discussion-section';
import {
  EpisodeCreditsSection,
  EpisodeHeaderSkeleton,
  EpisodeHeading,
  EpisodeLogs,
  EpisodeNavigation,
  EpisodeOverview,
  useGoToEpisode,
} from '@/features/episode-details/episode-sections';
import { useEpisode } from '@/features/episode-details/use-episode';
import { useEpisodeLogs } from '@/features/episode-details/use-episode-logs';

export interface EpisodeScreenProps {
  item: NormalizedMediaItem;
  season: number;
  number: number;
  onBack: () => void;
}

const TWO_COLUMN_MIN_WIDTH = 1024;

function EpisodeScroll({ title, children }: { title: string; children: ReactNode }) {
  const { scrollY } = useScrolledTitle();
  return (
    <>
      <ScrollView
        className="flex-1"
        onScroll={(event) => scrollY.set(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={16}
      >
        <ScrolledTitle.Content>{children}</ScrolledTitle.Content>
      </ScrollView>
      <ScrolledTitle.Bar title={title} />
    </>
  );
}

export function EpisodeScreen({ item, season, number, onBack }: EpisodeScreenProps) {
  const view = useEpisode(item, season, number);
  const { logs, pending } = useEpisodeLogs(item, season, number, view.episode?.firstAired);
  const { width } = useWindowDimensions();
  const wide = width >= TWO_COLUMN_MIN_WIDTH;
  const loading = (view.episode == null && view.isLoading) || pending;
  const title = view.episode?.title ?? '';
  const go = useGoToEpisode();
  const { prev, next } = view;
  // Web stacks keep covered screens mounted, so a screen pushed on top (the
  // series via "View series") would otherwise still hear the arrows.
  const isFocused = useIsFocused();
  const { activeLightbox } = useLightbox();
  useEffect(() => {
    if (!isFocused || activeLightbox != null) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const focused = document.activeElement;
      if (
        focused instanceof HTMLInputElement ||
        focused instanceof HTMLTextAreaElement ||
        (focused instanceof HTMLElement && focused.isContentEditable)
      ) {
        return;
      }
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      // Claimed even at either end: Safari rubber-bands the page on an
      // unhandled arrow key.
      event.preventDefault();
      const target = event.key === 'ArrowRight' ? next : prev;
      if (target != null) go(target);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFocused, activeLightbox, go, next, prev]);

  return (
    <View className="flex-1 bg-background">
      <Head>
        <title>{`${title === '' ? 'Episode' : title} — ${item.title} — Shinobu`}</title>
        {view.episode?.overview != null && (
          <meta content={view.episode.overview} name="description" />
        )}
      </Head>
      {loading ? (
        <EpisodeScreenSkeleton onBack={onBack} />
      ) : (
        <ScrolledTitle>
          <EpisodeScroll title={title}>
            <BlurEnter className="w-full max-w-4xl self-center px-6 pt-24 pb-44">
              <View className={cn(wide ? 'flex-row gap-8 items-start' : 'flex-col-reverse gap-5')}>
                <View className="flex-1">
                  {view.episode == null ? (
                    <Text className="text-muted font-sans">This episode isn’t listed.</Text>
                  ) : (
                    <>
                      <EpisodeHeading
                        episode={view.episode}
                        id={item.id}
                        number={number}
                        season={season}
                        showTitle={item.title}
                      />
                      <EpisodeLogs className="mt-3" logs={logs} />
                      {wide && (
                        <EpisodeOverview
                          className="mt-4"
                          episode={view.episode}
                          key={`${season}-${number}`}
                        />
                      )}
                    </>
                  )}
                </View>
                <ZoomableImage
                  alt={title}
                  className={cn(
                    'aspect-video rounded-lg border border-hairline bg-surface',
                    wide ? 'w-80' : 'w-full',
                  )}
                  contentFit="cover"
                  loading="eager"
                  priority="high"
                  type="image"
                  uri={view.still}
                />
              </View>
              {view.episode != null && (
                <>
                  <EpisodeLogButton
                    className="mt-6"
                    episode={view.episode}
                    item={item}
                    number={number}
                    season={season}
                    watched={logs.length > 0}
                  />
                  {!wide && (
                    <EpisodeOverview
                      className="mt-6"
                      episode={view.episode}
                      key={`${season}-${number}`}
                    />
                  )}
                </>
              )}
              <EpisodeCreditsSection number={number} season={season} tmdbId={view.tmdbId} />
              <DiscussionSection episode={{ season, number }} item={item} />
              <RatingsSection episode={{ season, number, ratings: view.ratings }} item={item} />
            </BlurEnter>
          </EpisodeScroll>
        </ScrolledTitle>
      )}

      {!loading && <FloatingBackButton onPress={onBack} />}
      <EpisodeNavigation
        id={item.id}
        next={view.next}
        number={number}
        prev={view.prev}
        season={season}
      />
    </View>
  );
}

export function EpisodeScreenSkeleton({ onBack }: { onBack: () => void }) {
  const { width } = useWindowDimensions();
  const wide = width >= TWO_COLUMN_MIN_WIDTH;
  return (
    <AnimatedView className="flex-1 bg-background" exiting={fadeOut(DURATION.exit)}>
      <View className="w-full max-w-4xl self-center px-6 pt-24 pb-12">
        <View className={cn(wide ? 'flex-row gap-8 items-start' : 'flex-col-reverse gap-5')}>
          <View className="flex-1">
            <EpisodeHeaderSkeleton />
            {wide && <ExpandableText.Skeleton className="mt-4" lines={4} />}
          </View>
          <Skeleton
            className={cn('aspect-video rounded-lg', wide ? 'w-80' : 'w-full')}
            delay={staggerDelay(0)}
          />
        </View>
        <Skeleton className="h-12 w-full rounded-full mt-6" delay={staggerDelay(1)} />
        {!wide && <ExpandableText.Skeleton className="mt-6" lines={4} />}
        <PeopleSectionsSkeleton />
      </View>
      <FloatingBackButton onPress={onBack} />
    </AnimatedView>
  );
}
