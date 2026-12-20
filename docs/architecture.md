# TxLens: architecture

Basis: [research.md](research.md).

## Flow

```mermaid
flowchart TD
  CLI[CLI: parse and validate] --> ID[Classify identifier]
  ID --> ENGINE[investigate]
  ENGINE --> DISC[Discovery: parallel chain lookups]
  ENGINE --> PROTO[Relay adapter]
  DISC --> EVM[EVM adapter - JSON-RPC, viem decoding]
  DISC --> SOL[Solana adapter - JSON-RPC]
  PROTO --> LINKED[Fetch protocol-linked txs]
  LINKED --> EVM
  LINKED --> SOL
  EVM --> CORR[Correlate]
  SOL --> CORR
  PROTO --> CORR
  CORR --> DIAG[Diagnostic rules]
  DIAG --> REPORT[Investigation object - Zod]
  REPORT --> TEXT[Terminal report]
  REPORT --> JSON[JSON]
```

`investigate(input, deps)` returns the report object and never prints or exits. REST or MCP can call it later.

## Identifiers

| Input | Treated as |
| --- | --- |
| `0x` + 64 hex | EVM hash candidate. If no chain has it, also tried as a Relay `requestId` |
| Base58 decoding to 64 bytes | Solana signature |
| `--request-id` | Relay `requestId` |
| anything else | unsupported, exit 2 |

## Relay lookup, in order

1. `requestId` known: `status/v3` (no key).
2. Hash and `RELAY_API_KEY` set: `requests/v3`, then `published-requests`.
3. Hash and no key: report `auth_required`, never `not_found`. If the receipt shows a Depository deposit, report its `orderId`.

## Correlation

A link between two transactions needs one of:

- `protocol`: Relay lists both under one request.
- `onchain`: a Depository `id` equals an `orderId` Relay returned.

Matching amounts, addresses or timing never create a link. Each linked hash is then fetched from its chain, and Relay's claim is compared with what the chain shows.

## Findings

```ts
{ type, severity: "info"|"warning"|"error",
  certainty: "confirmed"|"inferred"|"unknown",
  explanation, evidence: EvidenceRef[], nextSteps: string[] }
```

Rules are pure functions from evidence to findings. No rule says funds are delivered, refunded or lost unless a successful transaction shows it.

## Layout

```
src/
  cli.ts
  investigate.ts
  config.ts            chain registry, env, timeouts
  identify.ts
  discovery.ts
  chains/{types,evm,solana}.ts
  protocols/{types,relay}.ts
  correlate.ts
  diagnose.ts
  report/{schema,text}.ts
  net.ts               fetch with timeout, retry, backoff, concurrency
test/
  fixtures/            simulated, labeled as such
```

Two interfaces only: `ChainAdapter` (`lookup(hash)`) and `ProtocolAdapter` (`findByHash`, `findByRequestId`).

## Behavior

- Per chain result: `found`, `not_found` or `error`. All matches are returned.
- `not_found` needs a `null` from each configured endpoint for that chain (primary and fallback).
- Retries: 2, with backoff, for timeouts, 429 and 5xx only. Honor `Retry-After` when sent.
- Amounts are `bigint` in memory and decimal strings in JSON.
- External strings (token symbols, revert reasons) are stripped of control characters and length capped.
- API keys never appear in output, errors or logged URLs.

| Exit code | Meaning |
| --- | --- |
| 0 | Investigation completed (findings may report a failed transaction) |
| 1 | Internal error |
| 2 | Invalid input |
| 3 | Not found on searched networks |
| 4 | Inconclusive: provider errors prevented an answer |

## Dependencies

Runtime: `viem` (ABI decoding and units; RPC calls share one small client with the Solana adapter, so timeouts and retries behave the same), `zod`. Dev: `typescript`, `tsx`, `vitest`. Arguments use `node:util` `parseArgs`.

No Solana SDK: two read-only JSON-RPC methods validated with Zod are enough. This departs from the suggested stack.

## MVP boundaries

| In | Out for now |
| --- | --- |
| Six EVM chains and Solana | Trace-based native transfer detection |
| ERC-20 transfers, native top-level value, SPL balance changes | Decoding arbitrary contracts or programs |
| Relay status, and hash lookup with a key | Solana Depository `orderId` decoding |
| Text and JSON reports, fixture tests, optional live tests | Indexers, persistent cache |

## Build order

1. Scaffold, identifier classification, chain registry.
2. Discovery and EVM investigation.
3. Solana investigation.
4. Relay adapter.
5. Correlation and diagnostics.
6. Reports and CLI.
7. Tests (also written alongside 1 to 6).
8. README and live demo.
