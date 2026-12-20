import type { Report, Transfer, Tx } from './schema.ts';

const short = (a: string | null) => (a === null ? '-' : a.length > 20 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a);
const transfer = (x: Transfer) => {
  const amount = x.formatted ?? `${x.amount} (raw)`;
  const symbol = x.asset.symbol ?? short(x.asset.address);
  if (x.kind === 'balance_change') return x.to ? `${short(x.to)}  +${amount} ${symbol}` : `${short(x.from)}  -${amount} ${symbol}`;
  return `${amount} ${symbol}  ${short(x.from)} -> ${short(x.to)}`;
};

const MAX_TRANSFERS = 8;

function transaction(t: Tx): string[] {
  return [
    `${t.chain} (${t.chainId})  ${t.status.toUpperCase()}  ${t.finality}${t.confirmations === null ? '' : `, ${t.confirmations} confirmations`}`,
    `  hash      ${t.hash}`,
    `  block     ${t.block ?? '-'}  ${t.timestamp ?? ''}`,
    `  from      ${t.sender ?? '-'}`,
    ...(t.recipient ? [`  to        ${t.recipient}`] : []),
    ...(t.fee ? [`  fee       ${t.fee.formatted} ${t.fee.symbol}`] : []),
    ...(t.error ? [`  error     ${t.error.message} (${t.error.certainty})`] : []),
    ...t.transfers.slice(0, MAX_TRANSFERS).map((x, i) => `  ${i ? '         ' : 'transfers'} ${transfer(x)}`),
    ...(t.transfers.length > MAX_TRANSFERS ? [`            … ${t.transfers.length - MAX_TRANSFERS} more in JSON output`] : []),
    ...t.deposits.map((d) => `  deposit   Relay orderId ${d.orderId}`),
    `  explorer  ${t.explorerUrl}`,
  ];
}

export function renderText(r: Report): string {
  const lines: string[] = [];
  const section = (title: string, body: string[]) => {
    if (body.length) lines.push('', title, ...body.map((l) => `  ${l}`));
  };

  lines.push(`TxLens  ${r.input.identifier}`, `read as ${r.input.kind.replaceAll('_', ' ')}  ·  ${r.meta.durationMs} ms`);
  section('DISCOVERY', r.networksSearched.map((n) => `${n.chain.padEnd(9)} ${n.result === 'error' ? 'could not check' : n.result.replace('_', ' ')}`));
  section('TRANSACTIONS', r.transactions.flatMap((t, i) => [...(i ? [''] : []), ...transaction(t)]));

  const p = r.protocol;
  section('RELAY', p.access === 'skipped' ? [] : [
    `access: ${p.access.replace('_', ' ')}${p.note ? `. ${p.note}` : ''}`,
    ...p.requests.flatMap((q) => [
      `request ${q.requestId}`,
      `  status (reported by Relay)  ${q.status.toUpperCase()}`,
      `  route        chain ${q.originChainId ?? '?'} -> chain ${q.destinationChainId ?? '?'}`,
      ...(q.recipient ? [`  recipient    ${q.recipient}`] : []),
      ...(q.failReason ? [`  fail reason  ${q.failReason}`] : []),
      ...(q.refundFailReason ? [`  refund fail  ${q.refundFailReason}`] : []),
      ...(q.revertReason ? [`  revert       ${q.revertReason} (raw contract output, internal use)`] : []),
      ...r.correlation.links.filter((l) => l.requestId === q.requestId).map((l) =>
        `  ${l.role.padEnd(8)} ${(l.chain ?? 'unsupported').padEnd(9)} chain says: ${l.verification.replace('_', ' ')}  ${l.hash}`),
    ]),
  ]);

  const mark = { error: '✗', warning: '!', info: '·' };
  section('FINDINGS', r.findings.flatMap((f) => [
    `${mark[f.severity]} ${f.type} [${f.certainty}]`,
    `    ${f.explanation}`,
    ...f.evidence.map((x) => `      ${x}`),
  ]));
  section('NEXT STEPS', r.recommendedActions.map((a, i) => `${i + 1}. ${a}`));
  section('PROVIDER ERRORS', r.providerErrors.map((x) => `${x.chain ?? 'relay'} via ${x.provider}: ${x.kind}, ${x.message}`));
  return lines.join('\n');
}
