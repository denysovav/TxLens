export type ErrorKind =
  | 'timeout' | 'rate_limited' | 'unauthorized' | 'forbidden' | 'http' | 'network' | 'invalid_response' | 'rpc';

export class ProviderError extends Error {
  kind: ErrorKind;
  /** Host only, so keys embedded in URLs never reach output. */
  provider: string;
  status?: number;
  code?: string | number;
  constructor(kind: ErrorKind, provider: string, message: string, extra: { status?: number; code?: string | number } = {}) {
    super(message);
    this.kind = kind;
    this.provider = provider;
    this.status = extra.status;
    this.code = extra.code;
  }
}

export interface NetDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  timeoutMs: number;
  retries: number;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** External text is untrusted: drop control characters and bound the length. */
export function clean(value: unknown, max = 200): string {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').slice(0, max);
}

export const host = (url: string) => {
  try { return new URL(url).host; } catch { return 'invalid-url'; }
};

const MAX_RETRY_AFTER_MS = 5000;

export async function requestJson(deps: NetDeps, url: string, init: RequestInit = {}): Promise<unknown> {
  const provider = host(url);
  for (let attempt = 0; ; attempt++) {
    let error: ProviderError;
    let retryAfter: number | undefined;
    try {
      const res = await deps.fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs) });
      const text = await res.text();
      let body: unknown;
      try { body = JSON.parse(text); } catch { body = undefined; }
      if (res.ok) {
        if (body === undefined) throw new ProviderError('invalid_response', provider, 'response was not JSON');
        return body;
      }
      const b = body as { code?: unknown; errorCode?: unknown; message?: unknown; error?: { message?: unknown } } | undefined;
      const code = b?.errorCode ?? b?.code;
      const detail = clean(b?.message ?? b?.error?.message ?? '', 160);
      const kind: ErrorKind =
        res.status === 429 ? 'rate_limited' : res.status === 401 ? 'unauthorized' : res.status === 403 ? 'forbidden' : 'http';
      error = new ProviderError(kind, provider, `HTTP ${res.status}${detail ? `: ${detail}` : ''}`, {
        status: res.status,
        code: typeof code === 'string' || typeof code === 'number' ? code : undefined,
      });
      const header = Number(res.headers.get('retry-after'));
      if (header > 0) retryAfter = header * 1000;
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const name = (e as Error)?.name;
      error = name === 'TimeoutError' || name === 'AbortError'
        ? new ProviderError('timeout', provider, `timed out after ${deps.timeoutMs} ms`)
        : new ProviderError('network', provider, 'network request failed');
    }
    const transient = error.kind === 'timeout' || error.kind === 'network' || error.kind === 'rate_limited' || (error.status ?? 0) >= 500;
    if (!transient || attempt >= deps.retries || (retryAfter ?? 0) > MAX_RETRY_AFTER_MS) throw error;
    await deps.sleep(retryAfter ?? 300 * 2 ** attempt);
  }
}

export async function rpc(deps: NetDeps, url: string, method: string, params: unknown[]): Promise<unknown> {
  const body = (await requestJson(deps, url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })) as { result?: unknown; error?: { code?: number; message?: string } };
  if (body?.error) {
    throw new ProviderError('rpc', host(url), clean(body.error.message ?? 'RPC error', 160), { code: body.error.code });
  }
  if (!body || !('result' in body)) throw new ProviderError('invalid_response', host(url), 'no result in RPC response');
  return body.result;
}

export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }));
  return out;
}
