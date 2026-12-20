import { describe, expect, it } from 'vitest';
import { exitCode } from '../src/investigate.ts';
import {
  DEPOSIT, depositTx, FILL, fillTx, h, REFUND, request, REQUEST, run, status, type World,
} from './fixtures/world.ts';

type R = Awaited<ReturnType<typeof run>>;
const types = (r: R) => r.findings.map((f) => f.type);
const byId = (world: World) => run(world, { requestId: REQUEST });

const chain = (over: World = {}): World => ({
  evm: { base: { [DEPOSIT]: depositTx }, optimism: { [FILL]: fillTx(49_900_000n) } },
  ...over,
});
const keyed = (value: string, fills: string[] = [], refunds: string[] = [], over: World = {}): World =>
  chain({ apiKey: 'sim-key', relayStatus: { [REQUEST]: status(value, { txHashes: [...fills, ...refunds] }) },
    relayRequests: { own: [request(value, fills, refunds)] }, ...over });

describe('cross-chain correlation (simulated)', () => {
  it('confirms a successful transfer from a source hash', async () => {
    const r = await run(keyed('success', [FILL]), { hash: DEPOSIT });
    expect(r.correlation.links.map((l) => [l.role, l.chain, l.verification])).toEqual([
      ['deposit', 'base', 'success'], ['fill', 'optimism', 'success'],
    ]);
    expect(r.correlation.links[0]!.basis).toContain('onchain');
    expect(types(r)).toEqual(expect.arrayContaining(['DESTINATION_EXECUTED', 'DELIVERY_CONFIRMED']));
    expect(r.correlation.delivery[0]).toMatchObject({ expected: '49 USDC', observed: '49.9 USDC' });
  });

  it('flags an amount below the quoted minimum without calling it a loss', async () => {
    const r = await byId(keyed('success', [FILL], [], { evm: { base: { [DEPOSIT]: depositTx }, optimism: { [FILL]: fillTx(1n) } } }));
    expect(r.findings.find((f) => f.type === 'AMOUNT_BELOW_EXPECTED')).toMatchObject({ certainty: 'inferred' });
  });

  it('reports a confirmed deposit with no destination yet', async () => {
    const r = await byId(keyed('pending'));
    expect(types(r)).toContain('DEPOSIT_CONFIRMED_DESTINATION_INCOMPLETE');
  });

  it('reports a failure with Relay reasons', async () => {
    const r = await byId(chain({ relayStatus: { [REQUEST]: status('failure', { failReason: 'SLIPPAGE', refundFailReason: 'MANUAL_ACTION_REQUIRED' }) } }));
    const f = r.findings.find((x) => x.type === 'REQUEST_FAILED')!;
    expect(f.evidence).toContain('failReason SLIPPAGE');
    expect(f.explanation).toMatch(/no automatic refund/);
  });

  it('flags a conflict between Relay and the chain', async () => {
    const r = await byId(keyed('success', [FILL], [], { evm: { base: { [DEPOSIT]: depositTx }, optimism: { [FILL]: { status: '0x0' } } } }));
    expect(types(r)).toContain('STATUS_CONFLICT');
    expect(types(r)).not.toContain('DESTINATION_EXECUTED');
  });

  it('confirms a refund only when the chain shows it', async () => {
    const evm = { base: { [DEPOSIT]: depositTx, [REFUND]: {} } };
    expect(types(await byId(keyed('refund', [], [REFUND], { evm })))).toContain('REFUND_CONFIRMED');
    const missing = await byId(keyed('refund', [], [REFUND]));
    expect(types(missing)).toContain('REFUND_NOT_VERIFIED');
    expect(types(missing)).not.toContain('REFUND_CONFIRMED');
    expect(missing.correlation.links.map((l) => l.role)).not.toContain('fill');
  });

  it('works without a key when given a request id', async () => {
    const r = await byId(chain({ relayStatus: { [REQUEST]: status('success', { txHashes: [FILL] }) } }));
    expect(types(r)).toEqual(expect.arrayContaining(['DESTINATION_EXECUTED', 'DELIVERY_UNVERIFIABLE']));
  });

  it('treats an unknown 32-byte hash as a request id', async () => {
    const r = await run(chain({ relayStatus: { [REQUEST]: status('success', { txHashes: [FILL] }) } }), { hash: REQUEST });
    expect(r.input.kind).toBe('relay_request_id');
    expect(r.protocol.requests).toHaveLength(1);
  });
});

describe('Relay access (simulated)', () => {
  it('does not report "not found" when it was not allowed to look', async () => {
    const calls: string[] = [];
    const r = await run(chain(), { hash: DEPOSIT }, calls);
    expect(r.protocol.access).toBe('auth_required');
    expect(types(r)).toContain('RELAY_ACCESS_UNAVAILABLE');
    expect(calls.filter((c) => c.includes('requests'))).toEqual([]);
  });

  it('reports a rejected key and keeps the on-chain result', async () => {
    const r = await run(chain({ apiKey: 'sim-key', relayRequests: { own: 401, published: 401 } }), { hash: DEPOSIT });
    expect(r.protocol.access).toBe('unauthorized');
    expect(r.transactions).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain('sim-key');
  });

  it('falls back to published requests for another integrator', async () => {
    const r = await run(chain({ apiKey: 'sim-key', relayRequests: { own: 403, published: [request('success', [FILL])] } }), { hash: DEPOSIT });
    expect(r.protocol.requests[0]!.sources).toEqual(['relay published-requests']);
  });

  it('ignores records that do not mention the searched hash', async () => {
    const r = await run(chain({ apiKey: 'sim-key', relayRequests: { own: [request('success', [FILL])] } }), { hash: h('99') });
    expect(r.protocol.requests).toEqual([]);
    expect(r.protocol.access).toBe('not_found');
    expect(exitCode(r)).toBe(3);
  });

  it('keeps failure reasons and the destination chain for public records', async () => {
    // Mirrors the shape of a real published record: no quoted route and no reasons.
    const full = request('success', [FILL]);
    const published = { ...full, status: 'failure', data: {
      ...full.data, route: { actual: full.data.route.quoted },
    } };
    const r = await run(chain({ apiKey: 'sim-key', relayRequests: { own: 403, published: [published] },
      relayStatus: { [REQUEST]: status('failure', { failReason: 'SLIPPAGE' }) } }), { hash: DEPOSIT });
    expect(r.protocol.requests[0]).toMatchObject({ failReason: 'SLIPPAGE', destinationChainId: 10, quotedOutput: null });
  });

  it('does not claim a quoted minimum it cannot see', async () => {
    const full = request('success', [FILL]);
    const published = { ...full, data: { ...full.data, route: { actual: full.data.route.quoted } } };
    const r = await byId(chain({ apiKey: 'sim-key', relayRequests: { own: 403, published: [published] } }));
    expect(r.correlation.delivery[0]!.detail).toMatch(/not compared with the quote/);
  });

  it('strips control characters from external text', async () => {
    const r = await byId(chain({ relayStatus: { [REQUEST]: status('failure', { revertReason: 'bad\u001b[2Jthing' }) } }));
    expect(r.protocol.requests[0]!.revertReason).toBe('bad [2Jthing');
  });
});
