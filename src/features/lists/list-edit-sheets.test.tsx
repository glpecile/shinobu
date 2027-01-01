import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

import { Provider } from '@/lib/providers/types';
import type { ListDeleteTarget } from '@/state/queries/list-membership';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react');

const none = () => null;
const slot = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
let write = Promise.withResolvers<void>();
mock.module('react-native', () => ({ View: slot }));
let focused = true;
const back = mock(() => {});
mock.module('expo-router', () => ({
  useRouter: () => ({ canGoBack: () => true, back }),
  useNavigation: () => ({ isFocused: () => focused }),
}));
mock.module('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 800 }) }));
mock.module('@/components/button', () => ({
  Button: Object.assign(
    ({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress: () => void }) => (
      <button disabled={disabled} onClick={onPress}>
        {label}
      </button>
    ),
    { Icon: none },
  ),
}));
mock.module('@/components/sheet', () => ({
  Sheet: ({
    open,
    onClose,
    children,
  }: {
    open: boolean;
    onClose: () => void;
    children: ReactNode;
  }) =>
    open && (
      <div role="dialog">
        <button onClick={onClose}>Close</button>
        {children}
      </div>
    ),
}));
mock.module('@/components/text-field', () => ({
  TextField: (props: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (text: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      onChange={(event) => props.onChangeText(event.target.value)}
      value={props.value}
    />
  ),
}));
mock.module('@/components/tooltip', () => ({ Tooltip: slot }));
mock.module('@/features/write-sheet/write-sheet', () => ({
  WriteSheet: {
    Step: slot,
    Header: slot,
    Title: slot,
    Description: slot,
    Actions: slot,
    Error: ({ children }: { children: ReactNode }) => <p role="alert">{children}</p>,
  },
}));
mock.module('@/lib/haptics', () => ({
  haptics: { confirm: none, destructive: none, error: none },
}));
mock.module('@/lib/install-letterboxd-script', () => ({
  installLetterboxdScript: none,
  letterboxdScriptHint: none,
}));
mock.module('@/lib/open-external-url', () => ({ openExternalUrl: none }));
mock.module('@/lib/providers/letterboxd/userscript-bridge', () => ({
  useLetterboxdUserscript: () => false,
  useLetterboxdUserscriptUntrusted: () => false,
}));
mock.module('@/lib/providers/registry', () => ({
  PROVIDERS: { hardcover: { label: 'Hardcover' } },
}));
mock.module('@/lib/routes', () => ({ routes: {} }));
const toastError = mock(() => {});
mock.module('@/lib/toast', () => ({ toast: { success: none, error: toastError } }));
const useFakeWrite = () => useMutation({ mutationFn: (_input: unknown) => write.promise });
mock.module('@/state/queries/list-membership', () => ({
  useRenameList: useFakeWrite,
  useDeleteList: useFakeWrite,
}));
mock.module('@/state/session/letterboxd', () => ({ useHasLetterboxdWriteSession: () => false }));
mock.module('./list-header', () => ({ ToolbarIcon: slot }));
const { RenameList } = await import('./rename-list');
const { DeleteList } = await import('./delete-list');

const target: ListDeleteTarget = {
  provider: Provider.Hardcover,
  id: '1',
  username: 'reader',
  title: 'Saved name',
  url: 'https://hardcover.app/@reader/lists/saved-name',
};

function show(ui: ReactNode) {
  return render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  cleanup();
  focused = true;
  write = Promise.withResolvers<void>();
});

test('a failed rename or delete reopens the closed sheet with the error, keeping the typed text', async () => {
  const view = show(<RenameList description="Saved description" target={target} />);
  const field = (name: string) => view.getByRole('textbox', { name }) as HTMLInputElement;
  const press = (name: string) => fireEvent.click(view.getByRole('button', { name }));

  press('Edit');
  fireEvent.change(field('Name'), { target: { value: 'Typed name' } });
  fireEvent.change(field('Description'), { target: { value: 'Typed description' } });
  press('Save list');
  press('Close');
  expect(view.queryByRole('dialog')).toBeNull();

  await act(async () => write.reject(new Error('Hardcover is down')));
  await waitFor(() => expect(view.getByRole('alert').textContent).toBe('Hardcover is down'));
  expect(field('Name').value).toBe('Typed name');
  expect(field('Description').value).toBe('Typed description');

  press('Close');
  press('Edit');
  expect(view.queryByRole('alert')).toBeNull();
  expect(field('Name').value).toBe('Saved name');
  expect(field('Description').value).toBe('Saved description');

  cleanup();
  write = Promise.withResolvers<void>();
  const deleting = show(<DeleteList target={target} />);
  const pressDelete = (name: string) => fireEvent.click(deleting.getByRole('button', { name }));

  pressDelete('Delete');
  pressDelete('Delete list');
  pressDelete('Close');
  expect(deleting.queryByRole('dialog')).toBeNull();

  await act(async () => write.reject(new Error('Hardcover is down')));
  await waitFor(() => expect(deleting.getByRole('alert').textContent).toBe('Hardcover is down'));
});

test('a delete goes back only from the list, and a failure after leaving shows a toast', async () => {
  const start = () => {
    const view = show(<DeleteList target={target} />);
    fireEvent.click(view.getByRole('button', { name: 'Delete' }));
    fireEvent.click(view.getByRole('button', { name: 'Delete list' }));
    return view;
  };
  start();
  await act(async () => write.resolve());
  await waitFor(() => expect(back).toHaveBeenCalledTimes(1));

  cleanup();
  write = Promise.withResolvers<void>();
  start();
  focused = false;
  await act(async () => write.resolve());
  expect(back).toHaveBeenCalledTimes(1);
  expect(toastError).not.toHaveBeenCalled();

  cleanup();
  write = Promise.withResolvers<void>();
  const left = start();
  left.unmount();
  await act(async () => write.reject(new Error('Hardcover is down')));
  await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
});
