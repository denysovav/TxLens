import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { loadConfig } from './config.ts';
import { exitCode, InputError, investigate } from './investigate.ts';
import { renderText } from './report/text.ts';

const HELP = `TxLens: read-only cross-chain transaction investigator (not affiliated with Relay)

Usage:
  npm run investigate -- --hash <hash|signature> [--chain <key>] [--protocol relay|none]
  npm run investigate -- --request-id <id> --protocol relay
  npm run investigate -- --list-chains

Options:
  --format text|json   default: text (use "npm run -s" for clean JSON)
  -h, --help

Environment (or .env): RELAY_API_KEY, TXLENS_RPC_<CHAIN>, TXLENS_TIMEOUT_MS

Exit codes: 0 investigated, 1 internal error, 2 invalid input, 3 not found, 4 inconclusive`;

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      hash: { type: 'string' }, 'request-id': { type: 'string' }, chain: { type: 'string' },
      protocol: { type: 'string' }, format: { type: 'string', default: 'text' },
      'list-chains': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
  if (existsSync('.env')) process.loadEnvFile('.env');
  const config = loadConfig();

  if (values.help) return console.log(HELP), 0;
  if (values['list-chains']) {
    for (const c of config.chains) console.log(`${c.key.padEnd(9)} ${c.name.padEnd(13)} ${c.family.padEnd(7)} id ${c.id}`);
    return 0;
  }
  if (values.format !== 'text' && values.format !== 'json') throw new InputError('--format must be text or json.');
  const protocol = values.protocol;
  if (protocol !== undefined && protocol !== 'relay' && protocol !== 'none') throw new InputError('--protocol must be relay or none.');

  const report = await investigate(
    { hash: values.hash, requestId: values['request-id'], chain: values.chain?.toLowerCase(), protocol }, config,
  );
  console.log(values.format === 'json' ? JSON.stringify(report, null, 2) : renderText(report));
  return exitCode(report);
}

main().then(
  (code) => { process.exitCode = code; },
  (e: Error & { code?: string }) => {
    const usage = e instanceof InputError || e.code?.startsWith('ERR_PARSE_ARGS');
    console.error(usage ? `${e.message}\nRun with --help for usage.` : `Internal error: ${e.message}`);
    process.exitCode = usage ? 2 : 1;
  },
);
