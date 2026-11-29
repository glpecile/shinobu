import Ionicons from '@react-native-vector-icons/ionicons/static';
import type { ComponentProps, ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useWindowDimensions } from '@/lib/window-dimensions';
import type { CSSTransitionProperties } from 'react-native-reanimated';

import { AnimatedView } from '@/components/animated-view';
import { Button } from '@/components/button';
import { Collapse } from '@/components/collapse';
import { Eyebrow } from '@/components/eyebrow';
import { MorphText } from '@/components/morph-text';
import { PresstableOpacity } from '@/components/presstable';
import { Rail } from '@/components/rail';
import { Skeleton } from '@/components/skeleton';
import { Tooltip } from '@/components/tooltip';
import { cn } from '@/lib/cn';
import { formatCount } from '@/lib/format-count';
import { DURATION, EASE_OUT } from '@/lib/motion';
import { useThemeColor } from '@/lib/theme-color';

import type { DaySummary, DiaryFormat } from './merge';

export interface DiaryMonthProps {
  /** `YYYY-MM`. */
  month: string;
  activity: ReadonlyMap<string, DaySummary>;
  /** Empty once the feed has no older page, so every day is known. */
  oldest: string;
  today: string;
  format: DiaryFormat;
  /** Which reading counts the connected providers can fill. */
  reading?: { chapters: boolean; books: boolean };
  stacked?: boolean;
  onSelectDay?: (dayKey: string) => void;
  /** A split stat narrows the diary to its format while the filter is `ALL`. */
  onSelectFormat?: (format: DiaryFormat) => void;
  onLoadMore?: () => void;
  loadingMore?: boolean;
}

const DAY_DATE = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const DAY_DATE_YEAR = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatDayDate(dayKey: string, today: string): string {
  if (dayKey === today) return 'Today';
  // The key is already the local day; formatting it as UTC midnight keeps it.
  const date = new Date(`${dayKey}T00:00:00Z`);
  return (dayKey.startsWith(today.slice(0, 4)) ? DAY_DATE : DAY_DATE_YEAR).format(date);
}

