import type { Correlation } from './correlate.ts';
import type { Finding, NetworkResult, Protocol, ProviderIssue, Tx } from './report/schema.ts';

const SOLANA_DEPOSITORY = '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2';

export interface Evidence {
  kind: string;
  identifier: string;
  networks: NetworkResult[];
  transactions: Tx[];
  protocol: Protocol;
  correlation: Pick<Correlation, 'links' | 'delivery'>;
  errors: ProviderIssue[];
}

export function diagnose(e: Evidence): Finding[] {
  const out: Finding[] = [];
  const add = (
    type: string, severity: Finding['severity'], certainty: Finding['certainty'],
    explanation: string, evidence: string[] = [], nextSteps: string[] = [],
  ) => out.push({ type, severity, certainty, explanation, evidence, nextSteps });
  const ev = (t: Tx) => `${t.chain}:${t.hash}`;

  for (const t of e.transactions) {
    if (t.status === 'success') {
      add('TRANSACTION_SUCCEEDED', 'info', 'confirmed', `The transaction executed successfully on ${t.chain}.`, [ev(t)]);
      if (t.finality !== 'finalized') {
        add('NOT_FINAL', 'info', 'confirmed', `It is not finalized yet (${t.finality}) and could still be reorganized.`, [ev(t)],
          ['Check again once the block is finalized.']);
      }
    } else if (t.status === 'failed') {
      add('TRANSACTION_FAILED', 'error', 'confirmed',
        `The transaction was included on ${t.chain} but execution failed, so its transfers did not happen. The fee was still charged.`,
        [ev(t), ...(t.error ? [`error (${t.error.certainty}): ${t.error.message}`] : [])],
        ['Open the explorer trace to find the failing call.']);
    } else {
      add(t.status === 'pending' ? 'TRANSACTION_PENDING' : 'EXECUTION_UNKNOWN', 'warning', t.status === 'pending' ? 'confirmed' : 'unknown',
        t.status === 'pending' ? `The transaction is known on ${t.chain} but not yet included or confirmed.`
          : `The transaction is known on ${t.chain} but its execution result was not served.`,
        [ev(t)], ['Check again shortly, or query another RPC endpoint.']);
    }
  }

  const matches = e.networks.filter((n) => n.result === 'found');
  if (matches.length > 1) {
    add('MULTIPLE_NETWORK_MATCHES', 'warning', 'confirmed', `The same hash exists on ${matches.map((m) => m.chain).join(', ')}.`,
      [], ['Confirm with the customer which network they used.']);
  }

  const errored = e.networks.filter((n) => n.result === 'error');
  if (!e.transactions.length && !e.protocol.requests.length) {
    if (errored.length) {
      add('SEARCH_INCONCLUSIVE', 'warning', 'unknown',
        `Nothing was found, but ${errored.map((n) => n.chain).join(', ')} could not be checked.`, [],
        ['Retry, or set TXLENS_RPC_<CHAIN> to another endpoint.']);
    } else if (e.networks.length) {
      add('NOT_FOUND_ON_SEARCHED_NETWORKS', 'warning', 'confirmed',
        `Not found on ${e.networks.map((n) => n.chain).join(', ')}. It may exist on a network that was not searched, or not be visible to these nodes.`,
        [], ['Ask which network and wallet were used.', 'Check that the hash was copied in full.']);
    }
  }
  if (e.errors.some((x) => x.kind === 'rate_limited')) {
    add('RATE_LIMITED', 'warning', 'confirmed', 'At least one provider rate limited this run, so results may be partial.',
      [...new Set(e.errors.filter((x) => x.kind === 'rate_limited').map((x) => x.provider))], ['Wait and retry, or use a private endpoint.']);
  }
  if (e.errors.length) {
    add('PROVIDER_ERRORS', 'info', 'confirmed', `${e.errors.length} provider request(s) failed. See providerErrors.`,
      [...new Set(e.errors.map((x) => x.provider))]);
  }

  const deposits = e.transactions.flatMap((t) => t.deposits.map((d) => ({ t, d })));
  for (const { t, d } of deposits) {
    if (t.status !== 'success') continue;
    add('RELAY_DEPOSIT_ONCHAIN', 'info', d.source === 'event' ? 'confirmed' : 'inferred',
      `This transaction deposits into the Relay Depository (from ${d.source === 'event' ? 'a contract event' : 'transfer calldata'}).`,
      [ev(t), `orderId ${d.orderId}`]);
  }

  for (const t of e.transactions) {
    if (t.chain === 'solana' && t.interactions.includes(SOLANA_DEPOSITORY)) {
      add('RELAY_DEPOSITORY_PROGRAM_CALLED', 'info', 'confirmed',
        'This transaction calls Relay\'s Solana Depository program. Reading its orderId is not implemented.', [ev(t)]);
    }
  }

  const { access } = e.protocol;
  if (access === 'auth_required' || access === 'unauthorized') {
    add('RELAY_ACCESS_UNAVAILABLE', 'warning', 'unknown',
      access === 'auth_required'
        ? 'Relay was not searched by hash because no API key is set. This is not the same as "no Relay request".'
        : 'Relay refused the request (authorization). This is not the same as "no Relay request".',
      [], ['Set a valid RELAY_API_KEY, or rerun with --request-id <id> --protocol relay.']);
  } else if (access === 'error') {
    add('RELAY_UNAVAILABLE', 'warning', 'unknown', 'Relay could not be queried. On-chain results are still valid.', [], ['Retry later.']);
  } else if (access === 'not_found' && (deposits.length || e.kind === 'relay_request_id')) {
    add('RELAY_REQUEST_NOT_VISIBLE', 'warning', 'unknown',
      'Relay returned no matching request. It may be indexing, belong to another integrator and still be pending, or not exist.',
      deposits.map(({ d }) => `orderId ${d.orderId}`), ['Retry in a few minutes.', 'Ask the integrator for the requestId.']);
  }

  for (const r of e.protocol.requests) {
    const links = e.correlation.links.filter((l) => l.requestId === r.requestId);
    const of = (role: string) => links.filter((l) => l.role === role);
    const show = (l: (typeof links)[number]) => `${l.role} ${l.chain ?? 'unsupported chain'}:${l.hash} -> ${l.verification}`;
    const has = (role: string, v: string) => of(role).some((l) => l.verification === v);
    const id = `requestId ${r.requestId} status ${r.status}`;
    const reasons = [r.failReason && `failReason ${r.failReason}`, r.refundFailReason && `refundFailReason ${r.refundFailReason}`,
      r.revertReason && `revertReason ${r.revertReason}`].filter((x): x is string => !!x);

    for (const l of links) {
      if (l.verification === 'unsupported_chain') {
        add('UNVERIFIABLE_CHAIN', 'warning', 'unknown', `Relay lists a ${l.role} transaction on a chain this tool does not support.`,
          [show(l)], ['Check it on that chain\'s explorer.']);
      } else if (l.verification === 'not_found' || l.verification === 'error') {
        add('LINKED_TRANSACTION_NOT_VERIFIED', 'warning', 'unknown',
          `Relay lists a ${l.role} transaction that could not be confirmed on-chain. Node lag or pruned history can cause this.`,
          [show(l)], ['Check the explorer and retry.']);
      }
    }

    if (r.status === 'success') {
      if (has('fill', 'failed')) {
        add('STATUS_CONFLICT', 'error', 'confirmed', 'Relay reports success but a listed fill transaction failed on-chain.',
          [id, ...of('fill').map(show)], ['Escalate with both pieces of evidence.']);
      } else if (has('fill', 'success')) {
        add('DESTINATION_EXECUTED', 'info', 'confirmed', 'Relay reports success and the destination transaction executed.',
          [id, ...of('fill').map(show)]);
      } else {
        add('SUCCESS_NOT_VERIFIED', 'warning', 'unknown', 'Relay reports success but no destination transaction was verified.',
          [id, ...of('fill').map(show)], ['Do not confirm delivery to the customer until the destination transaction is verified.']);
      }
    } else if (r.status === 'refund') {
      if (has('refund', 'success')) {
        add('REFUND_CONFIRMED', 'info', 'confirmed', 'A refund transaction listed by Relay executed successfully. Check its transfers for the amount and address.',
          [id, ...reasons, ...of('refund').map(show)]);
      } else {
        add('REFUND_NOT_VERIFIED', 'warning', 'unknown', 'Relay reports a refund, but no successful refund transaction was verified.',
          [id, ...reasons, ...of('refund').map(show)], ['Do not tell the customer the refund arrived yet.']);
      }
    } else if (r.status === 'failure') {
      add('REQUEST_FAILED', 'error', 'confirmed',
        r.refundFailReason
          ? 'Relay reports a failure and no automatic refund will follow.'
          : 'Relay reports a failure. This is usually not final: it can still be retried or refunded.',
        [id, ...reasons, ...of('fill').map(show)],
        [r.refundFailReason ? 'Escalate for manual handling with the requestId.' : 'Keep checking until the status is success or refund.']);
    } else {
      if (has('deposit', 'success')) {
        add('DEPOSIT_CONFIRMED_DESTINATION_INCOMPLETE', 'warning', 'confirmed',
          'The source deposit succeeded and Relay has not completed the destination side.', [id, ...of('deposit').map(show)],
          ['Recheck shortly.', 'If it stays in this state well past the usual fill time, escalate with the requestId.']);
      } else {
        add('REQUEST_IN_PROGRESS', 'info', 'confirmed', 'Relay has not finished this request.', [id], ['Recheck shortly.']);
      }
      if (has('fill', 'success')) {
        add('STATUS_LAG', 'info', 'inferred', 'A destination transaction already succeeded; Relay status may not have caught up.',
          [id, ...of('fill').map(show)], ['Recheck the status.']);
      }
    }
    if (has('deposit', 'failed')) {
      add('SOURCE_DEPOSIT_FAILED', 'error', 'confirmed', 'A deposit transaction listed for this request failed on-chain.',
        [id, ...of('deposit').map(show)], ['Check whether a later deposit attempt succeeded.']);
    }
  }

  for (const d of e.correlation.delivery) {
    const facts = [d.expected && `expected ${d.expected}`, d.observed && `observed ${d.observed}`].filter((x): x is string => !!x);
    if (d.result === 'confirmed') add('DELIVERY_CONFIRMED', 'info', 'confirmed', d.detail, facts);
    else if (d.result === 'unverifiable') add('DELIVERY_UNVERIFIABLE', 'info', 'unknown', d.detail, facts, ['Check the explorer internal transfers for the recipient.']);
    else add(d.result === 'not_seen' ? 'DELIVERY_NOT_SEEN' : 'AMOUNT_BELOW_EXPECTED', 'warning', 'inferred',
      `${d.detail} A destination swap, extra call or fee can explain this.`, facts, ['Inspect the fill transaction transfers before drawing a conclusion.']);
  }
  return out;
}
