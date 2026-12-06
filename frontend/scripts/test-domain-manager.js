import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as dm from '../src/utils/domainManager.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

assert.deepEqual(dm.parseDomainList('A.com, b.com;\nb.com  C.COM\n\n'), ['a.com', 'b.com', 'c.com']);
assert.deepEqual(dm.parseDomainList(''), []);
assert.deepEqual(dm.parseDomainList(null), []);

const expiry = (days) => dm.expiryInfo({ expires_on: '2027-03-05', days_left: days });
assert.deepEqual(expiry(120), { text: '05/03/27', note: 'em 120 dias', tone: 'ok' });
assert.equal(expiry(30).tone, 'warning');
assert.equal(expiry(1).note, 'em 1 dia');
assert.deepEqual([expiry(0).note, expiry(0).tone], ['vence hoje', 'danger']);
assert.deepEqual([expiry(-3).note, expiry(-3).tone], ['venceu há 3 dias', 'danger']);
assert.deepEqual(dm.expiryInfo(null), { text: '—', note: '', tone: 'muted' });
assert.equal(dm.expiryInfo({ expires_on: null }).note, 'sem data');

assert.equal(dm.lookupLabel(null), 'Aguardando consulta');
assert.equal(dm.lookupLabel({ lookup_status: 'not_found' }), 'Não registrado');
assert.equal(dm.errorLabel('RATE_LIMITED').includes('limitou'), true);
assert.equal(dm.errorLabel(''), '');
assert.equal(dm.sslLabel('none'), 'Sem HTTPS');
assert.equal(dm.sslLabel(undefined), '—');
assert.equal(dm.changeValue('expires_on', '2027-05-01'), '01/05/27');
assert.equal(dm.changeValue('dnssec', 'true'), 'ativo');
assert.equal(dm.changeValue('nameservers', null), '—');
assert.equal(dm.dnssecLabel(null), '—');

assert.equal(dm.alertsLabel({ enabled: false, emails: 3, notify_admins: true }), '');
assert.equal(dm.alertsLabel({ enabled: true, emails: 1, notify_admins: false }), 'Alertas ativos (1 e-mail)');
assert.equal(dm.alertsLabel({ enabled: true, emails: 2, notify_admins: true }), 'Alertas ativos (2 e-mails + administradores)');
assert.equal(dm.alertsLabel({ enabled: true, emails: 0, notify_admins: true }), 'Alertas ativos (administradores)');
assert.equal(dm.alertsLabel(null), '');
assert.deepEqual(['a@b.co', ' a@b.co ', 'a@b', 'a b@c.com', '', null].map(dm.isValidEmail), [true, true, false, false, false, false]);
assert.equal(dm.canSaveAlerts({ enabled: false, notify_admins: false, emails: [] }), true);
assert.equal(dm.canSaveAlerts({ enabled: true, notify_admins: false, emails: [] }), false);
assert.equal(dm.canSaveAlerts({ enabled: true, notify_admins: true, emails: [] }), true);
assert.equal(dm.canSaveAlerts({ enabled: true, notify_admins: false, emails: ['a@b.co'] }), true);

assert.equal(dm.MAX_DOMAINS_PER_USER, 100);
assert.deepEqual(dm.EMPTY_DM_ACCESS, { loaded: false, had: false, enabled: false, domainIds: [], domains: [], dirty: false, error: '' });
assert.equal(dm.canSaveDmAccess({ enabled: false, domainIds: [] }), true, 'access off: nothing to validate');
assert.equal(dm.canSaveDmAccess({ enabled: true, domainIds: [] }), false);
assert.equal(dm.canSaveDmAccess({ enabled: true, domainIds: ['a'] }), true);
assert.equal(dm.canSaveDmAccess({ enabled: true, domainIds: Array.from({ length: 101 }, (_, i) => String(i)) }), false);
assert.equal(dm.canSaveDmAccess({ enabled: true, domainIds: Array.from({ length: 100 }, (_, i) => String(i)) }), true);

