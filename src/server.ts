import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { SELLERS, TOOLS, type CatalogTool } from './catalog.js';
import { payingFetch, receipt, walletFromEnv, type Wallet } from './pay.js';

export const NAME = 'x402-data-mcp';
export const VERSION = '0.1.0';
const MAX_TEXT = 100_000;
const DEFAULT_MAX_USD = 0.05;

export interface Options {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
}

const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });

export function toolDescription(t: CatalogTool): string {
  return `${t.description} Price: $${t.priceUsd} USDC per call, paid over x402 on Base from the wallet in X402_PRIVATE_KEY (not charged when the call fails).`;
}

export function inputShape(t: CatalogTool) {
  const shape: Record<string, z.ZodType> = {};
  for (const p of t.params) {
    let s = z.string().describe(p.description);
    if (p.pattern) s = s.regex(new RegExp(p.pattern));
    shape[p.name] = p.required ? s : s.optional();
  }
  return shape;
}

export function buildUrl(t: CatalogTool, args: Record<string, unknown>): string {
  const url = new URL(t.url);
  for (const p of t.params) {
    const v = args[p.name];
    if (typeof v === 'string' && v !== '') url.searchParams.set(p.name, v);
  }
  return url.toString();
}

function noWalletMessage(t: CatalogTool, wallet: Wallet): string {
  const why =
    wallet.kind === 'invalid'
      ? 'X402_PRIVATE_KEY is set but is not a 32-byte hex private key.'
      : 'No wallet is configured (X402_PRIVATE_KEY is not set).';
  return [
    `${why} This tool costs $${t.priceUsd} USDC per call on Base, paid with x402.`,
    'To enable paid calls, set X402_PRIVATE_KEY in this MCP server\'s env to the private key of a Base wallet holding a little USDC.',
    `The key stays on this machine: it only signs a USDC transfer of exactly ${t.amount} atomic units ($${t.priceUsd}) to ${t.payTo} per call.`,
    `Endpoint: GET ${t.url}`,
  ].join('\n');
}

async function callPaid(t: CatalogTool, args: Record<string, unknown>, fetchImpl: typeof fetch, env: Options['env']): Promise<CallToolResult> {
  const wallet = walletFromEnv(env ?? {});
  const parsedMax = Number(env?.X402_MAX_USD);
  const maxUsd = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : DEFAULT_MAX_USD;
  if (Number(t.priceUsd) > maxUsd) {
    return text(`Refused: this tool costs $${t.priceUsd}, above X402_MAX_USD ($${maxUsd}).`, true);
  }
  const url = buildUrl(t, args);
  const doFetch = wallet.kind === 'ok' ? payingFetch(fetchImpl, wallet, t) : fetchImpl;
  let res: Response;
  try {
    res = await doFetch(url, { headers: { accept: 'application/json' } });
  } catch (err) {
    return text(`Request or payment failed before a response: ${(err as Error).message}`, true);
  }
  const body = await res.text();
  if (res.status === 402) {
    if (wallet.kind !== 'ok') return text(noWalletMessage(t, wallet), true);
    return text(`Payment was not accepted (HTTP 402). Check that ${wallet.address} holds at least $${t.priceUsd} USDC on Base.\n${body.slice(0, 2000)}`, true);
  }
  if (!res.ok) return text(`HTTP ${res.status} (not charged): ${body.slice(0, 4000)}`, true);
  const paid = receipt(res);
  const out = body.length > MAX_TEXT ? `${body.slice(0, MAX_TEXT)}\n[truncated at ${MAX_TEXT} chars]` : body;
  return { content: [{ type: 'text', text: out }, ...(paid ? [{ type: 'text' as const, text: `Paid $${t.priceUsd} USDC (${paid}).` }] : [])] };
}

export function catalogText(env: Options['env']): string {
  const wallet = walletFromEnv(env ?? {});
  const status =
    wallet.kind === 'ok'
      ? `Wallet configured: ${wallet.address} (Base). Paid tools pay automatically.`
      : wallet.kind === 'invalid'
        ? 'X402_PRIVATE_KEY is set but invalid; paid tools will not pay.'
        : 'No wallet configured: paid tools return the price and payment instructions instead of data. Set X402_PRIVATE_KEY to enable.';
  const rows = TOOLS.map((t) => `| ${t.name} | $${t.priceUsd} | ${t.title} | ${t.url} |`);
  return [
    status,
    '',
    'Sellers: ' + SELLERS.map((s) => `${s.title} (${s.origin})`).join('; '),
    'All prices are per call, in USDC on Base, paid with x402. Failed calls (400/404/502) are not charged.',
    '',
    '| tool | price | what it returns | endpoint |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n');
}

export function createServer(opts: Options = {}): McpServer {
  const fetchImpl = opts.fetch ?? fetch;
  const env = opts.env ?? process.env;
  const server = new McpServer({ name: NAME, version: VERSION });

  server.registerTool(
    'list_tools_and_prices',
    {
      title: 'List paid data tools and prices (free)',
      description:
        'Free. Lists every paid tool in this server with its price in USDC, what it returns and its x402 endpoint, and whether a payment wallet is configured.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => text(catalogText(env)),
  );

  for (const t of TOOLS) {
    server.registerTool(
      t.name,
      {
        title: `${t.title} ($${t.priceUsd})`,
        description: toolDescription(t),
        inputSchema: inputShape(t),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async (args: Record<string, unknown>) => callPaid(t, args, fetchImpl, env),
    );
  }
  return server;
}
