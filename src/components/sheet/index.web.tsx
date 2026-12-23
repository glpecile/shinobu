import { type ReactNode, useId, useState, useSyncExternalStore } from 'react';
import { Modal, ScrollView, View } from 'react-native';
import { FadeInDown, FadeOutDown, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { AnimatedView } from '@/components/animated-view';
import { RailFadeColor } from '@/components/rail';
import { focusControlOnReveal, focusFieldOnReveal } from '@/lib/focus-on-reveal';
import {
  DURATION,
  EASE_IN_OUT,
  fadeIn,
  fadeOut,
  KEYFRAME_EASE_EXIT,
  KEYFRAME_EASE_OUT,
} from '@/lib/motion';

import { SHEET_GAP, sheetScrollMetrics } from './metrics';
import { SheetCloseContext, SheetTitleIdContext } from './context';
import { SheetDismissHeader } from './header';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Focuses the first text field on desktop web. Without it, the sheet focuses its first control. */
  autoFocus?: boolean;
  /** Mounts the content when the sheet opens, and unmounts it when the sheet finishes closing. Web always does. */
  lazy?: boolean;
}

const EXIT_MS = DURATION.exit;

/** Presets instead of custom `Keyframe`: Reanimated web pins custom-Keyframe rects, sinking the panel behind mobile keyboards. */
const panelEntering = FadeInDown.duration(DURATION.enter).easing(KEYFRAME_EASE_OUT);
const panelExiting = FadeOutDown.duration(EXIT_MS).easing(KEYFRAME_EASE_EXIT);

const fadingIn = fadeIn(DURATION.enter);
const fadingOut = fadeOut(EXIT_MS);

const MAX_SHEET_FRACTION = 0.9;

const PANEL_BORDER = 2;

function subscribeVisualViewport(onChange: () => void): () => void {
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', onChange);
  viewport?.addEventListener('scroll', onChange);
  return () => {
    viewport?.removeEventListener('resize', onChange);
    viewport?.removeEventListener('scroll', onChange);
  };
}

function keyboardInset(): number {
  const viewport = window.visualViewport;
  if (viewport == null || viewport.scale > 1) return 0;
  return Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
}

function useKeyboardInset(): number {
  return useSyncExternalStore(subscribeVisualViewport, keyboardInset, () => 0);
}

function visibleHeight(): number {
  return Math.round(window.visualViewport?.height ?? window.innerHeight);
}

function SheetPanel({
  children,
  reduceMotion,
  baseBottom,
}: {
  children: ReactNode;
  reduceMotion: boolean;
  baseBottom: number;
}) {
  const viewportHeight = useSyncExternalStore(subscribeVisualViewport, visibleHeight, () => 0);
  const keyboard = useKeyboardInset();
  const keyboardLift = Math.max(0, SHEET_GAP + keyboard - baseBottom);
  const maxHeight = Math.round(viewportHeight * MAX_SHEET_FRACTION);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const { height } = sheetScrollMetrics(
    contentHeight == null ? null : contentHeight + PANEL_BORDER,
    maxHeight,
  );

  return (
    <View
      className="w-full"
      style={keyboardLift > 0 ? { transform: [{ translateY: -keyboardLift }] } : undefined}
    >
      <AnimatedView
        className="w-full max-w-xl self-center max-h-9/10 bg-surface border border-border rounded-4xl overflow-hidden"
        style={{
          height,
          transitionProperty: 'height',
          transitionDuration: reduceMotion || keyboard > 0 ? 0 : DURATION.swap,
          transitionTimingFunction: EASE_IN_OUT,
        }}
      >
        <ScrollView
          className="flex-1"
          contentContainerClassName="p-6"
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={(_width, contentSize) => setContentHeight(Math.ceil(contentSize))}
        >
          <RailFadeColor value="--color-surface">{children}</RailFadeColor>
        </ScrollView>
      </AnimatedView>
    </View>
  );
}

export function Sheet({ open, onClose, children, autoFocus }: SheetProps) {
  const [mounted, setMounted] = useState(open);
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  const baseBottom = Math.max(SHEET_GAP, insets.bottom);
  const titleId = useId();

  if (open && !mounted) setMounted(true);
  const scrimOut = fadeOut(EXIT_MS).withCallback(() => scheduleOnRN(setMounted, false));

  if (!mounted) return null;

  return (
    <Modal
      animationType="none"
      aria-labelledby={titleId}
      onRequestClose={onClose}
      transparent
      visible
    >
      <View
        className="flex-1 justify-end"
        ref={open ? (autoFocus ? focusFieldOnReveal : focusControlOnReveal) : undefined}
      >
        {open && (
          <>
            <AnimatedView
              className="absolute inset-0 bg-scrim"
              entering={fadingIn}
              exiting={scrimOut}
            />
            {/* `box-none` doesn't survive Reanimated `AnimatedView` on web, so the scrim close target lives inside this wrapper below the panel. */}
            <AnimatedView
              className="flex-1 justify-end px-2"
              style={{ paddingBottom: baseBottom }}
              entering={reduceMotion ? fadingIn : panelEntering}
              exiting={reduceMotion ? fadingOut : panelExiting}
            >
              {/* A plain div, not a button: react-native-web's focus trap focuses any
                  element with a tabindex, so a full-screen target would take focus on
                  Tab wrap. The header's Close and Escape cover keyboards. */}
              <div className="absolute inset-0" onClick={onClose} />
              <SheetCloseContext.Provider value={onClose}>
                <SheetTitleIdContext.Provider value={titleId}>
                  <SheetPanel baseBottom={baseBottom} reduceMotion={reduceMotion}>
                    {children}
                  </SheetPanel>
                </SheetTitleIdContext.Provider>
              </SheetCloseContext.Provider>
            </AnimatedView>
          </>
        )}
      </View>
    </Modal>
  );
}

Sheet.Header = SheetDismissHeader;

export function SheetProvider({ children }: { children: ReactNode }) {
  return children;
}
