const assert = require('node:assert/strict');
const rbl = require('../src/services/domainManagerRbl');
const { createBudget } = require('../src/services/domainManagerDns');

// A fake resolver: names -> answers. Every question is recorded, and counted by the budget like the real client does.
const fakeDns = ({ mx = { state: 'ok', records: [] }, a = {}, listed = {}, refused = [], failing = [] }) => {
  const asked = [];
  return {
    asked,
    async mx(name, budget) { if (budget) budget.spend(); asked.push(['MX', name]); return mx; },
    async a(name, budget) {
      if (budget) budget.spend();
      asked.push(['A', name]);
      if (a[name]) return a[name];
      for (const zone of failing) if (name.endsWith(`.${zone}`)) return { state: 'inconclusive', code: 'ETIMEOUT' };
      for (const zone of refused) if (name.endsWith(`.${zone}`)) return { state: 'ok', records: ['127.255.255.254'] };
      for (const [suffix, code] of Object.entries(listed)) if (name === suffix || name.endsWith(`.${suffix}`)) return { state: 'ok', records: [code] };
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
  assert.deepEqual(rbl.interpret({ state: 'ok', records: ['127.0.0.2'] }), { state: 'listed', code: '127.0.0.2' });
  assert.deepEqual(rbl.interpret({ state: 'ok', records: ['127.255.255.254'] }), { state: 'blocked', code: '127.255.255.254' }, 'a refusal is not a listing');
  for (const code of ['127.255.255.252', '127.255.255.255']) assert.equal(rbl.interpret({ state: 'ok', records: [code] }).state, 'blocked');
  assert.deepEqual(rbl.interpret({ state: 'ok', records: ['203.0.113.1'] }), { state: 'error', code: 'BAD_ANSWER' }, 'an answer outside 127/8 is not a listing');
  assert.deepEqual(rbl.interpret({ state: 'ok', records: [] }), { state: 'error', code: 'BAD_ANSWER' });
  // the catalogue: each zone is a known list, the defaults are a subset, the kind says what is asked
  assert.ok(rbl.DEFAULT_ZONES.every((zone) => rbl.ZONES.includes(zone)) && rbl.ZONES.length > rbl.DEFAULT_ZONES.length);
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
  assert.deepEqual([out.status, out.listed_count, out.blocked_zones.sort()], ['clean', 0, ['dbl.spamhaus.org', 'zen.spamhaus.org']], 'the lists that answered clear decide; the refusals are reported');
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, refused: ['zen.spamhaus.org', 'dbl.spamhaus.org', 'bl.spamcop.net'] });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.equal(out.status, 'inconclusive', 'every list refused: nothing can be said');
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': { state: 'ok', records: ['8.8.8.8'] } }, failing: ['zen.spamhaus.org', 'bl.spamcop.net', 'dbl.spamhaus.org'] });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones });
  assert.deepEqual([out.status, out.results.every((r) => r.state === 'error' && r.code === 'ETIMEOUT')], ['inconclusive', true], 'a resolver that does not answer is not a clean bill of health');

  // ---------- no MX: the domain itself; MX answer failing; no usable address ----------
  dns = fakeDns({ mx: { state: 'absent', code: 'ENODATA' }, a: { 'exemplo.test': { state: 'ok', records: ['8.8.8.8'] } } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones: ['zen.spamhaus.org'] });
  assert.deepEqual([out.status, out.ips.map((i) => i.host)], ['clean', ['exemplo.test']], 'without MX the domain is the mail server (implicit MX)');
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
  dns = fakeDns({ mx: mxOf(['mx.exemplo.test', 10]), a: { 'mx.exemplo.test': many } });
  out = await rbl.checkDomainRbl('exemplo.test', { dns, zones, budget: createBudget({ maxQueries: 5 }) });
  assert.ok(dns.asked.length <= 5, 'the budget stops the questions');
  assert.equal(out.status === 'inconclusive' || out.status === 'clean' || out.status === 'listed', true);
  console.log('PASS domain manager RBL: addresses from the MX, reversed-IP and domain look-ups, listed/blocked/error read separately, bounded.');
}

run().catch((error) => { console.error(error); process.exit(1); });
