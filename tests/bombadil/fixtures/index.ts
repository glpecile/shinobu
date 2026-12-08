import { catalogue } from './catalogue.ts';
import { trackers } from './trackers.ts';
import { fixtureFetch } from './types.ts';

globalThis.fetch = fixtureFetch(trackers, catalogue) as typeof fetch;

if (globalThis.location.hostname === 'localhost') {
  const sessions: Record<string, object> = {
    anilist: { accessToken: 'x' },
    simkl: { accessToken: 'x' },
    letterboxd: { accessToken: '', username: 'fixture' },
    serializd: { accessToken: 'x', username: 'fixture' },
    hardcover: {
      accessToken: 'x',
      refreshToken: 'y',
      expiresAt: Date.now() + 1e10,
      scopes: ['read:lists', 'write:lists'],
    },
  };
  for (const [provider, session] of Object.entries(sessions)) {
    globalThis.localStorage.setItem(`session\\session.${provider}`, JSON.stringify(session));
  }
}
