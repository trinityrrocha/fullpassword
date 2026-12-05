const net = require('node:net');
const { createBudget, QueryBudgetError } = require('./domainManagerDns');

// Reputation of a domain in international block lists (RBL / DNSBL). Same principle as the Nagios plugin check_rbl by Matteo Corti
// (https://github.com/matteocorti/check_rbl, GPL-3): the sending addresses of the domain are looked up as "<reversed ip>.<list zone>"; an A answer
// in 127.0.0.0/8 means "listed", a name that does not exist means "not listed". This is a Node implementation of that public DNS protocol and
// of the plugin's way of reading answers (it shares no code with it), so the project keeps its own license.
//
// Domain lists (Spamhaus DBL and the like) are asked as "<domain>.<zone>" the same way.
//
// An answer is never reduced to a bare yes/no: a list that REFUSES the question (Spamhaus answers 127.255.255.252/254/255 to public or open
// resolvers and to excessive use) is "blocked", and a resolver failure is "error". Both are inconclusive, never a clean bill of health.
const CATALOG = Object.freeze([
  { zone: 'zen.spamhaus.org', name: 'Spamhaus ZEN (SBL, XBL e PBL)', kind: 'ip', default: true, note: 'Recusa resolvedores públicos (Google, Cloudflare...): use um resolvedor próprio.' },
  { zone: 'bl.spamcop.net', name: 'SpamCop', kind: 'ip', default: true },
  { zone: 'b.barracudacentral.org', name: 'Barracuda', kind: 'ip', default: true, note: 'Exige cadastro gratuito do IP do resolvedor no site da Barracuda.' },
  { zone: 'dnsbl.dronebl.org', name: 'DroneBL', kind: 'ip', default: true },
  { zone: 'psbl.surriel.com', name: 'PSBL', kind: 'ip', default: true },
  { zone: 'dnsbl.spfbl.net', name: 'SPFBL', kind: 'ip', default: true },
  { zone: 'dyna.spamrats.com', name: 'SpamRats DYNA (IP dinâmico)', kind: 'ip', default: false },
  { zone: 'noptr.spamrats.com', name: 'SpamRats NOPTR (sem DNS reverso)', kind: 'ip', default: false },
  { zone: 'spam.spamrats.com', name: 'SpamRats SPAM', kind: 'ip', default: false },
  { zone: 'dbl.spamhaus.org', name: 'Spamhaus DBL (domínios)', kind: 'domain', default: true, note: 'Recusa resolvedores públicos: use um resolvedor próprio.' }
]);
const ZONES = Object.freeze(CATALOG.map((item) => item.zone));
const DEFAULT_ZONES = Object.freeze(CATALOG.filter((item) => item.default).map((item) => item.zone));
const kindOf = (zone) => CATALOG.find((item) => item.zone === zone)?.kind || 'ip';

const MAX_HOSTS = 5;
const MAX_IPS = 6;
const REFUSED = /^127\.255\.255\.(252|254|255)$/;

const reverseIpv4 = (ip) => ip.split('.').reverse().join('.');
// Public unicast IPv4 only: a list knows nothing about private, loopback, link-local, CGNAT, documentation, multicast or reserved space.
const isPublicIpv4 = (ip) => {
  if (net.isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 168 || (b === 18 || b === 19))) return false;
  if ((a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return false;
  return true;
};

// One DNS answer -> one verdict.
const interpret = (answer) => {
  if (answer.state === 'absent') return { state: 'clear' };
  if (answer.state === 'inconclusive') return { state: 'error', code: answer.code || 'DNS_ERROR' };
  const codes = (answer.records || []).filter((record) => /^127\./.test(record));
  if (codes.length === 0) return { state: 'error', code: 'BAD_ANSWER' };
  if (codes.some((code) => REFUSED.test(code))) return { state: 'blocked', code: codes.find((code) => REFUSED.test(code)) };
  return { state: 'listed', code: codes[0] };
};

const runPool = async (items, limit, worker) => {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const index = next; next += 1; await worker(items[index]); }
  });
  await Promise.all(lanes);
};

