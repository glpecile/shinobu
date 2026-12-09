import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { render } = await import('@testing-library/react');
const none = () => null;
const slot = ({ children }: { children?: ReactNode }) => <span>{children}</span>;
mock.module('react-native', () => ({
  Platform: { OS: 'android' },
  Text: slot,
  View: slot,
}));
mock.module('react-native-reanimated', () => ({
  LayoutAnimationConfig: slot,
  LinearTransition: { duration: () => ({ easing: none }) },
  useReducedMotion: () => false,
}));
mock.module('react-native-svg', () => ({ default: none, Path: none }));
mock.module('@react-native-vector-icons/ionicons/static', () => ({ default: none }));
mock.module('@/components/animated-view', () => ({ AnimatedView: slot }));
mock.module('@/components/morph-text', () => ({
  MorphText: ({ children }: { children?: ReactNode }) => (
    <span>
      {children} {children}
    </span>
  ),
}));
mock.module('@/components/use-delayed-busy', () => ({ useDelayedBusy: (busy: boolean) => busy }));
mock.module('@/components/spinner', () => ({ Spinner: none }));
mock.module('@/components/presstable', () => ({
  PresstableOpacity: ({
    accessibilityLabel,
    children,
  }: {
    accessibilityLabel?: string;
    children?: ReactNode;
  }) => <button aria-label={accessibilityLabel}>{children}</button>,
}));
mock.module('@/lib/motion', () => ({
  DURATION: {},
  EASE_OUT: '',
  fadeIn: none,
  fadeOut: none,
  TIMING_EASE_IN_OUT: none,
}));
mock.module('@/lib/theme-color', () => ({ useThemeColor: () => '#000' }));
const { Button } = await import('./button');

test('Button sets its own label, or Android keeps "busy" on it after loading', () => {
  const view = render(<Button label="Log S1E12" onPress={() => {}} />);
  try {
    expect(view.getByRole('button').getAttribute('aria-label')).toBe('Log S1E12');
  } finally {
    view.unmount();
  }
});

test('a morphing Button reads its label once, not the copies MorphText measures', () => {
  const view = render(<Button label="Show more" morphLabel onPress={() => {}} />);
  try {
    expect(view.getByRole('button', { name: 'Show more' })).toBeDefined();
  } finally {
    view.unmount();
  }
});

test('an icon-only Button keeps its label while it loads', () => {
  const view = render(
    <Button iconOnly label="Like" loading loadingLabel="Saving…" onPress={() => {}} />,
  );
  try {
    expect(view.getByRole('button', { name: 'Like' })).toBeDefined();
  } finally {
    view.unmount();
  }
});
