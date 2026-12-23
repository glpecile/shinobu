import { beforeEach, expect, mock, test } from 'bun:test';

const announcements: { text: string; options: unknown }[] = [];
const platform = { OS: 'ios' };

mock.module('react-native', () => ({
  Platform: platform,
  AccessibilityInfo: {
    announceForAccessibilityWithOptions: (text: string, options: unknown) =>
      announcements.push({ text, options }),
  },
}));
mock.module('@/lib/haptics', () => ({ haptics: { success: () => {}, error: () => {} } }));
mock.module('./sonner', () => ({ showToast: () => {} }));

const { toast } = await import('./index');

beforeEach(() => {
  announcements.length = 0;
  platform.OS = 'ios';
});

test('announces toasts on iOS only', () => {
  toast.success('Logged', 'Sent 1 saved log.');
  toast.error('Not every saved log was sent');
  platform.OS = 'android';
  toast.success('Logs synced');
  expect(announcements).toEqual([
    { text: 'Logged. Sent 1 saved log.', options: { queue: true } },
    { text: 'Not every saved log was sent', options: { queue: true } },
  ]);
});
