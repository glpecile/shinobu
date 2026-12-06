import { useRef, useState } from 'react';
// oxlint-disable-next-line no-restricted-imports
import { Modal, Platform, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useReducedMotion } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  NitroWebView,
  callback,
  type NitroWebViewType,
  type WebViewMessageEvent,
  type WebViewNavigationState,
} from 'nitro-webview';

import { Button } from '@/components/button';
import { Sheet } from '@/components/sheet';

// Page-load injection avoids Nitro's off-main-thread iOS evaluateJavaScript call.
const CAPTURE_USER_AGENT_SCRIPT = `
  window.ReactNativeWebView.postMessage(JSON.stringify({
    type: 'shinobu-user-agent',
    value: navigator.userAgent
  }));
  true;
`;

export interface CookiePair {
  name: string;
  value: string;
}

type SigninSession =
  | { kind: 'idle' }
  | { kind: 'open'; view: NitroWebViewType; userAgent?: string }
  | { kind: 'captured' };

interface ProviderSigninWebViewProps<T> {
  visible: boolean;
  onClose: () => void;
  title: string;
  uri: string;
  cookieDomain: string;
  extractSession: (cookies: CookiePair[], userAgent?: string) => T | null;
  onCaptured: (captured: T) => void;
  captureUserAgent?: boolean;
}

export function ProviderSigninWebView<T>({
  visible,
  onClose,
  title,
  uri,
  cookieDomain,
  extractSession,
  onCaptured,
  captureUserAgent = false,
}: ProviderSigninWebViewProps<T>) {
  // Nitro's `callback()` wraps handlers that read refs while rendering, which
  // React Compiler rejects. A sign-in sheet opened once gains nothing from memo.
  'use no memo';
  const session = useRef<SigninSession>({ kind: 'idle' });
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (!visible) session.current = { kind: 'idle' };
  }
  const reduceMotion = useReducedMotion();
  const injectUserAgent = captureUserAgent && Platform.OS === 'ios';

  const tryCapture = async () => {
    const open = session.current;
    if (open.kind !== 'open') return;
    if (injectUserAgent && open.userAgent == null) return;

    const cookies = await open.view.getCookies(cookieDomain);
    let userAgent = open.userAgent;
    if (captureUserAgent && !injectUserAgent) {
      try {
        userAgent = await open.view.evaluateJavaScript('navigator.userAgent');
      } catch {
        userAgent = undefined;
      }
    }
    if (session.current !== open) return;
    const captured = extractSession(cookies, userAgent);
    if (captured == null) return;

    session.current = { kind: 'captured' };
    onCaptured(captured);
    onClose();
  };

  const onNavigationStateChange = (state: WebViewNavigationState) => {
    if (!state.loading) void tryCapture();
  };

  const onMessage = (event: WebViewMessageEvent) => {
    if (!injectUserAgent) return;
    try {
      const host = new URL(event.nativeEvent.url).hostname;
      const domain = new URL(cookieDomain).hostname;
      if (host !== domain && !host.endsWith(`.${domain}`)) return;
      const message: unknown = JSON.parse(event.nativeEvent.data);
      if (
        message == null ||
        typeof message !== 'object' ||
        !('type' in message) ||
        message.type !== 'shinobu-user-agent' ||
        !('value' in message) ||
        typeof message.value !== 'string' ||
        message.value.trim() === ''
      )
        return;
      if (session.current.kind === 'open') session.current.userAgent = message.value;
    } catch {
      return;
    }
    void tryCapture();
  };

  return (
    <Modal
      animationType={reduceMotion ? 'fade' : 'slide'}
      onRequestClose={onClose}
      presentationStyle="pageSheet"
      visible={visible}
    >
      {/* Modal has a separate native hierarchy: its close button needs its own
          gesture root. */}
      {/* Plain `style`, no className — uniwind drops className on third-party
          components on native
          (docs/solutions/uniwind-classname-third-party-components.md). */}
      <GestureHandlerRootView style={{ flex: 1 }}>
        <View className="flex-1 bg-background">
          {/* Insets come from the modal's own window, not the app root's: an
              iOS pageSheet card already starts below the status bar, but iPad
              Slide Over presents it full screen. */}
          <SafeAreaView edges={['top']}>
            <View className="px-4 py-3 border-b border-border">
              <Sheet.Header className="items-center" onClose={onClose}>
                <View className="flex-row items-center gap-3">
                  <Text className="flex-1 text-foreground font-sans-semibold text-base">
                    {title}
                  </Text>
                  <Button
                    className="shrink-0"
                    icon={<Button.Icon name="refresh" />}
                    iconOnly
                    label="Reload page"
                    onPress={() => {
                      if (session.current.kind === 'open') session.current.view.reload();
                    }}
                    shape="pill"
                    variant="quiet"
                  />
                </View>
              </Sheet.Header>
            </View>
          </SafeAreaView>
          {visible && (
            <NitroWebView
              injectedJavaScript={injectUserAgent ? CAPTURE_USER_AGENT_SCRIPT : undefined}
              onLoadEnd={callback(() => void tryCapture())}
              onNavigationStateChange={callback(onNavigationStateChange)}
              onMessage={injectUserAgent ? callback(onMessage) : undefined}
              source={{ uri }}
              style={{ flex: 1 }}
              hybridRef={callback((view) => {
                session.current = { kind: 'open', view };
              })}
            />
          )}
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}
