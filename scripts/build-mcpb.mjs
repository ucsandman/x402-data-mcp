// Builds x402-data-mcp.mcpb: one bundled server file plus a manifest, for Claude Desktop and the MCP Registry.
// Run: npm run mcpb
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TOOLS } from '../dist/catalog.js';

const root = new URL('..', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
const dir = new URL('mcpb/', root);
rmSync(dir, { recursive: true, force: true });
mkdirSync(new URL('server/', dir), { recursive: true });

await build({
  entryPoints: [fileURLToPath(new URL('src/index.ts', root))],
  outfile: fileURLToPath(new URL('server/index.mjs', dir)),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  minify: true,
  legalComments: 'external',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

const manifest = {
  manifest_version: '0.3',
  name: pkg.name,
  display_name: 'x402 Data for Agents',
  version: pkg.version,
  description: 'Company enrichment, Google News, YouTube, Telegram, store products, Google Play and 17 more data tools, paid per call in USDC on Base via x402. No API key.',
  long_description: readFileSync(new URL('README.md', root), 'utf8').split('\n## Tools')[0].replace(/^# .*\n+(<!--.*-->\n+)?/, ''),
  author: { name: 'ucsandman', url: 'https://github.com/ucsandman' },
  repository: { type: 'git', url: 'https://github.com/ucsandman/x402-data-mcp' },
  homepage: 'https://github.com/ucsandman/x402-data-mcp',
  support: 'https://github.com/ucsandman/x402-data-mcp/issues',
  license: 'MIT',
  keywords: pkg.keywords,
  server: {
    type: 'node',
    entry_point: 'server/index.mjs',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/server/index.mjs'],
      env: { X402_PRIVATE_KEY: '${user_config.x402_private_key}', X402_MAX_USD: '${user_config.x402_max_usd}' },
    },
  },
  tools: [
    { name: 'list_tools_and_prices', description: 'Free. Every paid tool with its price and endpoint.' },
    ...TOOLS.map((t) => ({ name: t.name, description: `${t.title}. $${t.priceUsd} per call.` })),
  ],
  user_config: {
    x402_private_key: {
      type: 'string',
      title: 'Base wallet private key (optional)',
      description: 'Private key of a Base wallet holding a little USDC. Stays on this computer and signs one exact-price payment per paid call. Leave empty to see prices only.',
      sensitive: true,
      required: false,
    },
    x402_max_usd: {
      type: 'string',
      title: 'Max price per call (USD)',
      description: 'The server refuses any call priced above this.',
      default: '0.05',
      required: false,
    },
  },
  compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=20.0.0' } },
};
writeFileSync(new URL('manifest.json', dir), JSON.stringify(manifest, null, 2));

const out = `${pkg.name}.mcpb`;
const bin = fileURLToPath(new URL('node_modules/@anthropic-ai/mcpb/dist/cli/cli.js', root));
const cwd = fileURLToPath(root);
execFileSync(process.execPath, [bin, 'validate', 'mcpb/manifest.json'], { cwd, stdio: 'inherit' });
execFileSync(process.execPath, [bin, 'pack', 'mcpb', out], { cwd, stdio: 'inherit' });
const sha = createHash('sha256').update(readFileSync(new URL(out, root))).digest('hex');
console.log(`${out} sha256 ${sha}`);
