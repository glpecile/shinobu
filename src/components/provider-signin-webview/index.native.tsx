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

interface ProviderWebViewProps {
  visible: boolean;
  onClose: () => void;
  title: string;
  uri: string;
}

interface WebViewModalProps extends ProviderWebViewProps {
  injectedJavaScript?: string;
  onLoadEnd?: (view: NitroWebViewType, isCurrent: () => boolean) => void;
  onNavigationStateChange?: (
    state: WebViewNavigationState,
    view: NitroWebViewType,
    isCurrent: () => boolean,
  ) => void;
  onMessage?: (
    event: WebViewMessageEvent,
    view: NitroWebViewType,
    isCurrent: () => boolean,
  ) => void;
}

interface ProviderSigninWebViewProps<T> extends ProviderWebViewProps {
  cookieDomain: string;
  extractSession: (cookies: CookiePair[], userAgent?: string) => T | null;
  onCaptured: (captured: T) => void;
  captureUserAgent?: boolean;
}

function parseUserAgentMessage(event: WebViewMessageEvent, cookieDomain: string): string | null {
  try {
    const host = new URL(event.nativeEvent.url).hostname;
    const domain = new URL(cookieDomain).hostname;
    if (host !== domain && !host.endsWith(`.${domain}`)) return null;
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
      return null;
    return message.value;
  } catch {
    return null;
  }
}

async function readUserAgent(view: NitroWebViewType): Promise<string | undefined> {
  try {
    return await view.evaluateJavaScript('navigator.userAgent');
  } catch {
    return undefined;
  }
}

function WebViewModal({
  visible,
  onClose,
  title,
  uri,
  injectedJavaScript,
  onLoadEnd,
  onNavigationStateChange,
  onMessage,
}: WebViewModalProps) {
  'use no memo';
  const viewRef = useRef<NitroWebViewType | null>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [resetOnUnmount] = useState(() => () => () => {
    viewRef.current = null;
    if (Platform.OS !== 'ios') setCanGoBack(false);
  });
  // oxlint-disable-next-line react/refs
  const [hybridRef] = useState(() =>
    callback((view: NitroWebViewType) => {
      viewRef.current = view;
      setCanGoBack(false);
    }),
  );
  const reduceMotion = useReducedMotion();

  const isCurrent = (view: NitroWebViewType) => () => viewRef.current === view;

  const handleLoadEnd = () => {
    const view = viewRef.current;
    if (view != null) onLoadEnd?.(view, isCurrent(view));
  };

  const handleNavigationStateChange = (state: WebViewNavigationState) => {
    setCanGoBack(state.canGoBack);
    const view = viewRef.current;
    if (view != null) onNavigationStateChange?.(state, view, isCurrent(view));
  };

  const handleMessage = (event: WebViewMessageEvent) => {
    const view = viewRef.current;
    if (view != null) onMessage?.(event, view, isCurrent(view));
  };

  return (
    <Modal
      animationType={reduceMotion ? 'fade' : 'slide'}
      onDismiss={() => setCanGoBack(false)}
      onRequestClose={() => {
        if (Platform.OS === 'android' && canGoBack && viewRef.current != null) {
          viewRef.current.goBack();
          return;
        }
        onClose();
      }}
      presentationStyle="pageSheet"
      visible={visible}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
        <View className="flex-1 bg-background">
          <SafeAreaView edges={['top']}>
            <View className="px-4 py-3 border-b border-border">
              <Sheet.Header className="items-center" onClose={onClose}>
                <View className="flex-row items-center gap-3">
                  <Button
                    className="shrink-0"
                    disabled={!canGoBack}
                    icon={<Button.Icon name="chevron-back" />}
                    iconOnly
                    label="Go back"
                    onPress={() => {
                      viewRef.current?.goBack();
                    }}
                    pressBehavior="immediate"
                    shape="pill"
                    variant="quiet"
                  />
                  <Text
                    className="flex-1 text-foreground font-sans-semibold text-base"
                    numberOfLines={1}
                  >
                    {title}
                  </Text>
                  <Button
                    className="shrink-0"
                    icon={<Button.Icon name="refresh" />}
                    iconOnly
                    label="Reload page"
                    onPress={() => {
                      viewRef.current?.reload();
                    }}
                    shape="pill"
                    variant="quiet"
                  />
                </View>
              </Sheet.Header>
            </View>
          </SafeAreaView>
          {visible && (
            <View className="flex-1" ref={resetOnUnmount}>
              <NitroWebView
                allowsBackForwardNavigationGestures
                injectedJavaScript={injectedJavaScript}
                /* oxlint-disable react/refs */
                onLoadEnd={onLoadEnd != null ? callback(handleLoadEnd) : undefined}
                onNavigationStateChange={callback(handleNavigationStateChange)}
                onMessage={onMessage != null ? callback(handleMessage) : undefined}
                /* oxlint-enable react/refs */
                source={{ uri }}
                style={{ flex: 1 }}
                hybridRef={hybridRef}
              />
            </View>
          )}
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

export function ProviderWebView(props: ProviderWebViewProps) {
  return <WebViewModal {...props} />;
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
  const userAgentRef = useRef<{ view: NitroWebViewType; value: string } | null>(null);
  const capturedView = useRef<NitroWebViewType | null>(null);
  const injectUserAgent = captureUserAgent && Platform.OS === 'ios';

  const tryCapture = async (view: NitroWebViewType, isCurrent: () => boolean) => {
    if (capturedView.current === view) return;
    const capturedUa = userAgentRef.current?.view === view ? userAgentRef.current.value : undefined;
    if (injectUserAgent && capturedUa == null) return;

    const cookies = await view.getCookies(cookieDomain);
    const userAgent =
      captureUserAgent && !injectUserAgent ? await readUserAgent(view) : capturedUa;
    if (!isCurrent() || capturedView.current === view) return;
    const captured = extractSession(cookies, userAgent);
    if (captured == null) return;

    capturedView.current = view;
    onCaptured(captured);
    onClose();
  };

  const onNavigationStateChange = (
    state: WebViewNavigationState,
    view: NitroWebViewType,
    isCurrent: () => boolean,
  ) => {
    if (!state.loading) void tryCapture(view, isCurrent);
  };

  const onMessage = (
    event: WebViewMessageEvent,
    view: NitroWebViewType,
    isCurrent: () => boolean,
  ) => {
    if (!injectUserAgent) return;
    const value = parseUserAgentMessage(event, cookieDomain);
    if (value == null) return;
    userAgentRef.current = { view, value };
    void tryCapture(view, isCurrent);
  };

  return (
    <WebViewModal
      injectedJavaScript={injectUserAgent ? CAPTURE_USER_AGENT_SCRIPT : undefined}
      onClose={onClose}
      onLoadEnd={(view, isCurrent) => void tryCapture(view, isCurrent)}
      onMessage={injectUserAgent ? onMessage : undefined}
      onNavigationStateChange={onNavigationStateChange}
      title={title}
      uri={uri}
      visible={visible}
    />
  );
}
