import { useQueryErrorResetBoundary } from '@tanstack/react-query';
import { Suspense, type ReactNode } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { View } from 'react-native';

import { GestureScrollView } from '@/components/animated-view';
import { Button } from '@/components/button';
import { CenteredNotice } from '@/components/centered-notice';
import { ConnectHardcoverButton } from '@/components/connect-hardcover-button';
import Head from '@/components/head';
import { usePushRoute } from '@/lib/navigation';
import { PROVIDERS } from '@/lib/providers/registry';
import { Provider } from '@/lib/providers/types';
import { routes } from '@/lib/routes';
import { useHardcoverListsPrompt } from './hardcover-lists-prompt';
import { InstallScriptButton, useLetterboxdBlocked } from './letterboxd-blocked';
import { ListsHeader, ProviderListLink } from './list-header';
import type { ListSummary } from './list-summary';

function loadErrorBody(provider: ListSummary['provider']) {
  switch (provider) {
    case Provider.Letterboxd:
      return 'Letterboxd may be blocking this page. Try again later or open it on Letterboxd. Private or deleted lists aren’t available here.';
    case Provider.Serializd:
      return 'The list may be private, unavailable, or your Serializd session may need reconnecting.';
    case Provider.Hardcover:
      return 'The list may be private or deleted, or Hardcover may be unavailable. Try again later.';
  }
}

export function ListsLoadError({
  provider,
  url,
  index = false,
  blocked = false,
  retrying = false,
  title = 'List',
  shareHref,
  onRetry,
}: {
  provider: ListSummary['provider'];
  url: string;
  index?: boolean;
  /** Cloudflare challenged the read of a Letterboxd list index. */
  blocked?: boolean;
  retrying?: boolean;
  title?: string;
  shareHref?: string;
  onRetry: () => unknown;
}) {
  const { body, canInstall } = useLetterboxdBlocked('your lists');
  const notice = (
    <CenteredNotice className={blocked ? 'flex-none my-auto' : undefined}>
      <CenteredNotice.Icon name="list-outline" />
      <CenteredNotice.Title>
        Couldn’t load {index ? 'your lists' : 'this list'}
      </CenteredNotice.Title>
      <CenteredNotice.Body>{blocked ? body : loadErrorBody(provider)}</CenteredNotice.Body>
      <View className="mt-6 max-w-full items-center gap-3">
        <Button
          icon={<Button.Icon name="refresh" />}
          label="Try again"
          loading={retrying}
          onPress={() => void onRetry()}
        />
        {blocked && canInstall && <InstallScriptButton />}
        {!index && <ProviderListLink provider={provider} url={url} />}
      </View>
    </CenteredNotice>
  );
  return (
    <>
      {!index && <ListsHeader provider={provider} shareHref={shareHref} title={title} />}
      {blocked ? (
        <GestureScrollView contentContainerClassName="grow py-4">{notice}</GestureScrollView>
      ) : (
        notice
      )}
    </>
  );
}

export function ListsPage({
  provider,
  title = 'List',
  url,
  shareHref,
  index = false,
  embedded = false,
  unavailable = 'invalid',
  children,
  fallback,
  contentKey,
}: {
  provider: ListSummary['provider'];
  title?: string;
  url: string | null;
  shareHref?: string;
  index?: boolean;
  embedded?: boolean;
  unavailable?: 'invalid' | 'connect' | 'reconnect';
  children?: ReactNode;
  fallback?: ReactNode;
  contentKey?: string;
}) {
  const { reset } = useQueryErrorResetBoundary();
  const pushRoute = usePushRoute();
  const label = PROVIDERS[provider].label;
  const prompt = useHardcoverListsPrompt();
  return (
    <View className="flex-1 bg-background">
      {!embedded && (
        <Head>
          <title>{`${title} — Shinobu`}</title>
        </Head>
      )}
      {index && !embedded && <ListsHeader morphTitle provider={provider} title={title} />}
      {url == null ? (
        <>
          {!index && <ListsHeader provider={provider} title={title} />}
          {unavailable === 'reconnect' ? (
            <CenteredNotice>
              <CenteredNotice.Icon name="list-outline" />
              <CenteredNotice.Title>{prompt.title}</CenteredNotice.Title>
              <CenteredNotice.Body>{prompt.body}</CenteredNotice.Body>
              <View className="mt-6 w-full max-w-xs">
                <ConnectHardcoverButton />
              </View>
            </CenteredNotice>
          ) : (
            <CenteredNotice>
              <CenteredNotice.Icon name="list-outline" />
              <CenteredNotice.Title>
                {unavailable === 'connect' ? `Connect ${label}` : 'Invalid list link'}
              </CenteredNotice.Title>
              <CenteredNotice.Body>
                {unavailable === 'connect'
                  ? `Connect ${label} to browse your created and liked lists.`
                  : `This link doesn’t identify a ${label} list page.`}
              </CenteredNotice.Body>
              <CenteredNotice.Action
                icon={
                  <Button.Icon name={unavailable === 'connect' ? 'link-outline' : 'home-outline'} />
                }
                label={unavailable === 'connect' ? `Connect ${label}` : 'Go home'}
                onPress={() => pushRoute(unavailable === 'connect' ? routes.settings : routes.home)}
              />
            </CenteredNotice>
          )}
        </>
      ) : (
        <ErrorBoundary
          key={contentKey ?? url}
          onReset={reset}
          fallbackRender={({ resetErrorBoundary }) => (
            <ListsLoadError
              index={index}
              onRetry={resetErrorBoundary}
              provider={provider}
              shareHref={shareHref}
              title={title}
              url={url}
            />
          )}
        >
          <Suspense fallback={fallback}>{children}</Suspense>
        </ErrorBoundary>
      )}
    </View>
  );
}
