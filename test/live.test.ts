// LIVE: real public endpoints. Run with `npm run test:live`; the keyed test needs RELAY_API_KEY.
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { investigate } from '../src/investigate.ts';

if (existsSync('.env')) process.loadEnvFile('.env');

describe.runIf(process.env.LIVE)('live: public Ethereum to Solana transfer', () => {
  const requestId = '0x17977852231e6888098d5fe9799e58575944e96644355729a5f6f71e49fc69c5';

  it('verifies both sides from the request id', async () => {
    const r = await investigate({ requestId }, loadConfig({}));
    expect(r.correlation.links.map((l) => [l.role, l.chain, l.verification])).toEqual([
      ['deposit', 'ethereum', 'success'], ['fill', 'solana', 'success'],
    ]);
  }, 60_000);

  it('discovers the source chain from the hash alone', async () => {
    const hash = '0x76a4e87cf0221caf751cce41f03e99058d12cce23231bf65a629dcaac4613dfb';
    const r = await investigate({ hash }, loadConfig({}));
    expect(r.transactions.map((t) => t.chain)).toEqual(['ethereum']);
    expect(r.findings.map((f) => f.type)).toContain('RELAY_DEPOSIT_ONCHAIN');
  }, 60_000);
});

describe.runIf(process.env.LIVE && process.env.RELAY_API_KEY)('live: keyed lookup', () => {
  it('finds the request from the source hash and compares delivery', async () => {
    const hash = '0x76a4e87cf0221caf751cce41f03e99058d12cce23231bf65a629dcaac4613dfb';
    const r = await investigate({ hash }, loadConfig(process.env));
    expect(r.protocol.requests[0]?.destinationChainId).toBe(792703809);
    expect(r.correlation.delivery[0]?.result).toBe('confirmed');
  }, 60_000);
});
