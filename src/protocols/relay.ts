import { z } from 'zod';
import type { Config } from '../config.ts';
import { clean, host, ProviderError, requestJson, type NetDeps } from '../net.ts';
import type { ProtocolRequest, ProviderIssue } from '../report/schema.ts';
import { issue } from '../chains/types.ts';
import type { ProtocolAdapter, ProtocolLookup } from './types.ts';

const text = z.string().nullish();
const num = z.number().nullish();

const Status = z.object({
  status: z.string(),
  details: text,
  inTxHashes: z.array(z.string()).nullish(),
  txHashes: z.array(z.string()).nullish(),
  originChainId: num,
  destinationChainId: num,
  updatedAt: num,
  failReason: text,
  refundFailReason: text,
  revertReason: text,
});

const Money = z.object({
  currency: z.object({ chainId: z.number(), address: text, symbol: text, decimals: num }).nullish(),
  amount: text,
  minimumAmount: text,
}).nullish();
const Side = z.object({ inputCurrency: Money, outputCurrency: Money }).nullish();
const Route = z.object({ origin: Side, destination: Side }).nullish();
const Tx = z.object({ txHash: text, hash: text, chainId: num });
const Settled = z.object({ chainId: num, transactionId: text });

const Request = z.object({
  id: z.string(),
  status: z.string(),
  user: text,
  recipient: text,
  depositAddress: z.object({ depositTxHash: text }).nullish(),
  data: z.object({
    failReason: text, refundFailReason: text, revertReason: text, failedTxHash: text,
    inTxs: z.array(Tx).nullish(),
    outTxs: z.array(Tx).nullish(),
    route: z.object({ quoted: Route, actual: Route }).nullish(),
  }).nullish(),
  protocol: z.object({
    orderId: text,
    deposit: z.object({ origin: z.object({ transactionId: text, chainId: num }).nullish() }).nullish(),
    settlement: z.object({
      destination: z.object({ fills: z.array(Settled).nullish(), refunds: z.array(Settled).nullish() }).nullish(),
    }).nullish(),
  }).nullish(),
  createdAt: text,
  updatedAt: text,
});
type Request = z.infer<typeof Request>;
const Page = z.object({ requests: z.array(Request) });

const opt = (v: string | null | undefined, max = 200) => (v && v !== 'N/A' ? clean(v, max) : null);
const ref = (hash: string | null | undefined, chainId: number | null | undefined) =>
  hash ? [{ hash: clean(hash, 100), chainId: chainId ?? null }] : [];
const unique = <T extends { hash: string; chainId: number | null }>(list: T[]) => {
  const byHash = new Map<string, T>();
  for (const item of list) {
    const key = item.hash.toLowerCase();
    if (!byHash.has(key) || byHash.get(key)!.chainId === null) byHash.set(key, item);
  }
  return [...byHash.values()];
};

function money(m: z.infer<typeof Money>): ProtocolRequest['input'] {
  if (!m?.currency || !m.amount) return null;
  const c = m.currency;
  return {
    chainId: c.chainId,
    asset: { address: opt(c.address, 80), symbol: opt(c.symbol, 20), decimals: c.decimals ?? null },
    amount: clean(m.amount, 80),
    minimumAmount: opt(m.minimumAmount, 80),
  };
}

