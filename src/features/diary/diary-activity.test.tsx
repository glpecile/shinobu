import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';
import type { ComponentProps, PropsWithChildren } from 'react';

import type { DaySummary } from './merge';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { fireEvent, render } = await import('@testing-library/react');
const native = require('react-native-web') as typeof import('react-native');
const Empty = () => null;
const Children = ({ children }: PropsWithChildren) => <>{children}</>;
mock.module('react-native', () => native);
mock.module('@react-native-vector-icons/ionicons/static', () => ({ default: Empty }));
mock.module('react-native-reanimated', () => ({ useReducedMotion: () => false }));
mock.module('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390 }) }));
mock.module('@/lib/theme-color', () => ({ useThemeColor: () => undefined }));
mock.module('@/lib/motion', () => ({ DURATION: { swap: 180, toggle: 200 }, EASE_OUT: 'ease-out' }));
mock.module('@/components/animated-view', () => ({
  AnimatedView: ({ children }: PropsWithChildren) => <div data-reveal>{children}</div>,
}));
mock.module('@/components/button', () => ({
  Button: Object.assign(
    ({ label, onPress }: { label: string; onPress?: () => void }) => (
      <native.Pressable accessibilityLabel={label} accessibilityRole="button" onPress={onPress} />
    ),
    { Icon: Empty },
  ),
}));
mock.module('@/components/collapse', () => ({
  Collapse: ({ open, children }: PropsWithChildren<{ open: boolean }>) => (open ? children : null),
}));
mock.module('@/components/eyebrow', () => ({ Eyebrow: Children }));
mock.module('@/components/morph-text', () => ({ MorphText: native.Text }));
mock.module('@/components/skeleton', () => ({ Skeleton: () => <div data-skeleton /> }));
mock.module('@/components/tooltip', () => ({ Tooltip: Children }));
mock.module('@/components/presstable', () => ({
  PresstableOpacity: native.Pressable,
  PresstableScale: native.Pressable,
}));
const { DiaryMonth, DiaryMonthSkeleton } = await import('./diary-activity');

test('a loaded active day keeps its reveal surface and becomes selectable', () => {
  const onSelectDay = mock(() => {});
  const props = {
    month: '2026-11',
    today: '2026-11-29',
    format: 'ALL' as const,
    onSelectDay,
  };
  const view = render(<DiaryMonth {...props} activity={new Map()} oldest="2026-11-20" />);
  try {
    const surface = view.getByText('12').closest('[data-reveal]');
    view.rerender(
      <DiaryMonth
        {...props}
        activity={
          new Map([
            [
              '2026-11-12',
              {
                label: '1 film',
                units: 1,
                films: 1,
                episodes: 0,
                chapters: 0,
                bookIds: [],
              },
            ],
          ])
        }
        oldest="2026-11-01"
      />,
    );
    expect(view.getByText('12').closest('[data-reveal]') === surface).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'Thu, Nov 12 · 1 film' }));
    expect(onSelectDay).toHaveBeenCalledWith('2026-11-12');
  } finally {
    view.unmount();
  }
});

function day(units: number, label: string, counts: Partial<DaySummary> = {}): DaySummary {
  return { label, units, films: 0, episodes: 0, chapters: 0, bookIds: [], ...counts };
}

function renderMonth(props: Partial<ComponentProps<typeof DiaryMonth>>) {
  const onSelectDay = mock((_day: string) => {});
  const onSelectFormat = mock((_format: string) => {});
  const view = render(
    <DiaryMonth
      activity={new Map()}
      format="ALL"
      month="2026-11"
      oldest="2026-11-01"
      onSelectDay={onSelectDay}
      onSelectFormat={onSelectFormat}
      today="2026-11-29"
      {...props}
    />,
  );
  const labels = new Set(
    [...view.container.querySelectorAll('[aria-label]')].map((node) =>
      node.getAttribute('aria-label'),
    ),
  );
  const press = (name: string) => fireEvent.click(view.getByRole('button', { name }));
  return { view, labels, press, onSelectDay, onSelectFormat };
}

