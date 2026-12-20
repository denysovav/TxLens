# TxLens

A read-only command line tool that investigates a blockchain transaction for a support engineer, including Relay cross-chain transfers.

An independent proof of concept. **Not affiliated with Relay.**

## The problem

A customer writes "my bridge didn't arrive" and pastes a hash. Before saying anything useful, the engineer has to work out which chain it is on, whether it succeeded, what moved, what the protocol thinks, and whether the chain agrees. That is several explorers and often a round of questions back to the customer.

TxLens does that pass from one identifier. The aim is fewer clarification requests and fewer engineering escalations that lack evidence. No time savings have been measured.

Three rules shape the output:

- "Not found", "not allowed to look" and "the provider failed" are different answers.
- What a protocol reports and what a chain shows are printed separately.
- A finding is marked `confirmed`, `inferred` or `unknown`.

## Quick start

Needs Node.js 22 or later.

```bash
npm install
```

```bash
npm run investigate -- --request-id 0x17977852231e6888098d5fe9799e58575944e96644355729a5f6f71e49fc69c5
```

No API key is needed for that command.

## Commands

```bash
npm run investigate -- --hash <transaction_hash_or_signature>
npm run investigate -- --hash <hash> --chain base
npm run investigate -- --hash <hash> --protocol none
npm run investigate -- --request-id <requestId> --protocol relay
npm run -s investigate -- --hash <hash> --format json
npm run investigate -- --list-chains
```

| Exit code | Meaning |
| --- | --- |
| 0 | Investigated. Findings may still report a failed transaction |
| 1 | Internal error |
| 2 | Invalid input |
| 3 | Not found on the searched networks |
| 4 | Inconclusive: a provider error prevented an answer |

## Configuration

Copy `.env.example` to `.env`. Everything is optional.

