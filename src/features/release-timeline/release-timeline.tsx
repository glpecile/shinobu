import { Text, View } from 'react-native';

import { Section } from '@/components/section';
import { releaseStops, type ReleaseStop } from '@/features/release-timeline/stops';
import { cn } from '@/lib/cn';
import { formatCalendarDate } from '@/lib/time/calendar-date';
import type { NormalizedMediaItem } from '@/types/media';

const ROW_HEIGHT = 36;
const ROW_CENTER = ROW_HEIGHT / 2;

function Stop({ stop, first, last }: { stop: ReleaseStop; first: boolean; last: boolean }) {
  return (
    <View className="flex-row items-center h-9">
      <View className="w-4 h-9 relative">
        {!(first && last) && (
          <View
            className="absolute left-2 w-px bg-border"
            style={{
              top: first ? ROW_CENTER : 0,
              ...(last ? { height: ROW_CENTER } : { bottom: 0 }),
            }}
          />
        )}
        <View
          className={cn(
            'absolute rounded-full',
            stop.upcoming
              ? 'left-0.75 top-3.25 size-2.5 border-2 border-accent bg-background'
              : 'left-1 top-3.5 size-2 bg-muted',
          )}
        />
      </View>
      <Text
        className={cn(
          'flex-1 ml-3 text-foreground font-sans text-sm',
          stop.upcoming && 'font-sans-semibold',
        )}
        numberOfLines={1}
      >
        {stop.label}
      </Text>
      <Text
        className={cn(
          'font-sans text-sm ml-3',
          stop.upcoming ? 'text-accent-text font-sans-semibold' : 'text-muted',
        )}
        numberOfLines={1}
      >
        {stop.relative != null
          ? `${stop.relative} · ${formatCalendarDate(stop.date)}`
          : formatCalendarDate(stop.date)}
      </Text>
    </View>
  );
}

export function ReleaseTimeline({ item }: { item: NormalizedMediaItem }) {
  const stops = releaseStops(item.releaseCalendar);
  if (stops.length === 0) return null;

  return (
    <Section>
      <Section.Header>
        <Section.Title>Release</Section.Title>
      </Section.Header>
      {stops.map((stop, index) => (
        <Stop first={index === 0} key={stop.kind} last={index === stops.length - 1} stop={stop} />
      ))}
    </Section>
  );
}
