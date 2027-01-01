import { type ComponentType, lazy, Suspense, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';

import { Sheet } from '@/components/sheet';
import { SheetHeader } from '@/components/sheet-header';
import { isStaleBundleError, reloadOnStaleBundle } from '@/lib/stale-bundle';
import { toast } from '@/lib/toast';

const PENDING_DELAY_MS = 500;

/** Web only. Loads a chunk on the page's first hover, touch or focus. */
export function preloadOnFirstInput(load: () => Promise<unknown>) {
  if (typeof document === 'undefined') return;
  for (const type of ['pointerover', 'focusin']) {
    document.addEventListener(type, () => void load().catch(() => {}), { once: true });
  }
}

function PendingSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet onClose={onClose} open={open}>
      <SheetHeader>
        <SheetHeader.Content>
          <SheetHeader.Title>Loading…</SheetHeader.Title>
        </SheetHeader.Content>
      </SheetHeader>
    </Sheet>
  );
}

/**
 * Web only. A sheet in its own chunk, which loads on the page's first hover, touch or focus.
 * If the chunk does not load, the sheet closes with a toast, and the next open loads it again.
 */
export function lazySheet<Props extends { open: boolean; onClose: () => void }>(
  load: () => Promise<ComponentType<Props>>,
) {
  let loaded: ComponentType<Props> | undefined;
  const loadContent = async () => (loaded = await load());
  preloadOnFirstInput(loadContent);
  const createChunk = () => ({
    Content: loaded ?? lazy(async () => ({ default: await loadContent() })),
    Pending: lazy(async () => {
      await new Promise((resolve) => setTimeout(resolve, PENDING_DELAY_MS));
      return { default: PendingSheet };
    }),
  });

  return function LazySheet(props: Props) {
    const { open, onClose } = props;
    const [chunk, setChunk] = useState(() => (open ? createChunk() : null));
    if (open && chunk == null) setChunk(createChunk());
    if (chunk == null) return null;
    const { Content, Pending } = chunk;

    function onError(error: unknown) {
      if (!isStaleBundleError(error)) return;
      if (open && reloadOnStaleBundle(error)) return;
      setChunk(null);
      if (!open) return;
      onClose();
      toast.error('Could not open this', 'Check your connection, then try again.');
    }

    return (
      <ErrorBoundary
        fallbackRender={({ error }) => {
          if (!isStaleBundleError(error)) throw error;
          return null;
        }}
        onError={onError}
      >
        <Suspense
          fallback={
            <Suspense fallback={null}>
              <Pending onClose={onClose} open={open} />
            </Suspense>
          }
        >
          <Content {...props} />
        </Suspense>
      </ErrorBoundary>
    );
  };
}
