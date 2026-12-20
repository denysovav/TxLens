import type { Chain } from '../config.ts';
import type { NetworkResult, ProviderIssue, Tx } from '../report/schema.ts';
import { ProviderError } from '../net.ts';

export interface Lookup {
  chain: Chain;
  result: NetworkResult['result'];
  providers: string[];
  tx?: Tx;
  errors: ProviderIssue[];
}

export interface ChainAdapter {
  chain: Chain;
  lookup(hash: string): Promise<Lookup>;
}

export function issue(e: unknown, chain: string | null, provider = 'unknown'): ProviderIssue {
  if (e instanceof ProviderError) return { provider: e.provider, chain, kind: e.kind, message: e.message };
  return { provider, chain, kind: 'invalid_response', message: 'response did not match the expected shape' };
}
