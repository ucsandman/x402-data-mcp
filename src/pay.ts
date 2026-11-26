import { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } from '@x402/fetch';
import type { PaymentPolicy } from '@x402/fetch';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import { privateKeyToAccount } from 'viem/accounts';
import type { CatalogTool } from './catalog.js';

export type Wallet =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'ok'; address: string; key: `0x${string}` };

/** Reads the buyer's own key from the buyer's env. The key never leaves this process. */
export function walletFromEnv(env: Record<string, string | undefined>): Wallet {
  const raw = env.X402_PRIVATE_KEY?.trim();
  if (!raw) return { kind: 'none' };
  const key = (raw.startsWith('0x') ? raw : `0x${raw}`) as `0x${string}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return { kind: 'invalid' };
  return { kind: 'ok', address: privateKeyToAccount(key).address, key };
}

/** Only pay exactly the listed price, in the listed asset, on the listed network, to the listed wallet. */
export function exactPricePolicy(tool: CatalogTool): PaymentPolicy {
  return (_version, reqs) =>
    reqs.filter(
      (r) =>
        r.network === tool.network &&
        r.amount === tool.amount &&
        r.asset.toLowerCase() === tool.asset.toLowerCase() &&
        r.payTo.toLowerCase() === tool.payTo.toLowerCase(),
    );
}

export function payingFetch(fetchImpl: typeof fetch, wallet: Extract<Wallet, { kind: 'ok' }>, tool: CatalogTool) {
  const client = registerExactEvmScheme(new x402Client(), {
    signer: privateKeyToAccount(wallet.key),
    networks: [tool.network as `${string}:${string}`],
    policies: [exactPricePolicy(tool)],
  });
  return wrapFetchWithPayment(fetchImpl, client);
}

export function receipt(res: Response): string | undefined {
  const header = res.headers.get('payment-response') ?? res.headers.get('x-payment-response');
  if (!header) return undefined;
  try {
    const r = decodePaymentResponseHeader(header) as { transaction?: string; network?: string };
    return r.transaction ? `${r.network ?? ''} tx ${r.transaction}`.trim() : undefined;
  } catch {
    return undefined;
  }
}
