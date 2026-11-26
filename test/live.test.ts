// Live checks against the real sellers with UNPAID requests only (every call gets HTTP 402; nothing is paid).
// Run: npm run test:live
import { describe, it, expect } from 'vitest';
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TOOLS } from '../src/catalog.js';
import { buildUrl, createServer } from '../src/server.js';

describe.skipIf(!process.env.LIVE)('live 402 responses match the catalog', () => {
  for (const t of TOOLS) {
    it(`${t.name}: unpaid GET is 402 at $${t.priceUsd} to the listed wallet`, async () => {
      const res = await fetch(buildUrl(t, t.example));
      expect(res.status).toBe(402);
      const pr = decodePaymentRequiredHeader(res.headers.get('payment-required')!);
      const a = pr.accepts[0];
      expect(a.amount).toBe(t.amount);
      expect(a.payTo).toBe(t.payTo);
      expect(a.network).toBe(t.network);
      expect(a.asset).toBe(t.asset);
      const bazaar = (pr.extensions as { bazaar?: { info?: { input?: { queryParams?: Record<string, string> } } } })?.bazaar;
      const keys = Object.keys(bazaar?.info?.input?.queryParams ?? {});
      for (const k of keys) expect(t.params.map((p) => p.name), `${t.name} bazaar param ${k}`).toContain(k);
    }, 30_000);
  }

  it('openapi.json of each seller lists exactly the catalog routes', async () => {
    for (const origin of new Set(TOOLS.map((t) => new URL(t.url).origin))) {
      const spec = await (await fetch(`${origin}/openapi.json`)).json();
      const paid = Object.entries(spec.paths as Record<string, { get?: Record<string, unknown> }>)
        .filter(([, v]) => v.get?.['x-payment-info'])
        .map(([p]) => origin + p)
        .sort();
      expect(paid).toEqual(TOOLS.filter((t) => t.url.startsWith(origin)).map((t) => t.url).sort());
    }
  }, 30_000);

  it('through MCP with no wallet, a real call returns the price and pays nothing', async () => {
    const server = createServer({ env: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'live', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = await client.callTool({ name: 'enrich_company', arguments: { domain: 'stripe.com' } });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0].text).toContain('$0.01 USDC per call');
  }, 30_000);
});
