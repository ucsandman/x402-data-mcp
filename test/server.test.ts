import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { encodePaymentRequiredHeader, encodePaymentResponseHeader, decodePaymentSignatureHeader } from '@x402/core/http';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createServer, buildUrl, VERSION, NAME } from '../src/server.js';
import { TOOLS } from '../src/catalog.js';

const WALLET = '0x2a15C6A98324e179dD9adf87bDD59F9C77f19d12';
const enrich = TOOLS.find((t) => t.name === 'enrich_company')!;

type Call = { url: string; headers: Headers };

async function connect(fetchImpl: typeof fetch, env: Record<string, string | undefined> = {}) {
  const server = createServer({ fetch: fetchImpl, env });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

function recorder(respond: (call: Call, n: number) => Response) {
  const calls: Call[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const call = { url: req.url, headers: req.headers };
    calls.push(call);
    return respond(call, calls.length);
  }) as typeof fetch;
  return { f, calls };
}

function paymentRequired(t = enrich, overrides: Record<string, string> = {}) {
  return encodePaymentRequiredHeader({
    x402Version: 2,
    error: 'Payment required',
    resource: { url: t.url, description: t.description, mimeType: 'application/json' },
    accepts: [
      {
        scheme: 'exact',
        network: t.network as `${string}:${string}`,
        amount: t.amount,
        asset: t.asset,
        payTo: t.payTo,
        maxTimeoutSeconds: 60,
        extra: { name: 'USD Coin', version: '2' },
        ...overrides,
      },
    ],
  });
}

const resultText = (r: { content: unknown }) => (r.content as { text: string }[]).map((c) => c.text).join('\n');

describe('catalog', () => {
  it('has 23 paid tools from both sellers, all paying the one wallet on Base in USDC', () => {
    expect(TOOLS).toHaveLength(23);
    expect(new Set(TOOLS.map((t) => t.name)).size).toBe(23);
    expect(new Set(TOOLS.map((t) => t.seller))).toEqual(new Set(['data', 'toolbox']));
    for (const t of TOOLS) {
      expect(t.payTo).toBe(WALLET);
      expect(t.network).toBe('eip155:8453');
      expect(t.asset.toLowerCase()).toBe('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
      expect(Number(t.amount)).toBe(Math.round(Number(t.priceUsd) * 1e6));
    }
  });

  it('every example satisfies its tool input patterns and required params', () => {
    for (const t of TOOLS) {
      for (const p of t.params) {
        const v = t.example[p.name];
        if (p.required) expect(v, `${t.name}.${p.name}`).toBeTruthy();
        if (v && p.pattern) expect(new RegExp(p.pattern).test(v), `${t.name}.${p.name}=${v}`).toBe(true);
      }
    }
  });

  it('version constant matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(VERSION).toBe(pkg.version);
    expect(NAME).toBe(pkg.name);
    const sj = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8'));
    expect(sj.version).toBe(pkg.version);
    expect(sj.packages[0].version).toBe(pkg.version);
    expect(sj.name).toBe(pkg.mcpName);
  });
});

describe('MCP surface', () => {
  it('lists 24 tools: one free catalog tool plus one per paid route, each stating its price', async () => {
    const client = await connect(recorder(() => new Response('{}')).f);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(24);
    const free = tools.find((t) => t.name === 'list_tools_and_prices')!;
    expect(free.annotations?.readOnlyHint).toBe(true);
    for (const t of TOOLS) {
      const listed = tools.find((x) => x.name === t.name)!;
      expect(listed.description).toContain(`$${t.priceUsd} USDC per call`);
      expect(listed.annotations?.readOnlyHint).toBe(false);
      const required = t.params.filter((p) => p.required).map((p) => p.name).sort();
      expect(((listed.inputSchema.required as string[]) ?? []).sort()).toEqual(required);
      expect(Object.keys(listed.inputSchema.properties ?? {}).sort()).toEqual(t.params.map((p) => p.name).sort());
    }
  });

  it('free catalog tool lists every tool and price and makes no request', async () => {
    const rec = recorder(() => new Response('{}'));
    const client = await connect(rec.f);
    const r = await client.callTool({ name: 'list_tools_and_prices', arguments: {} });
    const out = resultText(r);
    for (const t of TOOLS) expect(out).toContain(`| ${t.name} | $${t.priceUsd} |`);
    expect(out).toContain('No wallet configured');
    expect(rec.calls).toHaveLength(0);
  });

  it('buildUrl drops empty optional params and encodes values', () => {
    expect(buildUrl(enrich, { domain: 'stripe.com' })).toBe('https://x402-wallet-balances.vercel.app/enrich?domain=stripe.com');
    const news = TOOLS.find((t) => t.name === 'search_google_news')!;
    expect(buildUrl(news, { q: 'a b&c', time: '' })).toBe('https://x402-wallet-balances.vercel.app/news?q=a+b%26c');
  });
});

