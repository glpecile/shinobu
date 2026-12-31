import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { render } = await import('@testing-library/react');

mock.module('react-native', () => ({ Platform: { OS: 'web' } }));
mock.module('react-native-keyboard-controller', () => ({ KeyboardController: {} }));
mock.module('@/components/animated-view', () => ({
  AnimatedTextInput: (props: { 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => (
    <input aria-describedby={props['aria-describedby']} aria-invalid={props['aria-invalid']} />
  ),
}));
mock.module('@/lib/motion', () => ({ DURATION: { color: 0 }, EASE_OUT: 'ease-out' }));
mock.module('@/lib/theme-color', () => ({ useThemeColor: () => '#000000' }));
const { TextField } = await import('./text-field');

test('a field points at its error only while it has one', () => {
  const { container, rerender } = render(<TextField errorId="email-error" />);
  const input = container.querySelector('input');
  expect(input?.getAttribute('aria-invalid')).toBe('true');
  expect(input?.getAttribute('aria-describedby')).toBe('email-error');

  rerender(<TextField />);
  expect(input?.hasAttribute('aria-invalid')).toBe(false);
  expect(input?.hasAttribute('aria-describedby')).toBe(false);
});
