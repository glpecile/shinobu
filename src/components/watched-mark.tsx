import Ionicons from '@react-native-vector-icons/ionicons/static';
import {
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  withTiming,
} from 'react-native-reanimated';
import { Text, View } from 'react-native';

import { AnimatedView } from '@/components/animated-view';
import { ProgressRing } from '@/components/progress-ring';
import { cn } from '@/lib/cn';
import type { MediaProgress } from '@/lib/media-progress';
import { DURATION, KEYFRAME_EASE_OUT } from '@/lib/motion';
import { useThemeColor } from '@/lib/theme-color';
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

export function WatchedMark({
  item,
  state,
  poster = false,
  showProgress = false,
}: {
  item: NormalizedMediaItem;
  state: MediaProgress;
  poster?: boolean;
  showProgress?: boolean;
}) {
  const accent = useThemeColor('--color-accent');
  const watched = state.watched;
  const unit = state.unit === 'chapter' ? 'ch' : state.unit === 'season' ? 'seasons' : 'ep';
  const inProgress = showProgress && state.current > 0 && !state.completed;
  const label = `${state.current}${state.total != null && state.total > 0 ? ` / ${state.total}` : ''} ${unit}`;
  const reduceMotion = useReducedMotion();
  const style = useAnimatedStyle(() => {
    const timing = {
      duration: DURATION.swap,
      easing: KEYFRAME_EASE_OUT,
      reduceMotion: ReduceMotion.Never,
    };
    return {
      opacity: withTiming(watched ? 1 : 0, timing),
      transform: [{ scale: withTiming(watched || reduceMotion ? 1 : 0.9, timing) }],
    };
  });
  return (
    <>
      {!inProgress && (
        <AnimatedView
          // A parent row reads its children's labels even through aria-hidden.
          accessibilityLabel={watched ? watchedLabel(item) : undefined}
          aria-hidden={!watched}
          className={cn(
            'w-4 items-end',
            poster &&
              'absolute top-2 left-2 size-7 items-center justify-center rounded-full bg-surface/95',
          )}
          style={[style, { pointerEvents: 'none' }]}
        >
          <Ionicons color={accent} name="eye" size={14} />
        </AnimatedView>
      )}
      {inProgress && (
        <View
          className={cn(
            'flex-row items-center gap-1.5',
            poster && 'absolute bottom-2 left-2 rounded bg-surface/95 p-1.5',
          )}
          style={{ pointerEvents: 'none' }}
        >
          {state.total != null && state.total > 0 && (
            <ProgressRing label={label} max={state.total} value={state.current} />
          )}
          <Text className="font-sans text-xs text-foreground tabular-nums">{label}</Text>
        </View>
      )}
    </>
  );
}
