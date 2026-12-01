// Receives Content-Security-Policy violation reports while the policy runs in report-only mode
// (see vercel.json). Browsers send either the legacy `application/csp-report` body (report-uri)
// or the Reporting API's `application/reports+json` batch (report-to). Each violation becomes
// one compact log line with the directive and the blocked origin only: no full URLs, no query
// strings, no page paths, no IPs. Read them in the Vercel runtime logs, search "csp ".
export const config = { api: { bodyParser: false } };

const MAX_BYTES = 8 * 1024;
const MAX_LINES = 20;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).end(); }
  let raw;
  try { raw = await readCapped(req, MAX_BYTES); } catch { return res.status(413).end(); }
  for (const line of violations(raw).slice(0, MAX_LINES)) console.log(line);
  return res.status(204).end();
}

async function readCapped(req, max) {
  const parts = []; let length = 0;
  for await (const chunk of req) {
    const b = Buffer.from(chunk); length += b.length;
    if (length > max) throw new Error('too large');
    parts.push(b);
  }
  return Buffer.concat(parts).toString('utf8');
}

// Turns a report body (either format) into log lines like
// `csp script-src-elem blocked=https://cdn.example disposition=report`.
export function violations(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { return []; }
  const list = Array.isArray(data) ? data : [data];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    let directive, blocked, disposition;
    if (item['csp-report'] && typeof item['csp-report'] === 'object') {
      const r = item['csp-report'];
      directive = r['effective-directive'] || r['violated-directive'];
      blocked = r['blocked-uri']; disposition = r.disposition;
    } else if (item.type === 'csp-violation' && item.body && typeof item.body === 'object') {
      const b = item.body;
      directive = b.effectiveDirective || b.violatedDirective;
      blocked = b.blockedURL; disposition = b.disposition;
    } else continue;
    out.push(`csp ${clean(directive, 40) || 'unknown'} blocked=${originOf(blocked)} disposition=${clean(disposition, 10) || 'report'}`);
  }
  return out;
}

// Keeps only the origin of a blocked URL, or the keyword browsers use for non-URL sources
// (inline, eval, wasm-eval, trusted-types-sink) and bare schemes (data, blob).
export function originOf(value) {
  const s = String(value || '').trim();
  if (!s) return 'none';
  if (/^[a-z-]+$/i.test(s)) return s.toLowerCase().slice(0, 30);
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'wss:' || u.protocol === 'ws:') return u.origin;
    return u.protocol.replace(':', '');
  } catch { return 'unparsed'; }
}

function clean(value, max) {
  return String(value || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, max);
}
