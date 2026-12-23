import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';
import { useState, type PropsWithChildren } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { act, render } = await import('@testing-library/react');

type Event = { x: number };
let pan: {
  onActivate: (event: Event) => void;
  onUpdate: (event: Event) => void;
  onFinalize: () => void;
};
let styles: (() => { transform: { translateX: string }[] })[] = [];
let queue: (() => void)[] = [];
function shared<T>(initial: T) {
  let value = initial;
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
    },
  };
}
let layout: ((event: { nativeEvent: { layout: { x: number; width: number } } }) => void) | undefined;
function View({
  children,
  onLayout,
}: PropsWithChildren<{ onLayout?: NonNullable<typeof layout> }>) {
  if (onLayout) layout = onLayout;
  return <div>{children}</div>;
}
mock.module('react-native', () => ({ View }));
mock.module('react-native-gesture-handler', () => ({
  GestureDetector: View,
  useCompetingGestures: () => ({}),
  useTapGesture: (config: unknown) => config,
  usePanGesture: (config: typeof pan) => {
    pan = config;
    return config;
  },
}));
mock.module('react-native-reanimated', () => ({
  useSharedValue: (initial: unknown) => useState(() => shared(initial))[0],
  useDerivedValue: (get: () => unknown) => ({ get }),
  useAnimatedStyle: (style: (typeof styles)[number]) => {
    styles.push(style);
    return {};
  },
  useReducedMotion: () => false,
  withTiming: (value: unknown) => value,
}));
mock.module('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: never[]) => void, ...args: never[]) =>
    queue.push(() => fn(...args)),
}));
mock.module('@/lib/haptics', () => ({ haptics: { selection: () => {} } }));
mock.module('@/lib/motion', () => ({
  DURATION: { enter: 160, exit: 120 },
  KEYFRAME_EASE_OUT: 'ease-out',
}));
mock.module('@/components/animated-view', () => ({ AnimatedView: View }));
const { ProgressScrubber } = await import('./progress-scrubber');

const flush = () => act(() => queue.splice(0).forEach((run) => run()));
const thumb = () => styles.at(-1)!().transform[0]!.translateX;
const fill = () => styles.at(-2)!().transform[0]!.translateX;

test('the thumb follows the finger on the UI thread, then keeps the dragged page through release and stepper changes', () => {
  const onChange = mock((_page: number) => {});
  const stepper = { setPage: (_page: number) => {} };
  function Parent() {
    const [page, set] = useState(0);
    stepper.setPage = set;
    styles = [];
    return (
      <ProgressScrubber
        page={page}
        total={100}
        disabled={false}
        onChange={(next) => {
          onChange(next);
          set(next);
        }}
        onStep={() => {}}
      />
    );
  }
  const view = render(<Parent />);
  try {
    act(() => layout?.({ nativeEvent: { layout: { x: 0, width: 200 } } }));
    act(() => {
      pan.onActivate({ x: 0 });
      pan.onUpdate({ x: 100 });
    });
    expect(thumb()).toBe('50%');
    expect(fill()).toBe('-50%');
    expect(onChange).not.toHaveBeenCalled();

    act(() => pan.onFinalize());
    expect(thumb()).toBe('50%');
    flush();
    expect(onChange).toHaveBeenLastCalledWith(50);
    expect(thumb()).toBe('50%');

    act(() => stepper.setPage(20));
    expect(thumb()).toBe('20%');
  } finally {
    queue = [];
    view.unmount();
  }
});
