import { z } from 'zod';

export const SCHEMA_VERSION = '1';

const str = z.string();
const nstr = z.string().nullable();

export const Asset = z.object({ address: nstr, symbol: nstr, decimals: z.number().int().nullable() });

export const Transfer = z.object({
  kind: z.enum(['native', 'token', 'balance_change']),
  asset: Asset,
  from: nstr,
  to: nstr,
  /** Raw integer units as a decimal string. */
  amount: str,
  formatted: nstr,
});

export const Deposit = z.object({
  protocol: z.literal('relay'),
  orderId: str,
  depositor: nstr,
  asset: Asset,
  amount: str,
  source: z.enum(['event', 'calldata']),
});

export const Tx = z.object({
  chain: str,
  chainId: z.number(),
  hash: str,
  status: z.enum(['success', 'failed', 'pending', 'unknown']),
  finality: z.enum(['finalized', 'confirmed', 'processed', 'pending', 'unknown']),
  confirmations: z.number().nullable(),
  block: z.number().nullable(),
  timestamp: nstr,
  sender: nstr,
  recipient: nstr,
  fee: z.object({ amount: str, formatted: str, symbol: str }).nullable(),
  transfers: z.array(Transfer),
  interactions: z.array(str),
  logs: z.array(str),
  logCount: z.number(),
  error: z.object({ message: str, certainty: z.enum(['confirmed', 'inferred']) }).nullable(),
  deposits: z.array(Deposit),
  explorerUrl: str,
});

export const ProviderIssue = z.object({
  provider: str,
  chain: nstr,
  kind: str,
  message: str,
});

export const NetworkResult = z.object({
  chain: str,
  result: z.enum(['found', 'not_found', 'error']),
  providers: z.array(str),
});

const Money = z.object({ chainId: z.number(), asset: Asset, amount: str, minimumAmount: nstr }).nullable();
const Ref = z.object({ hash: str, chainId: z.number().nullable() });

export const ProtocolRequest = z.object({
  protocol: z.literal('relay'),
  requestId: str,
  orderId: nstr,
  status: str,
  originChainId: z.number().nullable(),
  destinationChainId: z.number().nullable(),
  depositTxs: z.array(Ref),
  fillTxs: z.array(Ref),
  refundTxs: z.array(Ref),
  failReason: nstr,
  refundFailReason: nstr,
  revertReason: nstr,
  user: nstr,
  recipient: nstr,
  input: Money,
  quotedOutput: Money,
  actualOutput: Money,
  createdAt: nstr,
  updatedAt: nstr,
  sources: z.array(str),
});

export const Protocol = z.object({
  name: z.literal('relay'),
  access: z.enum(['ok', 'not_found', 'auth_required', 'unauthorized', 'error', 'skipped']),
  note: nstr,
  requests: z.array(ProtocolRequest),
});

export const Link = z.object({
  requestId: str,
  role: z.enum(['deposit', 'fill', 'refund']),
  hash: str,
  chain: nstr,
  basis: z.array(z.enum(['protocol', 'onchain'])),
  verification: z.enum(['success', 'failed', 'pending', 'not_found', 'error', 'unsupported_chain']),
});

export const Delivery = z.object({
  requestId: str,
  result: z.enum(['confirmed', 'below_expected', 'not_seen', 'unverifiable']),
  expected: nstr,
  observed: nstr,
  detail: str,
});

export const Finding = z.object({
  type: str,
  severity: z.enum(['info', 'warning', 'error']),
  certainty: z.enum(['confirmed', 'inferred', 'unknown']),
  explanation: str,
  evidence: z.array(str),
  nextSteps: z.array(str),
});

export const Report = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  meta: z.object({ tool: z.literal('txlens'), startedAt: str, durationMs: z.number(), relayApiKey: z.boolean() }),
  input: z.object({ identifier: str, kind: str, chain: nstr }),
  networksSearched: z.array(NetworkResult),
  transactions: z.array(Tx),
  protocol: Protocol,
  correlation: z.object({ links: z.array(Link), delivery: z.array(Delivery) }),
  evidenceSources: z.array(str),
  findings: z.array(Finding),
  providerErrors: z.array(ProviderIssue),
  recommendedActions: z.array(str),
  limitations: z.array(str),
});

export type Report = z.infer<typeof Report>;
export type Asset = z.infer<typeof Asset>;
export type Transfer = z.infer<typeof Transfer>;
export type Deposit = z.infer<typeof Deposit>;
export type Tx = z.infer<typeof Tx>;
export type ProviderIssue = z.infer<typeof ProviderIssue>;
export type NetworkResult = z.infer<typeof NetworkResult>;
export type ProtocolRequest = z.infer<typeof ProtocolRequest>;
export type Protocol = z.infer<typeof Protocol>;
export type Link = z.infer<typeof Link>;
export type Delivery = z.infer<typeof Delivery>;
export type Finding = z.infer<typeof Finding>;