// Looks the domain up. `dns` is the Domain Manager DNS client (a/mx), `zones` the lists to ask (a subset of the catalogue).
const checkDomainRbl = async (domain, { dns, zones = DEFAULT_ZONES, concurrency = 6, budget = createBudget({ maxQueries: 400, deadlineMs: 120000 }) } = {}) => {
  const chosen = zones.filter((zone) => ZONES.includes(zone));
  const ipZones = chosen.filter((zone) => kindOf(zone) === 'ip');
  const domainZones = chosen.filter((zone) => kindOf(zone) === 'domain');

  // The sending addresses: the mail servers (MX) of the domain, or the domain itself when it has none (implicit MX).
  const ips = [];
  let addressesFailed = false;
  if (ipZones.length > 0) {
    const mx = await dns.mx(domain, budget).catch((error) => { if (error instanceof QueryBudgetError) return { state: 'inconclusive' }; throw error; });
    let hosts = [];
    if (mx.state === 'ok') hosts = mx.records.filter((item) => item.exchange).sort((a, b) => a.priority - b.priority).map((item) => item.exchange);
    else if (mx.state === 'absent') hosts = [domain];
    else addressesFailed = true;
    for (const host of [...new Set(hosts)].slice(0, MAX_HOSTS)) {
      if (ips.length >= MAX_IPS) break;
      let answer;
      try { answer = await dns.a(host, budget); } catch (error) { if (error instanceof QueryBudgetError) { addressesFailed = true; break; } throw error; }
      if (answer.state === 'inconclusive') { addressesFailed = true; continue; }
      if (answer.state !== 'ok') continue;
      for (const ip of answer.records) if (isPublicIpv4(ip) && !ips.some((item) => item.ip === ip) && ips.length < MAX_IPS) ips.push({ ip, host });
    }
  }

  const queries = [];
  for (const { ip } of ips) for (const zone of ipZones) queries.push({ zone, kind: 'ip', ip, name: `${reverseIpv4(ip)}.${zone}` });
  for (const zone of domainZones) queries.push({ zone, kind: 'domain', ip: null, name: `${domain}.${zone}` });

  const verdicts = [];
  await runPool(queries, concurrency, async (query) => {
    let verdict;
    try { verdict = interpret(await dns.a(query.name, budget)); } catch (error) {
      if (!(error instanceof QueryBudgetError)) throw error;
      verdict = { state: 'error', code: 'DNS_BUDGET' };
    }
    verdicts.push({ zone: query.zone, kind: query.kind, ip: query.ip, ...verdict });
  });

  const listed = verdicts.filter((item) => item.state === 'listed');
  const decisive = verdicts.filter((item) => item.state === 'clear' || item.state === 'listed');
  const blockedZones = [...new Set(verdicts.filter((item) => item.state === 'blocked').map((item) => item.zone))];
  let status;
  if (listed.length > 0) status = 'listed';
  else if (queries.length === 0) status = addressesFailed ? 'inconclusive' : 'no_ip';
  else if (decisive.length === 0) status = 'inconclusive';
  else status = 'clean';
  const order = (item) => `${item.state === 'listed' ? 0 : 1}${item.zone}${item.ip || ''}`;
  return {
    status, listed_count: new Set(listed.map((item) => item.zone)).size, zones_total: chosen.length, queries: budget.used,
    ips, zones: chosen, blocked_zones: blockedZones, addresses_failed: addressesFailed,
    // Only what is not "clear" is kept (a clean look-up of 7 lists on 3 addresses would be 21 rows of nothing), sorted with the listings first.
    results: verdicts.filter((item) => item.state !== 'clear').sort((a, b) => order(a).localeCompare(order(b))).map(({ zone, kind, ip, state, code }) => ({ zone, kind, ip, state, code: code || null }))
  };
};

module.exports = { CATALOG, ZONES, DEFAULT_ZONES, kindOf, isPublicIpv4, reverseIpv4, interpret, checkDomainRbl, MAX_IPS, MAX_HOSTS };
