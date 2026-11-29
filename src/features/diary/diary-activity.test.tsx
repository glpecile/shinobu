import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';
import type { PropsWithChildren } from 'react';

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
mock.module('@/components/button', () => ({ Button: Object.assign(Empty, { Icon: Empty }) }));
mock.module('@/components/collapse', () => ({ Collapse: Children }));
mock.module('@/components/eyebrow', () => ({ Eyebrow: Children }));
mock.module('@/components/morph-text', () => ({ MorphText: native.Text }));
mock.module('@/components/skeleton', () => ({ Skeleton: Empty }));
mock.module('@/components/tooltip', () => ({ Tooltip: Children }));
mock.module('@/components/presstable', () => ({
  PresstableOpacity: native.Pressable,
  PresstableScale: native.Pressable,
}));
const { DiaryMonth } = await import('./diary-activity');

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
