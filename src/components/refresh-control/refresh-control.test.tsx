import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, spyOn, test } from 'bun:test';
import { useState, type PropsWithChildren } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { act, render } = await import('@testing-library/react');
const { onlineManager } = await import('@tanstack/react-query');

let pan: {
  onTouchesDown: (event: { handlerTag: number }) => void;
  onUpdate: (event: { changeY: number; velocityY: number }) => void;
  onFinalize: (event: { canceled: boolean }) => void;
  activeOffsetY: number;
  failOffsetX: number[];
  failOffsetY: number;
  simultaneousWith: unknown;
};
let reaction: {
  prepare: () => boolean;
  react: (armed: boolean, wasArmed: boolean | null) => void;
};
const scrollGesture = { kind: 'native-scroll' };
const selectionHaptic = mock(() => {});
let doubleTap: () => void;
const offset = shared(0);
const withSpring = mock((value: number) => value);
const withTiming = mock((value: number) => value);
const failGesture = mock((_tag: number) => {});
function View({ children }: PropsWithChildren) {
  return <div>{children}</div>;
}
function shared(initial: number) {
  let value = initial;
  return {
    get: () => value,
    set: (next: number) => {
      value = next;
    },
  };
}
mock.module('react-native', () => ({ View }));
mock.module('react-native-gesture-handler', () => ({
  GestureDetector: View,
  RefreshControl: ({ onRefresh }: { onRefresh: () => void }) => (
    <button onClick={onRefresh} type="button">
      Pull
    </button>
  ),
  GestureStateManager: { fail: failGesture },
  usePanGesture: (config: typeof pan) => {
    pan = config;
    return config;
  },
}));
mock.module('react-native-reanimated', () => ({
  useSharedValue: (initial: number) => useState(() => shared(initial))[0],
  useDerivedValue: (get: () => number) => ({ get }),
  useAnimatedStyle: () => ({}),
  useAnimatedReaction: (prepare: typeof reaction.prepare, react: typeof reaction.react) => {
    reaction = { prepare, react };
  },
  withSpring,
  withTiming,
  scrollTo: () => {},
}));
mock.module('@/lib/haptics', () => ({ haptics: { selection: selectionHaptic } }));
mock.module('react-native-worklets', () => ({ scheduleOnRN: (fn: () => void) => fn() }));
mock.module('@/components/animated-view', () => ({ AnimatedView: View }));
mock.module('@/lib/navigation/tab-double-tap', () => ({
  useTabDoubleTap: (_tab: string, callback: () => void) => {
    doubleTap = callback;
  },
}));
mock.module('@/lib/motion', () => ({ DURATION: { toggle: 200 }, TIMING_EASE_IN_OUT: () => {} }));
mock.module('./pull-scroll', () => ({
  usePullScroll: () => ({ offset, scrollRef: {}, scrollGesture }),
}));
mock.module('./refresh-mark', () => ({
  MARK_BOX: 48,
  PULL_TRIGGER: 72,
  RefreshMark: ({ refreshing }: { refreshing: boolean }) => (
    <span role="status">{refreshing ? 'Refreshing' : 'Idle'}</span>
  ),
}));
const { RefreshControl } = await import('./index.android');
const { RefreshControl: NativeRefreshControl } = await import('./index');

