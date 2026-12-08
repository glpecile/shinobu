import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  Platform,
  Text,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
  type ViewStyle,
} from 'react-native';
import {
  interpolate,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useReducedMotion,
  useScrollOffset,
  useSharedValue,
  withTiming,
  type EntryOrExitLayoutType,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { ActionableRow } from '@/components/actionable-row';
import { AnimatedView, GestureScrollView } from '@/components/animated-view';
import { Button } from '@/components/button';
import { CenteredNotice } from '@/components/centered-notice';
import { Image } from '@/components/image';
import { List, type LegendListRef } from '@/components/List';
import { MediaCard } from '@/components/media-card';
import { NativePickerMenu } from '@/components/native-picker-menu';
import { PosterPlaceholder } from '@/components/poster-placeholder';
import { RAIL_LINE, RAIL_W, RailHead } from '@/components/rail-head';
import {
  ScrolledTitle,
  useScrolledTitle,
  useScrolledTitleBarHeight,
} from '@/components/scrolled-title';
import { ScrollToTopFab, scrollToTopVisibility } from '@/components/scroll-to-top-fab';
import { Section } from '@/components/section';
import { SectionEnter } from '@/components/section-enter';
import { NativeSegmentedControl } from '@/components/native-segmented-control';
import { Skeleton, staggerDelay } from '@/components/skeleton';
import { WatchedMark } from '@/components/watched-mark';
import { mediaKindLabel } from '@/features/media-layout/watchlist-rows';
import { MediaToolbar } from '@/features/media-layout/media-toolbar';
import { WEB_SIDEBAR_WIDTH } from '@/features/media-layout/poster-wall';
import { cn } from '@/lib/cn';
import { DURATION, KEYFRAME_EASE_OUT } from '@/lib/motion';
import { useWindowDimensions } from '@/lib/window-dimensions';
import { routes } from '@/lib/routes';
import { useSidebarCollapsed } from '@/state/prefs/sidebar';
import { useWatchlistView } from '@/state/prefs/watchlist-view';
import { usePrefetchMediaDetails } from '@/state/queries/media-details';
import {
  useItemProgress,
  useProgressLibraries,
  type ProgressLibraries,
} from '@/state/queries/media-progress';
import type { NormalizedMediaItem } from '@/types/media';

import {
  FORMAT_OPTIONS,
  roleCounts,
  timelineRows,
  UPCOMING_HEAD,
  type Credit,
  type Filmography,
  type FormatFilter,
} from './group';
import { RoleSheet } from './role-sheet';

const ROW_BODY = 'flex-1 py-1.5 pr-6';
const POSTER = 'w-9 h-13.5 rounded';
const ROW_HEIGHT = 66;

/** The collapsed web sidebar (app-shell `md:w-16`) plus its border. */
const WEB_SIDEBAR_COLLAPSED_WIDTH = 65;

/** The window less the web sidebar: the width the timeline lays out in. */
function useContentWidth(): number {
  const { width } = useWindowDimensions();
  const collapsed = useSidebarCollapsed();
  if (process.env.EXPO_OS !== 'web' || width < 768) return width;
  return width - (collapsed ? WEB_SIDEBAR_COLLAPSED_WIDTH : WEB_SIDEBAR_WIDTH);
}

function usePosterColumns() {
  const contentWidth = useContentWidth();
  const [measured, setMeasured] = useState<number | null>(null);
  const width = measured ?? contentWidth;
  return {
    columns: Math.max(2, Math.floor((Math.min(width, 896) - 48 + 12) / 172)),
    onLayout: (event: LayoutChangeEvent) => setMeasured(event.nativeEvent.layout.width),
  };
}

const SETTLE_FROM = 0.35;
/** Blur is web-only: native re-rasterizes a filtered subtree every frame. */
const SETTLE_BLUR = process.env.EXPO_OS === 'web' ? 4 : 0;

/** Legend List's header slot does not stretch its child on web, so center from an outer wrapper instead of `self-center`. */
function Column({ children }: { children: ReactNode }) {
  return (
    <View className="w-full items-center">
      <View className="w-full max-w-4xl">{children}</View>
    </View>
  );
}

function TimelineHead({
  year,
  count,
  open,
  onToggle,
  showRail,
}: {
  year: number | null;
  count: number;
  open: boolean;
  onToggle: () => void;
  showRail: boolean;
}) {
  const upcoming = year == null;
  const label = `${count} ${upcoming ? 'upcoming' : count === 1 ? 'title' : 'titles'}`;
  return (
    <RailHead label={`${upcoming ? 'Upcoming' : year}, ${label}`} onToggle={onToggle} open={open}>
      <RailHead.Title muted={upcoming} showRail={showRail}>
        {upcoming ? 'TBA' : year}
      </RailHead.Title>
      <RailHead.Count key={year ?? 'tba'}>{label}</RailHead.Count>
    </RailHead>
  );
}

function RailLine({ stop }: { stop: boolean }) {
  return (
    <View className={cn(RAIL_W, 'relative')}>
      <View
        className={cn('absolute w-px bg-border top-0', RAIL_LINE, stop ? 'h-1/2' : 'bottom-0')}
      />
    </View>
  );
}

function CreditWatchedMark({
  item,
  libraries,
  poster,
}: {
  item: NormalizedMediaItem;
  libraries: ProgressLibraries;
  poster?: boolean;
}) {
  return (
    <WatchedMark
      item={item}
      poster={poster}
      state={useItemProgress([item], libraries).progress[0]}
    />
  );
}

function TimelineEntry({
  credit,
  roles,
  last,
  libraries,
  onPress,
  onActions,
}: {
  credit: Credit;
  roles: string;
  libraries: ProgressLibraries;
  last: boolean;
  onPress: (item: NormalizedMediaItem) => void;
  onActions: (credit: Credit, roles: string) => void;
}) {
  const { item } = credit;
  const prefetchDetails = usePrefetchMediaDetails();
  const detail = [mediaKindLabel(item), roles].filter((part) => part !== '').join(' · ');
  return (
    <View className="flex-row">
      <RailLine stop={last} />
      <ActionableRow
        className={ROW_BODY}
        href={routes.details(item.id, item.type)}
        item={item}
        leading={
          <>
            {item.coverImage === '' ? (
              <PosterPlaceholder className={POSTER} />
            ) : (
              <Image
                source={{ uri: item.coverImage }}
                className={cn(POSTER, 'bg-surface border border-hairline')}
                contentFit="cover"
                recyclingKey={item.id}
              />
            )}
            <View className="shrink ml-3">
              <Text className="text-foreground font-sans-semibold text-row-title" numberOfLines={1}>
                {item.title}
              </Text>
              <Text className="text-muted font-sans text-xs mt-0.5" numberOfLines={1}>
                {detail}
              </Text>
            </View>
          </>
        }
        onActions={() => onActions(credit, roles)}
        onPress={() => {
          prefetchDetails(item);
          onPress(item);
        }}
        trailing={<CreditWatchedMark item={item} libraries={libraries} />}
      />
    </View>
  );
}

function TimelineScrollToTop({
  scrollY,
  onPress,
}: {
  scrollY: SharedValue<number>;
  onPress: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [visible, setVisible] = useState(false);
  useAnimatedReaction(
    () => scrollToTopVisibility(scrollY.get()),
    (next, previous) => {
      if (next != null && next !== previous) scheduleOnRN(setVisible, next);
    },
  );
  return (
    <ScrollToTopFab
      onPress={onPress}
      style={{ bottom: Math.max(24, insets.bottom + 12) }}
      visible={visible}
    />
  );
}

export interface CreditTimelineProps {
  filmography: Filmography;
  header: ReactNode;
  footer?: ReactNode;
  sectionEntering?: EntryOrExitLayoutType;
  onItemPress: (item: NormalizedMediaItem) => void;
  onItemActions: (credit: Credit, roles: string) => void;
}

/**
 * Writes the scroll offset to `offset` on the UI thread. It replaces Legend
 * List's `sharedValues`, whose Reanimated sticky view logs a deps warning
 * (docs/solutions/reanimated-dependency-warnings-from-libraries.md).
 */
function OffsetScrollView({
  offset,
  ref,
  ...props
}: ComponentProps<typeof GestureScrollView> & { offset: SharedValue<number> }) {
  const scrollRef = useAnimatedRef<ScrollViewInstance>();
  useScrollOffset(scrollRef, offset);
  return (
    <GestureScrollView
      {...props}
      ref={(node: ScrollViewInstance | null) => {
        scrollRef(node);
        if (typeof ref === 'function') ref(node);
        else if (ref != null) ref.current = node;
      }}
    />
  );
}

export function CreditTimeline({
  filmography,
  header,
  footer,
  sectionEntering,
  onItemPress,
  onItemActions,
}: CreditTimelineProps) {
  const reduceMotion = useReducedMotion();
  const settle = useSharedValue(1);
  const settleStyle = useAnimatedStyle(() => ({
    opacity: interpolate(settle.get(), [0, 1], [SETTLE_FROM, 1]),
    ...(SETTLE_BLUR > 0 && !reduceMotion
      ? // A CSS string, which is what react-native-web paints; RN's typed
        // filter array is the native shape this never takes.
        {
          filter:
            `blur(${((1 - settle.get()) * SETTLE_BLUR).toFixed(1)}px)` as unknown as ViewStyle['filter'],
        }
      : {}),
  }));
  function refocus() {
    settle.set(0);
    settle.set(
      withTiming(1, {
        duration: DURATION.swap,
        easing: KEYFRAME_EASE_OUT,
        reduceMotion: ReduceMotion.Never,
      }),
    );
  }
  const barHeight = useScrolledTitleBarHeight();
  const insets = useSafeAreaInsets();
  const listRef = useRef<LegendListRef>(null);
  const { scrollY } = useScrolledTitle();
  const [format, setFormat] = useState<FormatFilter>('ALL');
  const view = useWatchlistView();
  const { columns, onLayout } = usePosterColumns();
  const [role, setRole] = useState<string | null>(null);
  const [roleSheetOpen, setRoleSheetOpen] = useState(false);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set([UPCOMING_HEAD]));
  const toggleFold = (key: string) => {
    const next = new Set(folded);
    if (!next.delete(key)) next.add(key);
    setFolded(next);
  };

  const print = filmography.credits.some((credit) => credit.item.type === 'BOOK');
  const counts = roleCounts(filmography, format);
  const activeRole = counts.some((entry) => entry.role === role) ? role : null;
  function selectRole(next: string | null) {
    if (next === activeRole) return;
    refocus();
    setRole(next);
  }
  const libraries = useProgressLibraries(filmography.credits.map((credit) => credit.item));
  const rows = timelineRows(filmography.credits, {
    format,
    role: activeRole,
    folded,
    ...(view === 'grid' ? { columns } : {}),
  });

  return (
    <View className="flex-1" onLayout={onLayout}>
      <List
        style={{ flex: 1 }}
        ref={listRef}
        onScroll={
          process.env.EXPO_OS === 'web'
            ? (event) => scrollY.set(event.nativeEvent.contentOffset.y)
            : undefined
        }
        renderScrollComponent={
          process.env.EXPO_OS === 'web'
            ? undefined
            : (props) => <OffsetScrollView {...props} offset={scrollY} />
        }
        data={rows}
        extraData={libraries}
        estimatedItemSize={view === 'grid' ? 252 : ROW_HEIGHT}
        getItemType={(row) => row.kind}
        keyExtractor={(row) => row.key}
        ListEmptyComponent={
          <Column>
            <SectionEnter>
              <CenteredNotice className="flex-none my-10">
                <CenteredNotice.Icon name="film-outline" />
                <CenteredNotice.Title>
                  {filmography.credits.length === 0 ? 'No credits yet' : 'Nothing for this filter'}
                </CenteredNotice.Title>
                <CenteredNotice.Body>
                  {filmography.credits.length === 0
                    ? 'Nothing is listed here yet.'
                    : 'Try another format or role.'}
                </CenteredNotice.Body>
              </CenteredNotice>
            </SectionEnter>
          </Column>
        }
        ListFooterComponent={
          <Column>
            {footer}
            {/* Scroll-to-top FAB clearance */}
            <View style={{ height: 96 + insets.bottom }} />
          </Column>
        }
        ListHeaderComponent={
          <Column>
            <ScrolledTitle.Content>{header}</ScrolledTitle.Content>
            <AnimatedView entering={sectionEntering}>
              <Section className="mt-2 mx-6">
                <Section.Header>
                  <Section.Title>
                    {filmography.credits.some(
                      (credit) => credit.item.type === 'MANGA' || credit.item.type === 'BOOK',
                    )
                      ? 'Works'
                      : 'Filmography'}
                  </Section.Title>
                  <Section.Count>
                    {`${filmography.credits.length} ${filmography.credits.length === 1 ? 'title' : 'titles'}`}
                  </Section.Count>
                </Section.Header>
              </Section>
              <MediaToolbar view={view}>
                {!print && (
                  <NativeSegmentedControl
                    accessibilityLabel="Format"
                    className="w-64 shrink-0"
                    onChange={(next) => {
                      refocus();
                      setFormat(next);
                    }}
                    options={FORMAT_OPTIONS}
                    size="md"
                    value={format}
                  />
                )}
                {counts.length > 1 && (
                  <NativePickerMenu
                    onSelect={selectRole}
                    options={[
                      {
                        value: null,
                        label: `All roles (${counts.reduce((sum, entry) => sum + entry.count, 0)})`,
                      },
                      ...counts.map((entry) => ({
                        value: entry.role,
                        label: `${entry.role} (${entry.count})`,
                      })),
                    ]}
                    title="Role"
                    value={activeRole}
                  >
                    <Button
                      accessibilityLabel={`Role: ${activeRole ?? 'All roles'}`}
                      className="shrink-0"
                      icon={<Button.Icon name="filter-outline" />}
                      label={activeRole ?? 'All roles'}
                      morphLabel
                      onPress={() => setRoleSheetOpen(true)}
                      shape="pill"
                      size="sm"
                      trailingIcon={<Button.Icon name="chevron-down" />}
                      variant="quiet"
                    />
                  </NativePickerMenu>
                )}
              </MediaToolbar>
            </AnimatedView>
          </Column>
        }
        recycleItems={view === 'list'}
        stickyHeaderConfig={{ offset: barHeight }}
        // Web activates a sticky header at the viewport top, not at the offset,
        // so a year would slide under the name bar before it pins.
        stickyHeaderIndices={
          process.env.EXPO_OS === 'web'
            ? undefined
            : rows.flatMap((row, index) => (row.kind === 'head' ? [index] : []))
        }
        renderItem={({ item: row }) => (
          <Column>
            <AnimatedView style={settleStyle}>
              {row.kind === 'head' ? (
                <TimelineHead
                  count={row.count}
                  onToggle={() => toggleFold(row.key)}
                  open={row.open}
                  showRail={view === 'list'}
                  year={row.year}
                />
              ) : row.kind === 'posters' ? (
                <View className="flex-row gap-3 mx-6 pb-3">
                  {row.entries.map(({ credit, roles }) => (
                    <View className="flex-1 min-w-0 relative" key={credit.item.id}>
                      <MediaCard
                        className="w-full h-auto aspect-2/3"
                        item={credit.item}
                        onActionsPress={() => onItemActions(credit, roles)}
                        subtitle={roles}
                      />
                      <CreditWatchedMark item={credit.item} libraries={libraries} poster />
                    </View>
                  ))}
                  {Array.from({ length: columns - row.entries.length }, (_, index) => (
                    <View className="flex-1" key={`empty-${index}`} />
                  ))}
                </View>
              ) : (
                <TimelineEntry
                  credit={row.credit}
                  last={row.last}
                  libraries={libraries}
                  onActions={onItemActions}
                  onPress={onItemPress}
                  roles={row.roles}
                />
              )}
            </AnimatedView>
          </Column>
        )}
      />
      <TimelineScrollToTop
        onPress={() => void listRef.current?.scrollToOffset({ offset: 0, animated: !reduceMotion })}
        scrollY={scrollY}
      />
      {Platform.OS === 'web' && (
        <RoleSheet
          onClose={() => setRoleSheetOpen(false)}
          onSelect={selectRole}
          open={roleSheetOpen}
          roles={counts}
          value={activeRole}
        />
      )}
    </View>
  );
}

const SKELETON_TITLE_WIDTHS = ['w-2/3', 'w-1/2', 'w-3/5', 'w-5/12'];
const SKELETON_RUNS = [2, 1, 3];

function SkeletonRow({ index, last }: { index: number; last: boolean }) {
  return (
    <View className="flex-row">
      <RailLine stop={last} />
      <View className={cn(ROW_BODY, 'flex-row items-center')}>
        <Skeleton className={POSTER} delay={staggerDelay(index)} />
        <View className="flex-1 ml-3">
          <Skeleton
            className={cn(
              'h-3.5 rounded',
              SKELETON_TITLE_WIDTHS[index % SKELETON_TITLE_WIDTHS.length],
            )}
            delay={staggerDelay(index)}
          />
          <Skeleton className="h-2.5 w-20 rounded mt-1.5" delay={staggerDelay(index)} />
        </View>
      </View>
    </View>
  );
}

export function CreditTimelineSkeleton({
  header,
  print = false,
  roles = false,
}: {
  header: ReactNode;
  print?: boolean;
  roles?: boolean;
}) {
  const view = useWatchlistView();
  const { columns, onLayout } = usePosterColumns();
  return (
    <View className="w-full max-w-4xl self-center" onLayout={onLayout}>
      {header}
      <Section className="mt-2 mx-6">
        <Section.Header>
          <Section.Title>{print ? 'Works' : 'Filmography'}</Section.Title>
          <Skeleton className="h-3 w-12 rounded" />
        </Section.Header>
      </Section>
      <MediaToolbar view={view}>
        {!print && (
          <NativeSegmentedControl
            accessibilityLabel="Format"
            className="w-64 shrink-0"
            onChange={() => {}}
            options={FORMAT_OPTIONS}
            size="md"
            value="ALL"
          />
        )}
        {roles && (
          <Button
            className="shrink-0"
            disabled
            icon={<Button.Icon name="filter-outline" />}
            label="All roles"
            onPress={() => {}}
            shape="pill"
            size="sm"
            trailingIcon={<Button.Icon name="chevron-down" />}
            variant="quiet"
          />
        )}
      </MediaToolbar>
      {SKELETON_RUNS.map((rows, run) => (
        <View key={run}>
          <RailHead.Skeleton lead="title" showRail={view === 'list'} />
          {Array.from({ length: rows }, (_entry, row) =>
            view === 'grid' ? (
              <View className="flex-row gap-3 mx-6 pb-3" key={row}>
                {Array.from({ length: columns }, (_, column) => (
                  <Skeleton
                    className="flex-1 aspect-2/3 rounded-lg"
                    delay={staggerDelay(run + row)}
                    key={column}
                  />
                ))}
              </View>
            ) : (
              <SkeletonRow index={run + row} key={row} last={row === rows - 1} />
            ),
          )}
        </View>
      ))}
    </View>
  );
}
