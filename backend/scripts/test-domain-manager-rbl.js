const assert = require('node:assert/strict');
const rbl = require('../src/services/domainManagerRbl');
const { createBudget } = require('../src/services/domainManagerDns');

// A fake resolver: names -> answers. Every question is recorded, and counted by the budget like the real client does.
const fakeDns = ({ mx = { state: 'ok', records: [] }, a = {}, listed = {}, refused = [], failing = [], failingCode = 'ETIMEOUT' }) => {
  const asked = [];
  return {
    asked,
    async mx(name, budget) { if (budget) budget.spend(); asked.push(['MX', name]); return mx; },
    async a(name, budget) {
      if (budget) budget.spend();
      asked.push(['A', name]);
      if (a[name]) return a[name];
      for (const zone of failing) if (name.endsWith(`.${zone}`)) return { state: 'inconclusive', code: failingCode };
      for (const zone of refused) if (name.endsWith(`.${zone}`)) return { state: 'ok', records: ['127.255.255.254'] };
      for (const [suffix, code] of Object.entries(listed)) if (name === suffix || name.endsWith(`.${suffix}`)) return { state: 'ok', records: [].concat(code) };
      return { state: 'absent', code: 'ENOTFOUND' };
    }
  };
};

async function run() {
  // ---------- helpers ----------
  assert.equal(rbl.reverseIpv4('203.0.113.10'), '10.113.0.203');
  for (const ip of ['8.8.8.8', '45.4.109.122', '187.110.167.94']) assert.equal(rbl.isPublicIpv4(ip), true, ip);
  for (const ip of ['10.0.0.1', '127.0.0.1', '192.168.1.5', '172.16.0.1', '172.31.255.1', '169.254.1.1', '100.64.0.1', '0.1.2.3', '224.0.0.1', '203.0.113.9', '192.0.2.1', '198.51.100.7', '::1', 'abc', '']) assert.equal(rbl.isPublicIpv4(ip), false, ip);
  assert.equal(rbl.isPublicIpv4('172.32.0.1'), true);
  assert.deepEqual(rbl.interpret({ state: 'absent' }), { state: 'clear' });
  assert.deepEqual(rbl.interpret({ state: 'inconclusive', code: 'ETIMEOUT' }), { state: 'error', code: 'ETIMEOUT' });
  assert.deepEqual(rbl.interpret({ state: 'inconclusive', code: 'ESERVFAIL' }, 'zen.spamhaus.org'), { state: 'error', code: 'ESERVFAIL' });
  const ok = (...records) => ({ state: 'ok', records });
  // a list whose code table is not confirmed ("generic"): any 127/8 answer outside the error range is a listing
  assert.deepEqual(rbl.interpret(ok('127.0.0.2'), 'bl.spamcop.net'), { state: 'listed', code: '127.0.0.2', codes: ['127.0.0.2'] });
  assert.deepEqual(rbl.interpret(ok('127.0.0.2')), { state: 'listed', code: '127.0.0.2', codes: ['127.0.0.2'] }, 'no zone: read like a generic list');
  // the REFUSED rcode (Node reports it as ECONNREFUSED) is a refusal, not a plain failure
  for (const code of ['ECONNREFUSED', 'EREFUSED', 'REFUSED']) assert.deepEqual(rbl.interpret({ state: 'inconclusive', code }, 'dnsbl.spfbl.net'), { state: 'blocked', code: 'REFUSED' });
  // Spamhaus: the WHOLE 127.255.255.0/24 is for error notices, never a listing
  for (const zone of ['zen.spamhaus.org', 'dbl.spamhaus.org', 'bl.spamcop.net']) for (const code of ['127.255.255.250', '127.255.255.251', '127.255.255.252', '127.255.255.254', '127.255.255.255', '127.255.255.7', '127.255.255.0']) {
    assert.equal(rbl.interpret(ok(code), zone).state, 'blocked', `${zone} ${code}`);
  }
  assert.equal(rbl.interpret(ok('127.0.0.2', '127.255.255.254'), 'zen.spamhaus.org').state, 'blocked', 'an error notice wins over a code that came with it');
  // ZEN: every A record is read; each is a reason of its own
  assert.deepEqual(rbl.interpret(ok('127.0.0.4', '127.0.0.2', '127.0.0.9'), 'zen.spamhaus.org'), { state: 'listed', code: '127.0.0.2', codes: ['127.0.0.2', '127.0.0.4', '127.0.0.9'] });
  for (const code of ['127.0.0.2', '127.0.0.3', '127.0.0.4', '127.0.0.9', '127.0.0.10', '127.0.0.11']) assert.equal(rbl.interpret(ok(code), 'zen.spamhaus.org').state, 'listed', code);
  // ZEN: a code the catalogue does not know is for review: not listed, not clear
  assert.deepEqual(rbl.interpret(ok('127.0.0.5'), 'zen.spamhaus.org'), { state: 'unknown', code: '127.0.0.5', codes: ['127.0.0.5'], unknown_codes: ['127.0.0.5'] });
  assert.deepEqual(rbl.interpret(ok('127.0.0.2', '127.0.0.7'), 'zen.spamhaus.org'), { state: 'listed', code: '127.0.0.2', codes: ['127.0.0.2', '127.0.0.7'], unknown_codes: ['127.0.0.7'] }, 'a known code listing + an unknown one: listed, the unknown kept');
  // DBL: valid codes are 127.0.1.x; 127.0.1.255 is an error notice (an IP was asked); anything outside 127.0.1.0/24 is not an answer of the list
  for (const code of ['127.0.1.2', '127.0.1.4', '127.0.1.5', '127.0.1.6', '127.0.1.102', '127.0.1.103', '127.0.1.104', '127.0.1.105', '127.0.1.106']) assert.equal(rbl.interpret(ok(code), 'dbl.spamhaus.org').state, 'listed', code);
  assert.deepEqual(rbl.interpret(ok('127.0.1.255'), 'dbl.spamhaus.org'), { state: 'blocked', code: '127.0.1.255', codes: ['127.0.1.255'] });
  assert.equal(rbl.interpret(ok('127.0.0.2'), 'dbl.spamhaus.org').state, 'invalid', 'DBL answers only in 127.0.1.0/24');
  assert.equal(rbl.interpret(ok('127.0.1.3'), 'dbl.spamhaus.org').state, 'unknown', 'a legacy / unlisted DBL code is for review');
  // SPFBL documents 127.0.0.2 to .5
  assert.equal(rbl.interpret(ok('127.0.0.4'), 'dnsbl.spfbl.net').state, 'listed');
  assert.equal(rbl.interpret(ok('127.0.0.9'), 'dnsbl.spfbl.net').state, 'unknown');
  // not an answer of a list at all
  assert.deepEqual(rbl.interpret(ok('203.0.113.1'), 'bl.spamcop.net'), { state: 'invalid', code: '203.0.113.1', codes: ['203.0.113.1'] }, 'an answer outside 127/8 is not a listing');
  assert.deepEqual(rbl.interpret(ok(), 'bl.spamcop.net'), { state: 'invalid', code: 'BAD_ANSWER', codes: [] });
  assert.equal(rbl.interpret(ok('127.0.0.2', '203.0.113.1'), 'bl.spamcop.net').state, 'listed', 'a stray non-127 record does not hide the listing');
  // the catalogue: each zone is a known list, the defaults are a subset, the kind says what is asked
  assert.ok(rbl.DEFAULT_ZONES.every((zone) => rbl.ZONES.includes(zone)) && rbl.ZONES.length >= rbl.DEFAULT_ZONES.length);
  // SpamRATS needs an access key we cannot store yet: catalogued, never selectable, never asked
  for (const zone of ['dyna.spamrats.com', 'noptr.spamrats.com', 'spam.spamrats.com']) {
    assert.equal(rbl.entryOf(zone).available, false, zone);
    assert.equal(rbl.ZONES.includes(zone) || rbl.DEFAULT_ZONES.includes(zone), false, zone);
  }
  // the catalogue states no removal procedure at all (none is validated yet)
  assert.ok(rbl.CATALOG.every((item) => !('removal' in item) && !('url' in item)));
  assert.doesNotMatch(rbl.entryOf('b.barracudacentral.org').note, /cadastr(o|ar) (gratuit|o IP)/i, 'the Barracuda registration requirement is not confirmed by an official source');
  assert.deepEqual([rbl.kindOf('zen.spamhaus.org'), rbl.kindOf('dbl.spamhaus.org')], ['ip', 'domain']);

  const mxOf = (...hosts) => ({ state: 'ok', records: hosts.map(([exchange, priority]) => ({ exchange, priority })) });
  const zones = ['zen.spamhaus.org', 'bl.spamcop.net', 'dbl.spamhaus.org'];

  // ---------- a clean domain: the mail servers by priority, their addresses, every list asked once per address ----------
  let dns = fakeDns({ mx: mxOf(['mx2.exemplo.test', 20], ['mx1.exemplo.test', 10]), a: { 'mx1.exemplo.test': { state: 'ok', records: ['8.8.4.4'] }, 'mx2.exemplo.test': { state: 'ok', records: ['8.8.8.8', '10.0.0.9'] } } });
  let out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.listed_count, out.zones_total, out.results.length], ['clean', 0, 3, 0]);
  assert.deepEqual(out.ips, [{ ip: '8.8.4.4', host: 'mx1.exemplo.test' }, { ip: '8.8.8.8', host: 'mx2.exemplo.test' }], 'the private address of a mail server is never asked about');
  const names = dns.asked.filter(([kind]) => kind === 'A').map(([, name]) => name);
  for (const expected of ['4.4.8.8.zen.spamhaus.org', '4.4.8.8.bl.spamcop.net', '8.8.8.8.zen.spamhaus.org', '8.8.8.8.bl.spamcop.net', 'exemplo.test.dbl.spamhaus.org']) assert.ok(names.includes(expected), expected);
  assert.equal(names.filter((name) => name.endsWith('dbl.spamhaus.org')).length, 1, 'a domain list is asked once, not per address');
  assert.equal(out.queries, dns.asked.length, 'the number of questions is reported (the budget counts them)');

  // ---------- a listed address ----------
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, listed: { '8.8.8.8.bl.spamcop.net': '127.0.0.2', 'exemplo.test.dbl.spamhaus.org': '127.0.1.2' } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.listed_count], ['listed', 2]);
  assert.deepEqual(out.results.map((r) => [r.zone, r.kind, r.ip, r.state, r.code]), [['bl.spamcop.net', 'ip', '8.8.8.8', 'listed', '127.0.0.2'], ['dbl.spamhaus.org', 'domain', null, 'listed', '127.0.1.2']], 'listings first; clear answers are not stored');

  // ---------- a refusing list is never "clean" nor "listed" ----------
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, refused: ['zen.spamhaus.org', 'dbl.spamhaus.org'] });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.complete, out.listed_count, out.blocked_zones.sort(), out.partial_reasons], ['partial', false, 0, ['dbl.spamhaus.org', 'zen.spamhaus.org'], ['ZONE_BLOCKED']], 'FALSE CLEAN: refusing lists + one clear list is a PARTIAL look-up, never clean');
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, refused: ['zen.spamhaus.org', 'dbl.spamhaus.org', 'bl.spamcop.net'] });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.complete], ['inconclusive', false], 'every list refused: nothing can be said');
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, failing: ['zen.spamhaus.org', 'bl.spamcop.net', 'dbl.spamhaus.org'] });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.results.every((r) => r.state === 'error' && r.code === 'ETIMEOUT')], ['inconclusive', true], 'a resolver that does not answer is not a clean bill of health');
  // some lists fail, one answers clear: partial; the REFUSED rcode of the resolver counts as a refusal
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, failing: ['zen.spamhaus.org'] });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.partial_reasons], ['partial', ['ZONE_ERROR']]);
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, failing: ['zen.spamhaus.org'], failingCode: 'ECONNREFUSED' });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.partial_reasons, out.blocked_zones], ['partial', ['ZONE_BLOCKED'], ['zen.spamhaus.org']]);
  // an unknown code: review, never a listing, never clean; and no listing is invented
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, listed: { '8.8.8.8.zen.spamhaus.org': '127.0.0.7' } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.listed_count, out.partial_reasons, out.review_codes], ['partial', 0, ['CODE_UNKNOWN'], ['127.0.0.7']]);
  assert.deepEqual(out.results.map((r) => [r.zone, r.state, r.code, r.unknown_codes]), [['zen.spamhaus.org', 'unknown', '127.0.0.7', ['127.0.0.7']]]);
  // several A records: all kept, listed once per list
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, listed: { '8.8.8.8.zen.spamhaus.org': ['127.0.0.4', '127.0.0.2'] } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.listed_count, out.results[0].codes], ['listed', 1, ['127.0.0.2', '127.0.0.4']]);
  // a listing is a listing even when the picture is incomplete
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, listed: { '8.8.8.8.bl.spamcop.net': '127.0.0.2' }, failing: ['zen.spamhaus.org'] });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.complete], ['listed', false]);
  // a domain list answering outside its range is not a clean answer
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, listed: { 'exemplo.test.dbl.spamhaus.org': '127.0.0.2' } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.partial_reasons, out.listed_count], ['partial', ['ANSWER_INVALID'], 0]);

  // ---------- no MX: the domain itself; MX answer failing; no usable address ----------
  dns = fakeDns({ mx: { state: 'absent', code: 'ENODATA' }, a: { 'exemplo.test': { state: 'ok', records: ['8.8.8.8'] } } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['zen.spamhaus.org'] });
  assert.deepEqual([out.status, out.ips.map((i) => i.host)], ['clean', ['exemplo.test']], 'without MX the domain is the mail server (implicit MX)');
  // an MX host whose address lookup failed, with another host answering: not clean
  dns = fakeDns({ mx: mxOf(['mx1.exemplo.test', 10], ['mx2.exemplo.test', 20]), a: { 'mx1.exemplo.test': { state: 'inconclusive', code: 'ETIMEOUT' }, 'mx2.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['zen.spamhaus.org'] });
  assert.deepEqual([out.status, out.partial_reasons], ['partial', ['ADDRESS_LOOKUP_FAILED']], 'one mail server could not be resolved: the picture is not whole');
  dns = fakeDns({ mx: { state: 'inconclusive', code: 'ETIMEOUT' } });
  assert.equal((await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['zen.spamhaus.org'] })).status, 'inconclusive', 'the MX lookup failed: unknown, not "no address"');
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['10.1.1.1', '127.0.0.1'] } } });
  assert.equal((await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['zen.spamhaus.org'] })).status, 'no_ip', 'only private addresses: nothing a list could know');
  dns = fakeDns({ mx: mxOf(['', 0]) });
  assert.equal((await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['zen.spamhaus.org'] })).status, 'no_ip', 'a null MX has no server');
  // only domain lists: no MX lookup at all
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]) });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['dbl.spamhaus.org'] });
  assert.deepEqual([out.status, dns.asked.map(([kind]) => kind)], ['clean', ['A']], 'a domain list needs no address lookup');

  // ---------- bounds: addresses, unknown zones, the query budget ----------
  const many = { state: 'ok', records: Array.from({ length: 20 }, (_, i) => `8.8.${i}.1`) };
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': many } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['zen.spamhaus.org', 'not.a.catalogued.zone'] });
  assert.deepEqual([out.ips.length, out.zones], [rbl.MAX_IPS, ['zen.spamhaus.org']], 'a bounded number of addresses; only catalogued lists are ever asked');
  assert.deepEqual([out.status, out.ips_skipped, out.partial_reasons], ['partial', 14, ['IPS_TRUNCATED']], 'addresses left out are counted and the look-up is partial, not clean');
  // more mail servers than the bound: the rest is counted, the look-up is partial
  const hostsMany = mxOf(...Array.from({ length: 8 }, (_, i) => [`mx${i}.exemplo.test`, i]));
  dns = fakeDns({ mx: hostsMany, a: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`mx${i}.exemplo.test`, { state: 'ok', records: [`8.8.${i}.1`] }])) });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['zen.spamhaus.org'] });
  assert.deepEqual([out.status, out.hosts_skipped, out.partial_reasons, out.ips.length], ['partial', 8 - rbl.MAX_HOSTS, ['HOSTS_TRUNCATED'], rbl.MAX_HOSTS]);
  // the lists that cannot be asked yet are never asked, even when a stored setting names them
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['zen.spamhaus.org', 'dyna.spamrats.com'] });
  assert.deepEqual(out.zones, ['zen.spamhaus.org']);
  assert.ok(!dns.asked.some(([, name]) => /spamrats/.test(name)));
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': many } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones, budget: createBudget({ maxQueries: 5 }) });
  assert.ok(dns.asked.length <= 5, 'the budget stops the questions');
  assert.equal(out.status === 'inconclusive' || out.status === 'partial' || out.status === 'listed', true, 'a look-up cut short by the budget is never "clean"');
  console.log('PASS domain manager RBL: addresses from the MX, reversed-IP and domain look-ups, listed/blocked/error read separately, bounded.');
}

run().catch((error) => { console.error(error); process.exit(1); });
