# TxLens: research findings

Checked 2026-12-20 against official docs and read-only calls. TxLens is an independent proof of concept, not affiliated with Relay.

"Observed" means a live call made on that date. "Documented" means the docs say so and it was not exercised.

## 1. Relay API

Base URL `https://api.relay.link`.

| Endpoint | Auth | Looks up by | Returns | Status |
| --- | --- | --- | --- | --- |
| `GET /intents/status/v3` | none | `requestId` | status, in/out tx hashes, chain ids, fail and refund reasons, revert reason | observed |
| `GET /requests/v3` | `x-api-key` required | tx hash (`term`, `depositTxHash`, `fillTxHash`, `refundTxHash`), `id`, `orderId` | full request: amounts, currencies, fees, txs | 400 without key (observed) |
| `GET /published-requests` | `x-api-key` required | same hash and id filters | public subset, all integrators, **terminal and at least 1 min old only** | 401 without key (observed) |
| `GET /chains` | none | | chains, depository addresses, explorers | observed, 58 chains |
| `GET /requests/v2` | | | retired 2026-11-24 | 404 (observed) |

Sources: [status](https://docs.relay.link/references/api/get-intents-status-v3), [requests](https://docs.relay.link/references/api/get-requests), [published requests](https://docs.relay.link/references/api/get-published-requests), [v3 migration](https://docs.relay.link/references/api/api_guides/migrating-to-requests-v3), [API keys](https://docs.relay.link/references/api/api-keys).

### Consequences for the design

1. **A transaction hash cannot be resolved to a Relay request without an API key.** `status/v3?hash=` answers `unknown`; `hash` is not a documented parameter.
2. `requests/v3` covers only your own requests and requests created without a key. Another integrator's request returns `403 REQUEST_NOT_OWNED` (documented). That is not "not found".
3. `published-requests` covers other integrators but never pending requests. A **stuck** transfer from another integrator is only visible through `status/v3` with its `requestId`.
4. `status/v3` carries no amounts, currencies or recipient. Amount and recipient checks need a key.
5. `status: "unknown"` means only that Relay reported nothing for that id.

### Statuses

`waiting`, `depositing`, `pending`, `submitted`, `success`, `failure`, `refund`. Only `success` and `refund` are final. `failure` is usually not final: it can be retried or refunded. A `failure` with `refundFailReason` set gets no automatic refund.

`revertReason` is raw contract output. Relay documents it as debugging-only.

### Rate limits (documented, self-serve keys)

`/requests/v3` 200/min, `/published-requests` 200/min, other endpoints 200/min. No unauthenticated limit was found in the pages read.

### requestId and orderId

- `requestId` is the API identifier. It is not derivable from chain data.
- `orderId` is the `bytes32 id` passed to the Depository contract, and it can be read from chain data.
- `status/v3?requestId=<orderId>` returned `unknown` for two real Base deposits (observed). The two are not interchangeable.
- Looking a request up by `orderId` needs `requests/v3` or `published-requests`, so a key.

### On-chain evidence that needs no key

The EVM Depository is at `0x4cd00e387622c35bddb9b4c962c136462338bc31` on all six target EVM chains (from `/chains`). It emits `RelayNativeDeposit(from, amount, id)` and `RelayErc20Deposit(from, token, amount, id)` ([reference](https://docs.relay.link/references/protocol/contracts/evm-depository)). Events from real deposits were read on Base (observed).

ERC-20 deposits can also be a plain transfer to the Depository with the id as the trailing 32 bytes of calldata ([source](https://docs.relay.link/references/protocol/guides/for-apps)).

So without a key the tool can show "this is a Relay deposit, orderId X, amount Y", but not where it went.

The Solana Depository is `99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2`; `DepositToken` instructions were seen in recent transactions (observed).

## 2. EVM RPC

Methods used: `eth_getTransactionByHash`, `eth_getTransactionReceipt`, `eth_getBlockByNumber` (timestamp, `finalized` tag), `eth_call` (token `symbol` and `decimals`).

One old transaction (from a block at about 40% of chain height) per endpoint:

| Chain | Proposed default | Old tx and receipt | Problems seen elsewhere |
| --- | --- | --- | --- |
| Ethereum | `ethereum-rpc.publicnode.com` | served | `eth.drpc.org`: 429 |
| Base | `mainnet.base.org` | served | 429 on `eth_getLogs`; `base-rpc.publicnode.com` returned no old block |
| Arbitrum | `arb1.arbitrum.io/rpc` | served | `arbitrum-one-rpc.publicnode.com`: **`result: null` for an old tx** |
| Polygon | `polygon.drpc.org` | served | publicnode: 403 archive; `polygon-rpc.com`: 401 |
| Optimism | `mainnet.optimism.io` | served | publicnode returned no old block |
| BNB Chain | `bsc-dataseed.bnbchain.org` | served | publicnode: 403 on the old receipt |

All proposed defaults answered the `finalized` block tag.

**A pruned node can answer `null` for a transaction that exists.** A `null` from one public endpoint is weak evidence. The tool should try a fallback endpoint before reporting `not_found`, name the endpoints it asked, and let users override each URL.

Other limits:

- Native value moved by a contract (internal transfer) does not appear in receipts. Seeing it needs trace methods, which were not tested and are not assumed. Native delivery through a router is therefore `unknown`.
- Revert reasons are not in receipts. Replaying with `eth_call` needs historical state and can differ from the real execution. It is best-effort and labeled inferred.
- A pending transaction is visible only to nodes that hold it.

## 3. Solana RPC

`https://api.mainnet-beta.solana.com`, methods `getTransaction` (`jsonParsed`, `maxSupportedTransactionVersion`) and `getSignatureStatuses` (`searchTransactionHistory: true`).

Observed: both work; `getFirstAvailableBlock` returned 0; `maxSupportedTransactionVersion: 1` is accepted. The public endpoint is rate limited and shared; exact limits were not confirmed.

## 4. Multichain discovery services

| Service | Finding | MVP |
| --- | --- | --- |
| Etherscan API V2 | Key required. Free tier excludes Base, Optimism and BNB Chain ([supported chains](https://docs.etherscan.io/supported-chains)) | No |
| Blockscout PRO API | Key required. Multichain search exists; a hash lookup and BNB coverage were not confirmed ([docs](https://docs.blockscout.com/devs/pro-api)) | No |
| Parallel RPC | 7 calls, no key | **Yes** |

## 5. Not verified

- `requests/v3` records for your own integrator, and free-key terms.

## 6. Observed with a key (2026-12-20)

- `requests/v3` returned `403 REQUEST_NOT_OWNED` for another integrator's request, as documented.
- `published-requests` returned it. Its `data` held only `inTxs`, `outTxs` and `route`, and `route` had `actual` but no `quoted`. No `failReason` or minimum amount was present, so failure reasons are taken from `status/v3`.
- History depth beyond the single sample per endpoint.
