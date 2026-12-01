import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { pageHashes, policyHashes, readPolicy, inlineScriptHashes } from './csp-hashes.mjs';
import report, { violations, originOf } from '../api/csp-report.js';

const { config, header } = readPolicy();
const headers = Object.fromEntries(config.headers.find((h) => h.source === '/(.*)').headers.map((h) => [h.key, h.value]));
const directives = Object.fromEntries(header.value.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));

test('every inline script in the pages is allowed by hash, and no stale hashes remain', () => {
  assert.deepEqual([...policyHashes(header.value)].sort(), [...pageHashes()].sort(),
    'Inline scripts changed. Run: node tests/csp-hashes.mjs --write');
});

test('only executable inline scripts are hashed', () => {
  const html = '<script>a()</script><script type="module">b()</script><script type="application/ld+json">{}</script><script src="x.js"></script>';
  assert.equal(inlineScriptHashes(html).length, 2);
});

test('framing is denied and the policy keeps its baseline directives', () => {
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.deepEqual(directives['frame-ancestors'], ["'none'"]);
  assert.deepEqual(directives['default-src'], ["'self'"]);
  assert.deepEqual(directives['object-src'], ["'none'"]);
  assert.deepEqual(directives['base-uri'], ["'self'"]);
  assert.ok(!directives['script-src'].includes("'unsafe-inline'") && !directives['script-src'].includes("'unsafe-eval'"));
  assert.equal(headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.match(headers['Permissions-Policy'], /microphone=\(self\)/);
  assert.match(headers['Permissions-Policy'], /display-capture=\(self\)/);
  assert.ok(!('Strict-Transport-Security' in headers), 'HSTS stays with Vercel defaults');
});

test('reports keep only the directive and the blocked origin', () => {
  const legacy = JSON.stringify({ 'csp-report': { 'effective-directive': 'script-src-elem', 'blocked-uri': 'https://cdn.example/a.js?token=secret', 'document-uri': 'https://outloud.nana.works/?x=1' } });
  assert.deepEqual(violations(legacy), ['csp script-src-elem blocked=https://cdn.example disposition=report']);
  const batch = JSON.stringify([
    { type: 'csp-violation', url: 'https://outloud.nana.works/', body: { effectiveDirective: 'connect-src', blockedURL: 'wss://ws.example/path?q=1', disposition: 'report' } },
    { type: 'deprecation', body: {} },
    { type: 'csp-violation', body: { effectiveDirective: 'script-src-elem', blockedURL: 'inline', disposition: 'enforce' } },
  ]);
  assert.deepEqual(violations(batch), [
    'csp connect-src blocked=wss://ws.example disposition=report',
    'csp script-src-elem blocked=inline disposition=enforce',
  ]);
  assert.equal(originOf('blob:https://outloud.nana.works/uuid'), 'blob');
  assert.equal(originOf('data'), 'data');
  assert.deepEqual(violations('not json'), []);
});

async function call(method, body) {
  const req = Readable.from(body ? [Buffer.from(body)] : []); req.method = method; req.headers = {};
  let code; const logged = []; const log = console.log; console.log = (l) => logged.push(l);
  try {
    await report(req, { setHeader() {}, status(n) { code = n; return this; }, end() {} });
  } finally { console.log = log; }
  return { code, logged };
}

test('the endpoint answers 204, rejects other methods and bodies over 8 KB', async () => {
  const ok = await call('POST', JSON.stringify({ 'csp-report': { 'effective-directive': 'img-src', 'blocked-uri': 'https://img.example/p.png' } }));
  assert.equal(ok.code, 204); assert.deepEqual(ok.logged, ['csp img-src blocked=https://img.example disposition=report']);
  assert.equal((await call('GET')).code, 405);
  const big = await call('POST', 'x'.repeat(9000));
  assert.equal(big.code, 413); assert.equal(big.logged.length, 0);
});
