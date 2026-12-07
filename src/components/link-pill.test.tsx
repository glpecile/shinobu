import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { render } = await import('@testing-library/react');
const none = () => null;
const slot = ({ children }: { children?: ReactNode }) => <span>{children}</span>;
mock.module('react-native', () => ({ Text: slot, View: slot }));
mock.module('@react-native-vector-icons/ionicons/static', () => ({ default: none }));
mock.module('@/components/rail', () => ({ Rail: Object.assign(slot, { Content: slot }) }));
mock.module('@/components/spinner', () => ({ Spinner: none }));
mock.module('@/components/presstable', () => ({
  PresstableOpacity: ({ accessibilityLabel }: { accessibilityLabel?: string }) => (
    <button aria-label={accessibilityLabel} />
  ),
}));
mock.module('@/lib/open-external-url/use-link-handoff', () => ({
  useLinkHandoff: () => ({ loading: false, open: none }),
}));
mock.module('@/lib/theme-color', () => ({ useThemeColor: () => '#000' }));
const { LinkPill } = await import('./link-pill');

test('LinkPill sets its own label, or Android keeps "busy" on it after loading', () => {
  const view = render(<LinkPill external label="AniList" onPress={() => {}} />);
  try {
    expect(view.getByRole('button').getAttribute('aria-label')).toBe('AniList');
  } finally {
    view.unmount();
  }
});
