import Ionicons from '@react-native-vector-icons/ionicons/static';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { Modal, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { AnimatedView } from '@/components/animated-view';
import { Image } from '@/components/image';
import { useLightbox, useLightboxControls } from '@/components/lightbox/state';
import { PresstableOpacity } from '@/components/presstable';
import { RoundIconButton } from '@/components/round-icon-button';
import { EASE_OUT, fadeIn, fadeOut } from '@/lib/motion';
import { useThemeColor } from '@/lib/theme-color';

const ENTER_MS = 260;
const EXIT_MS = 200;

const surfaceIn = fadeIn(ENTER_MS);
const surfaceOut = fadeOut(EXIT_MS);
const closeIn = fadeIn(200).delay(120);

const imageScale = {
  '0%': { transform: [{ scale: 0.96 }] },
  '100%': { transform: [{ scale: 1 }] },
};

export function Lightbox() {
  const { activeLightbox } = useLightbox();
  const { closeLightbox } = useLightboxControls();
  const foreground = useThemeColor('--color-foreground');
  const reduceMotion = useReducedMotion();

  const [shown, setShown] = useState(activeLightbox);
  if (activeLightbox != null && activeLightbox !== shown) setShown(activeLightbox);
  // The Modal stays mounted until the exit fade ends, so the closing views have a parent.
  const backdropOut = fadeOut(EXIT_MS).withCallback(() => scheduleOnRN(setShown, null));

  const closedByPopRef = useRef(false);
  useEffect(() => {
    if (activeLightbox == null) return;
    closedByPopRef.current = false;
    history.pushState({ lightbox: true }, '');

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeLightbox();
    };
    const onPopState = () => {
      closedByPopRef.current = true;
      closeLightbox();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('popstate', onPopState);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onPopState);
      const state = history.state as { lightbox?: boolean } | null;
      if (!closedByPopRef.current && state?.lightbox) history.back();
    };
  }, [activeLightbox, closeLightbox]);

  if (shown == null) return null;

  const image = shown.images[shown.index];
  const visible = activeLightbox != null && image != null;

  return (
    <Modal animationType="none" onRequestClose={closeLightbox} transparent visible>
      <View className="flex-1">
        {visible && (
          <>
            <PresstableOpacity
              accessibilityLabel="Close image viewer"
              className="absolute inset-0"
              onPress={closeLightbox}
            />
            <AnimatedView
              className="absolute inset-0 bg-black"
              entering={surfaceIn}
              exiting={backdropOut}
              style={{ pointerEvents: 'none' }}
            />
          </>
        )}
        {/* The scale runs on a layer that outlives the image's exit. On the fading view it
            would share `animation-name` with the layout animation, and the exit clone would
            keep the scaled size (docs/solutions/reanimated-web-keyframe-pins-position.md). */}
        <AnimatedView
          className="absolute inset-0"
          style={{
            pointerEvents: 'none',
            animationName: reduceMotion ? undefined : imageScale,
            animationDuration: `${ENTER_MS}ms`,
            animationTimingFunction: EASE_OUT,
          }}
        >
          {visible && (
            // Reanimated plays `exiting` only on the outermost removed view.
            <AnimatedView
              className="absolute inset-0 items-center justify-center p-4"
              entering={surfaceIn}
              exiting={surfaceOut}
              style={{ pointerEvents: 'none' }}
            >
              <View className={image.type === 'image' ? 'size-full' : ''}>
                {image.type === 'image' ? (
                  <Image
                    alt={image.alt}
                    className="size-full"
                    contentFit="contain"
                    source={{ uri: image.uri }}
                  />
                ) : (
                  // Raw <img> so width/height can use CSS viewport units.
                  <img alt={image.alt ?? ''} src={image.uri} style={avatarStyle(image.type)} />
                )}
              </View>
            </AnimatedView>
          )}
        </AnimatedView>
        {visible && (
          <AnimatedView className="absolute top-6 right-6" entering={closeIn} exiting={surfaceOut}>
            <RoundIconButton
              icon={<Ionicons color={foreground} name="close" size={22} />}
              label="Close image viewer"
              onPress={closeLightbox}
            />
          </AnimatedView>
        )}
      </View>
    </Modal>
  );
}

function avatarStyle(type: 'circle-avi' | 'rect-avi') {
  const size = 'min(400px, 90vw, 90vh)';
  return {
    width: size,
    height: size,
    objectFit: 'cover',
    borderRadius: type === 'circle-avi' ? '50%' : '10%',
  } as CSSProperties;
}
