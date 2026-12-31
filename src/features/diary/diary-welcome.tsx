import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { useHydrated } from '@/lib/hydrated';
import { useWindowDimensions } from '@/lib/window-dimensions';
import { useReducedMotion } from 'react-native-reanimated';
// oxlint-disable-next-line no-restricted-imports -- one composed colour, see the fade.
import { useCSSVariable } from 'uniwind';

import { ConnectTrackerButton } from '@/components/connect-tracker-button';
import { GestureScrollView } from '@/components/animated-view';
import { COPY_STAGGER, HeroEnter, HeroProviders } from '@/components/hero-enter';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { tmdbImageUrl } from '@/lib/providers/tmdb/config';
import type { DiaryDay, MediaType, MergedDiaryEntry } from '@/types/media';

import { DiaryList } from './diary-list';
import { dayKeyForInstant } from '@/lib/core/diary/merge';

const BEAT = 1800;
/** Copy right edge, including horizontal padding. */
const COPY_END = 512;
const COPY_FADE = 200;

export function DiaryWelcome({ timeZone }: { timeZone: string }) {
  // `useCSSVariable`, not `useThemeColor`: the fades compose a transparent stop.
  const background = useCSSVariable('--color-background');
  const { width, height } = useWindowDimensions();
  const wide = width >= 1024;
  const showSample = wide || height >= 600;
  const focused = useIsFocused();
  const reduceMotion = useReducedMotion();
  const [{ step, now }, setBeat] = useState(() => ({ step: 0, now: new Date() }));
  const done = step >= LIVE.length;
  // The sample is dated by the device's clock and time zone, and the fades
  // read a CSS variable, so both wait for hydration.
  const hydrated = useHydrated();

  useEffect(() => {
    if (!focused || reduceMotion || done) return;
    const timer = setInterval(() => {
      const at = new Date();
      setBeat((current) => ({ step: current.step + 1, now: at }));
    }, BEAT);
    return () => clearInterval(timer);
  }, [focused, reduceMotion, done]);

  const landed = reduceMotion ? LIVE.length : Math.min(step, LIVE.length);
  const fade = hydrated && typeof background === 'string' ? background : null;

  return (
    <View className="flex-1 overflow-hidden">
      <View
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        {...(Platform.OS === 'web' ? { inert: true } : {})}
        className="absolute inset-0 opacity-75"
        style={[{ pointerEvents: 'none' }, wide && { left: 'auto', width: '70%', maxWidth: 960 }]}
      >
        {hydrated && showSample && (
          <DiaryList
            days={sampleDiaryDays(now, timeZone, landed)}
            failedProviders={[]}
            format="ALL"
            hasNextPage={false}
            isFetchingNextPage={false}
            onEndReached={() => {}}
            onItemActions={() => {}}
            onOpen={() => {}}
            onRefresh={async () => {}}
            onRetry={() => {}}
            timeZone={timeZone}
          />
        )}
        {wide && fade != null && (
          <LinearGradient
            colors={[fade, `${fade}00`]}
            end={{ x: 0.25, y: 0.5 }}
            start={{ x: 0, y: 0.5 }}
            style={{ position: 'absolute', inset: 0 }}
          />
        )}
      </View>
      {wide && fade != null && (
        <LinearGradient
          colors={[fade, fade, `${fade}00`]}
          end={{ x: 1, y: 0.5 }}
          locations={[0, COPY_END / (COPY_END + COPY_FADE), 1]}
          start={{ x: 0, y: 0.5 }}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            width: COPY_END + COPY_FADE,
            pointerEvents: 'none',
          }}
        />
      )}
      {!wide && fade != null && (
        <LinearGradient
          colors={[`${fade}00`, `${fade}E6`, fade]}
          locations={[0.2, 0.55, 0.75]}
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
        />
      )}
      <GestureScrollView
        className="flex-1"
        contentContainerClassName="grow justify-end lg:justify-center"
      >
        <View className="w-full max-w-2xl px-6 pt-4 pb-8 ios:pb-28 lg:px-16 lg:pb-0">
          <HeroEnter className="mb-5">
            <HeroProviders />
          </HeroEnter>
          <HeroEnter delay={COPY_STAGGER}>
            <Text
              aria-level={2}
              className="font-display text-foreground tracking-tight text-4xl md:text-6xl"
              role="heading"
            >
              {'Every watch,\nday by day.'}
            </Text>
          </HeroEnter>
          <HeroEnter className="mt-3 md:mt-5" delay={COPY_STAGGER * 2}>
            <Text className="font-sans text-muted text-base leading-relaxed md:max-w-md">
              Connect a tracker and everything you’ve logged, in Shinobu or on the tracker itself,
              lands here in one diary.
            </Text>
          </HeroEnter>
          <HeroEnter className="mt-6 self-stretch md:self-start" delay={COPY_STAGGER * 3}>
            <ConnectTrackerButton />
          </HeroEnter>
        </View>
      </GestureScrollView>
    </View>
  );
}

interface SampleLog {
  tmdb: number;
  type: MediaType;
  title: string;
  poster: string;
  providers: ProviderId[];
  season?: number;
  episode?: number;
  liked?: boolean;
}

const BEBOP = {
  tmdb: 30991,
  type: 'TV',
  title: 'Cowboy Bebop',
  poster: '/xDiXDfZwC6XYC6fxHI1jl3A3Ill.jpg',
  providers: [Provider.Simkl, Provider.Trakt],
  season: 1,
} as const;

