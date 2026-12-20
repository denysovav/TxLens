import { describe, expect, it } from 'vitest';
import { exitCode } from '../src/investigate.ts';
import { DEPOSIT, depositTx, h, run, SOL_SIG } from './fixtures/world.ts';

const types = (r: Awaited<ReturnType<typeof run>>) => r.findings.map((f) => f.type);
const net = (r: Awaited<ReturnType<typeof run>>, chain: string) => r.networksSearched.find((n) => n.chain === chain)!;

const solTx = {
  slot: 5, blockTime: 1_700_000_000,
  meta: {
    err: null, fee: 5000, preBalances: [1_000_000, 0], postBalances: [894_000, 101_000],
    preTokenBalances: [{ accountIndex: 1, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', owner: 'payer', uiTokenAmount: { amount: '2000001', decimals: 6 } }],
    postTokenBalances: [{ accountIndex: 1, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', owner: 'payer', uiTokenAmount: { amount: '1', decimals: 6 } }],
    logMessages: [],
  },
  transaction: { message: { accountKeys: [{ pubkey: 'payer' }, { pubkey: 'other' }], instructions: [{ programId: 'prog' }] } },
};

describe('discovery (simulated)', () => {
  it('finds an EVM transaction without being told the chain', async () => {
    const r = await run({ evm: { base: { [DEPOSIT]: depositTx } } }, { hash: DEPOSIT });
    expect(net(r, 'base').result).toBe('found');
    expect(net(r, 'ethereum').result).toBe('not_found');
    expect(r.transactions).toHaveLength(1);
    expect(r.transactions[0]).toMatchObject({ status: 'success', finality: 'finalized', confirmations: 21 });
    expect(types(r)).toContain('RELAY_DEPOSIT_ONCHAIN');
    expect(exitCode(r)).toBe(0);
  });

  it('reports every network that has the hash', async () => {
    const r = await run({ evm: { base: { [DEPOSIT]: {} }, bsc: { [DEPOSIT]: {} } } }, { hash: DEPOSIT });
    expect(r.transactions.map((t) => t.chain)).toEqual(['base', 'bsc']);
    expect(types(r)).toContain('MULTIPLE_NETWORK_MATCHES');
  });

  it('finds a Solana transaction and computes balance changes exactly', async () => {
    const r = await run({ solana: { [SOL_SIG]: solTx } }, { hash: SOL_SIG });
    expect(r.networksSearched.map((n) => n.chain)).toEqual(['solana']);
    const moves = r.transactions[0]!.transfers.map((t) => `${t.from ?? '+'}${t.to ?? '-'} ${t.formatted} ${t.asset.symbol}`);
    // The 5000 lamport fee is excluded from the payer's balance change.
    expect(moves).toEqual(['payer- 0.000101 SOL', '+other 0.000101 SOL', 'payer- 2 USDC']);
  });

  it('distinguishes inclusion from success', async () => {
    const r = await run({ evm: { base: { [DEPOSIT]: { status: '0x0', value: 5n } } } }, { hash: DEPOSIT });
    expect(r.transactions[0]).toMatchObject({ status: 'failed', transfers: [], error: { certainty: 'inferred' } });
    expect(types(r)).toContain('TRANSACTION_FAILED');
  });

  it('reports pending transactions', async () => {
    const r = await run({ evm: { base: { [DEPOSIT]: { status: null } } } }, { hash: DEPOSIT });
    expect(r.transactions[0]).toMatchObject({ status: 'pending', finality: 'pending', block: null });
    expect(types(r)).toContain('TRANSACTION_PENDING');
  });

  it('keeps token amounts exact and tolerates missing metadata', async () => {
    const big = 123456789012345678901234567n;
    const { transferLog, USER, SOLVER } = await import('./fixtures/world.ts');
    const tx = { logs: [transferLog(USER, SOLVER, big)] };
    const exact = await run({ decimals: 18, evm: { base: { [DEPOSIT]: tx } } }, { hash: DEPOSIT });
    expect(exact.transactions[0]!.transfers[0]).toMatchObject({ amount: big.toString(), formatted: '123456789.012345678901234567' });
    const unknown = await run({ decimals: null, evm: { base: { [DEPOSIT]: tx } } }, { hash: DEPOSIT });
    expect(unknown.transactions[0]!.transfers[0]).toMatchObject({ amount: big.toString(), formatted: null });
  });

  it('says not found only for the networks searched', async () => {
    const r = await run({}, { hash: h('99') });
    expect(types(r)).toContain('NOT_FOUND_ON_SEARCHED_NETWORKS');
    expect(exitCode(r)).toBe(3);
  });
});

describe('provider failures (simulated)', () => {
  it('is inconclusive, not "not found", when a node fails', async () => {
    const r = await run({ override: (host) => (host === 'mainnet.base.org' ? 'timeout' : undefined) }, { hash: h('99') });
    expect(net(r, 'base').result).toBe('error');
    expect(r.providerErrors).toContainEqual(expect.objectContaining({ chain: 'base', kind: 'timeout' }));
    expect(types(r)).toContain('SEARCH_INCONCLUSIVE');
    expect(types(r)).not.toContain('NOT_FOUND_ON_SEARCHED_NETWORKS');
    expect(exitCode(r)).toBe(4);
  });

  it('uses the fallback endpoint when the primary fails', async () => {
    const r = await run(
      { evm: { base: { [DEPOSIT]: {} } }, override: (host) => (host === 'mainnet.base.org' ? new Response('', { status: 503 }) : undefined) },
      { hash: DEPOSIT },
    );
    expect(net(r, 'base').result).toBe('found');
  });

  it('retries a rate limit once, then reports it', async () => {
    const calls: string[] = [];
    const r = await run(
      { override: (host) => (host === 'polygon.drpc.org' ? new Response('{}', { status: 429 }) : undefined) },
      { hash: h('99') }, calls,
    );
    expect(calls.filter((c) => c.startsWith('polygon.drpc.org'))).toHaveLength(2);
    expect(types(r)).toContain('RATE_LIMITED');
  });

  it('does not wait out a long Retry-After', async () => {
    const calls: string[] = [];
    await run(
      { override: (host) => (host === 'polygon.drpc.org' ? new Response('{}', { status: 429, headers: { 'retry-after': '600' } }) : undefined) },
      { hash: h('99') }, calls,
    );
    expect(calls.filter((c) => c.startsWith('polygon.drpc.org'))).toHaveLength(1);
  });

  it('survives a malformed response', async () => {
    const r = await run({ override: (host) => (host === 'polygon.drpc.org' ? new Response('<html>') : undefined) }, { hash: h('99') });
    expect(net(r, 'polygon').result).toBe('error');
  });
});
