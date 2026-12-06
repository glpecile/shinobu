import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());

const { render } = await import('@testing-library/react');

type MockWebViewProps = {
  hybridRef?: {
    f: (view: { getCookies: (domain: string) => Promise<unknown[]>; reload: () => void }) => void;
  };
  onLoadEnd?: { f: () => void };
  onMessage?: { f: (event: { nativeEvent: { url: string; data: string } }) => void };
};

let latestProps: MockWebViewProps | null = null;
let hybridRefIdentities: unknown[] = [];

mock.module('react-native', () => ({
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Platform: { OS: 'ios' },
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  View: ({ children, ref }: { children?: ReactNode; ref?: (node: unknown) => void }) => (
    <div ref={ref}>{children}</div>
  ),
}));
mock.module('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
mock.module('react-native-reanimated', () => ({
  useReducedMotion: () => false,
}));
mock.module('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
mock.module('nitro-webview', () => ({
  callback: <F,>(f: F) => ({ f }),
  NitroWebView: (props: MockWebViewProps) => {
    latestProps = props;
    hybridRefIdentities.push(props.hybridRef);
    return null;
  },
}));
mock.module('@/components/button', () => ({
  Button: Object.assign(
    ({ label, onPress }: { label: string; onPress: () => void }) => (
      <button onClick={onPress}>{label}</button>
    ),
    { Icon: () => null },
  ),
}));
mock.module('@/components/sheet', () => ({
  Sheet: {
    Header: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  },
}));

const { ProviderSigninWebView } = await import('./index.native');

beforeEach(() => {
  latestProps = null;
  hybridRefIdentities = [];
});

test('re-rendering while open keeps hybridRef stable and completes in-flight iOS capture', async () => {
  const cookies = Promise.withResolvers<Array<{ name: string; value: string }>>();
  const nativeView = { getCookies: () => cookies.promise, reload: () => {} };
  const captured: Array<{ token: string; userAgent?: string }> = [];
  let closed = 0;

  const props = {
    visible: true,
    onClose: () => {
      closed += 1;
    },
    title: 'Sign in',
    uri: 'https://example.com/sign-in',
    cookieDomain: 'https://example.com',
    captureUserAgent: true,
    extractSession: (list: Array<{ name: string; value: string }>, userAgent?: string) => {
      const token = list.find((c) => c.name === 'sid')?.value;
      return token ? { token, userAgent } : null;
    },
    onCaptured: (value: { token: string; userAgent?: string }) => captured.push(value),
  };

  const view = render(<ProviderSigninWebView {...props} />);
  try {
    latestProps!.hybridRef!.f(nativeView);
    latestProps!.onMessage!.f({
      nativeEvent: {
        url: 'https://example.com/sign-in',
        data: JSON.stringify({ type: 'shinobu-user-agent', value: 'ShinobuTestUA' }),
      },
    });

    view.rerender(<ProviderSigninWebView {...props} title="Sign in (updated)" />);
    expect(hybridRefIdentities[0]).toBe(hybridRefIdentities[1]);

    cookies.resolve([{ name: 'sid', value: 'abc' }]);
    await Promise.resolve();
    await Promise.resolve();

    expect(captured).toEqual([{ token: 'abc', userAgent: 'ShinobuTestUA' }]);
    expect(closed).toBe(1);
  } finally {
    cookies.resolve([]);
    view.unmount();
  }
});

test('closing or unmounting during getCookies drops the capture', async () => {
  for (const dismiss of ['close', 'unmount'] as const) {
    const cookies = Promise.withResolvers<Array<{ name: string; value: string }>>();
    const nativeView = { getCookies: () => cookies.promise, reload: () => {} };
    const captured: string[] = [];

    const props = {
      visible: true,
      onClose: () => {},
      title: 'Sign in',
      uri: 'https://example.com/sign-in',
      cookieDomain: 'https://example.com',
      extractSession: (list: Array<{ name: string; value: string }>) => list[0]?.value ?? null,
      onCaptured: (value: string) => captured.push(value),
    };

    const view = render(<ProviderSigninWebView {...props} />);
    try {
      latestProps!.hybridRef!.f(nativeView);
      latestProps!.onLoadEnd!.f();

      if (dismiss === 'close') {
        view.rerender(<ProviderSigninWebView {...props} visible={false} />);
      } else {
        view.unmount();
      }

      cookies.resolve([{ name: 'sid', value: 'late' }]);
      await Promise.resolve();
      await Promise.resolve();

      expect(captured).toEqual([]);
    } finally {
      cookies.resolve([]);
      view.unmount();
    }
  }
});
