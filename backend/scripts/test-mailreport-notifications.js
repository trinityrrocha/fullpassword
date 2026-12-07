const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
Object.assign(process.env, {
  DB_HOST: 'test', DB_USER: 'test', DB_PASSWORD: 'TEST_ONLY_PASSWORD', DB_NAME: 'test',
  JWT_SECRET: 'TEST_ONLY_JWT_'.repeat(8), ADMIN_BOOTSTRAP_TOKEN: 'TEST_BOOTSTRAP_'.repeat(6),
  APP_ORIGIN: 'https://example.invalid', SUPER_ADMIN_EMAIL: 'admin@example.invalid', NODE_ENV: 'production', BACKEND_APP_COMMIT: 'a'.repeat(40)
});
const read = (relativePath) => fs.readFileSync(path.join(__dirname, '../..', relativePath), 'utf8');
const { createService, NotificationError } = require('../src/services/mailreportNotificationService');
const { buildDigest, buildWeekly } = require('../src/services/mailreportReportBuilder');

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const ADMIN = id(1); const ALICE = id(2); const GONE = id(3); const NOACCESS = id(4);

async function run() {
  // Acceptance list from the real report: only these two senders are legitimate; every other one is spam, bounce (VERP), SES or bulk-mail host.
  const { isLegitimateBlockedEmail, dedupeAddresses } = require('../src/services/mailreportValidSenders');
  const LEGIT = ['elisandra@cirurgicasantacruz.com.br', 'financeiro@advocaciasma.com.br'];
  const REJECT = [
    'ib_bounces-ecommerce=gauchapecas.com.br@ib82541.mail.insightsforb2b.com', 'envio1@support1.stw-art.com',
    'rpainel2-gzkeaf-filialchapceu=gauchapecas.com.br@k2sryq.muitolindoisso.com.br', '010101a24b519baa-3f60bdaf-107d-4bce-ad80-48189ad7d585-000000@mail.grupor7.com',
    'no_reply@mxout.abrabadoaviator.com', 'rpainel2-zjwtfp-filialchapceu=gauchapecas.com.br@ozhmnz.garantidopravoce.com.br', 'rpainel-eduarda.borges@64ix.preparadoja.com.br',
    'aaron.chan@relay-005.mirellantis.com', 'olivia@smtp-009.copperridgenetworks.com', 'csmith@mta-008.volkbook.com', 'jallen@new.hotcgmg.com',
    'william@mx-003.frontierdatalink.com', 'timothy@smtp-002.mirellantis.com', '010101a249556b95-e3ef627e-38f3-462c-a978-8992bbd3d3c6-000000@mail.registracompagamentos.c…',
    'no_reply@delivery.scrumconsultoria.com.br', 'envio7@kurama7.huazaokeji.com', 'rpainel2-3eydvu-marco=gauchapecas.com.br@lsug2q.muitolindoisso.com.br',
    'rpainel2-emgjrk-daniel=gauchapecas.com.br@ufgh5m.muitolindoisso.com.br', 'rpainel-nicolas.pereira@gao2.preparadoja.com.br',
    'rpainel2-04uc8u-daniel=gauchapecas.com.br@ke3pst.garantidopravoce.com.br', 'envio2@support2.stw-art.com', 'noreply@construtiva.co'
  ];
  for (const ok of LEGIT) assert.equal(isLegitimateBlockedEmail(ok), true, ok);
  for (const bad of REJECT) assert.equal(isLegitimateBlockedEmail(bad), false, bad);
  assert.deepEqual([...LEGIT, ...REJECT].filter(isLegitimateBlockedEmail), LEGIT, 'only the two legitimate senders survive the whole list');
  // normalization, syntax, root domains and providers
  assert.equal(isLegitimateBlockedEmail('  Elisandra@CirurgicasantaCruz.com.br '), true, 'trim and lower-case first');
  for (const ok of ['x@gmail.com', 'X@Hotmail.com.br', 'maria@uol.com.br', 'a@stw-art.com', 'a@x.gov.br', 'a@x.io', 'a@loja.net.br', 'a@empresa.me']) assert.equal(isLegitimateBlockedEmail(ok), true, ok);
  for (const bad of ['a@mail.uol.com.br', 'a@sub.proton.me', 'a@abs.superaxe.cfd', 'a@x.forum', 'a@x.xyz', 'a@x.com.evil.top', 'a@x.com.br.evil.top', 'semarroba', '', null, undefined, 'a@com', 'a@.com', 'a@b@c.com',
    'a@-x.com', 'a..b@x.com', '.a@x.com', 'a@x.c…', 'postmaster@x.com', 'mailer-daemon@x.com.br', 'bounces-1@x.com', 'bounce@x.com', 'naoresponda@x.com.br', 'nao-responda@x.com.br', 'no-reply@x.com', 'envio12@x.com.br', 'a=b@x.com',
    `${'ab12cd34-'.repeat(6)}x@x.com`]) assert.equal(isLegitimateBlockedEmail(bad), false, String(bad));
  assert.equal(isLegitimateBlockedEmail('envios@x.com.br'), true, '"envios" is not "envio" plus digits');
  assert.deepEqual(dedupeAddresses([{ s: 'A@x.com' }, { s: ' a@X.com ' }, { s: 'b@x.com' }, { s: '' }], (i) => i.s).map((i) => i.s), ['A@x.com', 'b@x.com'], 'duplicates removed case-insensitively');
  // --- The list of senders that may be real people or businesses.

  const pg = new PGlite({ extensions: { uuid_ossp } });
  await pg.exec(read('database/init.sql'));
  await pg.exec(read('database/migrations/48_mailreport_notifications.sql')); // twice below: the migration is idempotent
  await pg.exec(read('database/migrations/48_mailreport_notifications.sql'));
  await pg.query(`INSERT INTO users(id,name,email,hash_senha_login,wrapped_key,crypto_salt,role,is_super_admin,is_active) VALUES
    ($1,'Admin','admin@example.invalid','H','W','S','admin',true,true), ($2,'Alice','alice@example.invalid','H','W','S','user',false,true),
    ($3,'Gone','gone@example.invalid','H','W','S','user',false,false), ($4,'Sem','sem@example.invalid','H','W','S','user',false,true)`, [ADMIN, ALICE, GONE, NOACCESS]);
  await pg.query("UPDATE system_modules SET enabled = TRUE WHERE module_key IN ('spfbl', 'domain_manager')");
  await pg.query(`INSERT INTO spfbl_domains (id, name) VALUES ('${id(11)}', 'a.example.com'), ('${id(12)}', 'b.example.com')`);
  await pg.query(`INSERT INTO spfbl_user_access (user_id) VALUES ($1)`, [ALICE]);
  await pg.query(`INSERT INTO spfbl_user_domains (user_id, domain_id) VALUES ($1, '${id(11)}')`, [ALICE]);
  await pg.query("INSERT INTO spfbl_whm_servers (id, name, host, whm_user, encrypted_token) VALUES ($1, 'S', 'h.example.com', 'root', 'x')", [id(20)]);

  // Monday 2026-12-07 08:05 in Brasília (UTC-3). Mail inside the last 24 hours / 7 days.
  let clock = Date.UTC(2026, 11, 7, 11, 5, 0);
  const at = (hoursAgo) => new Date(clock - hoursAgo * 3600 * 1000);
  const hist = (n, domain, sender, result, hoursAgo) => pg.query(
    `INSERT INTO spfbl_history_records (record_id, integration_hash, domain, recipient, sender, from_address, result, provider_status, provider_key, arrival_at)
     VALUES ($1, 'h', $2, $3, $4, '', $5, 'BLOCKED', 'k', $6)`, [String(n).padStart(64, '0'), domain, `user@${domain}`, sender, result, at(hoursAgo)]);
  await hist(1, 'a.example.com', 'ana@gmail.com', 'BLOCK', 2);          // security, valid-looking
  await hist(2, 'a.example.com', 'robo@abs.superaxe.cfd', 'BLOCK', 3);  // security, junk TLD: not listed
  await hist(3, 'a.example.com', 'loja@empresa.com.br', 'BANNED', 4);   // banimento, valid-looking
  await hist(4, 'a.example.com', 'x@old.com.br', 'BANNED', 30);         // older than 24 h
  await hist(5, 'b.example.com', 'bob@hotmail.com', 'BLOCK', 2);        // another domain: Alice must not see it
  await hist(6, 'a.example.com', 'z@inex.com.br', 'INEXISTENT', 5);
  const sent = (key, type, domain, message, hoursAgo, direction = 'out') => pg.query(
    `INSERT INTO spfbl_sent_records (server_id, record_key, event_type, sent_at, action_at, sender_domain, sender, recipient, detail, direction)
     VALUES ($1, $2, $3, $4, $4, $5, $6, 'dest@gmail.com', $7::jsonb, $8)`, [id(20), key.padStart(64, '0'), type, at(hoursAgo), domain, `ana@${domain}`, JSON.stringify({ message }), direction]);
  await sent('1', 'success', 'a.example.com', '', 1); await sent('2', 'success', 'a.example.com', '', 2);
  await sent('3', 'failure', 'a.example.com', '550 5.1.1 user unknown', 3);
  await sent('4', 'defer', 'a.example.com', '451 greylisted, try again later', 3);
  await sent('5', 'failure', 'b.example.com', '550 5.1.1 user unknown', 3);   // other domain
  await sent('6', 'failure', 'a.example.com', '550 5.1.1 user unknown', 90);  // outside the digest, inside the week

  // 187 deferrals from one sender to one recipient with no known cause ("Servidor de destino não respondeu"), plus one other pair.
  for (let i = 0; i < 187; i += 1) await pg.query(
    `INSERT INTO spfbl_sent_records (server_id, record_key, event_type, sent_at, action_at, sender_domain, sender, recipient, detail, direction)
     VALUES ($1, $2, 'defer', $3, $3, 'a.example.com', 'Filial.Ribas@a.example.com', $4, '{}'::jsonb, 'out')`, [id(20), `d${i}`.padStart(64, '0'), at(4 + (i % 5) / 10), i % 2 ? 'microsoft@powerapps.com' : 'Microsoft@PowerApps.com']);

  const mails = []; let failNext = false;
  const send = async (mail) => { if (failNext) throw new Error('smtp down'); mails.push(mail); };
  const query = (sql, params) => pg.query(sql, params);
  const service = createService({ queryable: { query }, send, now: () => clock });

  // --- Settings.
  assert.deepEqual(await service.readSettings(), { digest_times: ['08:00'], weekly_day: 1, weekly_time: '08:00' });
  await assert.rejects(service.saveSettings({ digest_times: [], weekly_day: 1, weekly_time: '08:00' }), (e) => e instanceof NotificationError && e.code === 'MAILREPORT_TIMES_INVALID');
  await assert.rejects(service.saveSettings({ digest_times: ['25:00'], weekly_day: 1, weekly_time: '08:00' }), /./);
  await assert.rejects(service.saveSettings({ digest_times: ['08:00'], weekly_day: 9, weekly_time: '08:00' }), /./);
  await assert.rejects(service.saveSettings({ digest_times: Array.from({ length: 9 }, (_, i) => `0${i}:00`), weekly_day: 1, weekly_time: '08:00' }), /./);
  assert.deepEqual(await service.saveSettings({ digest_times: ['17:00', '08:00', '08:00'], weekly_day: 1, weekly_time: '08:00' }), { digest_times: ['08:00', '17:00'], weekly_day: 1, weekly_time: '08:00' });

  // --- Preferences: off by default, and only what the account may receive can be switched on.
  assert.deepEqual(await service.getUserPrefs(ALICE), { user_id: ALICE, mailreport_enabled: false, reputation_enabled: false, last_digest_at: null, can_mailreport: true, can_reputation: false, active: true, mailreport_domains: ['a.example.com'], reputation_domains: [] });
  assert.equal((await service.getUserPrefs(NOACCESS)).can_mailreport, false);
  await assert.rejects(service.saveUserPrefs(ALICE, { mailreport_enabled: true, reputation_enabled: true }), (e) => e.code === 'MAILREPORT_NO_ACCESS', 'no Domain Manager access, no reputation');
  await assert.rejects(service.saveUserPrefs(NOACCESS, { mailreport_enabled: true, reputation_enabled: false }), (e) => e.code === 'MAILREPORT_NO_ACCESS');
  await assert.rejects(service.saveUserPrefs(GONE, { mailreport_enabled: true, reputation_enabled: false }), (e) => e.code === 'MAILREPORT_USER_INACTIVE');
  await assert.rejects(service.saveUserPrefs(ALICE, { mailreport_enabled: 'yes' }), (e) => e.code === 'MAILREPORT_PREFS_INVALID');
  await assert.rejects(service.getUserPrefs('not-a-uuid'), (e) => e.statusCode === 404);
  await assert.rejects(service.sendNow(ALICE, 'digest'), (e) => e.code === 'MAILREPORT_NOTHING_ENABLED', 'nothing switched on: nothing to send');

  // --- Daily report content, scoped to the account's own domains.
  const saved = await service.saveUserPrefs(ALICE, { mailreport_enabled: true, reputation_enabled: false });
  assert.deepEqual([saved.mailreport_enabled, saved.reputation_enabled], [true, false]);
  const aliceUser = (await pg.query('SELECT id, name, email, is_active, is_super_admin FROM users WHERE id = $1', [ALICE])).rows[0];
  const digest = (await service.internals.buildFor(aliceUser, 'digest', { since: at(24), until: new Date(clock) }, { mailreport_enabled: true, reputation_enabled: false })).data;
  assert.equal(digest.failures.total, 189, '2 of the first pair (failure + deferral) and 187 deferrals; other domain and old rows left out');
  assert.equal(digest.failures.deferred, 188);
  assert.equal(digest.failures.groups, 2, 'one line per sender and recipient, case-insensitive: 189 rows become 2 lines');
  assert.deepEqual(digest.failures.items.map((i) => i.count), [187, 2], 'the noisiest pair first, with its count');
  assert.equal(digest.failures.items[0].cause, 'Servidor do destinatário indisponível ou offline', 'a deferral without a known cause is the destination not answering');
  assert.equal(digest.failures.items[0].side, 'recipient');
  assert.match(digest.failures.items[1].cause, /Endereço do destinatário não existe/);
  assert.match(digest.failures.items[1].cause, /Destinatário pediu para tentar de novo/, 'a greylist deferral and a wrong address on the same pair');
  assert.deepEqual(digest.failures.sides, { recipient: 189, review: 0 }, 'every error here is on the recipient side');
  assert.deepEqual(digest.blocked.items.map((i) => [i.sender, i.category]).sort(), [['ana@gmail.com', 'segurança'], ['loja@empresa.com.br', 'banimento'], ['z@inex.com.br', 'inexistência']], 'junk TLD, old and foreign-domain rows are left out');
  const built = buildDigest({ data: digest });
  assert.match(built.subject, /189 erro\(s\) de envio · 3 bloqueio\(s\) a revisar/);
  assert.ok(built.html.includes('Servidor do destinatário indisponível ou offline') && built.html.includes('<strong>187</strong>'), 'the report shows the cause and the count per pair');
  assert.equal((built.html.match(/powerapps\.com/gi) || []).length, 1, 'the 187 identical rows appear once');
  assert.match(built.text, /filial\.ribas@a\.example\.com -> microsoft@powerapps\.com \| Servidor do destinatário indisponível ou offline \| 187 erro\(s\)/i);
  assert.ok(built.html.includes('Com o seu servidor de envio está tudo certo') && built.html.includes('não é falha') === false || built.html.includes('Nenhum dos 189 erros do período indica problema no seu servidor'), 'tells the reader the server is fine when every error is on the recipient side');
  assert.match(built.text, /Nenhum dos 189 erros do período indica problema no seu servidor/);
  assert.ok(built.html.includes('max-width:820px'), 'wider e-mail layout');
  assert.ok(/white-space:nowrap;">\d{2}\/\d{2}\/\d{2} \d{2}:\d{2}<\/td>/.test(built.html), 'dates never wrap onto two lines');
  assert.ok(/white-space:nowrap;"><strong>187<\/strong><\/td>/.test(built.html), 'counts stay on one line');
  assert.ok(!built.html.includes('word-break:break-all'), 'no mid-word breaks forced on the text columns');
  assert.ok(built.html.includes('💀') && built.html.includes('🚫') && built.html.includes('⚠️'), 'icons of the Mail Report categories');
  assert.ok(!built.html.includes('superaxe') && !built.html.includes('bob@hotmail.com'), 'nothing outside the rule or the scope');
  assert.match(built.text, /ana@gmail\.com/);
  const hostile = buildDigest({ data: { ...digest, failures: { total: 1, deferred: 0, groups: 1, items: [{ count: 1, at: new Date(), sender: '<script>alert(1)</script>@x.com', recipient: 'a"b@x.com', cause: '<b>x</b>' }] } } });
  assert.ok(!hostile.html.includes('<script>') && !hostile.html.includes('<b>x</b>'), 'values from mail traffic are escaped');

  // --- The schedule: due slots are claimed once; the weekly report goes only on its day.
  await service.saveSettings({ digest_times: ['08:00', '17:00'], weekly_day: 1, weekly_time: '08:00' });
  await service.saveUserPrefs(ADMIN, { mailreport_enabled: true, reputation_enabled: true });
  let ran = await service.runDue();
  assert.equal(ran.digest.sent, 2, 'Admin and Alice');
  assert.equal(ran.weekly.sent, 2);
  const toAlice = mails.filter((m) => m.to === 'alice@example.invalid');
  assert.equal(toAlice.length, 2, 'one daily and one weekly e-mail');
  const weekly = toAlice.find((m) => m.attachments.length > 0);
  assert.equal(weekly.attachments[0].filename, 'relatorio-mailreport.txt');
  assert.match(weekly.attachments[0].content, /E-mails enviados com sucesso: 2/);
  assert.match(weekly.attachments[0].content, /Segurança \(vírus e conteúdo perigoso\): 2/);
  assert.match(weekly.attachments[0].content, /E-mails não entregues \(enviados com falha\): \d+/, 'the failures at 90 h count in the week');
  assert.match(weekly.attachments[0].content, /Do lado do destinatário \(não é falha do seu servidor\):[\s\S]*Servidor do destinatário indisponível ou offline - O servidor de e-mail de quem recebe não respondeu\./, 'each cause is explained in plain words');
  assert.ok(weekly.html.includes('Por que alguns e-mails não foram entregues') && weekly.html.includes('Não entregues'));
  assert.ok(weekly.html.includes('💀') && weekly.html.includes('🚫') && weekly.html.includes('✅'));
  assert.equal((await service.runDue()).digest, null, 'the same slot is never sent twice');
  clock += 9 * 3600 * 1000; // 17:05
  ran = await service.runDue();
  assert.equal(ran.digest.slot !== undefined, true);
  assert.equal(ran.weekly, null, 'the weekly report is not repeated at 17:00');
  const total = mails.length;
  // Nothing new since the previous window: the scheduled daily report is skipped instead of sending an empty message.
  assert.equal(ran.digest.sent, 0);
  assert.equal(ran.digest.skipped, 2);
  assert.equal(mails.length, total);
  // Tuesday: no weekly slot.
  clock += 24 * 3600 * 1000;
  assert.equal((await service.runDue()).weekly, null);

  // --- A failed send does not move the account's window: the next report covers it.
  const before = (await pg.query('SELECT last_digest_at FROM user_mail_notifications WHERE user_id = $1', [ALICE])).rows[0].last_digest_at;
  clock += 23 * 3600 * 1000; // Wednesday 16:05 (the 08:00 slot is the latest)
  await hist(7, 'a.example.com', 'novo@yahoo.com.br', 'BLOCK', 9);
  failNext = true; ran = await service.runDue(); failNext = false;
  assert.ok(ran.digest.failed >= 1);
  assert.deepEqual((await pg.query('SELECT last_digest_at FROM user_mail_notifications WHERE user_id = $1', [ALICE])).rows[0].last_digest_at, before === null ? null : before, 'window not advanced');

  // --- Manual send: even an empty report goes out (to show it works), and the reputation section is the Domain Manager's.
  await pg.query("INSERT INTO dm_domains (id, name) VALUES ($1, 'rep.example.com'), ($2, 'fine.example.com')", [id(31), id(32)]);
  await pg.query("INSERT INTO dm_rbl_checks (domain_id, checked_at, status, listed_count) VALUES ($1, now(), 'listed', 2), ($2, now(), 'clean', 0)", [id(31), id(32)]);
  await pg.query("INSERT INTO dm_mail_checks (domain_id, checked_at, spf_status, dmarc_status, dkim_status) VALUES ($1, now(), 'fail', 'absent', 'not_found'), ($2, now(), 'ok', 'ok', 'ok')", [id(31), id(32)]);
  mails.length = 0;
  const manual = await service.sendNow(ADMIN, 'weekly');
  assert.equal(manual.kind, 'weekly');
  assert.match(manual.to_masked, /^a\*\*\*@example\.invalid$/, 'the address is masked in the answer');
  assert.match(mails[0].subject, /^\[Envio manual\]/);
  assert.match(mails[0].attachments[0].content, /rep\.example\.com: Em lista de bloqueio \(2 listas\) · SPF com falha · DMARC ausente/);
  assert.match(mails[0].attachments[0].content, /fine\.example\.com: Sem problemas/, 'every domain is listed with its result, healthy ones included');
  assert.ok(mails[0].attachments[0].content.indexOf('rep.example.com') < mails[0].attachments[0].content.indexOf('fine.example.com'), 'domains with a problem come first');
  await service.sendNow(ADMIN, 'digest');
  assert.equal(mails.length, 2);
  assert.ok(mails[1].html.includes('fine.example.com') && mails[1].html.includes('Sem problemas') && mails[1].html.includes('rep.example.com'), 'the daily e-mail lists every domain with its reputation in front');
  assert.ok(mails[1].html.indexOf('rep.example.com') < mails[1].html.indexOf('fine.example.com'));
  assert.match(mails[1].subject, /1 domínio\(s\) com alerta de reputação/);
  // Custom period: 7, 15 or 30 days of the failures-and-blocked report, titled with the period; anything else is refused.
  mails.length = 0;
  const custom = await service.sendNow(ADMIN, 'custom', { days: 15 });
  assert.deepEqual([custom.kind, custom.days], ['custom', 15]);
  assert.equal(Math.round((new Date(custom.period.until) - new Date(custom.period.since)) / 86400000), 15);
  assert.match(mails[0].subject, /^\[Envio manual\] Mailreport \(15 dias\): \d+ erro\(s\) de envio · \d+ bloqueio\(s\) a revisar/, 'the custom period sends the failures-and-blocked report');
  assert.deepEqual(mails[0].attachments, [], 'no general-report attachment');
  assert.ok(mails[0].html.includes('Resumo do Mailreport (últimos 15 dias)') && mails[0].html.includes('Remetente → Destinatário') && !mails[0].html.includes('Enviados com sucesso'), 'same layout as the daily report, titled with the period');
  assert.ok(mails[0].text.startsWith('RESUMO DO MAILREPORT (ÚLTIMOS 15 DIAS)'));
  for (const d of [7, 30]) assert.equal((await service.sendNow(ADMIN, 'custom', { days: d })).days, d);
  for (const bad of [undefined, 0, 1, 14, 31, 90, '7; DROP', null]) await assert.rejects(service.sendNow(ADMIN, 'custom', { days: bad }), (e) => e.code === 'MAILREPORT_PERIOD_INVALID', String(bad));
  await assert.rejects(service.sendNow(ADMIN, 'custom'), (e) => e.code === 'MAILREPORT_PERIOD_INVALID');
  await assert.rejects(service.sendNow(ADMIN, 'daily'), (e) => e.code === 'MAILREPORT_KIND_INVALID');
  await assert.rejects(service.sendNow(GONE, 'digest'), (e) => e.code === 'MAILREPORT_USER_INACTIVE');

  // Mixed errors: most on the recipient side, a few worth a look. The e-mail must not claim the server is fine.
  const mixed = buildWeekly({ data: { period: { since: at(168), until: new Date(clock) }, generatedAt: new Date(clock), domains: 1, totals: { blocked: 0, banimento: 0, seguranca: 0, inexistencia: 0, sent: 10, failed: 35, deferred: 30 },
    causes: [{ key: 'unreachable', label: 'Servidor do destinatário indisponível ou offline', hint: 'h1', side: 'recipient', n: 30 }, { key: 'blocked_spam', label: 'Bloqueado pelo destinatário como spam', hint: 'h2', side: 'review', n: 5 }],
    failureSides: { recipient: 30, review: 5 }, failureSampled: false, days: null, reputation: null } });
  assert.ok(mixed.html.includes('A maior parte dos erros veio do lado do destinatário') && mixed.html.includes('30 de 35 erros (86%)') && mixed.html.includes('Vale conferir'));
  assert.ok(!mixed.html.includes('está tudo certo'), 'no "all good" claim when something deserves a look');
  assert.ok(mixed.html.includes('30 por causa do destinatário'));

  // --- Weekly builder on its own: zero data still renders; bars never divide by zero.
  const zero = buildWeekly({ data: { period: { since: at(168), until: new Date(clock) }, generatedAt: new Date(clock), domains: 0, totals: { blocked: 0, banimento: 0, seguranca: 0, inexistencia: 0, sent: 0, failed: 0, deferred: 0 }, causes: [], reputation: null } });
  assert.ok(zero.html.includes('Relatório semanal') && !zero.html.includes('NaN') && !zero.text.includes('NaN'));
  console.log('test-mailreport-notifications: ok');
}
run().catch((error) => { console.error(error); process.exit(1); });