/** `YYYY-MM-DD` keys are calendar days, so UTC arithmetic steps them DST-free. */
function keyDate(key: string): Date {
  const [year, month, day = 1] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function previousDay(key: string): string {
  const date = keyDate(key);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

const LEVELS = ['bg-border/50', 'bg-accent/25', 'bg-accent/50', 'bg-accent/75', 'bg-accent'];

function level(units: number): number {
  if (units <= 0) return 0;
  if (units === 1) return 1;
  if (units <= 3) return 2;
  if (units <= 6) return 3;
  return 4;
}

function dayTooltip(key: string, units: number | null, props: DiaryMonthProps): string {
  const date = formatDayDate(key, props.today);
  if (units == null) return `${date} · not loaded yet`;
  return `${date} · ${props.activity.get(key)?.label || 'nothing logged'}`;
}

function dayUnits(key: string, props: DiaryMonthProps): number | null {
  if (key > props.today || key < props.oldest) return null;
  return props.activity.get(key)?.units ?? 0;
}

const COUNTED = ['films', 'episodes', 'chapters'] as const;

function monthStats(keys: readonly string[], props: DiaryMonthProps) {
  const totals = { films: 0, episodes: 0, chapters: 0, books: 0 };
  const days = { films: 0, episodes: 0, chapters: 0, books: 0 };
  const books = new Set<string>();
  let longest = { length: 0, from: '', to: '' };
  let run = 0;
  for (const [index, key] of keys.entries()) {
    const known = dayUnits(key, props);
    run = (known ?? 0) > 0 ? run + 1 : 0;
    if (run > longest.length) longest = { length: run, from: keys[index - run + 1], to: key };
    const day = known == null ? undefined : props.activity.get(key);
    if (day == null) continue;
    for (const kind of COUNTED) {
      totals[kind] += day[kind];
      if (day[kind] > 0) days[kind]++;
    }
    for (const id of day.bookIds) books.add(id);
    if (day.bookIds.length > 0) days.books++;
  }
  totals.books = books.size;
  return { totals, days, longest };
}

type SplitKind = keyof ReturnType<typeof monthStats>['totals'];

const SPLITS: ReadonlyArray<{
  kind: SplitKind;
  format: DiaryFormat;
  icon: ComponentProps<typeof Ionicons>['name'];
  one: string;
  many: string;
}> = [
  { kind: 'films', format: 'MOVIE', icon: 'film', one: 'movie', many: 'movies' },
  { kind: 'episodes', format: 'TV', icon: 'tv', one: 'episode', many: 'episodes' },
  { kind: 'chapters', format: 'READING', icon: 'book', one: 'chapter', many: 'chapters' },
  { kind: 'books', format: 'READING', icon: 'library', one: 'book', many: 'books' },
];

function showsSplit(kind: SplitKind, format: DiaryFormat, props: DiaryMonthProps): boolean {
  switch (kind) {
    case 'films':
      return format === 'ALL' || format === 'MOVIE';
    case 'episodes':
      return format === 'ALL' || format === 'TV';
    case 'chapters':
    case 'books':
      return (format === 'ALL' || format === 'READING') && props.reading?.[kind] === true;
  }
}

function currentStreak(props: DiaryMonthProps) {
  let key =
    (props.activity.get(props.today)?.units ?? 0) > 0 ? props.today : previousDay(props.today);
  let streak = 0;
  let since = '';
  while (key >= props.oldest && (props.activity.get(key)?.units ?? 0) > 0) {
    streak++;
    since = key;
    key = previousDay(key);
  }
  return { streak, since, partial: key < props.oldest };
}

function Stat({
  icon,
  accent = false,
  value,
  atLeast = false,
  label,
  tooltip,
  stacked,
  hint,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  accent?: boolean;
  atLeast?: boolean;
  value: number | null;
  label: string;
  tooltip: string;
  stacked: boolean;
  /** What a press does, for screen readers. */
  hint?: string;
  onPress?: () => void;
}) {
  const color = useThemeColor(
    accent && value != null && value > 0 ? '--color-accent' : '--color-muted',
  );
  const accessibilityLabel =
    value == null ? label : `${atLeast ? 'at least ' : ''}${value} ${label}, ${tooltip}`;
  const body = (
    <View
      accessible={onPress == null}
      accessibilityLabel={accessibilityLabel}
      className={cn(
        'gap-1',
        stacked ? 'flex-row items-center gap-2' : 'sm:flex-row sm:items-center sm:gap-2',
      )}
    >
      <View className="flex-row items-center gap-2">
        <Ionicons color={color} name={icon} size={22} />
        {value == null ? (
          <Skeleton className="h-6 w-10 rounded my-0.5" />
        ) : (
          <MorphText className="text-foreground font-sans-semibold text-xl tabular-nums">{`${formatCount(value)}${atLeast ? '+' : ''}`}</MorphText>
        )}
      </View>
      <Text className="shrink text-muted font-sans text-xs" numberOfLines={2}>
        {label}
      </Text>
    </View>
  );
  if (value == null) return body;
  return (
    <Tooltip label={tooltip}>
      {onPress == null ? (
        body
      ) : (
        <PresstableOpacity
          accessibilityHint={hint}
          accessibilityLabel={accessibilityLabel}
          accessibilityRole="button"
          onPress={onPress}
        >
          {body}
        </PresstableOpacity>
      )}
    </Tooltip>
  );
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAY_INITIALS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function monthGrid(month: string) {
  const first = keyDate(month);
  const length = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const keys = Array.from({ length }, (_, day) => `${month}-${`${day + 1}`.padStart(2, '0')}`);
  const cells: Array<string | null> = [
    ...Array.from({ length: (first.getUTCDay() + 6) % 7 }, () => null),
    ...keys,
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, week) =>
    cells.slice(week * 7, week * 7 + 7),
  );
  return { keys, weeks };
}

const CELL = 'flex-1 min-h-11 aspect-square';
const SHADE_TRANSITION: CSSTransitionProperties = {
  transitionProperty: 'backgroundColor',
  transitionDuration: DURATION.swap,
  transitionTimingFunction: EASE_OUT,
};

export function DiaryMonth({
  className,
  loading = false,
  ...props
}: DiaryMonthProps & { className?: string; loading?: boolean }) {
  const stacked = props.stacked === true;
  const { width } = useWindowDimensions();
  const tight = width < 380;
  // Below Uniwind's `sm` (640), where the stats sit under the grid instead of beside it.
  const rail = !stacked && width < 640;
  const first = keyDate(props.month);
  const year = first.getUTCFullYear();
  const { keys, weeks } = monthGrid(props.month);
  const stats = monthStats(keys, props);
  const streak = currentStreak(props);
  const date = (key: string) => formatDayDate(key, props.today);
  const { longest } = stats;
  const onSelectDay = props.onSelectDay;
  const onSelectFormat = props.format === 'ALL' ? props.onSelectFormat : undefined;
  const partial = !loading && keys[0] < props.oldest;
  const isCurrent = props.today.startsWith(props.month);
  const incomplete = partial || (isCurrent && !loading && streak.partial);
  const name = MONTH_NAMES[first.getUTCMonth()];
  const title = props.today.startsWith(`${year}`) ? name : `${name} ${year}`;

  return (
    <View className={cn('pt-1 pb-2', tight ? 'px-0' : 'px-6', className)}>
      <Eyebrow className={cn('mb-3', tight && 'mx-6')}>{title}</Eyebrow>
      <View className={cn('gap-5', !stacked && 'sm:flex-row sm:gap-10')}>
        <View className="w-full max-w-96">
          <View className={cn('flex-row', !tight && 'gap-1 mb-0.5')}>
            {WEEKDAY_INITIALS.map((initial, index) => (
              <Text
                className="flex-1 text-center text-muted font-sans text-[10px] leading-3"
                key={index}
              >
                {initial}
              </Text>
            ))}
          </View>
          <View className={cn(!tight && '-mx-0.5')}>
            {weeks.map((week, row) => (
              <View className="flex-row" key={row}>
                {week.map((key, column) => {
                  if (key == null) return <View className={CELL} key={column} />;
                  const future = key > props.today;
                  const units = loading ? null : dayUnits(key, props);
                  const shade = units == null ? null : level(units);
                  const cell = (
                    <AnimatedView
                      style={SHADE_TRANSITION}
                      className={cn(
                        'flex-1 rounded-md items-center justify-center',
                        !tight && 'm-0.5',
                        shade != null && LEVELS[shade],
                        key === props.today && 'border border-accent',
                      )}
                    >
                      {loading && !future && <Skeleton className="absolute inset-0 rounded-md" />}
                      <Text
                        className={cn(
                          'font-sans text-[11px]',
                          shade === 4
                            ? 'text-accent-foreground'
                            : shade === 3
                              ? 'text-foreground dark:text-accent-foreground'
                              : shade != null && shade > 0
                                ? 'text-foreground'
                                : 'text-muted',
                          units == null && !loading && 'opacity-40',
                        )}
                      >
                        {Number(key.slice(8))}
                      </Text>
                    </AnimatedView>
                  );
                  if (future || loading)
                    return (
                      <View className={CELL} key={key}>
                        {cell}
                      </View>
                    );
                  const label = dayTooltip(key, units, props);
                  return (
                    <View className={CELL} key={key}>
                      <Tooltip fill label={label}>
                        {units != null && units > 0 && onSelectDay != null ? (
                          <PresstableOpacity
                            accessibilityLabel={label}
                            accessibilityRole="button"
                            className="flex-1"
                            onPress={() => onSelectDay(key)}
                          >
                            {cell}
                          </PresstableOpacity>
                        ) : (
                          <View accessible accessibilityLabel={label} className="flex-1">
                            {cell}
                          </View>
                        )}
                      </Tooltip>
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
        </View>
        <View className={cn(!stacked && 'sm:shrink sm:pt-4')}>
          {/* Keyed so a narrower format starts the rail at its first stat again. */}
          <StatRow key={props.format} rail={rail} tight={tight}>
            {isCurrent && (
              <Stat
                stacked={stacked}
                accent
                atLeast={!loading && streak.partial}
                hint="Shows the day it started"
                icon="flame"
                label="day streak"
                onPress={
                  streak.streak > 0 && onSelectDay != null
                    ? () => onSelectDay(streak.since)
                    : undefined
                }
                tooltip={
                  streak.streak > 0
                    ? `Since ${date(streak.since)}`
                    : 'Log something today to start one'
                }
                value={loading ? null : streak.streak}
              />
            )}
            <Stat
              stacked={stacked}
              atLeast={partial}
              hint="Shows the day it started"
              icon="trophy"
              label="longest streak"
              onPress={
                longest.length > 0 && onSelectDay != null
                  ? () => onSelectDay(longest.from)
                  : undefined
              }
              tooltip={
                longest.length === 0
                  ? `Nothing logged in ${name}`
                  : longest.length === 1
                    ? date(longest.from)
                    : `${date(longest.from)} – ${date(longest.to)}`
              }
              value={loading ? null : longest.length}
            />
            {SPLITS.filter((split) => showsSplit(split.kind, props.format, props)).map((split) => {
              const value = stats.totals[split.kind];
              const days = stats.days[split.kind];
              return (
                <Stat
                  key={split.kind}
                  stacked={stacked}
                  atLeast={partial}
                  hint={`Shows only ${split.format === 'READING' ? 'reading' : split.many}`}
                  icon={split.icon}
                  label={value === 1 ? split.one : split.many}
                  onPress={
                    onSelectFormat != null ? () => onSelectFormat(split.format) : undefined
                  }
                  tooltip={`Across ${days} ${days === 1 ? 'day' : 'days'}`}
                  value={loading ? null : value}
                />
              );
            })}
          </StatRow>
          {props.onLoadMore != null && (
            <Collapse open={incomplete}>
              <View className={cn('items-start pt-5', tight && 'px-6')}>
                <Button
                  icon={<Button.Icon name="chevron-down" />}
                  label="Load more"
                  loading={props.loadingMore}
                  onPress={props.onLoadMore}
                  size="sm"
                  variant="quiet"
                />
              </View>
            </Collapse>
          )}
        </View>
      </View>
    </View>
  );
}

/** Under the grid, the stats scroll sideways and bleed to the screen edge, so more of them fit. */
function StatRow({ rail, tight, children }: { rail: boolean; tight: boolean; children: ReactNode }) {
  if (!rail) return <View className={cn('gap-3', tight && 'px-6')}>{children}</View>;
  return (
    <View className={cn(!tight && '-mx-6')}>
      <Rail contentContainerClassName="gap-6 px-6">{children}</Rail>
    </View>
  );
}

const NO_ACTIVITY: ReadonlyMap<string, DaySummary> = new Map();

export function DiaryMonthSkeleton({ stacked = false }: { stacked?: boolean }) {
  const now = new Date();
  const today = [
    now.getFullYear(),
    `${now.getMonth() + 1}`.padStart(2, '0'),
    `${now.getDate()}`.padStart(2, '0'),
  ].join('-');
  return (
    <DiaryMonth
      activity={NO_ACTIVITY}
      format="ALL"
      loading
      month={today.slice(0, 7)}
      oldest={today}
      stacked={stacked}
      today={today}
    />
  );
}
