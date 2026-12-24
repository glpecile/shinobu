import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, setSystemTime, test } from 'bun:test';
import type { ReactNode } from 'react';

GlobalRegistrator.register();
afterAll(() => {
  setSystemTime();
  GlobalRegistrator.unregister();
});
const { act, fireEvent, render } = await import('@testing-library/react');
const slot = ({ children }: { children?: ReactNode }) => <span>{children}</span>;
let pick: ((date: Date) => void) | null = null;
mock.module('react-native', () => ({ Platform: { OS: 'ios' }, Text: slot, View: slot }));
mock.module('@expo/ui/community/datetime-picker', () => ({
  default: ({ onValueChange }: { onValueChange: (event: unknown, date: Date) => void }) => {
    pick = (date) => onValueChange(null, date);
    return null;
  },
}));
mock.module('@/components/presstable', () => ({
  PresstableOpacity: ({
    accessibilityLabel,
    children,
    onPress,
  }: {
    accessibilityLabel?: string;
    children?: ReactNode;
    onPress?: () => void;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
mock.module('@/lib/haptics', () => ({ haptics: { selection: () => {} } }));
const { WatchedAtField } = await import('./index');

test('picking today means "just now", so the Now button has nothing to reset', () => {
  setSystemTime(new Date(2026, 10, 1, 12));
  const changes: (Date | null)[] = [];
  const yesterday = new Date(2026, 9, 31, 12);
  const view = render(<WatchedAtField onChange={(next) => changes.push(next)} value={yesterday} />);
  try {
    fireEvent.click(view.getByRole('button', { name: /^Watched on/ }));
    act(() => pick?.(new Date()));
    act(() => pick?.(yesterday));
    expect(changes).toEqual([null, yesterday]);
  } finally {
    view.unmount();
  }
});