test('a current month labels its days, streaks and mix', () => {
  const { view, labels, press, onSelectDay, onSelectFormat } = renderMonth({
    reading: { chapters: true, books: true },
    activity: new Map([
      ['2026-11-03', day(1, '1 film', { films: 1 })],
      ['2026-11-04', day(2, '2 episodes of 1 show', { episodes: 2 })],
      ['2026-11-05', day(4, '3 chapters · 1 book', { chapters: 3, bookIds: ['b'] })],
      ['2026-11-28', day(1, '1 book', { bookIds: ['b'] })],
      ['2026-11-29', day(1, '1 film', { films: 1 })],
    ]),
  });
  try {
    expect(view.container.textContent).toStartWith('NovemberMTWTFSS1234567891011');
    for (const label of [
      'Mon, Nov 2 · nothing logged',
      'Tue, Nov 3 · 1 film',
      'Today · 1 film',
      'Mon, Nov 30 · not loaded yet',
      '2 day streak, Since Sat, Nov 28',
      '3 longest streak, Tue, Nov 3 – Thu, Nov 5',
      '2 movies, Across 2 days',
      '2 episodes, Across 1 day',
      '3 chapters, Across 1 day',
      '1 book, Across 2 days',
    ])
      expect(labels).toContain(label);
    expect(labels).not.toContain('Tue, Dec 1 · not loaded yet');
    expect(view.queryByRole('button', { name: 'Mon, Nov 2 · nothing logged' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Mon, Nov 30 · not loaded yet' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(view.container.querySelector('[data-skeleton]')).toBeNull();

    press('Tue, Nov 3 · 1 film');
    press('2 day streak, Since Sat, Nov 28');
    press('3 longest streak, Tue, Nov 3 – Thu, Nov 5');
    expect(onSelectDay.mock.calls).toEqual([['2026-11-03'], ['2026-11-28'], ['2026-11-03']]);
    press('2 movies, Across 2 days');
    press('3 chapters, Across 1 day');
    press('1 book, Across 2 days');
    expect(onSelectFormat.mock.calls).toEqual([['MOVIE'], ['READING'], ['READING']]);
  } finally {
    view.unmount();
  }
});

test('a pressed legend row clears its own filter', () => {
  const { view, press, onSelectFormat } = renderMonth({ format: 'TV' });
  try {
    press('0 episodes, Across 0 days');
    press('0 movies, Across 0 days');
    expect(onSelectFormat.mock.calls).toEqual([['ALL'], ['MOVIE']]);
  } finally {
    view.unmount();
  }
});

test('reading rows show only for the counts a provider can fill', () => {
  const { view, labels } = renderMonth({ reading: { chapters: true, books: false } });
  try {
    expect(labels).toContain('0 chapters, Across 0 days');
    expect(labels).not.toContain('0 books, Across 0 days');
    expect(labels).toContain('0 episodes, Across 0 days');
  } finally {
    view.unmount();
  }
});

test('the mix counts every known day but never a day not loaded yet', () => {
  const { view, labels } = renderMonth({
    activity: new Map([['2026-11-03', day(1, '1 film', { films: 1 })]]),
    mix: new Map([
      ['2026-11-03', day(1, '1 film', { films: 1 })],
      ['2026-11-04', day(2, '2 episodes', { episodes: 2 })],
      ['2026-11-30', day(5, '5 episodes', { episodes: 5 })],
    ]),
  });
  try {
    expect(labels).toContain('1 movie, Across 1 day');
    expect(labels).toContain('2 episodes, Across 1 day');
  } finally {
    view.unmount();
  }
});

test('streaks count back from yesterday until today is logged', () => {
  const quiet = renderMonth({
    activity: new Map([['2026-11-28', day(1, '1 film', { films: 1 })]]),
  });
  try {
    expect(quiet.labels).toContain('1 day streak, Since Sat, Nov 28');
    expect(quiet.labels).toContain('1 longest streak, Sat, Nov 28');
  } finally {
    quiet.view.unmount();
  }
  const empty = renderMonth({});
  try {
    expect(empty.labels).toContain('0 day streak, Log something today to start one');
    expect(empty.labels).toContain('0 longest streak, Nothing logged in November');
    expect(empty.view.queryByRole('button', { name: /streak/ })).toBeNull();
  } finally {
    empty.view.unmount();
  }
});

test('a streak that reaches the oldest loaded day is a lower bound', () => {
  const { view, labels, press } = renderMonth({
    today: '2026-11-03',
    onLoadMore: mock(() => {}),
    activity: new Map(
      ['2026-11-01', '2026-11-02', '2026-11-03'].map((key) => [
        key,
        day(1, '1 film', { films: 1 }),
      ]),
    ),
  });
  try {
    expect(labels).toContain('at least 3 day streak, Since Sun, Nov 1');
    expect(labels).toContain('3 longest streak, Sun, Nov 1 – Today');
    expect(labels).toContain('3 movies, Across 3 days');
    expect(view.getByText('3+')).toBeDefined();
    press('Load more');
  } finally {
    view.unmount();
  }
});

test('a past month not fully loaded shows lower bounds and offers more', () => {
  const onLoadMore = mock(() => {});
  const { view, labels, press } = renderMonth({
    month: '2025-02',
    oldest: '2025-02-10',
    onLoadMore,
    activity: new Map(
      ['2025-02-10', '2025-02-11'].map((key) => [key, day(1, '1 film', { films: 1 })]),
    ),
  });
  try {
    expect(view.container.textContent).toStartWith('February 2025MTWTFSS123');
    for (const label of [
      'Sat, Feb 1, 2025 · not loaded yet',
      'Sun, Feb 9, 2025 · not loaded yet',
      'Mon, Feb 10, 2025 · 1 film',
      'Fri, Feb 28, 2025 · nothing logged',
      'at least 2 longest streak, Mon, Feb 10, 2025 – Tue, Feb 11, 2025',
      'at least 2 movies, Across 2 days',
    ])
      expect(labels).toContain(label);
    expect(labels).not.toContain('Sat, Mar 1, 2025 · nothing logged');
    expect([...labels].some((label) => label?.includes('day streak'))).toBe(false);
    press('Load more');
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
  }
  const done = renderMonth({ month: '2025-02', oldest: '', onLoadMore });
  try {
    expect(done.view.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(done.labels).toContain('0 movies, Across 0 days');
  } finally {
    done.view.unmount();
  }
});

test('every month is titled by name', () => {
  const titles = Array.from({ length: 12 }, (_, index) => {
    const month = `2026-${`${index + 1}`.padStart(2, '0')}`;
    const { view } = renderMonth({ month, oldest: '', today: '2026-12-31' });
    const title = view.container.textContent?.split('MTWTFSS')[0];
    view.unmount();
    return title;
  });
  expect(titles).toEqual([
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
  ]);
});

test('the skeleton shows this month with nothing counted yet', () => {
  const view = render(<DiaryMonthSkeleton reading={{ chapters: true, books: true }} />);
  try {
    const labels = [...view.container.querySelectorAll('[aria-label]')].map((node) =>
      node.getAttribute('aria-label'),
    );
    expect(labels).toContain('Today · not loaded yet');
    for (const label of ['day streak', 'longest streak', 'movies', 'episodes', 'chapters', 'books'])
      expect(labels).toContain(label);
    expect(view.queryAllByRole('button')).toHaveLength(0);
    expect(view.container.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(6);
  } finally {
    view.unmount();
  }
});
