import { formatUnits } from 'viem';
import { z } from 'zod';
import type { Chain } from '../config.ts';
import { clean, host, rpc, type NetDeps } from '../net.ts';
import type { Asset, Transfer, Tx } from '../report/schema.ts';
import { issue, type ChainAdapter, type Lookup } from './types.ts';

const KNOWN_MINTS: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  So11111111111111111111111111111111111111112: 'wSOL',
};

// Account keys end up in reports, so only Base58 text is accepted.
const Key = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{1,64}$/);
const TokenBalance = z.object({
  accountIndex: z.number(), mint: Key, owner: Key.optional(),
  uiTokenAmount: z.object({ amount: z.string().regex(/^\d+$/), decimals: z.number().int() }),
});
const SolTx = z.object({
  slot: z.number(),
  blockTime: z.number().nullish(),
  meta: z.object({
    err: z.unknown(),
    fee: z.number(),
    preBalances: z.array(z.number()),
    postBalances: z.array(z.number()),
    preTokenBalances: z.array(TokenBalance).nullish(),
    postTokenBalances: z.array(TokenBalance).nullish(),
    logMessages: z.array(z.string()).nullish(),
  }),
  transaction: z.object({
    message: z.object({
      accountKeys: z.array(z.object({ pubkey: Key })),
      instructions: z.array(z.object({ programId: Key })),
    }),
  }),
});
const Statuses = z.object({
  value: z.array(z.object({
    slot: z.number(), err: z.unknown(), confirmationStatus: z.enum(['processed', 'confirmed', 'finalized']).nullish(),
  }).nullable()),
});

const MAX_LOGS = 20;

export function solanaAdapter(chain: Chain, deps: NetDeps): ChainAdapter {
  const base = (hash: string): Tx => ({
    chain: chain.key, chainId: chain.id, hash, status: 'pending', finality: 'pending', confirmations: null,
    block: null, timestamp: null, sender: null, recipient: null, fee: null, transfers: [], interactions: [],
    logs: [], logCount: 0, error: null, deposits: [], explorerUrl: chain.explorerTx + hash,
  });

  function normalize(hash: string, t: z.infer<typeof SolTx>, finality: Tx['finality']): Tx {
    const { meta } = t;
    const keys = t.transaction.message.accountKeys.map((k) => k.pubkey);
    const transfers: Transfer[] = [];
    const change = (asset: Asset, owner: string, delta: bigint) => {
      if (delta === 0n) return;
      const amount = delta < 0n ? -delta : delta;
      transfers.push({ kind: 'balance_change', asset, from: delta < 0n ? owner : null, to: delta > 0n ? owner : null,
        amount: amount.toString(), formatted: asset.decimals === null ? null : formatUnits(amount, asset.decimals) });
    };

    const sol: Asset = { address: null, ...chain.native };
    keys.forEach((key, i) => {
      // The fee is reported separately, so it is added back to the fee payer (first account).
      const delta = BigInt(meta.postBalances[i] ?? 0) - BigInt(meta.preBalances[i] ?? 0) + (i === 0 ? BigInt(meta.fee) : 0n);
      change(sol, key, delta);
    });

    const totals = new Map<string, { asset: Asset; owner: string; delta: bigint }>();
    const add = (list: z.infer<typeof TokenBalance>[] | null | undefined, sign: bigint) => {
      for (const b of list ?? []) {
        const owner = b.owner ?? keys[b.accountIndex] ?? 'unknown';
        const id = `${owner}:${b.mint}`;
        const entry = totals.get(id) ?? {
          asset: { address: b.mint, symbol: KNOWN_MINTS[b.mint] ?? null, decimals: b.uiTokenAmount.decimals }, owner, delta: 0n,
        };
        entry.delta += sign * BigInt(b.uiTokenAmount.amount);
        totals.set(id, entry);
      }
    };
    add(meta.preTokenBalances, -1n);
    add(meta.postTokenBalances, 1n);
    for (const e of totals.values()) change(e.asset, e.owner, e.delta);

    const logs = meta.logMessages ?? [];
    return {
      ...base(hash),
      status: meta.err ? 'failed' : 'success',
      finality,
      block: t.slot,
      timestamp: t.blockTime ? new Date(t.blockTime * 1000).toISOString() : null,
      sender: keys[0] ?? null,
      fee: { amount: String(meta.fee), formatted: formatUnits(BigInt(meta.fee), chain.native.decimals), symbol: 'SOL' },
      transfers,
      interactions: [...new Set(t.transaction.message.instructions.map((i) => i.programId))],
      logs: logs.slice(0, MAX_LOGS).map((l) => clean(l)),
      logCount: logs.length,
      error: meta.err ? { message: clean(JSON.stringify(meta.err)), certainty: 'confirmed' } : null,
    };
  }

  return {
    chain,
    async lookup(hash): Promise<Lookup> {
      const out: Lookup = { chain, result: 'not_found', providers: [], errors: [] };
      for (const url of chain.rpcUrls) {
        out.providers.push(host(url));
        try {
          const statuses = Statuses.parse(await rpc(deps, url, 'getSignatureStatuses', [[hash], { searchTransactionHistory: true }]));
          const status = statuses.value[0] ?? null;
          const raw = await rpc(deps, url, 'getTransaction', [
            hash, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
          ]);
          if (raw === null) {
            if (!status) continue;
            // Known to the cluster but details are not served: not yet confirmed, or history pruned.
            out.tx = {
              ...base(hash),
              status: status.err ? 'failed' : status.confirmationStatus === 'processed' ? 'pending' : 'unknown',
              finality: status.confirmationStatus ?? 'unknown',
              block: status.slot,
            };
          } else {
            out.tx = normalize(hash, SolTx.parse(raw), status?.confirmationStatus ?? 'unknown');
          }
          out.result = 'found';
          return out;
        } catch (e) {
          out.errors.push(issue(e, chain.key, host(url)));
        }
      }
      if (out.errors.length) out.result = 'error';
      return out;
    },
  };
}
