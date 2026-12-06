const net = require('node:net');
const { createBudget, QueryBudgetError } = require('./domainManagerDns');

// Reputation of a domain in international block lists (RBL / DNSBL). Same principle as the Nagios plugin check_rbl by Matteo Corti
// (https://github.com/matteocorti/check_rbl, GPL-3): the sending addresses of the domain are looked up as "<reversed ip>.<list zone>"; an A answer
// in 127.0.0.0/8 means "listed", a name that does not exist means "not listed". This is a Node implementation of that public DNS protocol and
// of the plugin's way of reading answers (it shares no code with it), so the project keeps its own license.
//
// Domain lists (Spamhaus DBL and the like) are asked as "<domain>.<zone>" the same way.
//
// An answer is never reduced to a bare yes/no. Each question ends in ONE of these verdicts:
//   clear    the name does not exist (NXDOMAIN / NODATA): the only real "not listed";
//   listed   at least one recognised positive code, and no error code;
//   blocked  the list (or the DNS server) REFUSED the question: error codes of the list (Spamhaus: the whole 127.255.255.0/24), a REFUSED rcode;
//   error    the resolver failed (timeout, SERVFAIL...);
//   unknown  only codes the catalogue does not know, on a list whose code table is documented: needs a human look, never a listing, never a clear;
//   invalid  not an answer a list gives (outside 127/8, or outside the range the list uses).
// Only clear and listed are conclusive. The domain is "clean" ONLY when every question for every address was conclusive and clear.
//
// Every A record of an answer is read (a list may return several, each one a reason). The codes are kept as they came.
//
// What the catalogue states comes from the lists' own pages (Spamhaus: docs.spamhaus.com "Available Zones", "DQS queries" and the DBL FAQ;
// SPFBL: spfbl.net/en/dnsbl/; SpamRATS: spamrats.com/lists.php). A list whose code table could not be confirmed in an official source is
// marked codes: 'generic': any 127.0.0.0/8 answer outside the error ranges is read as "listed" (the RFC 5782 convention). Nothing here
// claims a removal procedure: no removal link or instruction is part of the catalogue.
const ERROR_RANGE = /^127\.255\.255\.\d{1,3}$/; // Spamhaus: "Return codes within 127.255.255.0/24 are used to notify errors"
const IN_LOOPBACK = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const REFUSED_DNS = new Set(['ECONNREFUSED', 'EREFUSED', 'REFUSED']); // Node reports the REFUSED rcode as ECONNREFUSED

const ZEN_POSITIVE = Object.freeze({
  '127.0.0.2': 'SBL', '127.0.0.3': 'CSS', '127.0.0.4': 'XBL', '127.0.0.9': 'SBL DROP/EDROP', '127.0.0.10': 'PBL (mantida pelo ISP)', '127.0.0.11': 'PBL (mantida pela Spamhaus)'
});
const DBL_POSITIVE = Object.freeze({
  '127.0.1.2': 'domínio de spam', '127.0.1.4': 'phishing', '127.0.1.5': 'malware', '127.0.1.6': 'botnet (C&C)',
  '127.0.1.102': 'domínio legítimo abusado (spam)', '127.0.1.103': 'redirecionador abusado', '127.0.1.104': 'domínio legítimo abusado (phishing)',
  '127.0.1.105': 'domínio legítimo abusado (malware)', '127.0.1.106': 'domínio legítimo abusado (botnet C&C)'
});
const SPFBL_POSITIVE = Object.freeze({ '127.0.0.2': 'má reputação', '127.0.0.3': 'responsável difícil de identificar', '127.0.0.4': 'não parece servidor de e-mail', '127.0.0.5': 'faixa com abuso sem ação' });
const RATS_POSITIVE = Object.freeze({ '127.0.0.36': 'RATS-Dyna', '127.0.0.37': 'RATS-NoPtr', '127.0.0.38': 'RATS-Spam' });

