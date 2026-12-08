export interface FixtureRequest {
  url: URL;
  method: string;
  body: string;
}

/**
 * Answers one provider's requests: JSON data, a string for HTML or XML, or
 * undefined for a request that is not its own.
 */
export type Fixture = (request: FixtureRequest) => unknown;

function isRead({ url, method, body }: FixtureRequest): boolean {
  if (method === 'GET') return true;
  if (method !== 'POST') return false;
  if (url.pathname.endsWith('/validateauthtoken')) return true;
  try {
    const { query } = JSON.parse(body) as { query?: unknown };
    if (typeof query !== 'string') return false;
    const stripped = query
      .replaceAll(/"""[\s\S]*?"""|"(?:\\.|[^"\\\r\n])*"|#[^\r\n]*/g, (match) =>
        match.startsWith('#') ? '' : '""',
      )
      .trim();
    return (
      /^(?:query\b|fragment\b|\{)/.test(stripped) &&
      !/(?:^|[}\s,])(?:mutation|subscription)\b/.test(stripped)
    );
  } catch {
    return false;
  }
}

/** A `fetch` that answers only from `fixtures`. It sends nothing and refuses every write. */
export function fixtureFetch(...fixtures: Fixture[]) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const source = input instanceof Request ? input.url : String(input);
    const body =
      typeof init?.body === 'string'
        ? init.body
        : input instanceof Request && init?.body === undefined
          ? await input.clone().text()
          : '';
    const request: FixtureRequest = {
      url: new URL(source, 'http://localhost'),
      method: (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase(),
      body,
    };
    if (!isRead(request))
      return Response.json({ error: 'fixtures refuse writes' }, { status: 405 });
    for (const fixture of fixtures) {
      const data = fixture(request);
      if (data !== undefined) {
        return typeof data === 'string' ? new Response(data) : Response.json(data);
      }
    }
    return Response.json({ error: `no fixture for ${request.url}` }, { status: 404 });
  };
}
