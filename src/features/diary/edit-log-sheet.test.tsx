import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

import type { ProviderWriteReport } from '@/lib/core/log/fan-out';
import { Provider, type ProviderId } from '@/lib/providers/types';
import type { MergedDiaryEntry, NormalizedMediaItem } from '@/types/media';

import type { LogEditVariables } from './edit-log';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react');

type EditInput = LogEditVariables & { providers: readonly ProviderId[] };

const none = () => null;
const slot = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
let calls: EditInput[] = [];
let online = true;
let userscriptEdits = true;
let safariUrl: string | null = null;
let pendingWrite = Promise.withResolvers<ProviderWriteReport>();
let toasts: Array<{ kind: 'success' | 'error'; title: string; detail?: string }> = [];

mock.module('react-native', () => ({
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, ref }: { children?: ReactNode; ref?: (node: unknown) => void }) => (
    <div ref={ref}>{children}</div>
  ),
}));
mock.module('@/components/button', () => ({
  Button: Object.assign(
    ({
      label,
      loading,
      loadingLabel,
      disabled,
      onPress,
    }: {
      label: string;
      loading?: boolean;
      loadingLabel?: string;
      disabled?: boolean;
      onPress: () => void;
    }) => (
      <button disabled={disabled || loading} onClick={onPress}>
        {loading ? (loadingLabel ?? label) : label}
      </button>
    ),
    { Icon: none },
  ),
}));
mock.module('@/components/field-label', () => ({ FieldLabel: slot }));
mock.module('@/components/like-button', () => ({ LikeButton: none }));
mock.module('@/components/section-enter', () => ({ SectionEnter: slot }));
mock.module('@/components/text-field', () => ({
  TextField: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (text: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      onChange={(event) => onChangeText(event.target.value)}
      value={value}
    />
  ),
}));
mock.module('@/features/log-media/log-confirm-sheet', () => ({
  labels: (providers: readonly ProviderId[]) => providers.join(', '),
}));
mock.module('@/features/log-media/tag-picker', () => ({ TagPicker: none }));
mock.module('@/features/log-media/watched-at-field', () => ({ WatchedAtField: slot }));
mock.module('@/features/write-sheet/provider-picker', () => ({ ProviderToggleList: none }));
mock.module('@/features/write-sheet/write-sheet', () => ({
  WriteSheet: {
    Step: slot,
    Header: slot,
    Title: slot,
    Description: slot,
    Actions: slot,
    Error: ({ children }: { children?: ReactNode }) => <p role="alert">{children}</p>,
    Report: ({ result }: { result?: ProviderWriteReport }) => (
      <div>
        {result?.outcomes.map((outcome) => (
          <p key={outcome.provider}>
            {outcome.status === 'error' ? outcome.message : outcome.status}
          </p>
        ))}
      </div>
    ),
  },
}));
mock.module('@/lib/haptics', () => ({
  haptics: { confirm: none, error: none },
}));
mock.module('@/lib/install-letterboxd-script', () => ({
  installLetterboxdScript: none,
  letterboxdScriptHint: () => '',
}));
mock.module('@/lib/open-external-url', () => ({ openExternalUrl: none }));
mock.module('@/lib/online/use-is-online', () => ({ useIsOnline: () => online }));
mock.module('@/lib/providers/letterboxd/userscript-bridge', () => ({
  useLetterboxdUserscript: () => userscriptEdits,
  useLetterboxdUserscriptUntrusted: () => false,
}));
mock.module('@/lib/safari-handoff', () => ({ safariDetailsUrl: () => safariUrl }));
mock.module('@/lib/toast', () => ({
  toast: {
    success: (title: string, detail?: string) => toasts.push({ kind: 'success', title, detail }),
    error: (title: string, detail?: string) => toasts.push({ kind: 'error', title, detail }),
  },
}));
mock.module('@/state/queries/serializd', () => ({
  useSerializdReviewTagsQuery: () => ({ data: undefined, isPending: false, isSuccess: false }),
}));
mock.module('./use-edit-log', () => ({
  useEditLog: () =>
    useMutation<ProviderWriteReport, Error, EditInput>({
      mutationFn: (input) => {
        calls.push(input);
        return pendingWrite.promise;
      },
    }),
}));

const { EditLogSheet } = await import('./edit-log-sheet');

const item: NormalizedMediaItem = {
  id: 'letterboxd-tuner',
  title: 'The Tuner',
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-12-08T00:00:00.000Z',
  externalIds: { letterboxd: 'tuner', tmdb: 1 },
};

const entry: MergedDiaryEntry = {
  id: 'letterboxd-letterboxd-watch-1621285235',
  providers: [Provider.Simkl, Provider.Letterboxd],
  item,
  sourceIds: [item.id],
  logs: [
    {
      id: 'simkl-1',
      provider: Provider.Simkl,
      watchedAt: '2026-12-08T12:00:00.000Z',
      item,
    },
    {
      id: 'letterboxd-letterboxd-watch-1621285235',
      provider: Provider.Letterboxd,
      watchedAt: '2026-12-08',
      dateOnly: true,
      liked: true,
      item,
    },
  ],
  episodes: [],
  watchedAt: '2026-12-08',
  dateOnly: true,
};

function show(onDone = () => {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <EditLogSheet entry={entry} onBack={none} onDone={onDone} open />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  calls = [];
  online = true;
  toasts = [];
  pendingWrite = Promise.withResolvers<ProviderWriteReport>();
});

