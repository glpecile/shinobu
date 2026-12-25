import { View } from 'react-native';
import { useEffect, useState } from 'react';
import { NitroWebView, callback } from 'nitro-webview';

import { ProviderWebView } from '@/components/provider-signin-webview';
import { LETTERBOXD_BASE_URL } from '@/lib/providers/letterboxd/config';
import {
  handleLetterboxdMessage,
  registerLetterboxdWebView,
} from '@/lib/providers/letterboxd/webview-bridge';
import { useHasLetterboxdWriteSession } from '@/state/session/letterboxd';

/**
 * Runs Letterboxd writes inside a WebView sharing the native login cookie
 * store; replayed cookies land as signed-out at the origin.
 */
export function LetterboxdWriteBridge() {
  const hasSession = useHasLetterboxdWriteSession();
  return hasSession ? <ConnectedWriteBridge /> : null;
}

function ConnectedWriteBridge() {
  const [pages, setPages] = useState<Array<{ id: string; path: string; script: string }>>([]);
  const [shownUrl, setShownUrl] = useState<string | null>(null);

  useEffect(() => {
    registerLetterboxdWebView({
      loadPage: (id, path, script) => setPages((current) => [...current, { id, path, script }]),
      unloadPage: (id) => setPages((current) => current.filter((page) => page.id !== id)),
      showPage: setShownUrl,
    });
    return () => registerLetterboxdWebView(null);
  }, []);

  return (
    <>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          pointerEvents: 'none',
          position: 'absolute',
          width: 1,
          height: 1,
          opacity: 0,
          left: -9999,
        }}
      >
        {pages.map((page) => (
          <NitroWebView
            key={page.id}
            injectedJavaScriptBeforeContentLoaded={page.script}
            onMessage={callback((event) => handleLetterboxdMessage(event.nativeEvent.data))}
            source={{ uri: `${LETTERBOXD_BASE_URL}${page.path}` }}
            style={{ width: 1, height: 1 }}
          />
        ))}
      </View>
      <ProviderWebView
        onClose={() => setShownUrl(null)}
        title="Letterboxd"
        uri={shownUrl ?? LETTERBOXD_BASE_URL}
        visible={shownUrl !== null}
      />
    </>
  );
}
