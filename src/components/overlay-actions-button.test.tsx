import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { act, render } = await import('@testing-library/react');
let focus: (event: { target: unknown }) => void;
mock.module('@/components/animated-view', () => ({
  AnimatedView: ({ children, onFocus }: { children: ReactNode; onFocus: typeof focus }) => {
    focus = onFocus;
    return <div>{children}</div>;
  },
}));
mock.module('@/components/presstable', () => ({
  PresstableOpacity: ({ children }: { children: ReactNode }) => <button>{children}</button>,
}));
mock.module('react-native', () => require('react-native-web'));
mock.module('@react-native-vector-icons/ionicons/static', () => ({ default: () => null }));
mock.module('@/lib/theme-color', () => ({ useThemeColor: () => '#000' }));
mock.module('@/lib/motion', () => ({ DURATION: { exit: 120 }, EASE_OUT: 'ease-out' }));
const { OverlayActionsButton } = await import('./overlay-actions-button');

test('native action focus does not require a DOM global', () => {
  const os = process.env.EXPO_OS;
  const element = globalThis.HTMLElement;
  const onFocusChange = mock();
  process.env.EXPO_OS = 'ios';
  const view = render(<OverlayActionsButton label="Actions" onPress={() => {}} onFocusChange={onFocusChange} />);
  try {
    // Native focus targets are view tags; Hermes has no HTMLElement.
    Reflect.deleteProperty(globalThis, 'HTMLElement');
    act(() => focus({ target: 42 }));
    expect(onFocusChange).toHaveBeenCalledWith(true);
  } finally {
    globalThis.HTMLElement = element;
    if (os === undefined) delete process.env.EXPO_OS;
    else process.env.EXPO_OS = os;
    view.unmount();
  }
});
