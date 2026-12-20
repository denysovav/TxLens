import type { Config } from './config.ts';
import { sleep, type NetDeps } from './net.ts';
import { classify, isHex32 } from './identify.ts';
import { discover } from './discovery.ts';
import { correlate } from './correlate.ts';
import { diagnose } from './diagnose.ts';
import { relayAdapter } from './protocols/relay.ts';
import type { ProtocolLookup } from './protocols/types.ts';
import { Report, SCHEMA_VERSION, type Protocol } from './report/schema.ts';

export interface Input {
  hash?: string;
  requestId?: string;
  chain?: string;
  protocol?: 'relay' | 'none';
}

export class InputError extends Error {}

export async function investigate(input: Input, config: Config, deps: Partial<NetDeps> = {}): Promise<Report> {
  const net: NetDeps = { fetch, sleep, timeoutMs: config.timeoutMs, retries: config.retries, ...deps };
  const started = Date.now();
  if (!input.hash === !input.requestId) throw new InputError('Give exactly one of --hash or --request-id.');

  const identifier = (input.hash ?? input.requestId)!.trim();
  let kind: string = input.requestId ? 'relay_request_id' : classify(identifier);
  if (input.requestId && !isHex32(identifier)) throw new InputError('A Relay request id is 0x followed by 64 hex characters.');
  if (kind === 'unsupported') throw new InputError('Unsupported identifier. Expected an EVM transaction hash or a Solana signature.');
  if (input.requestId && input.protocol === 'none') throw new InputError('--request-id needs the relay protocol.');
  if (input.requestId && input.chain) throw new InputError('--chain applies to --hash only.');

  let chains = config.chains.filter((c) => (kind === 'solana_signature' ? c.family === 'solana' : c.family === 'evm'));
  if (input.chain) {
    const chosen = config.chains.find((c) => c.key === input.chain);
    if (!chosen) throw new InputError(`Unknown chain "${input.chain}". Run --list-chains.`);
    if (!chains.includes(chosen)) throw new InputError(`This identifier format cannot belong to ${chosen.name}.`);
    chains = [chosen];
  }

  const relay = relayAdapter(config, net);
  const useRelay = input.protocol !== 'none';
  const skipped: ProtocolLookup = { name: 'relay', access: 'skipped', note: null, requests: [], errors: [] };

  const [lookups, byIdentifier] = await Promise.all([
    input.requestId ? [] : discover(identifier, chains, net),
    !useRelay ? skipped : input.requestId ? relay.findByRequestId(identifier) : relay.findByHash(identifier),
  ]);
  let protocol = byIdentifier;
  const transactions = lookups.flatMap((l) => (l.tx ? [l.tx] : []));

  // A 32-byte hex value that no chain has may be a Relay request id.
  if (useRelay && !input.requestId && kind === 'evm_hash' && !transactions.length && !protocol.requests.length) {
    const asId = await relay.findByRequestId(identifier);
    if (asId.requests.length) {
      protocol = { ...asId, errors: [...protocol.errors, ...asId.errors] };
      kind = 'relay_request_id';
    }
  }
  // The deposit's order id is a second, on-chain route to the request.
  const orderId = transactions.flatMap((t) => t.deposits)[0]?.orderId;
  if (useRelay && !protocol.requests.length && orderId && config.relayApiKey) {
    const byOrder = await relay.findByOrderId(orderId);
    protocol = { ...byOrder, errors: [...protocol.errors, ...byOrder.errors] };
  }

  const correlation = await correlate(protocol.requests, transactions, config.chains, net);
  const networksSearched = lookups.map((l) => ({ chain: l.chain.key, result: l.result, providers: l.providers }));
  const providerErrors = [...lookups.flatMap((l) => l.errors), ...protocol.errors, ...correlation.errors];
  const protocolOut: Protocol = { name: 'relay', access: protocol.access, note: protocol.note, requests: protocol.requests };

  const findings = diagnose({
    kind, identifier, networks: networksSearched, transactions: correlation.transactions,
    protocol: protocolOut, correlation, errors: providerErrors,
  });

  const limitations = [
    `Only these networks are supported: ${config.chains.map((c) => c.key).join(', ')}.`,
    'Native value moved by contracts (internal transfers) is not visible in EVM receipts.',
    'Token symbols and decimals are reported by the token contract and are not proof of authenticity.',
    ...(protocol.note ? [protocol.note] : []),
  ];

  return Report.parse({
    schemaVersion: SCHEMA_VERSION,
    meta: { tool: 'txlens', startedAt: new Date(started).toISOString(), durationMs: Date.now() - started, relayApiKey: !!config.relayApiKey },
    input: { identifier, kind, chain: input.chain ?? null },
    networksSearched,
    transactions: correlation.transactions,
    protocol: protocolOut,
    correlation: { links: correlation.links, delivery: correlation.delivery },
    evidenceSources: [...new Set([
      ...lookups.filter((l) => l.tx).flatMap((l) => `${l.chain.key} RPC ${l.providers.at(-1)}`),
      ...correlation.links.filter((l) => l.verification === 'success' || l.verification === 'failed').map((l) => `${l.chain} RPC`),
      ...protocol.requests.flatMap((r) => r.sources),
    ])],
    findings,
    providerErrors,
    recommendedActions: [...new Set(findings.filter((f) => f.severity !== 'info').flatMap((f) => f.nextSteps))],
    limitations,
  });
}

export function exitCode(report: Report): number {
  if (report.transactions.length || report.protocol.requests.length) return 0;
  const unchecked = report.networksSearched.some((n) => n.result === 'error')
    || ['error', 'unauthorized'].includes(report.protocol.access) && !report.networksSearched.length;
  return unchecked ? 4 : 3;
}
