import { describe, expect, it } from 'vitest';
import { classify } from '../src/identify.ts';
import { InputError } from '../src/investigate.ts';
import { h, run, SOL_SIG } from './fixtures/world.ts';

describe('identifiers (simulated)', () => {
  it('classifies by format', () => {
    expect(classify(h('ab'))).toBe('evm_hash');
    expect(classify(SOL_SIG)).toBe('solana_signature');
    for (const bad of ['', '0x1234', 'hello', '0x' + 'g'.repeat(64), '1'.repeat(88), SOL_SIG.slice(0, 44)]) {
      expect(classify(bad)).toBe('unsupported');
    }
  });

  it('rejects bad input without calling any provider', async () => {
    const calls: string[] = [];
    await expect(run({}, { hash: 'nope' }, calls)).rejects.toThrow(InputError);
    await expect(run({}, {}, calls)).rejects.toThrow(InputError);
    await expect(run({}, { hash: h('ab'), chain: 'solana' }, calls)).rejects.toThrow(InputError);
    await expect(run({}, { hash: h('ab'), chain: 'nope' }, calls)).rejects.toThrow(InputError);
    await expect(run({}, { requestId: 'x' }, calls)).rejects.toThrow(InputError);
    expect(calls).toEqual([]);
  });
});
