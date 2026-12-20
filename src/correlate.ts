import { formatUnits } from 'viem';
import type { Chain } from './config.ts';
import type { NetDeps } from './net.ts';
import { adapterFor } from './discovery.ts';
import type { Lookup } from './chains/types.ts';
import type { Delivery, Link, ProtocolRequest, ProviderIssue, Tx } from './report/schema.ts';

export interface Correlation {
  links: Link[];
  delivery: Delivery[];
  transactions: Tx[];
  errors: ProviderIssue[];
}

const same = (a: string, b: string) => (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b);
const NATIVE = new Set(['0x0000000000000000000000000000000000000000', '11111111111111111111111111111111']);

/** Fetches every transaction Relay links to a request and records what the chain shows. */
export async function correlate(
  requests: ProtocolRequest[], known: Tx[], chains: Chain[], deps: NetDeps,
): Promise<Correlation> {
  const out: Correlation = { links: [], delivery: [], transactions: [...known], errors: [] };

  async function resolve(hash: string, chainIds: (number | null)[]): Promise<{ tx?: Tx; link: Link['verification']; chain: string | null }> {
    const candidates = [...new Set(chainIds)].flatMap((id) => chains.filter((c) => c.id === id));
    const have = out.transactions.find((t) => same(t.hash, hash) && (!candidates.length || candidates.some((c) => c.id === t.chainId)));
    if (have) return { tx: have, link: verification(have), chain: have.chain };
    if (!candidates.length) return { link: 'unsupported_chain', chain: null };
    let last: Lookup | undefined;
    for (const chain of candidates) {
      last = await adapterFor(chain, deps).lookup(hash);
      out.errors.push(...last.errors);
      if (last.tx) {
        out.transactions.push(last.tx);
        return { tx: last.tx, link: verification(last.tx), chain: chain.key };
      }
      if (last.result === 'error') return { link: 'error', chain: chain.key };
    }
    return { link: 'not_found', chain: last!.chain.key };
  }

  for (const r of requests) {
    const groups = [
      // A refund is documented as paid on the origin chain, so that is tried first.
      ['deposit', r.depositTxs, [r.originChainId]],
      ['fill', r.fillTxs, [r.destinationChainId]],
      ['refund', r.refundTxs, [r.originChainId, r.destinationChainId]],
    ] as const;
    const fills: Tx[] = [];
    for (const [role, refs, fallback] of groups) {
      for (const ref of refs) {
        const found = await resolve(ref.hash, ref.chainId === null ? [...fallback] : [ref.chainId]);
        const onchain = r.orderId !== null && !!found.tx?.deposits.some((d) => same(d.orderId, r.orderId!));
        out.links.push({
          requestId: r.requestId, role, hash: ref.hash, chain: found.chain,
          basis: onchain ? ['protocol', 'onchain'] : ['protocol'], verification: found.link,
        });
        if (role === 'fill' && found.tx) fills.push(found.tx);
      }
    }
    const delivery = checkDelivery(r, fills);
    if (delivery) out.delivery.push(delivery);
  }
  return out;
}

const verification = (tx: Tx): Link['verification'] =>
  tx.status === 'success' ? 'success' : tx.status === 'failed' ? 'failed' : 'pending';

/** Compares what successful fill transactions show with the recipient and amount Relay reports. */
export function checkDelivery(r: ProtocolRequest, fills: Tx[]): Delivery | null {
  const ok = fills.filter((t) => t.status === 'success');
  if (!ok.length) return null;
  const report = (result: Delivery['result'], detail: string, expected: string | null = null, observed: string | null = null): Delivery =>
    ({ requestId: r.requestId, result, detail, expected, observed });

  const wanted = r.actualOutput ?? r.quotedOutput;
  if (!r.recipient || !wanted?.asset.address) {
    return report('unverifiable', 'Relay did not expose the recipient and output currency (needs an API key with access).');
  }
  const native = NATIVE.has(wanted.asset.address);
  const received = ok.flatMap((t) => t.transfers)
    .filter((x) => x.to && same(x.to, r.recipient!))
    .filter((x) => (native ? x.asset.address === null : x.asset.address !== null && same(x.asset.address, wanted.asset.address!)))
    .reduce((sum, x) => sum + BigInt(x.amount), 0n);

  // The quoted minimum is the floor the user was promised. Without it, only the settled amount Relay reports
  // is left, which cannot show a shortfall against the quote.
  const minimum = r.quotedOutput?.minimumAmount ?? null;
  const floorText = minimum ?? wanted.amount;
  if (!/^\d+$/.test(floorText)) return report('unverifiable', 'Relay returned an amount that is not an integer.');
  const floor = BigInt(floorText);
  const show = (v: bigint) =>
    `${wanted.asset.decimals === null ? v : formatUnits(v, wanted.asset.decimals)} ${wanted.asset.symbol ?? wanted.asset.address}`;

  if (received === 0n) {
    return native && ok[0]!.chain !== 'solana'
      ? report('unverifiable', 'Native value moved by a contract does not appear in receipts.', show(floor))
      : report('not_seen', 'No transfer of the expected currency to the recipient appears in the fill.', show(floor), show(0n));
  }
  return received >= floor
    ? report('confirmed', minimum
      ? 'The recipient received at least the quoted minimum.'
      : 'The recipient received the amount Relay reports. The quoted minimum is not visible, so it was not compared with the quote.',
    show(floor), show(received))
    : report('below_expected', minimum
      ? 'The recipient received less than the quoted minimum.'
      : 'The recipient received less than the amount Relay reports.', show(floor), show(received));
}
