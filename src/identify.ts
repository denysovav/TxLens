export type IdentifierKind = 'evm_hash' | 'solana_signature' | 'relay_request_id' | 'unsupported';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Number of bytes a Base58 string decodes to, or null if it is not Base58. */
export function base58Length(s: string): number | null {
  if (!s) return null;
  let n = 0n;
  for (const ch of s) {
    const i = BASE58.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let bytes = 0;
  for (; n > 0n; n >>= 8n) bytes++;
  for (const ch of s) {
    if (ch !== '1') break;
    bytes++;
  }
  return bytes;
}

export const isHex32 = (s: string) => /^0x[0-9a-fA-F]{64}$/.test(s);

/** The format only narrows the search. It does not prove which chain holds the transaction. */
export function classify(input: string): IdentifierKind {
  if (isHex32(input)) return 'evm_hash';
  if (input.length >= 64 && input.length <= 90 && base58Length(input) === 64) return 'solana_signature';
  return 'unsupported';
}
