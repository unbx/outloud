// The Content-Security-Policy in vercel.json allows the pages' inline scripts by their SHA-256
// hash, so any edit to an inline <script> changes its hash. tests/security-headers.test.mjs
// fails when the policy and the pages disagree. To refresh the hashes after editing a script:
//   node tests/csp-hashes.mjs --write
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXECUTABLE = new Set(['', 'module', 'text/javascript', 'application/javascript']);

// sha256 sources for every inline script the browser would run (JSON-LD and src= scripts excluded).
export function inlineScriptHashes(html) {
  const out = [];
  for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] || '';
    if (/\ssrc\s*=/i.test(attrs)) continue;
    const type = (/\stype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1] || '').toLowerCase();
    if (!EXECUTABLE.has(type)) continue;
    out.push(`'sha256-${createHash('sha256').update(m[2], 'utf8').digest('base64')}'`);
  }
  return out;
}

export function pageHashes() {
  const pages = readdirSync(ROOT).filter((f) => f.endsWith('.html')).sort();
  return [...new Set(pages.flatMap((f) => inlineScriptHashes(readFileSync(path.join(ROOT, f), 'utf8'))))];
}

export function readPolicy() {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const all = config.headers.find((h) => h.source === '/(.*)');
  const header = all.headers.find((h) => /^content-security-policy(-report-only)?$/i.test(h.key));
  return { config, header };
}

export function policyHashes(policy) {
  const scriptSrc = policy.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src ')) || '';
  return scriptSrc.split(/\s+/).filter((t) => t.startsWith("'sha256-"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { config, header } = readPolicy();
  const hashes = pageHashes();
  if (process.argv.includes('--write')) {
    header.value = header.value.replace(/script-src [^;]*/, (d) => {
      const [self, ...hosts] = d.trim().split(/\s+/).slice(1).filter((t) => !t.startsWith("'sha256-"));
      return ['script-src', self, ...hashes, ...hosts].join(' ');
    });
    writeFileSync(path.join(ROOT, 'vercel.json'), JSON.stringify(config, null, 2) + '\n');
    console.log('vercel.json script-src now lists', hashes.length, 'inline script hashes');
  } else {
    console.log(hashes.join('\n'));
  }
}
