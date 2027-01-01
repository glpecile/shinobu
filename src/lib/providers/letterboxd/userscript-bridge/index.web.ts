import { useSyncExternalStore } from 'react';
import type {
  LetterboxdEditWebFetch,
  LetterboxdEditWebRequest,
  LetterboxdListCreateFetch,
  LetterboxdListCreateRequest,
  LetterboxdListRenameFetch,
  LetterboxdListRenameRequest,
  LetterboxdListMembershipFetch,
  LetterboxdListLikeWebFetch,
  LetterboxdListMembershipRequest,
  LetterboxdListLikeWebRequest,
  LetterboxdWatchlistWebFetch,
  LetterboxdWatchlistWebRequest,
  LetterboxdWebFetch,
  LetterboxdWebRequest,
  LetterboxdWebResponse,
} from '@/lib/providers/letterboxd/deps';

const READY_ATTRIBUTE = 'data-shinobu-letterboxd-bridge';
const UNTRUSTED_ATTRIBUTE = 'data-shinobu-letterboxd-untrusted';

export function hasLetterboxdUserscript(
  capability:
    | 'log'
    | 'watchlist'
    | 'watchlist-remove'
    | 'like'
    | 'list-like'
    | 'list-membership'
    | 'list-create'
    | 'list-rename'
    | 'edit'
    | 'read' = 'log',
): boolean {
  const version =
    typeof document !== 'undefined' ? document.documentElement.getAttribute(READY_ATTRIBUTE) : null;
  if (version === '13') return true;
  if (capability === 'read') return false;
  if (version === '12') return true;
  if (capability === 'edit') return false;
  if (version === '11') return true;
  if (capability === 'list-rename') return false;
  if (version === '10') return true;
  if (capability === 'list-create') return false;
  if (version === '9') return true;
  if (capability === 'list-membership') return false;
  if (version === '8' || version === '7') return true;
  if (capability === 'list-like') return false;
  if (capability === 'like') return version === '6';
  return (
    version === '6' ||
    version === '5' ||
    (capability !== 'watchlist-remove' && version === '4') ||
    (capability === 'log' && version === '3')
  );
}

function subscribe(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [READY_ATTRIBUTE, UNTRUSTED_ATTRIBUTE],
  });
  return () => observer.disconnect();
}

function serverSnapshot() {
  return false;
}

export function useLetterboxdUserscript(
  capability:
    | 'log'
    | 'watchlist'
    | 'watchlist-remove'
    | 'like'
    | 'list-like'
    | 'list-membership'
    | 'list-create'
    | 'list-rename'
    | 'edit'
    | 'read' = 'log',
): boolean {
  return useSyncExternalStore(subscribe, () => hasLetterboxdUserscript(capability), serverSnapshot);
}

/** The script is installed, but this dev server lacks its `shinobu-trust-localhost` opt-in. */
export function useLetterboxdUserscriptUntrusted(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => document.documentElement.hasAttribute(UNTRUSTED_ATTRIBUTE),
    serverSnapshot,
  );
}

/** The userscript owns the cross-tab handoff. Cookies never enter Shinobu. */
export function getLetterboxdUserscriptFetch(
  username: string | null,
): LetterboxdWebFetch | undefined {
  if (!username || !hasLetterboxdUserscript()) return undefined;
  return (request) => {
    if (request.liked && !hasLetterboxdUserscript('like')) {
      return Promise.reject(
        new Error('Update the Letterboxd script to support likes. Nothing was sent.'),
      );
    }
    return sendRequest(username, 'log', request);
  };
}

export function getLetterboxdUserscriptWatchlistFetch(
  username: string | null,
): LetterboxdWatchlistWebFetch | undefined {
  if (!username || !hasLetterboxdUserscript('watchlist')) return undefined;
  return (request) => {
    if (!request.inWatchlist && !hasLetterboxdUserscript('watchlist-remove')) {
      return Promise.reject(
        new Error('Update the Letterboxd script to support watchlist removals. Nothing was sent.'),
      );
    }
    return sendRequest(username, 'watchlist', request);
  };
}