describe('paid calls', () => {
  it('without a wallet: returns price and setup steps, never pays', async () => {
    const rec = recorder(() => new Response('{}', { status: 402, headers: { 'payment-required': paymentRequired() } }));
    const client = await connect(rec.f);
    const r = await client.callTool({ name: 'enrich_company', arguments: { domain: 'stripe.com' } });
    expect(r.isError).toBe(true);
    const out = resultText(r);
    expect(out).toContain('$0.01 USDC per call');
    expect(out).toContain('X402_PRIVATE_KEY');
    expect(out).toContain(WALLET);
    expect(rec.calls).toHaveLength(1);
    expect(rec.calls[0].url).toBe('https://x402-wallet-balances.vercel.app/enrich?domain=stripe.com');
    expect(rec.calls[0].headers.get('payment-signature')).toBeNull();
  });

  it('rejects bad input before any request', async () => {
    const rec = recorder(() => new Response('{}'));
    const client = await connect(rec.f);
    const r = await client.callTool({ name: 'get_balances', arguments: { address: 'not-an-address' } });
    expect(r.isError).toBe(true);
    expect(rec.calls).toHaveLength(0);
  });

  it('with a wallet: signs exactly the listed price to the listed wallet and returns the data', async () => {
    const key = generatePrivateKey();
    const rec = recorder((call, n) =>
      n === 1
        ? new Response('{}', { status: 402, headers: { 'payment-required': paymentRequired() } })
        : new Response(JSON.stringify({ name: 'Stripe' }), {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'payment-response': encodePaymentResponseHeader({ success: true, transaction: '0xabc', network: 'eip155:8453', payer: privateKeyToAccount(key).address }),
            },
          }),
    );
    const client = await connect(rec.f, { X402_PRIVATE_KEY: key });
    const r = await client.callTool({ name: 'enrich_company', arguments: { domain: 'stripe.com' } });
    const out = resultText(r);
    expect(r.isError).toBeFalsy();
    expect(out).toContain('"name":"Stripe"');
    expect(out).toContain('Paid $0.01 USDC (eip155:8453 tx 0xabc)');
    expect(rec.calls).toHaveLength(2);
    const sig = rec.calls[1].headers.get('payment-signature') ?? rec.calls[1].headers.get('x-payment');
    expect(sig).toBeTruthy();
    const payload = decodePaymentSignatureHeader(sig!);
    expect(payload.accepted.amount).toBe('10000');
    expect(payload.accepted.payTo).toBe(WALLET);
    const auth = (payload.payload as { authorization: { from: string; to: string; value: string } }).authorization;
    expect(auth.from).toBe(privateKeyToAccount(key).address);
    expect(auth.to).toBe(WALLET);
    expect(auth.value).toBe('10000');
    expect(out).not.toContain(key.slice(2));
  });

  for (const [what, override] of [
    ['a higher price', { amount: '20000' }],
    ['a different wallet', { payTo: '0x000000000000000000000000000000000000dEaD' }],
    ['another network', { network: 'eip155:1' }],
  ] as const) {
    it(`refuses to pay when the server asks for ${what}`, async () => {
      const rec = recorder(() => new Response('{}', { status: 402, headers: { 'payment-required': paymentRequired(enrich, override) } }));
      const client = await connect(rec.f, { X402_PRIVATE_KEY: generatePrivateKey() });
      const r = await client.callTool({ name: 'enrich_company', arguments: { domain: 'stripe.com' } });
      expect(r.isError).toBe(true);
      expect(rec.calls).toHaveLength(1);
    });
  }

  it('X402_MAX_USD caps the price per call before any request', async () => {
    const rec = recorder(() => new Response('{}'));
    const client = await connect(rec.f, { X402_PRIVATE_KEY: generatePrivateKey(), X402_MAX_USD: '0.005' });
    const r = await client.callTool({ name: 'enrich_company', arguments: { domain: 'stripe.com' } });
    expect(r.isError).toBe(true);
    expect(resultText(r)).toContain('above X402_MAX_USD');
    expect(rec.calls).toHaveLength(0);
  });

  it('an empty or invalid X402_MAX_USD falls back to the $0.05 default (MCPB passes empty strings)', async () => {
    for (const v of ['', 'abc', '0']) {
      const rec = recorder(() => new Response('{}', { status: 402, headers: { 'payment-required': paymentRequired() } }));
      const client = await connect(rec.f, { X402_MAX_USD: v });
      const r = await client.callTool({ name: 'enrich_company', arguments: { domain: 'stripe.com' } });
      expect(resultText(r), `X402_MAX_USD=${v}`).toContain('No wallet is configured');
      expect(rec.calls).toHaveLength(1);
    }
    const rec = recorder(() => new Response('{}'));
    const client = await connect(rec.f, { X402_MAX_USD: '' });
    const r = await client.callTool({ name: 'get_google_trends', arguments: { keyword: 'x' } });
    expect(resultText(r)).not.toContain('above X402_MAX_USD');
  });

  it('upstream failure is reported as not charged', async () => {
    const rec = recorder(() => new Response('{"error":"not_found"}', { status: 404 }));
    const client = await connect(rec.f, { X402_PRIVATE_KEY: generatePrivateKey() });
    const r = await client.callTool({ name: 'enrich_company', arguments: { domain: 'nope.invalid' } });
    expect(r.isError).toBe(true);
    expect(resultText(r)).toContain('HTTP 404 (not charged)');
  });

  it('never prints the key; an invalid key is reported without echoing it', async () => {
    const key = generatePrivateKey();
    const client = await connect(recorder(() => new Response('{}')).f, { X402_PRIVATE_KEY: key });
    const cat = resultText(await client.callTool({ name: 'list_tools_and_prices', arguments: {} }));
    expect(cat).toContain(privateKeyToAccount(key).address);
    expect(cat).not.toContain(key.slice(2));
    const bad = 'zz' + key.slice(4);
    const c2 = await connect(recorder(() => new Response('{}', { status: 402, headers: { 'payment-required': paymentRequired() } })).f, { X402_PRIVATE_KEY: bad });
    const r = resultText(await c2.callTool({ name: 'enrich_company', arguments: { domain: 'stripe.com' } }));
    expect(r).toContain('not a 32-byte hex private key');
    expect(r).not.toContain(bad);
  });
});