test('Try again retries only the failed provider directly and closes when it succeeds', async () => {
  let done = 0;
  const view = show(() => {
    done += 1;
  });

  fireEvent.change(view.getByRole('textbox', { name: 'Tags (letterboxd)' }), {
    target: { value: 'cinema' },
  });
  fireEvent.click(view.getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]?.providers).toEqual([Provider.Letterboxd]);
  expect(calls[0]?.tags).toEqual({ add: ['cinema'], remove: [] });

  await act(async () => {
    pendingWrite.resolve({
      outcomes: [
        {
          provider: Provider.Letterboxd,
          status: 'error',
          message: 'letterboxd: Could not read the Letterboxd log. Nothing was sent.',
        },
      ],
      succeeded: [],
      failed: [Provider.Letterboxd],
      skipped: [],
    });
  });

  await waitFor(() =>
    expect(
      view.getByText('letterboxd: Could not read the Letterboxd log. Nothing was sent.'),
    ).toBeTruthy(),
  );

  pendingWrite = Promise.withResolvers<ProviderWriteReport>();
  fireEvent.click(view.getByRole('button', { name: 'Try again' }));

  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]?.providers).toEqual([Provider.Letterboxd]);
  expect(calls[1]?.tags).toEqual({ add: ['cinema'], remove: [] });
  await waitFor(() => expect(view.getByRole('button', { name: 'Saving…' })).toBeTruthy());

  await act(async () => {
    pendingWrite.resolve({
      outcomes: [{ provider: Provider.Letterboxd, status: 'ok' }],
      succeeded: [Provider.Letterboxd],
      failed: [],
      skipped: [],
    });
  });

  await waitFor(() => expect(done).toBe(1));
  expect(toasts).toEqual([{ kind: 'success', title: 'Log updated', detail: 'Saved to letterboxd.' }]);
});

test('Try again retries the same providers after a thrown error without dropping the report', async () => {
  const view = show();

  fireEvent.change(view.getByRole('textbox', { name: 'Tags (letterboxd)' }), {
    target: { value: 'cinema' },
  });
  fireEvent.click(view.getByRole('button', { name: 'Save' }));

  await act(async () => {
    pendingWrite.reject(new Error('network down'));
  });

  await waitFor(() => expect(view.getByRole('alert').textContent).toBe('Could not save the log.'));

  pendingWrite = Promise.withResolvers<ProviderWriteReport>();
  fireEvent.click(view.getByRole('button', { name: 'Try again' }));

  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]?.providers).toEqual([Provider.Letterboxd]);
  await waitFor(() => expect(view.getByRole('button', { name: 'Saving…' })).toBeTruthy());

  await act(async () => {
    pendingWrite.resolve({
      outcomes: [
        {
          provider: Provider.Letterboxd,
          status: 'error',
          message: 'letterboxd: Could not read the Letterboxd log. Nothing was sent.',
        },
      ],
      succeeded: [],
      failed: [Provider.Letterboxd],
      skipped: [],
    });
  });

  await waitFor(() =>
    expect(
      view.getByText('letterboxd: Could not read the Letterboxd log. Nothing was sent.'),
    ).toBeTruthy(),
  );

  pendingWrite = Promise.withResolvers<ProviderWriteReport>();
  fireEvent.click(view.getByRole('button', { name: 'Try again' }));

  await act(async () => {
    pendingWrite.reject(new Error('network down again'));
  });

  await waitFor(() => expect(view.getByRole('alert').textContent).toBe('Could not save the log.'));
  expect(
    view.getByText('letterboxd: Could not read the Letterboxd log. Nothing was sent.'),
  ).toBeTruthy();

  pendingWrite = Promise.withResolvers<ProviderWriteReport>();
  fireEvent.click(view.getByRole('button', { name: 'Try again' }));

  await waitFor(() => expect(calls).toHaveLength(4));
  expect(calls[3]?.providers).toEqual([Provider.Letterboxd]);
});

test('Offline report hides the retry hint when there is nothing to retry', async () => {
  const view = show();

  fireEvent.change(view.getByRole('textbox', { name: 'Tags (letterboxd)' }), {
    target: { value: 'cinema' },
  });
  fireEvent.click(view.getByRole('button', { name: 'Save' }));

  online = false;
  await act(async () => {
    pendingWrite.resolve({
      outcomes: [{ provider: Provider.Letterboxd, status: 'skipped', reason: 'Already up to date' }],
      succeeded: [],
      failed: [],
      skipped: [Provider.Letterboxd],
    });
  });

  await waitFor(() => expect(view.getByText('skipped')).toBeTruthy());
  expect(view.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(view.queryByText('Edits need a connection. Try again when you are online.')).toBeNull();
});

test('Letterboxd-only logs show script or Safari actions when edits are unavailable', () => {
  const originalOS = process.env.EXPO_OS;
  process.env.EXPO_OS = 'web';
  userscriptEdits = false;
  const onlyLetterboxd = {
    ...entry,
    providers: [Provider.Letterboxd],
    logs: entry.logs.filter((log) => log.provider === Provider.Letterboxd),
  };
  try {
    for (const standalone of [false, true]) {
      safariUrl = standalone ? 'x-safari-https://example.test/diary' : null;
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <EditLogSheet entry={onlyLetterboxd} onBack={none} onDone={none} open />
        </QueryClientProvider>,
      );
      expect(view.getByRole('button', {
        name: standalone ? 'Open in Safari' : 'Install Letterboxd script',
      })).toBeTruthy();
      expect(view.getByRole('button', { name: 'Open on Letterboxd' })).toBeTruthy();
      view.unmount();
    }
  } finally {
    if (originalOS === undefined) delete process.env.EXPO_OS;
    else process.env.EXPO_OS = originalOS;
    userscriptEdits = true;
    safariUrl = null;
  }
});