export function fromRequest(r: Request, source: string): ProtocolRequest {
  const d = r.data;
  const origin = r.protocol?.deposit?.origin;
  const settled = r.protocol?.settlement?.destination;
  const originChainId = origin?.chainId ?? d?.inTxs?.[0]?.chainId ?? d?.route?.quoted?.origin?.inputCurrency?.currency?.chainId ?? null;
  // The public subset has no quoted route, so the settled route and fills are fallbacks.
  const destinationChainId = d?.route?.quoted?.destination?.outputCurrency?.currency?.chainId
    ?? d?.route?.actual?.destination?.outputCurrency?.currency?.chainId
    ?? settled?.fills?.[0]?.chainId ?? null;
  const txs = (list: z.infer<typeof Tx>[] | null | undefined) => (list ?? []).flatMap((t) => ref(t.txHash ?? t.hash, t.chainId));
  const refundTxs = unique((settled?.refunds ?? []).flatMap((t) => ref(t.transactionId, t.chainId)));
  const refunded = new Set(refundTxs.map((t) => t.hash.toLowerCase()));
  // outTxs holds refunds as well as fills, so known refunds are removed.
  const fillTxs = unique([
    ...(settled?.fills ?? []).flatMap((t) => ref(t.transactionId, t.chainId)),
    ...(r.status === 'refund' ? [] : txs(d?.outTxs)),
  ]).filter((t) => !refunded.has(t.hash.toLowerCase()));
  return {
    protocol: 'relay',
    requestId: clean(r.id, 80),
    orderId: opt(r.protocol?.orderId, 80),
    status: clean(r.status, 20),
    originChainId,
    destinationChainId,
    depositTxs: unique([
      ...ref(origin?.transactionId, originChainId),
      ...ref(r.depositAddress?.depositTxHash, originChainId),
      ...txs(d?.inTxs),
    ]),
    fillTxs,
    refundTxs: r.status === 'refund' && !refundTxs.length ? unique(txs(d?.outTxs)) : refundTxs,
    failReason: opt(d?.failReason, 60),
    refundFailReason: opt(d?.refundFailReason, 60),
    revertReason: opt(d?.revertReason, 128),
    user: opt(r.user, 80),
    recipient: opt(r.recipient, 80),
    input: money(d?.route?.quoted?.origin?.inputCurrency ?? d?.route?.actual?.origin?.inputCurrency),
    quotedOutput: money(d?.route?.quoted?.destination?.outputCurrency),
    actualOutput: money(d?.route?.actual?.destination?.outputCurrency),
    createdAt: opt(r.createdAt, 40),
    updatedAt: opt(r.updatedAt, 40),
    sources: [source],
  };
}

function fromStatus(requestId: string, s: z.infer<typeof Status>): ProtocolRequest {
  const out = (s.txHashes ?? []).flatMap((h) => ref(h, s.status === 'refund' ? null : s.destinationChainId));
  return {
    protocol: 'relay',
    requestId,
    orderId: null,
    status: clean(s.status, 20),
    originChainId: s.originChainId ?? null,
    destinationChainId: s.destinationChainId ?? null,
    depositTxs: (s.inTxHashes ?? []).flatMap((h) => ref(h, s.originChainId)),
    fillTxs: s.status === 'refund' ? [] : out,
    refundTxs: s.status === 'refund' ? out : [],
    failReason: opt(s.failReason, 60),
    refundFailReason: opt(s.refundFailReason, 60),
    revertReason: opt(s.revertReason, 128),
    user: null, recipient: null, input: null, quotedOutput: null, actualOutput: null, createdAt: null,
    updatedAt: s.updatedAt ? new Date(s.updatedAt).toISOString() : null,
    sources: ['relay intents/status/v3'],
  };
}

/** status/v3 is the fresher source for state and the only public source of failure reasons. */
function merge(full: ProtocolRequest, status: ProtocolRequest): ProtocolRequest {
  return {
    ...full,
    status: status.status,
    originChainId: full.originChainId ?? status.originChainId,
    destinationChainId: full.destinationChainId ?? status.destinationChainId,
    failReason: status.failReason ?? full.failReason,
    refundFailReason: status.refundFailReason ?? full.refundFailReason,
    revertReason: status.revertReason ?? full.revertReason,
    updatedAt: status.updatedAt ?? full.updatedAt,
    depositTxs: unique([...full.depositTxs, ...status.depositTxs]),
    fillTxs: status.status === 'refund' ? full.fillTxs : unique([...full.fillTxs, ...status.fillTxs]),
    refundTxs: unique([...full.refundTxs, ...status.refundTxs]),
    sources: [...status.sources, ...full.sources],
  };
}

const mentions = (r: ProtocolRequest, hash: string) =>
  [...r.depositTxs, ...r.fillTxs, ...r.refundTxs].some((t) => t.hash.toLowerCase() === hash.toLowerCase());