const BARRACUDA_NOTE = 'Os requisitos de uso (cadastro, limites) não foram confirmados em fonte oficial: confira no site da Barracuda.';
const CATALOG = Object.freeze([
  { zone: 'zen.spamhaus.org', name: 'Spamhaus ZEN (SBL, XBL e PBL)', kind: 'ip', default: true, codes: 'documented', positive: ZEN_POSITIVE, note: 'Recusa resolvedores públicos (Google, Cloudflare...): use um resolvedor próprio.' },
  { zone: 'bl.spamcop.net', name: 'SpamCop', kind: 'ip', default: true, codes: 'generic', positive: {} },
  { zone: 'b.barracudacentral.org', name: 'Barracuda', kind: 'ip', default: true, codes: 'generic', positive: {}, note: BARRACUDA_NOTE },
  { zone: 'dnsbl.dronebl.org', name: 'DroneBL', kind: 'ip', default: true, codes: 'generic', positive: {} },
  { zone: 'psbl.surriel.com', name: 'PSBL', kind: 'ip', default: true, codes: 'generic', positive: {} },
  { zone: 'dnsbl.spfbl.net', name: 'SPFBL', kind: 'ip', default: true, codes: 'documented', positive: SPFBL_POSITIVE, note: 'Aceita até 10 consultas por segundo; acima disso recusa (REFUSED).' },
  // SpamRATS answers only with an access key in the name ("<key>.dyna.spamrats.com"); there is no credential store yet, so the lists exist in the
  // catalogue but cannot be chosen nor asked. They stay off until valid credentials can be configured.
  { zone: 'dyna.spamrats.com', name: 'SpamRats DYNA (IP dinâmico)', kind: 'ip', default: false, codes: 'documented', positive: RATS_POSITIVE, available: false, note: 'Exige chave de acesso do SpamRATS: indisponível até haver cadastro de credenciais.' },
  { zone: 'noptr.spamrats.com', name: 'SpamRats NOPTR (sem DNS reverso)', kind: 'ip', default: false, codes: 'documented', positive: RATS_POSITIVE, available: false, note: 'Exige chave de acesso do SpamRATS: indisponível até haver cadastro de credenciais.' },
  { zone: 'spam.spamrats.com', name: 'SpamRats SPAM', kind: 'ip', default: false, codes: 'documented', positive: RATS_POSITIVE, available: false, note: 'Exige chave de acesso do SpamRATS: indisponível até haver cadastro de credenciais.' },
  { zone: 'dbl.spamhaus.org', name: 'Spamhaus DBL (domínios)', kind: 'domain', default: true, codes: 'documented', positive: DBL_POSITIVE, validRange: /^127\.0\.1\.\d{1,3}$/, errors: ['127.0.1.255'], note: 'Recusa resolvedores públicos: use um resolvedor próprio.' }
].map((entry) => Object.freeze({ available: true, errors: [], validRange: null, ...entry })));
// The lists that can be chosen and asked (the unavailable ones are catalogued only).
const ZONES = Object.freeze(CATALOG.filter((item) => item.available).map((item) => item.zone));
const DEFAULT_ZONES = Object.freeze(CATALOG.filter((item) => item.available && item.default).map((item) => item.zone));
const entryOf = (zone) => CATALOG.find((item) => item.zone === zone);
const kindOf = (zone) => entryOf(zone)?.kind || 'ip';

const MAX_HOSTS = 5;
const MAX_IPS = 6;
const MAX_CODES = 8;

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

// One DNS answer -> one verdict. `zone` selects the code table of that list (unknown zones read like a generic list).
const interpret = (answer, zone = null) => {
  if (answer.state === 'absent') return { state: 'clear' };
  if (answer.state === 'inconclusive') {
    // The REFUSED rcode (SPFBL answers it above 10 questions a second) is the list/DNS server declining: blocked, not a failure to answer.
    return REFUSED_DNS.has(answer.code) ? { state: 'blocked', code: 'REFUSED' } : { state: 'error', code: answer.code || 'DNS_ERROR' };
  }
  const entry = zone ? entryOf(zone) : null;
  const all = [...new Set((answer.records || []).map(String))].sort().slice(0, MAX_CODES);
  const loopback = all.filter((record) => IN_LOOPBACK.test(record));
  const first = all[0] || null;
  if (loopback.length === 0) return { state: 'invalid', code: first || 'BAD_ANSWER', codes: all };
  const errors = loopback.filter((code) => ERROR_RANGE.test(code) || (entry?.errors || []).includes(code));
  // An error code wins over anything that came with it: a reply carrying an error notice is not trustworthy as a listing.
  if (errors.length > 0) return { state: 'blocked', code: errors[0], codes: loopback };
  const range = entry?.validRange || null;
  const inRange = range ? loopback.filter((code) => range.test(code)) : loopback;
  if (inRange.length === 0) return { state: 'invalid', code: loopback[0], codes: loopback };
  const positive = entry?.positive || {};
  const known = inRange.filter((code) => positive[code]);
  const unknown = inRange.filter((code) => !positive[code]);
  if (entry && entry.codes === 'documented') {
    if (known.length > 0) return { state: 'listed', code: known[0], codes: loopback, ...(unknown.length ? { unknown_codes: unknown } : {}) };
    return { state: 'unknown', code: unknown[0], codes: loopback, unknown_codes: unknown };
  }
  return { state: 'listed', code: inRange[0], codes: loopback };
};

const runPool = async (items, limit, worker) => {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const index = next; next += 1; await worker(items[index]); }
  });
  await Promise.all(lanes);
};

const CONCLUSIVE = new Set(['clear', 'listed']);