export function getLetterboxdUserscriptListLikeFetch(
  username: string | null,
): LetterboxdListLikeWebFetch | undefined {
  return username && hasLetterboxdUserscript('list-like')
    ? (request) => sendRequest(username, 'list-like', request)
    : undefined;
}

const MAX_RECEIPT_LENGTH = 8192;
const MAX_PAGE_LENGTH = 2 * 1024 * 1024;

function sendRequest(
  username: string,
  capability:
    | 'log'
    | 'watchlist'
    | 'list-like'
    | 'list-membership'
    | 'list-create'
    | 'list-rename'
    | 'edit',
  request:
    | LetterboxdEditWebRequest
    | LetterboxdListCreateRequest
    | LetterboxdListRenameRequest
    | LetterboxdListMembershipRequest
    | LetterboxdWebRequest
    | LetterboxdWatchlistWebRequest
    | LetterboxdListLikeWebRequest,
): Promise<LetterboxdWebResponse> {
  return postToScript(
    capability,
    { ...request, username },
    {
      maxLength: MAX_RECEIPT_LENGTH,
      timeoutMessage:
        'Letterboxd userscript timed out. Check Letterboxd before retrying; the write may have succeeded.',
    },
  );
}

/** The public pages that Letterboxd answers with a challenge when the Worker asks. */
const SCRIPT_PAGE =
  /^\/[A-Za-z0-9_-]{1,39}\/(?:lists\/(?:page\/\d+\/)?|likes\/lists\/page\/\d+\/|tags\/)$/;

/** Reads a public page with the script, or answers undefined when the script cannot read it. */
export function readWithLetterboxdUserscript(path: string): Promise<Response> | undefined {
  if (!SCRIPT_PAGE.test(path) || !hasLetterboxdUserscript('read')) return undefined;
  return postToScript(
    'read',
    { path },
    { maxLength: MAX_PAGE_LENGTH, timeoutMessage: 'Letterboxd userscript timed out.' },
  ).then(({ status, body }) => {
    if (status < 200) throw new Error(body);
    return new Response(body, { status });
  });
}

function postToScript(
  kind: string,
  request: object,
  { maxLength, timeoutMessage }: { maxLength: number; timeoutMessage: string },
): Promise<LetterboxdWebResponse> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
    };
    const receive = (event: MessageEvent) => {
      if (
        event.source !== window ||
        event.origin !== location.origin ||
        event.data?.type !== 'shinobu-letterboxd-result' ||
        event.data.id !== id
      )
        return;
      const result = event.data.response;
      if (
        !result ||
        !Number.isInteger(result.status) ||
        result.status < 0 ||
        result.status > 599 ||
        typeof result.body !== 'string' ||
        result.body.length > maxLength
      )
        return;
      cleanup();
      resolve(result);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(timeoutMessage));
    }, 60_000);
    window.addEventListener('message', receive);
    window.postMessage({ type: `shinobu-letterboxd-${kind}`, id, request }, location.origin);
  });
}

export function getLetterboxdUserscriptListMembershipFetch(
  username: string | null,
): LetterboxdListMembershipFetch | undefined {
  return username && hasLetterboxdUserscript('list-membership')
    ? (request) => sendRequest(username, 'list-membership', request)
    : undefined;
}

export function getLetterboxdUserscriptListCreateFetch(
  username: string | null,
): LetterboxdListCreateFetch | undefined {
  return username && hasLetterboxdUserscript('list-create')
    ? (request) => sendRequest(username, 'list-create', request)
    : undefined;
}

export function getLetterboxdUserscriptListRenameFetch(
  username: string | null,
): LetterboxdListRenameFetch | undefined {
  return username && hasLetterboxdUserscript('list-rename')
    ? (request) => sendRequest(username, 'list-rename', request)
    : undefined;
}

export function getLetterboxdUserscriptEditFetch(
  username: string | null,
): LetterboxdEditWebFetch | undefined {
  return username && hasLetterboxdUserscript('edit')
    ? (request) => sendRequest(username, 'edit', request)
    : undefined;
}