const bebop = (episode: number): SampleLog => ({
  ...BEBOP,
  providers: [...BEBOP.providers],
  episode,
});

const LIVE: SampleLog[] = [
  {
    tmdb: 78,
    type: 'MOVIE',
    title: 'Blade Runner',
    poster: '/63N9uy8nd9j7Eog2axPQ8lbr3Wj.jpg',
    providers: [Provider.Letterboxd, Provider.Trakt],
    liked: true,
  },
  ...Array.from({ length: 13 }, (_, index) => bebop(index + 1)),
  {
    tmdb: 603,
    type: 'MOVIE',
    title: 'The Matrix',
    poster: '/dXNAPwY7VrqMAo51EKhhCJfaGb5.jpg',
    providers: [Provider.Letterboxd, Provider.Trakt],
  },
  ...Array.from({ length: 13 }, (_, index) => bebop(index + 14)),
];

const HISTORY: (SampleLog & { daysAgo: number; hour: number })[] = [
  {
    daysAgo: 2,
    hour: 20,
    tmdb: 129,
    type: 'MOVIE',
    title: 'Spirited Away',
    poster: '/39wmItIWsg5sZMyRUHLkWBcuVCM.jpg',
    providers: [Provider.Letterboxd, Provider.Simkl],
    liked: true,
  },
  {
    daysAgo: 2,
    hour: 1,
    tmdb: 890,
    type: 'TV',
    title: 'Neon Genesis Evangelion',
    poster: '/y2ah9t0navXyIvoHg1uIbIHO3tt.jpg',
    providers: [Provider.AniList],
    season: 1,
    episode: 26,
  },
  {
    daysAgo: 4,
    hour: 22,
    tmdb: 149,
    type: 'MOVIE',
    title: 'Akira',
    poster: '/neZ0ykEsPqxamsX6o5QNUFILQrz.jpg',
    providers: [Provider.Letterboxd],
  },
  {
    daysAgo: 6,
    hour: 21,
    tmdb: 10494,
    type: 'MOVIE',
    title: 'Perfect Blue',
    poster: '/6WTiOCfDPP8XV4jqfloiVWf7KHq.jpg',
    providers: [Provider.Trakt, Provider.Simkl],
  },
  {
    daysAgo: 9,
    hour: 20,
    tmdb: 8392,
    type: 'MOVIE',
    title: 'My Neighbor Totoro',
    poster: '/rtGDOeG9LzoerkDGZF9dnVeLppL.jpg',
    providers: [Provider.Letterboxd],
    liked: true,
  },
  {
    daysAgo: 12,
    hour: 23,
    tmdb: 9323,
    type: 'MOVIE',
    title: 'Ghost in the Shell',
    poster: '/9gC88zYUBARRSThcG93MvW14sqx.jpg',
    providers: [Provider.Trakt],
  },
  {
    daysAgo: 15,
    hour: 22,
    tmdb: 128,
    type: 'MOVIE',
    title: 'Princess Mononoke',
    poster: '/cMYCDADoLKLbB83g4WnJegaZimC.jpg',
    providers: [Provider.Letterboxd, Provider.Simkl],
  },
  {
    daysAgo: 18,
    hour: 21,
    tmdb: 603,
    type: 'MOVIE',
    title: 'The Matrix',
    poster: '/dXNAPwY7VrqMAo51EKhhCJfaGb5.jpg',
    providers: [Provider.Trakt],
  },
  {
    daysAgo: 21,
    hour: 20,
    tmdb: 238,
    type: 'MOVIE',
    title: 'The Godfather',
    poster: '/3bhkrj58Vtu7enYsRolD1fZdja1.jpg',
    providers: [Provider.Letterboxd],
    liked: true,
  },
];

function sampleEntry(log: SampleLog, id: string, at: Date): MergedDiaryEntry {
  const kind = log.type === 'MOVIE' ? 'movie' : 'tv';
  const itemId = `tmdb-${kind}-${log.tmdb}`;
  return {
    id,
    providers: log.providers,
    sourceIds: [itemId],
    logs: [],
    item: {
      id: itemId,
      title: log.title,
      coverImage: tmdbImageUrl(log.poster, 'w342'),
      type: log.type,
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: at.toISOString(),
      externalIds: { tmdb: log.tmdb },
    },
    episodes: log.episode != null ? [log.episode] : [],
    ...(log.season != null ? { season: log.season } : {}),
    watchedAt: at.toISOString(),
    dateOnly: false,
    ...(log.liked === true ? { liked: true } : {}),
  };
}

function sampleDiaryDays(now: Date, timeZone: string, landed: number): DiaryDay[] {
  const tonight = LIVE.slice(0, landed)
    .map((log, index) =>
      sampleEntry(log, `live-${index}`, new Date(now.getTime() - (landed - index) * 5 * 60_000)),
    )
    .toReversed();
  const days = new Map<string, MergedDiaryEntry[]>();
  for (const entry of tonight) {
    const key = dayKeyForInstant(new Date(entry.watchedAt), timeZone);
    days.set(key, [...(days.get(key) ?? []), entry]);
  }
  for (const [index, log] of HISTORY.entries()) {
    const at = new Date(now);
    at.setDate(at.getDate() - log.daysAgo);
    at.setHours(log.hour, 0, 0, 0);
    const key = dayKeyForInstant(at, timeZone);
    days.set(key, [...(days.get(key) ?? []), sampleEntry(log, `history-${index}`, at)]);
  }
  return [...days].map(([key, entries]) => ({ key, entries }));
}
