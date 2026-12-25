import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());

const { act, fireEvent, render } = await import('@testing-library/react');

type MockWebViewProps = {
  allowsBackForwardNavigationGestures?: boolean;
  hybridRef?: {
    f: (view: {
      getCookies: (domain: string) => Promise<unknown[]>;
      goBack: () => void;
      reload: () => void;
    }) => void;
  };
  onLoadEnd?: { f: () => void };
  onNavigationStateChange?: {
    f: (state: {
      url: string;
      title: string;
      loading: boolean;
      canGoBack: boolean;
      canGoForward: boolean;
    }) => void;
  };
  onMessage?: { f: (event: { nativeEvent: { url: string; data: string } }) => void };
};

let latestProps: MockWebViewProps | null = null;
let latestDismiss: (() => void) | null = null;
let latestRequestClose: (() => void) | null = null;
let hybridRefIdentities: unknown[] = [];
const platform = { OS: 'ios' as 'ios' | 'android' };

mock.module('react-native', () => ({
  Modal: ({
    children,
    onDismiss,
    onRequestClose,
  }: {
    children: ReactNode;
    onDismiss?: () => void;
    onRequestClose?: () => void;
  }) => {
    latestDismiss = onDismiss ?? null;
    latestRequestClose = onRequestClose ?? null;
    return <div>{children}</div>;
  },
  Platform: platform,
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
    ({ disabled, label, onPress }: { disabled?: boolean; label: string; onPress: () => void }) => (
      <button disabled={disabled} onClick={onPress}>
        {label}
      </button>
    ),
    { Icon: () => null },
  ),
}));
mock.module('@/components/sheet', () => ({
  Sheet: {
    Header: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  },
}));

const { ProviderSigninWebView, ProviderWebView } = await import('./index.native');

beforeEach(() => {
  platform.OS = 'ios';
  latestProps = null;
  latestDismiss = null;
  latestRequestClose = null;
  hybridRefIdentities = [];
});

test('re-rendering while open keeps hybridRef stable and completes in-flight iOS capture', async () => {
  const cookies = Promise.withResolvers<Array<{ name: string; value: string }>>();
  const nativeView = { getCookies: () => cookies.promise, goBack: () => {}, reload: () => {} };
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
    const nativeView = { getCookies: () => cookies.promise, goBack: () => {}, reload: () => {} };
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

test('ProviderWebView navigates back, skips cookie reads, and keeps iOS swipe-down dismissal', () => {
  let cookieReads = 0;
  let backCalls = 0;
  let closes = 0;
  const nativeView = {
    getCookies: async () => {
      cookieReads += 1;
      return [];
    },
    goBack: () => {
      backCalls += 1;
    },
    reload: () => {},
  };

  const view = render(
    <ProviderWebView
      onClose={() => {
        closes += 1;
      }}
      title="Letterboxd"
      uri="https://letterboxd.com/jack/list/classics/"
      visible
    />,
  );
  try {
    expect(latestProps?.allowsBackForwardNavigationGestures).toBe(true);
    expect(latestProps?.onLoadEnd).toBeUndefined();
    expect(latestProps?.onMessage).toBeUndefined();

    act(() => {
      latestProps!.hybridRef!.f(nativeView);
    });
    const backButton = view.getByText('Go back') as HTMLButtonElement;
    expect(backButton.disabled).toBe(true);

    act(() => {
      latestProps!.onNavigationStateChange!.f({
        url: 'https://letterboxd.com/jack/list/classics/edit/',
        title: 'Edit',
        loading: false,
        canGoBack: true,
        canGoForward: false,
      });
    });
    expect(cookieReads).toBe(0);
    expect(backButton.disabled).toBe(false);

    fireEvent.click(backButton);
    expect(backCalls).toBe(1);

    latestRequestClose?.();
    expect(backCalls).toBe(1);
    expect(closes).toBe(1);

    platform.OS = 'android';
    latestRequestClose?.();
    expect(backCalls).toBe(2);
    expect(closes).toBe(1);

    act(() => {
      latestProps!.onNavigationStateChange!.f({
        url: 'https://letterboxd.com/jack/list/classics/',
        title: 'Classics',
        loading: false,
        canGoBack: false,
        canGoForward: true,
      });
    });
    expect(backButton.disabled).toBe(true);

    latestRequestClose?.();
    expect(closes).toBe(2);

    platform.OS = 'ios';
    act(() => {
      latestProps!.onNavigationStateChange!.f({
        url: 'https://letterboxd.com/film/alien/',
        title: 'Alien',
        loading: false,
        canGoBack: true,
        canGoForward: false,
      });
    });
    expect(backButton.disabled).toBe(false);

    view.rerender(
      <ProviderWebView
        onClose={() => {
          closes += 1;
        }}
        title="Letterboxd"
        uri="https://letterboxd.com/jack/list/classics/"
        visible={false}
      />,
    );
    expect(backButton.disabled).toBe(false);

    act(() => {
      latestDismiss?.();
    });
    expect(backButton.disabled).toBe(true);
  } finally {
    view.unmount();
  }
});