// ---- SPF, DKIM and DMARC markers: a glyph AND words, never only a colour ----
const mail = { spf: { status: 'ok', all: '-all' }, dmarc: { status: 'warning', policy: 'none' }, dkim: { status: 'not_found', found: 0 } };
assert.deepEqual(dm.mailMarker('spf', mail), { label: 'SPF', mark: '✓', status: 'Válido', text: '-all', tone: 'ok', title: 'SPF: Válido (-all)' });
assert.equal(dm.mailMarker('dmarc', mail).status, 'Aviso', 'every marker carries the spoken status, so p=none is not read like reject');
assert.equal(dm.mailMarker('dmarc', { dmarc: { status: 'ok', policy: 'reject' } }).status, 'Válido');
assert.equal(dm.mailMarker('spf', { spf: { status: 'fail', all: '+all' } }).status, 'Falha');
assert.equal(dm.mailMarker('spf', null).status, 'Não verificado');
assert.deepEqual([dm.mailMarker('dmarc', mail).text, dm.mailMarker('dmarc', mail).tone, dm.mailMarker('dmarc', mail).mark], ['p=none', 'warning', '⚠']);
assert.deepEqual([dm.mailMarker('dkim', mail).text, dm.mailMarker('dkim', mail).mark], ['não encontrado', '?']);
assert.equal(dm.mailMarker('dkim', { dkim: { status: 'ok', found: 1 } }).text, '1 seletor');
assert.equal(dm.mailMarker('dkim', { dkim: { status: 'ok', found: 3 } }).text, '3 seletores');
assert.deepEqual([dm.mailMarker('spf', { spf: { status: 'fail' } }).text, dm.mailMarker('spf', { spf: { status: 'fail' } }).tone], ['falha', 'danger']);
assert.equal(dm.mailMarker('dmarc', { dmarc: { status: 'absent' } }).text, 'ausente');
assert.equal(dm.mailMarker('spf', { spf: { status: 'inconclusive' } }).text, 'sem resposta');
assert.equal(dm.mailMarker('dmarc', { dmarc: { status: 'ok', policy: 'reject' } }).text, 'reject');
assert.deepEqual([dm.mailMarker('spf', null).text, dm.mailMarker('spf', null).mark], ['não verificado', '·']);
assert.equal(dm.mailStatusLabel('not_found'), 'Não encontrado');
assert.equal(dm.mailStatusLabel('nope'), '—');
assert.deepEqual(dm.mailMessages({ errors: ['SPF_ALL_PLUS'], warnings: ['SPF_PTR'], notes: ['SPF_SOFTFAIL'] }).length, 3);
assert.equal(dm.mailCodeLabel('UNKNOWN_CODE'), 'UNKNOWN_CODE', 'an unknown code is shown as is, never hidden');
assert.deepEqual(dm.mailMessages(null), []);
for (const code of ['SPF_MULTIPLE', 'SPF_TOO_MANY_LOOKUPS', 'DMARC_POLICY_NONE', 'DKIM_WILDCARD', 'DKIM_WEAK_KEY']) assert.notEqual(dm.mailCodeLabel(code), code, `${code} has a Portuguese message`);
assert.equal(dm.fieldLabel('dmarc_policy'), 'Política DMARC');
assert.equal(dm.changeValue('dmarc_status', 'warning'), 'Aviso');
assert.equal(dm.changeValue('spf_record', 'v=spf1 -all'), 'v=spf1 -all');
// selector and server lists
assert.deepEqual(dm.parseSelectorList('Default, google\nGOOGLE;k1'), ['default', 'google', 'k1']);
assert.equal(dm.selectorProblems(['default', 'k1'], 20), '');
assert.match(dm.selectorProblems(['ok', 'bad$name'], 20), /Seletor inválido: "bad\$name"/);
assert.match(dm.selectorProblems(Array.from({ length: 21 }, (_, i) => `s${i}x`), 20), /no máximo 20/);
assert.equal(dm.isValidSelector('a'), true);
assert.equal(dm.isValidSelector('-a'), false);
assert.equal(dm.isValidSelector('a'.repeat(63)), true);
assert.equal(dm.isValidSelector('a'.repeat(64)), false);
for (const bad of ['a..b', 'a.', '.a', 'a b', '', `${'a'.repeat(50)}.${'b'.repeat(50)}`]) assert.equal(dm.isValidSelector(bad), false, bad);
for (const good of ['s1.2024', 'a_b', 'k-1']) assert.equal(dm.isValidSelector(good), true, good);
assert.deepEqual(dm.parseServerList('10.0.0.9, 1.1.1.1\n10.0.0.9'), ['10.0.0.9', '1.1.1.1']);
assert.equal(dm.serverProblems(['10.0.0.9', '2606:4700:4700::1111']), '');
for (const bad of ['dns.google', '1.1.1.1:53', '999.1.1.1', 'a:b:z']) assert.match(dm.serverProblems([bad]), /Endereço IP inválido/, bad);
assert.match(dm.serverProblems(['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4', '5.5.5.5']), /no máximo 4/);
assert.equal(dm.DKIM_SELECTOR_LIMIT, 60);
assert.equal(dm.DOMAIN_SELECTOR_LIMIT, 20);

