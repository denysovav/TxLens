import {
  decodeAbiParameters, decodeEventLog, formatUnits, getAddress, hexToString, parseAbi, type Hex,
} from 'viem';
import { z } from 'zod';
import type { Chain } from '../config.ts';
import { clean, host, rpc, type NetDeps } from '../net.ts';
import type { Asset, Deposit, Transfer, Tx } from '../report/schema.ts';
import { issue, type ChainAdapter, type Lookup } from './types.ts';

export const DEPOSITORY = '0x4cd00e387622c35bddb9b4c962c136462338bc31';

const hex = z.string().regex(/^0x[0-9a-fA-F]*$/) as z.ZodType<Hex>;
const RpcTx = z.object({
  hash: hex, from: hex, to: hex.nullish(), value: hex, input: hex, blockNumber: hex.nullish(),
  gas: hex.optional(),
});
const Log = z.object({ address: hex, topics: z.array(hex), data: hex });
const Receipt = z.object({
  status: hex.optional(), blockNumber: hex, gasUsed: hex, effectiveGasPrice: hex.optional(), l1Fee: hex.optional(),
  logs: z.array(Log),
});
const Block = z.object({ number: hex, timestamp: hex });

const events = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event RelayNativeDeposit(address from, uint256 amount, bytes32 id)',
  'event RelayErc20Deposit(address from, address token, uint256 amount, bytes32 id)',
]);

const MAX_LOGS = 20;
const lower = (s: string) => s.toLowerCase();
const addr = (a: string) => { try { return getAddress(a); } catch { return a; } };

