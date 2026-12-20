export type Family = 'evm' | 'solana';

export interface Chain {
  key: string;
  name: string;
  family: Family;
  /** EVM chain id, or Relay's id for Solana. */
  id: number;
  rpcUrls: string[];
  explorerTx: string;
  native: { symbol: string; decimals: number };
}

const eth = { symbol: 'ETH', decimals: 18 };

export const CHAINS: readonly Chain[] = [
  { key: 'ethereum', name: 'Ethereum', family: 'evm', id: 1, native: eth,
    rpcUrls: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'], explorerTx: 'https://etherscan.io/tx/' },
  { key: 'base', name: 'Base', family: 'evm', id: 8453, native: eth,
    rpcUrls: ['https://mainnet.base.org', 'https://base.drpc.org'], explorerTx: 'https://basescan.org/tx/' },
  { key: 'arbitrum', name: 'Arbitrum One', family: 'evm', id: 42161, native: eth,
    rpcUrls: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org'], explorerTx: 'https://arbiscan.io/tx/' },
  { key: 'polygon', name: 'Polygon', family: 'evm', id: 137, native: { symbol: 'POL', decimals: 18 },
    rpcUrls: ['https://polygon.drpc.org'], explorerTx: 'https://polygonscan.com/tx/' },
  { key: 'optimism', name: 'Optimism', family: 'evm', id: 10, native: eth,
    rpcUrls: ['https://mainnet.optimism.io', 'https://optimism.drpc.org'], explorerTx: 'https://optimistic.etherscan.io/tx/' },
  { key: 'bsc', name: 'BNB Chain', family: 'evm', id: 56, native: { symbol: 'BNB', decimals: 18 },
    rpcUrls: ['https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.defibit.io'], explorerTx: 'https://bscscan.com/tx/' },
  { key: 'solana', name: 'Solana', family: 'solana', id: 792703809, native: { symbol: 'SOL', decimals: 9 },
    rpcUrls: ['https://api.mainnet-beta.solana.com'], explorerTx: 'https://solscan.io/tx/' },
];

export interface Config {
  chains: Chain[];
  relayApiUrl: string;
  relayApiKey?: string;
  timeoutMs: number;
  retries: number;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const chains = CHAINS.map((c) => {
    const override = env[`TXLENS_RPC_${c.key.toUpperCase()}`]?.split(',').map((u) => u.trim()).filter(Boolean);
    return override?.length ? { ...c, rpcUrls: override } : c;
  });
  const timeout = Number(env.TXLENS_TIMEOUT_MS);
  return {
    chains,
    relayApiUrl: 'https://api.relay.link',
    relayApiKey: env.RELAY_API_KEY?.trim() || undefined,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 8000,
    retries: 2,
  };
}
