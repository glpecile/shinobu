import { useRouter } from 'expo-router';
import { View } from 'react-native';

import { Button } from '@/components/button';
import { CenteredNotice } from '@/components/centered-notice';
import Head from '@/components/head';
import { useHydrated } from '@/lib/hydrated';
import { routes } from '@/lib/routes';

/** The static export is the shell of every dynamic route. It holds no notice. */
export default function NotFoundRoute() {
  const router = useRouter();
  const hydrated = useHydrated();
  if (!hydrated) return <View className="flex-1 bg-background" />;
  return (
    <View className="flex-1 bg-background">
      <Head>
        <title>Page not found — Shinobu</title>
      </Head>
      <CenteredNotice>
        <CenteredNotice.Glyph>忍</CenteredNotice.Glyph>
        <CenteredNotice.Title level={1}>Page not found</CenteredNotice.Title>
        <CenteredNotice.Body>Nothing lives at this address. Check the link, or go home.</CenteredNotice.Body>
        <CenteredNotice.Action
          icon={<Button.Icon name="home-outline" />}
          label="Go home"
          onPress={() => router.replace(routes.home)}
        />
      </CenteredNotice>
    </View>
  );
}
