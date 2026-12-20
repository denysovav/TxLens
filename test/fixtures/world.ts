// SIMULATED data. Every hash, address and amount here is invented for tests.
import { encodeAbiParameters, encodeEventTopics, parseAbi, type Hex } from 'viem';
import { loadConfig } from '../../src/config.ts';
import { DEPOSITORY } from '../../src/chains/evm.ts';
import { investigate, type Input } from '../../src/investigate.ts';

export const h = (byte: string) => `0x${byte.repeat(32)}` as Hex;
export const USER = '0x1111111111111111111111111111111111111111';
export const RECIPIENT = '0x2222222222222222222222222222222222222222';
export const SOLVER = '0x3333333333333333333333333333333333333333';
export const USDC = '0x4444444444444444444444444444444444444444';
export const REQUEST = h('aa');
export const ORDER = h('bb');
export const DEPOSIT = h('d1');
export const FILL = h('f1');
export const REFUND = h('e1');
/** Base58 for 64 bytes of 0x01. */
export const SOL_SIG = '2AXDGYSE4f2sz7tvMMzyHvUfcoJmxudvdhBcmiUSo6ijwfYmfZYsKRxboQMPh3R4kUhXRVdtSXFXMheka4Rc4P2';

const abi = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event RelayErc20Deposit(address from, address token, uint256 amount, bytes32 id)',
]);
const uint = (v: bigint) => encodeAbiParameters([{ type: 'uint256' }], [v]);

export const transferLog = (from: string, to: string, amount: bigint, token = USDC) => ({
  address: token,
  topics: encodeEventTopics({ abi, eventName: 'Transfer', args: { from: from as Hex, to: to as Hex } }),
  data: uint(amount),
});
export const depositLog = (amount: bigint, orderId = ORDER) => ({
  address: DEPOSITORY,
  topics: encodeEventTopics({ abi, eventName: 'RelayErc20Deposit' }),
  data: encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }],
    [USER, USDC, amount, orderId],
  ),
});

export interface FakeTx {
  from?: string; to?: string; value?: bigint; input?: string;
  /** null means not yet mined. */
  status?: '0x1' | '0x0' | null;
  logs?: ReturnType<typeof transferLog>[] | ReturnType<typeof depositLog>[];
}

export interface World {
  /** chain key -> hash -> transaction */
  evm?: Record<string, Record<string, FakeTx>>;
  solana?: Record<string, object>;
  relayStatus?: Record<string, object>;
  /** Response for the keyed endpoints, by path. */
  relayRequests?: { own?: object[] | number; published?: object[] | number };
  /** Return a Response or throw to override a host. */
  override?: (host: string, method: string) => Response | 'timeout' | undefined;
  decimals?: number | null;
  apiKey?: string;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

const config = loadConfig({});
const hostToChain = new Map(config.chains.flatMap((c) => c.rpcUrls.map((u) => [new URL(u).host, c.key])));

export function fakeFetch(world: World, calls: string[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? (JSON.parse(String(init.body)) as { method: string; params: any[] }) : undefined;
    calls.push(`${url.host} ${body?.method ?? url.pathname}`);
    const forced = world.override?.(url.host, body?.method ?? url.pathname);
    if (forced === 'timeout') throw new DOMException('timed out', 'TimeoutError');
    if (forced) return forced;

    if (url.host === 'api.relay.link') {
      if (url.pathname === '/intents/status/v3') {
        return json(world.relayStatus?.[url.searchParams.get('requestId')!] ?? { status: 'unknown' });
      }
      const answer = url.pathname === '/requests/v3' ? world.relayRequests?.own : world.relayRequests?.published;
      if (typeof answer === 'number') {
        return json(answer === 403 ? { code: 'REQUEST_NOT_OWNED' } : { message: 'denied' }, answer);
      }
      return json({ requests: answer ?? [] });
    }

    const chain = hostToChain.get(url.host)!;
    const { method, params } = body!;
    const ok = (result: unknown) => json({ jsonrpc: '2.0', id: 1, result });

    if (chain === 'solana') {
      const tx = world.solana?.[params[0] instanceof Array ? params[0][0] : params[0]] as any;
      if (method === 'getSignatureStatuses') {
        return ok({ value: [tx ? { slot: 5, err: tx.meta.err, confirmationStatus: 'finalized' } : null] });
      }
      return ok(tx ?? null);
    }

    const txs = world.evm?.[chain] ?? {};
    const tx = txs[params[0]];
    const mined = tx && tx.status !== null;
    switch (method) {
      case 'eth_getTransactionByHash':
        return ok(tx ? {
          hash: params[0], from: tx.from ?? USER, to: tx.to ?? USDC, value: `0x${(tx.value ?? 0n).toString(16)}`,
          input: tx.input ?? '0x', blockNumber: mined ? '0x64' : null,
        } : null);
      case 'eth_getTransactionReceipt':
        return ok(mined ? {
          status: tx.status ?? '0x1', blockNumber: '0x64', gasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', logs: tx.logs ?? [],
        } : null);
      case 'eth_getBlockByNumber':
        return ok({ number: params[0] === 'finalized' ? '0x70' : '0x64', timestamp: '0x6774a000' });
      case 'eth_blockNumber':
        return ok('0x78');
      case 'eth_call': {
        if (params[1] !== 'latest') {
          return json({ jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted: SIMULATED' } });
        }
        if (params[0].data === '0x313ce567') return ok(world.decimals === null ? '0x' : uint(BigInt(world.decimals ?? 6)));
        return ok(encodeAbiParameters([{ type: 'string' }], ['USDC']));
      }
    }
    throw new Error(`unexpected ${method}`);
  }) as typeof fetch;
}

export function run(world: World, input: Input, calls: string[] = []) {
  return investigate(
    input,
    { ...config, relayApiKey: world.apiKey, retries: 1 },
    { fetch: fakeFetch(world, calls), sleep: async () => {}, retries: 1 },
  );
}

export const status = (value: string, extra: object = {}) => ({
  status: value, originChainId: 8453, destinationChainId: 10, inTxHashes: [DEPOSIT], txHashes: [], ...extra,
});

const money = (chainId: number, amount: string, minimumAmount?: string) => ({
  currency: { chainId, address: USDC, symbol: 'USDC', decimals: 6 }, amount, minimumAmount,
});

export const request = (value: string, fills: string[] = [], refunds: string[] = []) => ({
  id: REQUEST, status: value, user: USER, recipient: RECIPIENT,
  data: {
    inTxs: [{ txHash: DEPOSIT, chainId: 8453 }],
    outTxs: [...fills.map((txHash) => ({ txHash, chainId: 10 })), ...refunds.map((txHash) => ({ txHash, chainId: 8453 }))],
    route: { quoted: {
      origin: { inputCurrency: money(8453, '50000000') },
      destination: { outputCurrency: money(10, '49900000', '49000000') },
    } },
  },
  protocol: {
    orderId: ORDER,
    deposit: { origin: { transactionId: DEPOSIT, chainId: 8453 } },
    settlement: { destination: {
      fills: fills.map((transactionId) => ({ chainId: 10, transactionId })),
      refunds: refunds.map((transactionId) => ({ chainId: 8453, transactionId })),
    } },
  },
});

export const depositTx: FakeTx = { status: '0x1', to: DEPOSITORY, logs: [depositLog(50_000_000n)] };
export const fillTx = (amount: bigint): FakeTx => ({ status: '0x1', from: SOLVER, logs: [transferLog(SOLVER, RECIPIENT, amount)] });
