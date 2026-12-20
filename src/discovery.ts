import type { Chain } from './config.ts';
import { mapLimit, type NetDeps } from './net.ts';
import { evmAdapter } from './chains/evm.ts';
import { solanaAdapter } from './chains/solana.ts';
import type { ChainAdapter, Lookup } from './chains/types.ts';

export const adapterFor = (chain: Chain, deps: NetDeps): ChainAdapter =>
  chain.family === 'evm' ? evmAdapter(chain, deps) : solanaAdapter(chain, deps);

/** Every candidate chain is asked; a match on one does not stop the search. */
export const discover = (hash: string, chains: Chain[], deps: NetDeps): Promise<Lookup[]> =>
  mapLimit(chains, 4, (c) => adapterFor(c, deps).lookup(hash));