| Variable | Purpose |
| --- | --- |
| `RELAY_API_KEY` | Lets Relay requests be searched by transaction hash. Create one in the [Relay Dashboard](https://dashboard.relay.link) |
| `TXLENS_RPC_<CHAIN>` | Comma separated RPC URLs replacing the defaults |
| `TXLENS_TIMEOUT_MS` | Per request timeout, default 8000 |

## Supported

Chains: Ethereum, Base, Arbitrum One, Polygon, Optimism, BNB Chain, Solana. Protocols: Relay.

| What you give it | Without a key | With a key |
| --- | --- | --- |
| Transaction hash | Chain discovery, on-chain detail, Relay deposit and `orderId` on EVM | Also the Relay request and both sides of the transfer |
| Relay `requestId` | Status, and both transactions checked on-chain | Also amount and recipient comparison |

The keyed hash lookup was run against the real API on 2026-12-20, through `published-requests`. Records of your own integrator from `requests/v3` have not been exercised.

Published records (other integrators) carry no quoted amounts. For those, the recipient's receipt is compared with the amount Relay says it delivered, **not** with what the customer was quoted, and the finding says so.

A real refund to try (the status works without a key):

```bash
npm run investigate -- --request-id 0x17977889393200c10cb5740951a36251b4b55e25b404e9a612a628af08e6c1c6
```

## Example support workflow

1. The customer sends a hash. Run `--hash`.
2. TxLens finds the chain. If the transaction failed, you have the answer and the fee explanation.
3. If it is a Relay deposit, get the request (with a key, automatic; without, ask for the `requestId`).
4. Read the findings. `DESTINATION_EXECUTED` means the destination transaction is verified. `SUCCESS_NOT_VERIFIED` or `REFUND_NOT_VERIFIED` mean do not promise anything yet.
5. Paste the JSON into the escalation if engineering needs it.

## Example output

Real public transfer, run without a key on 2026-12-20, shortened:

```text
TxLens  0x17977852231e6888098d5fe9799e58575944e96644355729a5f6f71e49fc69c5
read as relay request id  ·  911 ms

TRANSACTIONS
  ethereum (1)  SUCCESS  finalized, 131 confirmations
    hash      0x76a4e87cf0221caf751cce41f03e99058d12cce23231bf65a629dcaac4613dfb
    fee       0.001369820924724408 ETH
    transfers ...
              560.693228 USDC  0x2E5a05…BEFa94 -> 0x4cD00E…38BC31
    deposit   Relay orderId 0x192afa755033ca73f5c1616e2990b7f27fac8cb87aa5ac52a89d7d815cb7fb9f

  solana (792703809)  SUCCESS  finalized
    transfers 4KdsvcEJ…FmSJY3  -552.136592 USDC
              77yWUdyZ…JxMF1C  +552.136592 USDC

RELAY
  access: ok. No API key: only the public status record, without amounts or recipient.
  request 0x17977852231e6888098d5fe9799e58575944e96644355729a5f6f71e49fc69c5
    status (reported by Relay)  SUCCESS
    route        chain 1 -> chain 792703809
    deposit  ethereum  chain says: success  0x76a4…3dfb
    fill     solana    chain says: success  4wJu…JYxZ

FINDINGS
  · DESTINATION_EXECUTED [confirmed]
      Relay reports success and the destination transaction executed.
  · DELIVERY_UNVERIFIABLE [unknown]
      Relay did not expose the recipient and output currency (needs an API key with access).
```

The same run as JSON (excerpt):

```json
{
  "schemaVersion": "1",
  "input": { "identifier": "0x1797…69c5", "kind": "relay_request_id", "chain": null },
  "correlation": {
    "links": [
      { "role": "deposit", "chain": "ethereum", "basis": ["protocol"], "verification": "success" },
      { "role": "fill", "chain": "solana", "basis": ["protocol"], "verification": "success" }
    ]
  },
  "findings": [
    { "type": "DESTINATION_EXECUTED", "severity": "info", "certainty": "confirmed" }
  ]
}
```

Top-level keys: `schemaVersion`, `meta`, `input`, `networksSearched`, `transactions`, `protocol`, `correlation`, `evidenceSources`, `findings`, `providerErrors`, `recommendedActions`, `limitations`. The schema is [`src/report/schema.ts`](src/report/schema.ts), and every report is validated against it before output.

## Architecture

```mermaid
flowchart TD
  CLI --> ENGINE[investigate]
  ENGINE --> ID[identify]
  ENGINE --> DISC[discovery: EVM and Solana adapters]
  ENGINE --> RELAY[Relay adapter]
  DISC --> CORR[correlate]
  RELAY --> CORR
  CORR --> DIAG[diagnose]
  DIAG --> OUT[validated report: text or JSON]
```

`investigate()` returns a report and never prints or exits, so a REST or MCP layer can call it unchanged. Details: [docs/architecture.md](docs/architecture.md). API findings: [docs/research.md](docs/research.md).

### Decisions

- **Parallel RPC instead of an indexer.** No key is needed. Etherscan's free tier excludes three of the six chains, and Blockscout needs a key and its coverage was not confirmed.
- **A fallback endpoint before "not found".** A pruned public node can answer `null` for a transaction that exists.
- **No Solana SDK.** Two read-only RPC methods, validated with Zod.
- **Correlation only from evidence.** A protocol record or a matching `orderId`. Never matching amounts or timing.

## Testing

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run test:live
```

`npm test` uses **simulated** data from `test/fixtures/world.ts` and no network. `test:live` calls public endpoints.

## Known limitations

- Without a key, a source hash cannot be traced to its destination.
- For another integrator's request, a shortfall against the quote cannot be detected.
- With a key, pending requests belonging to other integrators are still not searchable by hash.
- Native currency moved by a contract does not appear in EVM receipts, so that delivery is `unknown`.
- EVM revert reasons come from replaying the call on the parent block and are marked `inferred`.
- Solana Depository calls are detected, but their `orderId` is not decoded.
- Token symbols and decimals are whatever the token contract says.
- Public RPC endpoints rate limit and prune history. Polygon has no fallback by default.
- A request with many duplicate or retried deposits has had no testing.

## Roadmap (not implemented)

1. REST API with OpenAPI, authentication, caching and rate limiting.
2. MCP server with AI-assisted summaries and draft customer replies.
3. Zendesk, Intercom and Slack triggers, batch runs, escalation reports.
4. Failure pattern detection, monitoring, dashboards, more chains and protocols.

## License

MIT
