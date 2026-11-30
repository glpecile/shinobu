import Ionicons from '@react-native-vector-icons/ionicons/static';
import type { ComponentProps } from 'react';
import { Text, View } from 'react-native';
import { useWindowDimensions } from '@/lib/window-dimensions';
import { type CSSTransitionProperties, useReducedMotion } from 'react-native-reanimated';

import { AnimatedView } from '@/components/animated-view';
import { Button } from '@/components/button';
import { Collapse } from '@/components/collapse';
import { Eyebrow } from '@/components/eyebrow';
import { MorphText } from '@/components/morph-text';
import { PresstableOpacity, PresstableScale } from '@/components/presstable';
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
  /** Every day's logs before the format filter, so the mix bar keeps the whole month. Defaults to `activity`. */
  mix?: ReadonlyMap<string, DaySummary>;
  /** Empty once the feed has no older page, so every day is known. */
  oldest: string;
  today: string;
  format: DiaryFormat;
  /** Which reading counts the connected providers can fill. */
  reading?: { chapters: boolean; books: boolean };
  onSelectDay?: (dayKey: string) => void;
  /** A legend row sets the diary's format filter, and clears it when pressed again. */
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
  const mix = props.mix ?? props.activity;
  const totals = { films: 0, episodes: 0, chapters: 0, books: 0 };
  const days = { films: 0, episodes: 0, chapters: 0, books: 0 };
  const books = new Set<string>();
  let longest = { length: 0, from: '', to: '' };
  let run = 0;
  for (const [index, key] of keys.entries()) {
    const known = dayUnits(key, props);
    run = (known ?? 0) > 0 ? run + 1 : 0;
    if (run > longest.length) longest = { length: run, from: keys[index - run + 1], to: key };
    const day = known == null ? undefined : mix.get(key);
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

/** Bar and legend order, matching the `series` tokens. */
const SPLITS: ReadonlyArray<{
  kind: SplitKind;
  format: DiaryFormat;
  shade: string;
  one: string;
  many: string;
}> = [
  { kind: 'films', format: 'MOVIE', shade: 'bg-series-1', one: 'movie', many: 'movies' },
  { kind: 'episodes', format: 'TV', shade: 'bg-series-2', one: 'episode', many: 'episodes' },
  { kind: 'chapters', format: 'READING', shade: 'bg-series-3', one: 'chapter', many: 'chapters' },
  { kind: 'books', format: 'READING', shade: 'bg-series-4', one: 'book', many: 'books' },
];

function showsSplit(kind: SplitKind, props: DiaryMonthProps): boolean {
  switch (kind) {
    case 'films':
    case 'episodes':
      return true;
    case 'chapters':
    case 'books':
      return props.reading?.[kind] === true;
  }
}

const SEGMENT_TRANSITION: CSSTransitionProperties = {
  transitionProperty: 'opacity',
  transitionDuration: DURATION.swap,
  transitionTimingFunction: EASE_OUT,
};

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
  hint,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  accent?: boolean;
  atLeast?: boolean;
  value: number | null;
  label: string;
  tooltip: string;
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
      className="flex-row items-center gap-2 min-h-11"
    >
      <View className="flex-row items-center gap-2">
        <Ionicons color={color} name={icon} size={22} />
        {value == null ? (
          <Skeleton className="size-6 rounded my-0.5" />
        ) : (
          <MorphText className="text-foreground font-sans-semibold text-xl tabular-nums">{`${formatCount(value)}${atLeast ? '+' : ''}`}</MorphText>
        )}
      </View>
      <Text className="text-muted font-sans text-sm">{label}</Text>
    </View>
  );
  if (value == null) return body;
  return (
    <Tooltip label={tooltip}>
      {onPress == null ? (
        body
      ) : (
        <PresstableScale
          accessibilityHint={hint}
          accessibilityLabel={accessibilityLabel}
          accessibilityRole="button"
          minScale={0.97}
          onPress={onPress}
        >
          {body}
        </PresstableScale>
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
/** ms between one day's reveal and the next, so a Load more fills the month in reading order. */
const REVEAL_STEP = 10;

/**
 * Shade changes from the format filter swap at once. Only opacity and scale wait their turn, and
 * only a day that just loaded changes them, so the stagger never delays a filter change.
 */
function cellTransition(day: number, reduceMotion: boolean): CSSTransitionProperties {
  const delay = reduceMotion ? 0 : (day - 1) * REVEAL_STEP;
  return {
    transitionProperty: ['backgroundColor', 'opacity', 'transform'],
    transitionDuration: [DURATION.swap, DURATION.toggle, DURATION.toggle],
    transitionDelay: [0, delay, delay],
    transitionTimingFunction: EASE_OUT,
  };
}

export function DiaryMonth({
  className,
  loading = false,
  ...props
}: DiaryMonthProps & { className?: string; loading?: boolean }) {
  const reduceMotion = useReducedMotion();
  const { width } = useWindowDimensions();
  const tight = width < 380;
  const first = keyDate(props.month);
  const year = first.getUTCFullYear();
  const { keys, weeks } = monthGrid(props.month);
  const stats = monthStats(keys, props);
  const streak = currentStreak(props);
  const date = (key: string) => formatDayDate(key, props.today);
  const { longest } = stats;
  const onSelectDay = props.onSelectDay;
  const onSelectFormat = props.onSelectFormat;
  const splits = SPLITS.filter((split) => showsSplit(split.kind, props));
  const partial = !loading && keys[0] < props.oldest;
  const isCurrent = props.today.startsWith(props.month);
  const incomplete = partial || (isCurrent && !loading && streak.partial);
  const name = MONTH_NAMES[first.getUTCMonth()];
  const title = props.today.startsWith(`${year}`) ? name : `${name} ${year}`;

  return (
    <View className={cn('pt-1 pb-2', tight ? 'px-0' : 'px-6', className)}>
      <Eyebrow className={cn('mb-3', tight && 'mx-6')}>{title}</Eyebrow>
      <View className="gap-5">
        <View className="w-full max-w-96">
          <View className={cn('flex-row', !tight && 'gap-1 mb-0.5')}>
            {WEEKDAY_INITIALS.map((initial, index) => (
              <Text
                className="flex-1 text-center text-muted font-sans text-2xs leading-3"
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
                  const pending = units == null && !loading;
                  const label = dayTooltip(key, units, props);
                  const content = (
                    <>
                      {loading && !future && <Skeleton className="absolute inset-0 rounded-md" />}
                      <Text
                        className={cn(
                          'font-sans text-2xs',
                          shade === 4
                            ? 'text-accent-foreground'
                            : shade === 3
                              ? // accent/75 composites light on the light background and dark on the dark one.
                                // oxlint-disable-next-line design-system/no-theme-overrides
                                'text-foreground dark:text-accent-foreground'
                              : shade != null && shade > 0
                                ? 'text-foreground'
                                : 'text-muted',
                        )}
                      >
                        {Number(key.slice(8))}
                      </Text>
                    </>
                  );
                  const cell = (
                    <AnimatedView
                      style={[
                        cellTransition(Number(key.slice(8)), reduceMotion),
                        { transform: [{ scale: pending && !future && !reduceMotion ? 0.9 : 1 }] },
                      ]}
                      className={cn(
                        'flex-1 rounded-md',
                        !tight && 'm-0.5',
                        shade != null && LEVELS[shade],
                        key === props.today && 'border border-accent',
                        pending && 'opacity-40',
                      )}
                    >
                      {units != null && units > 0 && onSelectDay != null ? (
                        <PresstableOpacity
                          accessibilityLabel={label}
                          accessibilityRole="button"
                          className="flex-1 items-center justify-center"
                          hitSlop={tight ? 0 : 2}
                          onPress={() => onSelectDay(key)}
                        >
                          {content}
                        </PresstableOpacity>
                      ) : (
                        <View
                          accessible
                          accessibilityLabel={label}
                          className="flex-1 items-center justify-center"
                        >
                          {content}
                        </View>
                      )}
                    </AnimatedView>
                  );
                  if (future || loading)
                    return (
                      <View className={CELL} key={key}>
                        {cell}
                      </View>
                    );
                  return (
                    <View className={CELL} key={key}>
                      <Tooltip fill label={label}>
                        {cell}
                      </Tooltip>
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
        </View>
        <View className={cn('w-full max-w-96', tight && 'px-6')}>
          <View className="flex-row flex-wrap gap-x-6">
            {isCurrent && (
              <Stat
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
          </View>
          {loading ? (
            <Skeleton className="h-2.5 rounded-full my-3" />
          ) : (
            <View
              accessibilityElementsHidden
              className="flex-row h-2.5 my-3 gap-0.5 rounded-full overflow-hidden bg-border/50"
              importantForAccessibility="no-hide-descendants"
              style={{ pointerEvents: 'none' }}
            >
              {splits.map((split) =>
                stats.totals[split.kind] > 0 ? (
                  <AnimatedView
                    className={cn('min-w-2', split.shade)}
                    key={split.kind}
                    style={[
                      SEGMENT_TRANSITION,
                      {
                        flexGrow: stats.totals[split.kind],
                        opacity: props.format === 'ALL' || props.format === split.format ? 1 : 0.3,
                      },
                    ]}
                  />
                ) : null,
              )}
            </View>
          )}
          <View className="flex-row flex-wrap">
            {splits.map((split) => {
              const value = stats.totals[split.kind];
              const days = stats.days[split.kind];
              const selected = props.format === split.format;
              return (
                <MixRow
                  atLeast={partial}
                  key={split.kind}
                  label={value === 1 ? split.one : split.many}
                  onPress={
                    onSelectFormat == null
                      ? undefined
                      : () => onSelectFormat(selected ? 'ALL' : split.format)
                  }
                  selected={selected}
                  shade={split.shade}
                  tooltip={`Across ${days} ${days === 1 ? 'day' : 'days'}`}
                  value={loading ? null : value}
                  hint={
                    selected
                      ? 'Shows every format again'
                      : `Shows only ${split.format === 'READING' ? 'reading' : split.many}`
                  }
                />
              );
            })}
          </View>
          {props.onLoadMore != null && (
            <Collapse open={incomplete}>
              <View className="items-start pt-3">
                <Button
                  accessibilityLabel="Load more"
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

/** One legend row: the bar's colour, the month's count, and the format filter it toggles. */
function MixRow({
  shade,
  value,
  atLeast,
  label,
  tooltip,
  selected,
  hint,
  onPress,
}: {
  shade: string;
  value: number | null;
  atLeast: boolean;
  label: string;
  tooltip: string;
  selected: boolean;
  hint: string;
  onPress?: () => void;
}) {
  const accessibilityLabel =
    value == null ? label : `${atLeast ? 'at least ' : ''}${value} ${label}, ${tooltip}`;
  const body = (
    <View
      accessible={onPress == null}
      accessibilityLabel={accessibilityLabel}
      className={cn('flex-row items-center gap-2 min-h-11', value === 0 && 'opacity-50')}
    >
      <View className={cn('size-2 rounded-full', value == null ? 'bg-border' : shade)} />
      {value == null ? (
        <Skeleton className="h-5 w-8 rounded" />
      ) : (
        <MorphText className="text-foreground font-sans-semibold text-base tabular-nums">{`${formatCount(value)}${atLeast ? '+' : ''}`}</MorphText>
      )}
      <Text className={cn('font-sans text-sm', selected ? 'text-foreground' : 'text-muted')}>
        {label}
      </Text>
    </View>
  );
  return (
    <View className="w-1/2">
      {value == null || onPress == null ? (
        body
      ) : (
        <Tooltip label={tooltip}>
          <PresstableScale
            accessibilityHint={hint}
            accessibilityLabel={accessibilityLabel}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            minScale={0.97}
            onPress={onPress}
          >
            {body}
          </PresstableScale>
        </Tooltip>
      )}
    </View>
  );
}

const NO_ACTIVITY: ReadonlyMap<string, DaySummary> = new Map();

export function DiaryMonthSkeleton({ reading }: Pick<DiaryMonthProps, 'reading'>) {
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
      reading={reading}
      month={today.slice(0, 7)}
      oldest={today}
      today={today}
    />
  );
}
