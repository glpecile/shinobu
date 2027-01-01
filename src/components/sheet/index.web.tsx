import { type ReactNode, use, useId, useState, useSyncExternalStore } from 'react';
import { Modal, ScrollView, View } from 'react-native';
import { FadeInDown, FadeOutDown, useReducedMotion } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { AnimatedView } from '@/components/animated-view';
import { RailFadeColor } from '@/components/rail';
import { cn } from '@/lib/cn';
import { focusControlOnReveal, focusFieldOnReveal } from '@/lib/focus-on-reveal';
import { subscribeWindowResize } from '@/lib/ipad-window';
import {
  DURATION,
  EASE_IN_OUT,
  fadeIn,
  fadeOut,
  KEYFRAME_EASE_EXIT,
  KEYFRAME_EASE_OUT,
} from '@/lib/motion';

import { SHEET_GAP, screenCornerRadius, sheetScrollMetrics } from './metrics';
import { SheetCloseContext, SheetHostContext, SheetTitleIdContext } from './context';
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

const SAFE_BOTTOM_GAP = `max(${SHEET_GAP}px, env(safe-area-inset-bottom, 0px))`;

const openProps = { 'data-status-bar': 'scrim' };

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

function homeScreenCorner(): number | null {
  const { standalone } = navigator as Navigator & { standalone?: boolean };
  if (standalone !== true || window.innerWidth !== window.screen.width) return null;
  return screenCornerRadius(window.screen.width, window.screen.height, window.devicePixelRatio);
}

function SheetPanel({
  children,
  reduceMotion,
  screenCorner,
}: {
  children: ReactNode;
  reduceMotion: boolean;
  screenCorner: number | null;
}) {
  const viewportHeight = useSyncExternalStore(subscribeVisualViewport, visibleHeight, () => 0);
  const keyboard = useKeyboardInset();
  const bottomGap = screenCorner == null ? SAFE_BOTTOM_GAP : `${SHEET_GAP}px`;
  const bottomRadius = screenCorner == null ? undefined : screenCorner - SHEET_GAP;
  const maxHeight = Math.round(viewportHeight * MAX_SHEET_FRACTION);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const { height } = sheetScrollMetrics(
    contentHeight == null ? null : contentHeight + PANEL_BORDER,
    maxHeight,
  );

  return (
    <View
      className="w-full"
      style={
        keyboard > 0
          ? {
              transform: [
                { translateY: `min(0px, calc(${bottomGap} - ${SHEET_GAP + keyboard}px))` },
              ],
            }
          : undefined
      }
    >
      <AnimatedView
        className="w-full max-w-xl self-center bg-surface border border-border rounded-4xl overflow-hidden"
        style={{
          borderBottomLeftRadius: bottomRadius,
          borderBottomRightRadius: bottomRadius,
          height,
          maxHeight,
          transitionProperty: 'height',
          transitionDuration: reduceMotion || keyboard > 0 ? 0 : DURATION.swap,
          transitionTimingFunction: EASE_IN_OUT,
        }}
      >
        <ScrollView
          className="flex-1"
          contentContainerClassName={cn(
            'p-6',
            screenCorner != null && 'pb-[max(24px,calc(env(safe-area-inset-bottom,0px)-8px))]',
          )}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={(_width, contentSize) => setContentHeight(Math.ceil(contentSize))}
        >
          <RailFadeColor value="--color-surface">{children}</RailFadeColor>
        </ScrollView>
      </AnimatedView>
    </View>
  );
}

export function Sheet(props: SheetProps) {
  return use(SheetHostContext) ? (
    <SheetHostContext.Provider value={false}>{props.children}</SheetHostContext.Provider>
  ) : (
    <SheetModal {...props} />
  );
}

function SheetModal({ open, onClose, children, autoFocus }: SheetProps) {
  const [mounted, setMounted] = useState(open);
  const reduceMotion = useReducedMotion();
  const screenCorner = useSyncExternalStore(subscribeWindowResize, homeScreenCorner, () => null);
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
        {...(open ? openProps : null)}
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
              className={cn(
                'flex-1 justify-end px-2',
                screenCorner == null ? 'pb-[max(8px,env(safe-area-inset-bottom,0px))]' : 'pb-2',
              )}
              entering={reduceMotion ? fadingIn : panelEntering}
              exiting={reduceMotion ? fadingOut : panelExiting}
            >
              {/* A plain div, not a button: react-native-web's focus trap focuses any
                  element with a tabindex, so a full-screen target would take focus on
                  Tab wrap. The header's Close and Escape cover keyboards. */}
              <div className="absolute inset-0" onClick={onClose} />
              <SheetCloseContext.Provider value={onClose}>
                <SheetTitleIdContext.Provider value={titleId}>
                  <SheetPanel reduceMotion={reduceMotion} screenCorner={screenCorner}>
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
