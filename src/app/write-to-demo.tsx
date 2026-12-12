import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { FieldLabel } from '@/components/field-label';
import Head from '@/components/head';
import { SegmentedControl } from '@/components/segmented-control';
import { ProviderToggleList } from '@/features/write-sheet/provider-picker';
import { useHydrated } from '@/lib/hydrated';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { routes } from '@/lib/routes';
import { anilistQueryKeys } from '@/state/queries/anilist';
import { hardcoverQueryKeys } from '@/state/queries/hardcover';
import { simklQueryKeys } from '@/state/queries/simkl';
import { traktQueryKeys } from '@/state/queries/trakt';

const TARGETS = [Provider.Hardcover, Provider.AniList, Provider.Trakt, Provider.Simkl] as const;

type Accounts = Record<(typeof TARGETS)[number], string>;

const FIXTURES: Record<string, { accounts: Accounts; details: Partial<Accounts> }> = {
  demo: {
    accounts: { hardcover: 'Glptest', anilist: 'glptest', trakt: 'glptest', simkl: 'Gian' },
    details: { anilist: 'Reading', trakt: 'Not tracked' },
  },
  worst: {
    accounts: {
      hardcover: 'aleksandra_wisniewska_kowalczyk_reads',
      anilist: 'KonstantinOberhauser',
      trakt: 'J',
      simkl: 'Đặng Thị Ngọc Hân 👩🏽‍💻 نور الهدى',
    },
    details: {
      hardcover: 'Currently Reading',
      anilist: 'Date changes only in Shinobu',
      simkl: 'Not tracked',
    },
  },
  none: {
    accounts: { hardcover: '', anilist: '', trakt: '', simkl: '' },
    details: { anilist: 'Date changes only in Shinobu' },
  },
};

function seededClient({ hardcover, anilist, trakt, simkl }: Accounts) {
  const client = new QueryClient();
  client.setQueryData(hardcoverQueryKeys.viewer(), { id: 1, username: hardcover });
  client.setQueryData(anilistQueryKeys.viewer(), { id: 1, name: anilist });
  client.setQueryData(traktQueryKeys.viewer(), { username: trakt });
  client.setQueryData(simklQueryKeys.userSettings(), { username: simkl });
  return client;
}

function Preview({ fixture, targets }: { fixture: string; targets: readonly ProviderId[] }) {
  const { accounts, details } = FIXTURES[fixture] ?? FIXTURES.demo!;
  const [client] = useState(() => seededClient(accounts));
  const [selected, setSelected] = useState<readonly ProviderId[]>([Provider.Hardcover]);
  return (
    <QueryClientProvider client={client}>
      <ProviderToggleList
        details={details}
        onSelectAll={() => setSelected(targets)}
        onSelectNone={() => setSelected([])}
        onToggle={(id) =>
          setSelected(
            selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id],
          )
        }
        selectedProviders={selected}
        targets={targets}
      />
    </QueryClientProvider>
  );
}

/** Dev-only stress preview of the "Write to" rows; nothing here writes to a provider. */
export default function WriteToDemo() {
  const { data = 'demo' } = useLocalSearchParams<{ data?: string }>();
  const router = useRouter();
  const hydrated = useHydrated();
  if (!__DEV__) return <Redirect href={routes.home} />;
  return (
    <View className="flex-1 bg-background">
      <Head>
        <title>Write to rows — Shinobu</title>
      </Head>
      <View className="px-4 pt-24">
        <FieldLabel className="mb-2">Write to</FieldLabel>
        {hydrated && (
          <Preview
            fixture={data === 'one' ? 'worst' : data}
            key={data}
            targets={data === 'one' ? TARGETS.slice(0, 1) : TARGETS}
          />
        )}
      </View>
      <View className="absolute bottom-20 left-4 right-4">
        <SegmentedControl
          accessibilityLabel="Preview data"
          onChange={(next) => router.setParams({ data: next })}
          options={[
            { value: 'demo', label: 'Demo' },
            { value: 'worst', label: 'Worst case' },
            { value: 'one', label: 'One' },
            { value: 'none', label: 'No name' },
          ]}
          value={data}
        />
      </View>
    </View>
  );
}