// Wiring: route, menu entry (module-gated) and the module card link exist.
assert.match(read('src/App.jsx'), /path="\/domains" element=\{<DomainManager \/>\}/);
assert.match(read('src/layouts/DashboardLayout.jsx'), /modules\.domain_manager === true/);
assert.match(read('src/components/ModulesCard.jsx'), /domain_manager: \{ href: '\/domains'/);
assert.match(read('src/pages/DomainManager.jsx'), /SearchAlert/);
assert.match(read('src/pages/DomainManager.jsx'), /<Settings2 className="h-5 w-5"/, 'the settings card opens from an icon in the header');
assert.match(read('src/pages/DomainManager.jsx'), /data-mail-cell/, 'the list shows the e-mail markers');
assert.match(read('src/pages/DomainManager.jsx'), /const isAdmin = data\.role === 'super_admin'/, 'administration controls depend on the role the server reports');
assert.match(read('src/pages/TeamList.jsx'), /DomainManagerUserAccess/, 'the user dialog has the Domain Manager tab');
assert.match(read('src/pages/DomainManager.jsx'), /<Settings className="h-5 w-5"/, 'the per-domain gear is the lucide Settings icon');
console.log('domain manager frontend tests passed');

// ---------- record generators ----------
const gen = await import('../src/utils/recordGenerators.js');
assert.equal(gen.buildDmarc({}).record, 'v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s');
assert.equal(gen.buildDmarc({ policy: 'none', subPolicy: 'same', adkim: 'r', aspf: 'r' }).record, 'v=DMARC1; p=none');
assert.equal(gen.buildDmarc({ policy: 'quarantine', subPolicy: 'none', adkim: 'r', aspf: 'r', pct: '25', rua: 'a@x.com, mailto:b@x.com', ruf: 'f@x.com', fo: '1', ri: '3600' }).record,
  'v=DMARC1; p=quarantine; sp=none; pct=25; rua=mailto:a@x.com,mailto:b@x.com; ruf=mailto:f@x.com; fo=1; ri=3600');
assert.equal(gen.buildDmarc({ rua: 'ruim' }).valid, false);
assert.equal(gen.buildDmarc({ rua: 'a@x.com,b@x.com,c@x.com,d@x.com,e@x.com,f@x.com' }).valid, false, 'at most 5 report addresses');
assert.equal(gen.buildDmarc({ pct: '0' }).valid, false); assert.equal(gen.buildDmarc({ pct: '101' }).valid, false); assert.equal(gen.buildDmarc({ ri: '10' }).valid, false);
assert.ok(gen.buildDmarc({ policy: 'none' }).warnings.some((w) => /apenas monitora/.test(w)));
assert.equal(gen.buildSpf({}).record, 'v=spf1 mx -all');
assert.equal(gen.buildSpf({ mx: false, a: true, ips: '203.0.113.5 198.51.100.0/24 2001:db8::/32', providers: ['google', 'ses'], includes: 'include:_SPF.x.com', all: '~all' }).record,
  'v=spf1 a ip4:203.0.113.5 ip4:198.51.100.0/24 ip6:2001:db8::/32 include:_spf.google.com include:amazonses.com include:_spf.x.com ~all');
assert.ok(gen.buildSpf({ all: '~all' }).warnings.some((w) => /Recomendamos -all/.test(w)));
assert.ok(gen.buildSpf({ all: '?all' }).warnings.some((w) => /Recomendamos -all/.test(w)));
for (const bad of ['300.1.1.1', '1.2.3.4/33', '1.2.3', 'zzz', '2001:::1', '2001:db8::/129']) assert.equal(gen.buildSpf({ ips: bad }).valid, false, bad);
assert.equal(gen.buildSpf({ includes: 'not a host' }).valid, false);
assert.equal(gen.buildSpf({ mx: false }).warnings.some((w) => /Nenhum servidor autorizado/.test(w)), true);
const heavy = gen.buildSpf({ a: true, providers: gen.SPF_PROVIDERS.map((p) => p.id), includes: 'a.example.com b.example.com c.example.com' });
assert.equal(heavy.lookups, 12); assert.equal(heavy.valid, false, 'more than 10 DNS lookups is refused');
assert.equal(gen.buildSpf({ mx: false, a: false, providers: ['google'], includes: '_spf.google.com' }).lookups, 1, 'a repeated include counts once');
console.log('record generator tests passed');

// ---------- dashboard helpers ----------
const dash = await import('../src/utils/dashboard.js');
assert.deepEqual(dash.normalizeLayout(null), { order: dash.CARD_IDS, hidden: [] });
assert.deepEqual(dash.normalizeLayout({ order: ['last_backup', 'x', 'last_backup'], hidden: ['spam_senders', 'y'] }).order.slice(0, 2), ['last_backup', 'domains_health']);
assert.deepEqual(dash.normalizeLayout({ order: ['last_backup'], hidden: ['spam_senders', 'y', 'spam_senders'] }).hidden, ['spam_senders']);
assert.equal(dash.normalizeLayout({ order: ['last_backup'] }).order.length, dash.CARD_IDS.length, 'cards missing from a saved layout are appended');
assert.deepEqual(dash.moveBefore(['a', 'b', 'c', 'd'], 'd', 'b'), ['a', 'd', 'b', 'c']);
assert.deepEqual(dash.moveBefore(['a', 'b', 'c', 'd'], 'a', 'c'), ['b', 'a', 'c', 'd']);
assert.deepEqual(dash.moveBefore(['a', 'b'], 'a', 'a'), ['a', 'b']); assert.deepEqual(dash.moveBefore(['a', 'b'], 'x', 'a'), ['a', 'b']);
const lay = { order: ['a', 'b', 'c', 'd'], hidden: ['b'] };
assert.deepEqual(dash.moveStep(lay, 'c', -1).order, ['c', 'a', 'b', 'd'], 'one step among the visible cards jumps over a hidden one');
assert.deepEqual(dash.moveStep(lay, 'a', 1).order, ['b', 'c', 'a', 'd']);
assert.deepEqual(dash.moveStep(lay, 'a', -1), lay); assert.deepEqual(dash.moveStep(lay, 'd', 1), lay); assert.deepEqual(dash.moveStep(lay, 'b', 1), lay, 'a hidden card has no visible position');
const now = Date.parse('2026-11-26T12:00:00Z');
assert.equal(dash.ago('2026-11-26T11:59:40Z', now), 'agora há pouco'); assert.equal(dash.ago('2026-11-26T11:30:00Z', now), 'há 30 min');
assert.equal(dash.ago('2026-11-26T09:00:00Z', now), 'há 3 h'); assert.equal(dash.ago('2026-11-25T11:00:00Z', now), 'há 1 dia'); assert.equal(dash.ago('2026-11-20T12:00:00Z', now), 'há 6 dias'); assert.equal(dash.ago('lixo', now), '');
assert.equal(dash.seenFor('2026-11-20T00:00:00Z', '2026-11-20T05:00:00Z'), '1 dia'); assert.equal(dash.seenFor('2026-11-10T00:00:00Z', '2026-11-20T00:00:00Z'), '10 dias');
assert.equal(dash.formatBytes(512), '512 B'); assert.equal(dash.formatBytes(2048), '2,0 KB'); assert.equal(dash.formatBytes(5 * 1024 * 1024), '5,0 MB'); assert.equal(dash.formatBytes(null), '');
assert.equal(dash.backupTone(null, now), 'danger');
assert.equal(dash.backupTone({ last_success: { at: '2026-11-26T03:00:00Z' }, last_run: { status: 'success', at: '2026-11-26T03:00:00Z' } }, now), 'ok');
assert.equal(dash.backupTone({ last_success: { at: '2026-11-22T03:00:00Z' }, last_run: { status: 'success', at: '2026-11-22T03:00:00Z' } }, now), 'warning', 'older than two days');
assert.equal(dash.backupTone({ last_success: { at: '2026-11-26T03:00:00Z' }, last_run: { status: 'failed', at: '2026-11-26T09:00:00Z' } }, now), 'warning', 'a newer failed run');
assert.equal(dash.healthPercent({ total: 4, healthy: 3 }), 75); assert.equal(dash.healthPercent({ total: 0, healthy: 0 }), 0);
assert.deepEqual(dash.mailSegments({ ok: 3, warning: 1, not_found: 1, fail: 1, absent: 1 }, 8), { ok: 3, warning: 2, bad: 2, unknown: 1 });
console.log('dashboard helper tests passed');

// ---------- sync sentence and the ~all verdict ----------
assert.equal(dm.mailSectionStatus('spf', { status: 'ok', all: '~all' }), 'warning', 'an old "valid" ~all verdict reads as a warning');
assert.equal(dm.mailSectionStatus('spf', { status: 'ok', all: '-all' }), 'ok'); assert.equal(dm.mailSectionStatus('dmarc', { status: 'ok', all: '~all' }), 'ok');
assert.equal(dm.mailSectionStatus('spf', { status: 'fail', all: '~all' }), 'fail'); assert.equal(dm.mailSectionStatus('spf', undefined), undefined);
const softMarker = dm.mailMarker('spf', { spf: { status: 'ok', all: '~all' } });
assert.deepEqual([softMarker.tone, softMarker.text, softMarker.mark], ['warning', '~all → -all', '⚠']); assert.match(softMarker.title, /Sugestão: use -all/);
assert.equal(dm.mailMarker('spf', { spf: { status: 'ok', all: '-all' } }).tone, 'ok');
assert.match(dm.mailMessages({ status: 'warning', warnings: ['SPF_SOFTFAIL'] })[0], /Recomendado trocar por -all/);
assert.equal(dm.syncSummary({ skipped: 'spfbl_off', servers: [] }).type, 'error'); assert.equal(dm.syncSummary({ servers: [] }).type, 'error');
assert.deepEqual(dm.syncSummary({ servers: [{ name: 'A', ok: true }], ok: 1, failed: 0, imported: 1 }), { type: 'success', text: 'Sincronização concluída: 1 servidor consultado, 1 domínio novo na lista.' });
assert.equal(dm.syncSummary({ servers: [{ name: 'A', ok: false, code: 'X' }], ok: 0, failed: 1, imported: 0 }).type, 'error');
assert.match(dm.syncSummary({ servers: [{ name: 'A', ok: true }, { name: 'B', ok: false }], ok: 1, failed: 1, imported: 0 }).text, /Falha em: B \(erro\)\./);
console.log('sync helper tests passed');

assert.deepEqual([-3, 0, 14, 15, 30, 31, 359].map(dash.expiryTone), ['danger', 'danger', 'danger', 'warning', 'warning', 'ok', 'ok'], 'red below 15 days, orange up to 30, green beyond');
console.log('expiry tone tests passed');

// ---- reputation in block lists: the marker, the readable answers and the capacity of the settings ----
const rbl = (status, extra = {}) => ({ checked_at: '2026-11-27T12:00:00Z', status, listed: 0, zones: 5, ...extra });
assert.deepEqual(dm.rblMarker(null), { mark: '·', status: 'Não verificado', text: 'não verificado', tone: 'muted', title: 'Reputação RBL: ainda não verificada' });
assert.deepEqual([dm.rblMarker(rbl('clean')).mark, dm.rblMarker(rbl('clean')).text, dm.rblMarker(rbl('clean')).tone], ['✓', 'limpo', 'ok']);
assert.deepEqual([dm.rblMarker(rbl('listed', { listed: 1 })).text, dm.rblMarker(rbl('listed', { listed: 3 })).text, dm.rblMarker(rbl('listed', { listed: 3 })).tone, dm.rblMarker(rbl('listed', { listed: 3 })).mark], ['1 lista', '3 listas', 'danger', '✗'], 'the count of lists in words, never only a colour');
assert.match(dm.rblMarker(rbl('listed', { listed: 2 })).title, /2 de 5 listas/);
assert.deepEqual([dm.rblMarker(rbl('inconclusive')).text, dm.rblMarker(rbl('inconclusive')).tone, dm.rblMarker(rbl('no_ip')).text], ['sem resposta', 'muted', 'sem IP'], 'an unsettled look-up is not shown as clean or as listed');
assert.deepEqual([dm.fieldLabel('rbl_status'), dm.changeValue('rbl_status', 'clean'), dm.changeValue('rbl_status', 'listed')], ['Reputação RBL', 'Limpo', 'Listado']);
assert.equal(dm.rblResultText({ state: 'listed', code: '127.0.0.2' }), 'Listado (127.0.0.2)');
assert.equal(dm.rblResultText({ state: 'blocked', code: '127.255.255.254' }), 'Consulta recusada pela lista ou pelo servidor DNS (127.255.255.254)');
assert.equal(dm.rblResultText({ state: 'blocked', code: 'REFUSED' }), 'Consulta recusada pela lista ou pelo servidor DNS (REFUSED)');
assert.equal(dm.rblResultText({ state: 'listed', code: '127.0.0.2', codes: ['127.0.0.2', '127.0.0.4'] }), 'Listado (127.0.0.2, 127.0.0.4)', 'every code of the answer is shown');
assert.equal(dm.rblResultText({ state: 'unknown', code: '127.0.0.7', codes: ['127.0.0.7'] }), 'Código não reconhecido (127.0.0.7): não conta como listagem nem como limpo');
assert.equal(dm.rblResultText({ state: 'invalid', code: '203.0.113.1', codes: ['203.0.113.1'] }), 'Resposta inválida da lista (203.0.113.1)');
// the partial status: a warning with words and a glyph, never green, never "limpo"
assert.deepEqual([dm.rblMarker(rbl('partial')).mark, dm.rblMarker(rbl('partial')).text, dm.rblMarker(rbl('partial')).tone, dm.RBL_LABELS.partial], ['⚠', 'parcial', 'warning', 'Verificação parcial']);
assert.match(dm.rblMarker(rbl('partial')).title, /não foi completa/); assert.match(dm.rblMarker(rbl('listed', { listed: 1, complete: false })).title, /não foi completa/); assert.doesNotMatch(dm.rblMarker(rbl('listed', { listed: 1, complete: true })).title, /não foi completa/);
assert.deepEqual(dm.rblPartialReasons({ reasons: ['ZONE_BLOCKED', 'NOT_A_REASON'], hosts_skipped: 1, ips_skipped: 3 }), ['alguma lista recusou a consulta', '1 servidor de e-mail ficou sem verificação (há um limite por domínio)', '3 endereços ficaram sem verificação (há um limite por domínio)'], 'only known reasons are shown, never raw codes');
assert.deepEqual(dm.rblPartialReasons(null), []);
assert.equal(dm.rblResultText({ state: 'error', code: 'ETIMEOUT' }), 'sem resposta (tempo esgotado)'); assert.equal(dm.rblResultText({ state: 'error', code: 'WEIRD' }), 'Falha na consulta (WEIRD)');
assert.deepEqual([{ batch_size: 5, interval_hours: 6, domains_per_day: 50 }, { batch_size: 5, interval_hours: 6, domains_per_day: 10 }, { batch_size: 100, interval_hours: 1, domains_per_day: 5000 }, { batch_size: 3, interval_hours: 24, domains_per_day: 30 }, { batch_size: '', interval_hours: 6, domains_per_day: 50 }].map(dm.rblDailyCapacity), [20, 10, 2400, 3, 0],
  'the rounds of the day times the batch, never past the daily ceiling');
console.log('block list helper tests passed');