test('a pull refreshes once only from the top of the list, never on a tap, a cancel, a re-entry or a scrolled list', async () => {
  {
    const view = render(<RefreshControl onRefresh={async () => {}} />);
    try {
      expect(pan.simultaneousWith).toBe(scrollGesture);
      expect(pan.activeOffsetY).toBeGreaterThan(0);
      expect(pan.failOffsetY).toBeLessThan(0);
      expect(pan.failOffsetX[0]).toBeLessThan(0);
      expect(pan.failOffsetX[1]).toBeGreaterThan(0);
      offset.set(10);
      act(() => pan.onTouchesDown({ handlerTag: 1 }));
      expect(failGesture).toHaveBeenCalledWith(1);
      failGesture.mockClear();
      offset.set(0);
      act(() => pan.onTouchesDown({ handlerTag: 2 }));
      expect(failGesture).not.toHaveBeenCalled();
    } finally {
      offset.set(0);
      view.unmount();
    }
  }

  {
    const pending = Promise.withResolvers<void>();
    const onRefresh = mock(() => pending.promise);
    const view = render(<RefreshControl onRefresh={onRefresh} tab="index" />);
    try {
      act(() => {
        pan.onUpdate({ changeY: 200, velocityY: 0 });
        pan.onFinalize({ canceled: true });
      });
      expect(onRefresh).toHaveBeenCalledTimes(0);
      act(() => {
        pan.onUpdate({ changeY: 20, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(onRefresh).toHaveBeenCalledTimes(0);
      act(() => {
        pan.onUpdate({ changeY: 200, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(view.getByRole('status').textContent).toBe('Refreshing');
      act(() => pan.onTouchesDown({ handlerTag: 3 }));
      expect(failGesture).toHaveBeenCalledWith(3);
      act(() => doubleTap());
      expect(onRefresh).toHaveBeenCalledTimes(1);
      await act(async () => {
        pending.resolve();
      });
      expect(view.getByRole('status').textContent).toBe('Idle');
    } finally {
      await act(async () => {
        pending.resolve();
      });
      view.unmount();
    }
  }

  {
    const pending = Promise.withResolvers<void>();
    const onRefresh = mock(() => pending.promise);
    const view = render(<RefreshControl onRefresh={onRefresh} tab="index" />);
    try {
      act(() => pan.onUpdate({ changeY: 200, velocityY: 0 }));
      withTiming.mockImplementationOnce(() => 100);
      act(() => doubleTap());
      act(() => pan.onFinalize({ canceled: false }));
      expect(onRefresh).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        pending.resolve();
      });
      view.unmount();
    }
  }

  {
    const pending = Promise.withResolvers<void>();
    const onRefresh = mock(() => pending.promise);
    const view = render(<RefreshControl onRefresh={onRefresh} />);
    try {
      withSpring.mockImplementationOnce(() => 50);
      act(() => {
        pan.onUpdate({ changeY: 20, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(onRefresh).toHaveBeenCalledTimes(0);

      act(() => {
        pan.onUpdate({ changeY: 60, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(onRefresh).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        pending.resolve();
      });
      view.unmount();
    }
  }

  {
    const pending = Promise.withResolvers<void>();
    const onRefresh = mock(() => pending.promise);
    const view = render(<RefreshControl onRefresh={onRefresh} />);
    withSpring.mockClear();
    try {
      offset.set(10);
      act(() => {
        pan.onUpdate({ changeY: 200, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      offset.set(0);
      act(() => pan.onFinalize({ canceled: false }));
      expect(withSpring).not.toHaveBeenCalled();
      expect(onRefresh).not.toHaveBeenCalled();

      act(() => {
        pan.onUpdate({ changeY: 200, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(onRefresh).toHaveBeenCalledTimes(1);
      withSpring.mockClear();
      act(() => {
        pan.onUpdate({ changeY: 200, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(withSpring).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        pending.resolve();
      });
      view.unmount();
    }
  }
});

test('the pull triggers past about 149px, ticks one haptic, springs back with damped velocity, and cancels when pushed back', async () => {
  {
    const onRefresh = mock(async () => {});
    const view = render(<RefreshControl onRefresh={onRefresh} />);
    const offsetView = render(<RefreshControl onRefresh={onRefresh} progressViewOffset={50} />);
    try {
      act(() => {
        pan.onUpdate({ changeY: 200, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(onRefresh).not.toHaveBeenCalled();
      offsetView.unmount();

      const pull = (changeY: number) =>
        act(() => {
          pan.onUpdate({ changeY, velocityY: 0 });
          pan.onFinalize({ canceled: false });
        });
      view.rerender(<RefreshControl onRefresh={onRefresh} />);
      pull(148);
      expect(onRefresh).not.toHaveBeenCalled();
      pull(149);
      expect(onRefresh).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {});
      view.unmount();
    }
  }

  {
    const onRefresh = mock(async () => {});
    const view = render(<RefreshControl onRefresh={onRefresh} />);
    try {
      withSpring.mockImplementationOnce(() => 50);
      act(() => {
        pan.onUpdate({ changeY: 20, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      act(() => {
        pan.onUpdate({ changeY: 10, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(onRefresh).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  }

  {
    const view = render(<RefreshControl onRefresh={async () => {}} />);
    try {
      withSpring.mockClear();
      act(() => {
        pan.onUpdate({ changeY: 100, velocityY: 1000 });
        pan.onFinalize({ canceled: false });
      });
      const [target, config] = withSpring.mock.calls[0] as unknown as [
        number,
        { velocity: number },
      ];
      expect(target).toBe(0);
      const scale = (100 * 0.55) / 600 + 1;
      expect(config.velocity).toBeCloseTo((1000 * 0.55) / (scale * scale));
    } finally {
      view.unmount();
    }
  }

  {
    const pending = Promise.withResolvers<void>();
    const onRefresh = mock(() => pending.promise);
    const view = render(
      <RefreshControl onRefresh={onRefresh} tab="index" progressViewOffset={10} />,
    );
    try {
      withTiming.mockClear();
      act(() => doubleTap());
      act(() => doubleTap());
      expect(onRefresh).toHaveBeenCalledTimes(1);
      expect(withTiming.mock.calls.map(([value]) => value)).toEqual([74]);
      await act(async () => {
        pending.resolve();
      });
      expect(withTiming.mock.calls.map(([value]) => value)).toEqual([74, 0]);
    } finally {
      view.unmount();
    }
  }

  {
    const view = render(<RefreshControl onRefresh={async () => {}} />);
    try {
      expect(reaction.prepare()).toBe(false);
      act(() => pan.onUpdate({ changeY: 100, velocityY: 0 }));
      expect(reaction.prepare()).toBe(false);
      act(() => pan.onUpdate({ changeY: 100, velocityY: 0 }));
      expect(reaction.prepare()).toBe(true);
      act(() => pan.onFinalize({ canceled: true }));
      expect(reaction.prepare()).toBe(false);

      selectionHaptic.mockClear();
      reaction.react(true, null);
      reaction.react(true, true);
      reaction.react(false, true);
      reaction.react(false, false);
      expect(selectionHaptic).not.toHaveBeenCalled();
      reaction.react(true, false);
      expect(selectionHaptic).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  }

  {
    const onRefresh = mock(async () => {});
    const view = render(<RefreshControl onRefresh={onRefresh} progressViewOffset={10} />);
    try {
      act(() => {
        pan.onUpdate({ changeY: 250, velocityY: 0 });
        pan.onUpdate({ changeY: -150, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(onRefresh).not.toHaveBeenCalled();

      withSpring.mockClear();
      act(() => {
        pan.onUpdate({ changeY: 300, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(onRefresh).toHaveBeenCalledTimes(1);
      expect(withSpring.mock.calls[0]?.[0]).toBe(74);
    } finally {
      await act(async () => {});
      view.unmount();
    }
  }
});

test('offline, a released pull skips the refetch and still settles to zero', async () => {
  {
    const onRefresh = mock(() => new Promise<void>(() => {}));
    const view = render(<RefreshControl onRefresh={onRefresh} />);
    onlineManager.setOnline(false);
    try {
      withTiming.mockClear();
      await act(async () => {
        pan.onUpdate({ changeY: 200, velocityY: 0 });
        pan.onFinalize({ canceled: false });
      });
      expect(onRefresh).not.toHaveBeenCalled();
      expect(withTiming.mock.calls.map(([value]) => value)).toEqual([0]);
      expect(view.getByRole('status').textContent).toBe('Idle');
    } finally {
      onlineManager.setOnline(true);
      view.unmount();
    }
  }

  {
    const onRefresh = mock(() => new Promise<void>(() => {}));
    const view = render(<NativeRefreshControl onRefresh={onRefresh} />);
    const frame = spyOn(globalThis, 'requestAnimationFrame');
    onlineManager.setOnline(false);
    try {
      await act(async () => view.getByRole('button', { name: 'Pull' }).click());
      expect(frame).not.toHaveBeenCalled();
      expect(onRefresh).not.toHaveBeenCalled();
      expect(view.getByRole('status').textContent).toBe('Idle');
    } finally {
      frame.mockRestore();
      onlineManager.setOnline(true);
      view.unmount();
    }
  }
});
