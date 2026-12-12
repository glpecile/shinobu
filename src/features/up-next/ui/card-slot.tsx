import type { ReactNode } from 'react';
import { Platform } from 'react-native';
import { LinearTransition, useReducedMotion } from 'react-native-reanimated';

import { AnimatedView } from '@/components/animated-view';
import { SectionEnter } from '@/components/section-enter';
import type { CardBadge } from '@/lib/core/up-next/badges';
import type { UpNextGroup } from '@/features/up-next/group';
import { DURATION, fadeOut, TIMING_EASE_IN_OUT } from '@/lib/motion';
import type { NormalizedMediaItem } from '@/types/media';

import { EpisodeCard } from './episode-card';

/**
 * iOS only. Android strands the neighbours mid-travel;
 * on web
 * a `layout` transition scales the card's text.
 */
const CARD_LAYOUT =
  Platform.OS === 'ios'
    ? LinearTransition.duration(DURATION.swap).easing(TIMING_EASE_IN_OUT)
    : undefined;

/**
 * Skip the exit fade on web, where Reanimated pulls the card out of the rail's flow.
 * Callers also skip it under
 * Reduce Motion, which turns off the neighbours' `layout` transition.
 */
export const CARD_EXIT = Platform.OS === 'web' ? undefined : fadeOut(DURATION.exit);

interface CardSlotProps {
  group: UpNextGroup;
  badges?: CardBadge[];
  action?: ReactNode;
  arrival?: { id: string; seen: Set<string> };
  onPress: (item: NormalizedMediaItem) => void;
  onActionsPress: (item: NormalizedMediaItem) => void;
}

export function CardSlot({
  group,
  badges,
  action,
  arrival,
  onPress,
  onActionsPress,
}: CardSlotProps) {
  const reduceMotion = useReducedMotion();
  const card = (
    <EpisodeCard
      action={action}
      badges={badges}
      group={group}
      onActionsPress={onActionsPress}
      onPress={onPress}
    />
  );

  return (
    <AnimatedView
      className="mr-3"
      exiting={reduceMotion ? undefined : CARD_EXIT}
      layout={reduceMotion ? undefined : CARD_LAYOUT}
    >
      {arrival == null ? card : <SectionEnter arrival={arrival}>{card}</SectionEnter>}
    </AnimatedView>
  );
}