// Looks the domain up. `dns` is the Domain Manager DNS client (a/mx), `zones` the lists to ask (a subset of the catalogue).
const checkDomainRbl = async (domain, { dns, zones = DEFAULT_ZONES, concurrency = 6, budget = createBudget({ maxQueries: 400, deadlineMs: 120000 }) } = {}) => {
  const chosen = zones.filter((zone) => ZONES.includes(zone));
  const ipZones = chosen.filter((zone) => kindOf(zone) === 'ip');
  const domainZones = chosen.filter((zone) => kindOf(zone) === 'domain');

  // The sending addresses: the mail servers (MX) of the domain, or the domain itself when it has none (implicit MX).
  const ips = [];
  let addressesFailed = false;
  let hostsSkipped = 0;
  let ipsSkipped = 0;
  if (ipZones.length > 0) {
    const mx = await dns.mx(domain, budget).catch((error) => { if (error instanceof QueryBudgetError) return { state: 'inconclusive' }; throw error; });
    let hosts = [];
    if (mx.state === 'ok') hosts = mx.records.filter((item) => item.exchange).sort((a, b) => a.priority - b.priority).map((item) => item.exchange);
    else if (mx.state === 'absent') hosts = [domain];
    else addressesFailed = true;
    const unique = [...new Set(hosts)];
    hostsSkipped = Math.max(0, unique.length - MAX_HOSTS);
    for (const [position, host] of unique.slice(0, MAX_HOSTS).entries()) {
      if (ips.length >= MAX_IPS) { hostsSkipped += unique.slice(0, MAX_HOSTS).length - position; break; }
      let answer;
      try { answer = await dns.a(host, budget); } catch (error) { if (error instanceof QueryBudgetError) { addressesFailed = true; break; } throw error; }
      if (answer.state === 'inconclusive') { addressesFailed = true; continue; }
      if (answer.state !== 'ok') continue;
      for (const ip of answer.records) {
        if (!isPublicIpv4(ip) || ips.some((item) => item.ip === ip)) continue;
        if (ips.length < MAX_IPS) ips.push({ ip, host }); else ipsSkipped += 1;
      }
    }
  }

  const queries = [];
  for (const { ip } of ips) for (const zone of ipZones) queries.push({ zone, kind: 'ip', ip, name: `${reverseIpv4(ip)}.${zone}` });
  for (const zone of domainZones) queries.push({ zone, kind: 'domain', ip: null, name: `${domain}.${zone}` });

  const verdicts = [];
  await runPool(queries, concurrency, async (query) => {
    let verdict;
    try { verdict = interpret(await dns.a(query.name, budget), query.zone); } catch (error) {
      if (!(error instanceof QueryBudgetError)) throw error;
      verdict = { state: 'error', code: 'DNS_BUDGET' };
    }
    verdicts.push({ zone: query.zone, kind: query.kind, ip: query.ip, ...verdict });
  });

  const listed = verdicts.filter((item) => item.state === 'listed');
  const decisive = verdicts.filter((item) => CONCLUSIVE.has(item.state));
  const unsettled = verdicts.filter((item) => !CONCLUSIVE.has(item.state));
  const blockedZones = [...new Set(verdicts.filter((item) => item.state === 'blocked').map((item) => item.zone))];
  const reviewCodes = [...new Set(verdicts.flatMap((item) => item.unknown_codes || (item.state === 'unknown' ? [item.code] : [])))].slice(0, MAX_CODES);
  // Why the look-up is not complete. Anything here keeps the domain from being called clean.
  const reasons = [];
  if (verdicts.some((item) => item.state === 'blocked')) reasons.push('ZONE_BLOCKED');
  if (verdicts.some((item) => item.state === 'error')) reasons.push('ZONE_ERROR');
  if (verdicts.some((item) => item.state === 'unknown')) reasons.push('CODE_UNKNOWN');
  if (verdicts.some((item) => item.state === 'invalid')) reasons.push('ANSWER_INVALID');
  if (addressesFailed) reasons.push('ADDRESS_LOOKUP_FAILED');
  if (hostsSkipped > 0) reasons.push('HOSTS_TRUNCATED');
  if (ipsSkipped > 0) reasons.push('IPS_TRUNCATED');
  const complete = reasons.length === 0;

  let status;
  if (listed.length > 0) status = 'listed'; // a listing is a fact; `complete` says whether the rest of the picture is whole
  else if (queries.length === 0) status = addressesFailed ? 'inconclusive' : 'no_ip';
  else if (decisive.length === 0) status = 'inconclusive';
  else if (!complete || unsettled.length > 0) status = 'partial';
  else status = 'clean';
  const order = (item) => `${item.state === 'listed' ? 0 : 1}${item.zone}${item.ip || ''}`;
  return {
    status, complete, partial_reasons: reasons, listed_count: new Set(listed.map((item) => item.zone)).size, zones_total: chosen.length, queries: budget.used,
    ips, zones: chosen, blocked_zones: blockedZones, addresses_failed: addressesFailed, hosts_skipped: hostsSkipped, ips_skipped: ipsSkipped, review_codes: reviewCodes,
    // Only what is not "clear" is kept (a clean look-up of 7 lists on 3 addresses would be 21 rows of nothing), sorted with the listings first.
    results: verdicts.filter((item) => item.state !== 'clear').sort((a, b) => order(a).localeCompare(order(b)))
      .map(({ zone, kind, ip, state, code, codes, unknown_codes: unknownCodes }) => ({ zone, kind, ip, state, code: code || null, codes: codes || (code ? [code] : []), ...(unknownCodes ? { unknown_codes: unknownCodes } : {}) }))
  };
};

module.exports = { CATALOG, ZONES, DEFAULT_ZONES, kindOf, entryOf, isPublicIpv4, reverseIpv4, interpret, checkDomainRbl, MAX_IPS, MAX_HOSTS };
