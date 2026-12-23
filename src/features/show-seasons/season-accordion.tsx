import Ionicons from '@react-native-vector-icons/ionicons/static';
import { Text, View } from 'react-native';
import { useWindowDimensions } from '@/lib/window-dimensions';

import { AnimatedView } from '@/components/animated-view';
import { Button } from '@/components/button';
import { DisclosureChevron } from '@/components/disclosure-chevron';
import { OverlayActionsButton } from '@/components/overlay-actions-button';
import { PressableCard } from '@/components/pressable-card';
import { PresstableOpacity } from '@/components/presstable';
import { usePointerHover } from '@/components/use-pointer-hover';
import { cn } from '@/lib/cn';
import { DURATION, EASE_OUT } from '@/lib/motion';
import { formatAirDate } from '@/features/episode-details/episode-label';
import { useThemeColor } from '@/lib/theme-color';
import { hasAired } from '@/lib/time/has-aired';
import { formatRelativeDay } from '@/lib/time/relative-day';
import type { NormalizedEpisode, NormalizedSeason } from '@/types/media';
import type { LogRequest } from '@/features/log-media/log-request';
import { formatRuntime, seasonRuntimeMinutes } from './runtime';

export type PendingLog = Omit<LogRequest, 'item' | 'entry'>;

export interface SeasonActions {
  isEpisodeAired?: (episode: NormalizedEpisode) => boolean;
  /** `"${season}-${number}"` watched keys; anime uses entry-relative season 1. */
  watched: ReadonlySet<string> | null;
  onMarkSeason: (season: NormalizedSeason) => void;
  onMarkEpisode: (season: NormalizedSeason, episode: NormalizedEpisode) => void;
  onOpenEpisode?: (season: NormalizedSeason, episode: NormalizedEpisode) => void;
  onEpisodeActions?: (season: NormalizedSeason, episode: NormalizedEpisode) => void;
}

export function EpisodeRow({
  season,
  episode,
  isWatched,
  onMark,
  onOpen,
  onActions,
  aired: airedProp,
}: {
  season: NormalizedSeason;
  episode: NormalizedEpisode;
  isWatched: boolean;
  onMark: () => void;
  onOpen?: (() => void) | undefined;
  onActions?: (() => void) | undefined;
  aired?: boolean;
}) {
  const aired = airedProp ?? hasAired(episode.firstAired);
  const accent = useThemeColor('--color-accent');
  const muted = useThemeColor('--color-muted');
  const foreground = useThemeColor('--color-foreground');
  // Uniwind has no `group-hover:`, so web hover uses pointer events.
  const { hovered, hoverProps } = usePointerHover();
  const compact = useWindowDimensions().width < 640;
  const hasActionsButton = process.env.EXPO_OS === 'web' && onActions != null;
  const airsOn = episode.firstAired == null ? null : formatAirDate(episode.firstAired);
  const airsIn = aired ? null : formatRelativeDay(episode.firstAired);
  const meta = [episode.runtime != null ? `${episode.runtime} min` : null, airsOn]
    .filter((part) => part != null)
    .join(' · ');
  const label = (
    <>
      <AnimatedView
        aria-hidden={!isWatched}
        className="w-4"
        style={{
          opacity: isWatched ? 1 : 0,
          transitionProperty: 'opacity',
          transitionDuration: DURATION.swap,
          transitionTimingFunction: EASE_OUT,
        }}
      >
        <Ionicons color={accent} name="eye" size={16} />
      </AnimatedView>
      <View className="ml-3 flex-1 pr-3">
        <Text
          className="font-sans text-sm"
          numberOfLines={2}
          style={{ color: aired ? foreground : muted }}
        >
          E{episode.number} · {episode.title}
        </Text>
        {meta !== '' && <Text className="text-muted font-sans text-xs mt-0.5">{meta}</Text>}
      </View>
    </>
  );

  return (
    // The mark button and the ⋯ are *siblings* of the row pressable, not
    // children — nesting gesture-handler buttons lets a press bubble through.
    <View
      className="flex-row items-center pr-4 border-b border-border"
      {...hoverProps}
    >
      {onOpen == null ? (
        <View className="flex-1 flex-row items-center pl-4 py-3">{label}</View>
      ) : (
        <PresstableOpacity
          accessibilityLabel={`${season.title}, episode ${episode.number}: ${episode.title}${isWatched ? ', watched' : ''}`}
          className="flex-1 flex-row items-center pl-4 py-3"
          onLongPress={onActions}
          onPress={onOpen}
        >
          {label}
        </PresstableOpacity>
      )}
      <View className="relative justify-center">
        {hasActionsButton && (
          <OverlayActionsButton
            className="absolute -left-10 top-0 bottom-0 justify-center"
            label={`More about episode ${episode.number}`}
            onPress={onActions}
            tone="surface"
            visible={hovered}
          />
        )}
        {aired ? (
          <Button
            icon={<Button.Icon name={isWatched ? 'eye' : 'eye-outline'} />}
            accessibilityLabel={
              isWatched
                ? `Rewatch episode ${episode.number}`
                : `Mark episode ${episode.number} as watched`
            }
            label={isWatched ? 'Rewatch' : compact ? 'Watched' : 'Mark as watched'}
            morphLabel
            onPress={onMark}
            size="sm"
            variant="quiet"
          />
        ) : (
          <Text className="text-muted font-sans text-xs px-3">{airsIn ?? 'Unaired'}</Text>
        )}
      </View>
    </View>
  );
}

export function SeasonHeader({
  season,
  open,
  first,
  onToggle,
}: {
  season: NormalizedSeason;
  open: boolean;
  first: boolean;
  onToggle: () => void;
}) {
  const runtime = seasonRuntimeMinutes(season);
  const hasBody = open && season.episodes.length > 0;

  return (
    <View className={cn(!first && 'mt-3')}>
      <PressableCard
        accessibilityState={{ expanded: open }}
        onPress={onToggle}
        pressBehavior="immediate"
      >
        <PressableCard.Surface className={cn('flex-row items-center', hasBody && 'rounded-b-none')}>
          <DisclosureChevron from="forward" open={open} size={16} />
          <View className="ml-3 flex-1">
            <Text className="text-foreground font-sans-semibold text-base">{season.title}</Text>
            <Text className="text-muted font-sans text-xs mt-0.5">
              {season.episodes.length} {season.episodes.length === 1 ? 'episode' : 'episodes'}
              {runtime > 0 ? ` · ${formatRuntime(runtime)}` : ''}
            </Text>
          </View>
        </PressableCard.Surface>
      </PressableCard>
    </View>
  );
}

export function SeasonMarkRow({ onPress }: { onPress: () => void }) {
  return (
    <View className="px-4 py-3 border-b border-border bg-accent/5">
      <Button
        icon={<Button.Icon name="eye-outline" />}
        label="Mark season as watched"
        onPress={onPress}
        size="sm"
        variant="quiet"
      />
    </View>
  );
}