export function relayAdapter(config: Config, deps: NetDeps): ProtocolAdapter {
  const provider = host(config.relayApiUrl);
  const result = (
    access: ProtocolLookup['access'], requests: ProtocolRequest[] = [], note: string | null = null, errors: ProviderIssue[] = [],
  ): ProtocolLookup => ({ name: 'relay', access, note, requests, errors });

  const failure = (e: unknown): ProtocolLookup => {
    const found = issue(e, null, provider);
    if (config.relayApiKey) found.message = found.message.split(config.relayApiKey).join('[redacted]');
    const denied = e instanceof ProviderError && (e.kind === 'unauthorized' || e.kind === 'forbidden');
    return result(denied ? 'unauthorized' : 'error', [], found.message, [found]);
  };

  const get = (path: string, params: Record<string, string>, auth: boolean) =>
    requestJson(deps, `${config.relayApiUrl}${path}?${new URLSearchParams(params)}`, {
      headers: auth && config.relayApiKey ? { 'x-api-key': config.relayApiKey } : {},
    });

  /** Own and keyless requests first, then the public cross-integrator subset. */
  async function search(params: Record<string, string>, keep: (r: ProtocolRequest) => boolean): Promise<ProtocolLookup> {
    if (!config.relayApiKey) {
      return result('auth_required', [], 'Relay needs an API key to search requests. Set RELAY_API_KEY.');
    }
    const errors: ProviderIssue[] = [];
    let failed: ProtocolLookup | undefined;
    for (const [path, label, extra] of [
      ['/requests/v3', 'relay requests/v3', { includePendingRequests: 'true' }],
      ['/published-requests', 'relay published-requests', {}],
    ] as const) {
      try {
        const page = Page.parse(await get(path, { ...params, ...extra, limit: '5' }, true));
        const requests = page.requests.map((r) => fromRequest(r, label)).filter(keep);
        if (requests.length) return result('ok', requests, null, errors);
      } catch (e) {
        // 403 REQUEST_NOT_OWNED means another integrator's request, which the next endpoint may publish.
        if (e instanceof ProviderError && e.code === 'REQUEST_NOT_OWNED') continue;
        failed = failure(e);
        errors.push(...failed.errors);
      }
    }
    if (failed) return { ...failed, errors };
    return result('not_found', [],
      'No match visible to this key. Pending requests from other integrators are not searchable by hash.');
  }

  async function status(requestId: string): Promise<ProtocolRequest | null> {
    const raw = Status.parse(await get('/intents/status/v3', { requestId }, true));
    return raw.status === 'unknown' ? null : fromStatus(requestId, raw);
  }

  /** Adds current state and failure reasons to records found by search. */
  async function withStatus(found: ProtocolLookup): Promise<ProtocolLookup> {
    const errors = [...found.errors];
    const requests = await Promise.all(found.requests.map(async (r) => {
      try {
        const current = await status(r.requestId);
        return current ? merge(r, current) : r;
      } catch (e) {
        errors.push(...failure(e).errors);
        return r;
      }
    }));
    return { ...found, requests, errors };
  }

  return {
    name: 'relay',
    findByHash: async (hash) => withStatus(await search({ term: hash }, (r) => mentions(r, hash))),
    findByOrderId: async (orderId) =>
      withStatus(await search({ orderId }, (r) => r.orderId?.toLowerCase() === orderId.toLowerCase())),
    async findByRequestId(requestId) {
      let current: ProtocolRequest | null = null;
      let statusFailure: ProtocolLookup | undefined;
      try {
        current = await status(requestId);
      } catch (e) {
        statusFailure = failure(e);
      }
      const detail = config.relayApiKey
        ? await search({ id: requestId }, (r) => r.requestId.toLowerCase() === requestId.toLowerCase())
        : undefined;
      const full = detail?.requests[0];
      const errors = [...(statusFailure?.errors ?? []), ...(detail?.errors ?? [])];
      if (full) return result('ok', [current ? merge(full, current) : full], null, errors);
      if (current) {
        return result('ok', [current], config.relayApiKey
          ? 'Only the public status record is visible: no amounts or recipient.'
          : 'No API key: only the public status record, without amounts or recipient.', errors);
      }
      if (statusFailure) return statusFailure;
      return result('not_found', [], 'Relay reports status "unknown" for this request id.', errors);
    },
  };
}