export function evmAdapter(chain: Chain, deps: NetDeps): ChainAdapter {
  const tokens = new Map<string, Promise<Asset>>();

  const call = async (url: string, to: string, data: Hex) =>
    hex.parse(await rpc(deps, url, 'eth_call', [{ to, data }, 'latest']));

  /** Token metadata is self-reported by the contract, so it is sanitized and may be null. */
  function token(url: string, address: string): Promise<Asset> {
    let cached = tokens.get(lower(address));
    if (!cached) {
      cached = (async () => {
        const [symbol, decimals] = await Promise.all([
          call(url, address, '0x95d89b41').then(decodeSymbol).catch(() => null),
          call(url, address, '0x313ce567')
            .then((d) => Number(decodeAbiParameters([{ type: 'uint8' }], d)[0]))
            .catch(() => null),
        ]);
        return { address: addr(address), symbol, decimals };
      })();
      tokens.set(lower(address), cached);
    }
    return cached;
  }

  const nativeAsset: Asset = { address: null, ...chain.native };
  const fmt = (amount: bigint, asset: Asset) => (asset.decimals === null ? null : formatUnits(amount, asset.decimals));

  async function normalize(url: string, raw: z.infer<typeof RpcTx>): Promise<Tx> {
    const [rawReceipt, finalized, latest] = await Promise.all([
      rpc(deps, url, 'eth_getTransactionReceipt', [raw.hash]),
      rpc(deps, url, 'eth_getBlockByNumber', ['finalized', false]).then((b) => Block.parse(b)).catch(() => null),
      rpc(deps, url, 'eth_blockNumber', []).then((n) => BigInt(hex.parse(n))).catch(() => null),
    ]);
    const receipt = rawReceipt === null ? null : Receipt.parse(rawReceipt);
    const block = receipt
      ? await rpc(deps, url, 'eth_getBlockByNumber', [receipt.blockNumber, false]).then((b) => Block.parse(b)).catch(() => null)
      : null;

    const number = receipt ? BigInt(receipt.blockNumber) : null;
    const status: Tx['status'] = !receipt
      ? 'pending'
      : receipt.status === '0x1' ? 'success' : receipt.status === '0x0' ? 'failed' : 'unknown';
    const finality: Tx['finality'] = number === null
      ? 'pending'
      : !finalized ? 'unknown' : number <= BigInt(finalized.number) ? 'finalized' : 'confirmed';

    const transfers: Transfer[] = [];
    const deposits: Deposit[] = [];
    const value = BigInt(raw.value);
    if (value > 0n && raw.to && status !== 'failed') {
      transfers.push({ kind: 'native', asset: nativeAsset, from: addr(raw.from), to: addr(raw.to),
        amount: value.toString(), formatted: fmt(value, nativeAsset) });
    }

    for (const log of receipt?.logs ?? []) {
      let ev;
      try {
        ev = decodeEventLog({ abi: events, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      } catch {
        continue;
      }
      if (ev.eventName === 'Transfer') {
        const asset = await token(url, log.address);
        transfers.push({ kind: 'token', asset, from: ev.args.from, to: ev.args.to,
          amount: ev.args.value.toString(), formatted: fmt(ev.args.value, asset) });
      } else if (lower(log.address) === DEPOSITORY) {
        const asset = ev.eventName === 'RelayErc20Deposit' ? await token(url, ev.args.token) : nativeAsset;
        deposits.push({ protocol: 'relay', orderId: ev.args.id, depositor: ev.args.from, asset,
          amount: ev.args.amount.toString(), source: 'event' });
      }
    }

    // Plain ERC-20 transfer(depository, amount) with the order id appended as 32 extra bytes.
    const input = lower(raw.input);
    if (!deposits.length && status !== 'failed' && raw.to && input.length === 2 + 2 * (4 + 96)
      && input.startsWith('0xa9059cbb') && input.slice(34, 74) === DEPOSITORY.slice(2)) {
      const asset = await token(url, raw.to);
      deposits.push({ protocol: 'relay', orderId: `0x${input.slice(-64)}`, depositor: addr(raw.from), asset,
        amount: BigInt(`0x${input.slice(74, 138)}`).toString(), source: 'calldata' });
    }

    let fee: Tx['fee'] = null;
    if (receipt?.effectiveGasPrice) {
      const amount = BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice) + BigInt(receipt.l1Fee ?? '0x0');
      fee = { amount: amount.toString(), formatted: formatUnits(amount, chain.native.decimals), symbol: chain.native.symbol };
    }

    const logs = receipt?.logs ?? [];
    return {
      chain: chain.key,
      chainId: chain.id,
      hash: raw.hash,
      status,
      finality,
      confirmations: number !== null && latest !== null && latest >= number ? Number(latest - number) + 1 : null,
      block: number === null ? null : Number(number),
      timestamp: block ? new Date(Number(BigInt(block.timestamp)) * 1000).toISOString() : null,
      sender: addr(raw.from),
      recipient: raw.to ? addr(raw.to) : null,
      fee,
      transfers,
      interactions: [...new Set([
        ...(raw.to && raw.input.length >= 10 ? [`${addr(raw.to)} method ${raw.input.slice(0, 10)}`] : []),
        ...logs.map((l) => addr(l.address)),
      ])].slice(0, MAX_LOGS),
      logs: logs.slice(0, MAX_LOGS).map((l) => `${addr(l.address)} topic0=${l.topics[0] ?? 'none'}`),
      logCount: logs.length,
      error: status === 'failed' ? await revertReason(url, raw, number!) : null,
      deposits,
      explorerUrl: chain.explorerTx + raw.hash,
    };
  }

  /** Receipts carry no revert reason. Replaying on the parent block is an approximation. */
  async function revertReason(url: string, raw: z.infer<typeof RpcTx>, block: bigint): Promise<Tx['error']> {
    try {
      await rpc(deps, url, 'eth_call', [
        { from: raw.from, to: raw.to ?? undefined, data: raw.input, value: raw.value, gas: raw.gas },
        `0x${(block - 1n).toString(16)}`,
      ]);
      return null;
    } catch (e) {
      const err = e as { kind?: string; message?: string };
      // Only an execution revert is a revert reason; other errors are provider problems.
      return err.kind === 'rpc' && /revert/i.test(err.message ?? '')
        ? { message: clean(err.message, 200), certainty: 'inferred' }
        : null;
    }
  }

  return {
    chain,
    async lookup(hash): Promise<Lookup> {
      const out: Lookup = { chain, result: 'not_found', providers: [], errors: [] };
      for (const url of chain.rpcUrls) {
        out.providers.push(host(url));
        try {
          const raw = await rpc(deps, url, 'eth_getTransactionByHash', [hash]);
          if (raw === null) continue;
          out.tx = await normalize(url, RpcTx.parse(raw));
          out.result = 'found';
          return out;
        } catch (e) {
          out.errors.push(issue(e, chain.key, host(url)));
        }
      }
      // A null from one node is weak evidence; any failed node leaves the chain undetermined.
      if (out.errors.length) out.result = 'error';
      return out;
    },
  };
}

function decodeSymbol(data: Hex): string | null {
  try {
    if (data.length === 66) return clean(hexToString(data, { size: 32 }), 20) || null;
    return clean(decodeAbiParameters([{ type: 'string' }], data)[0], 20) || null;
  } catch {
    return null;
  }
}
