import { AccessibilityInfo, Platform } from 'react-native';

import { haptics } from '@/lib/haptics';

import { showToast } from './sonner';

const DURATION_MS = { success: 4000, error: 6000 } as const;

/** Reads the toast aloud on VoiceOver. */
function announceOnIOS(title: string, message: string | undefined) {
  if (Platform.OS !== 'ios') return;
  AccessibilityInfo.announceForAccessibilityWithOptions(message ? `${title}. ${message}` : title, {
    queue: true,
  });
}

/**
 * Mount ToastHost once in the layout. This wrapper also plays the haptic, so call sites only
 * send the toast. A repeat of a toast still on screen replaces it instead of stacking.
 */
export const toast = {
  /** The committed action succeeded — ephemeral, no recourse needed (R7). */
  success(title: string, message?: string): void {
    haptics.success();
    showToast('success', title, message, DURATION_MS.success);
    announceOnIOS(title, message);
  },
  /**
   * The committed action failed *and the recourse lives elsewhere*. Toasts
   * stay announcement-only (R7: no press handlers or action buttons — the
   * library offers them; we deliberately never pass one), so any failure
   * carrying a `providerItemUrl` link belongs on the sheet that stays open,
   * not here.
   */
  error(title: string, message?: string): void {
    haptics.error();
    showToast('error', title, message, DURATION_MS.error);
    announceOnIOS(title, message);
  },
};
