/* global process */
// "Gestão de Equipe": the Notificações tab inside the user dialog. Visible only for a Super Admin while the module is ON; the
// access is saved AFTER the user, through the existing per-target endpoint; a failed access save is reported by name.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer, transformWithOxc } from 'vite';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = `
import React from'react';import{createRoot}from'react-dom/client';import{BrowserRouter}from'react-router-dom';
import{AuthContext}from'/src/context/AuthContext.jsx';import TeamList from'/src/pages/TeamList.jsx';import api from'/src/services/api.js';import'/src/index.css';api.defaults.baseURL='/api';
const admin=new URLSearchParams(location.search).get('as')!=='admin';
const value={user:{id:'sa',name:'Admin fictício',email:'admin@example.invalid',role:'admin',is_super_admin:admin},masterKey:null,identityKeys:null,registerVaultLockCleanup:()=>()=>{}};
createRoot(document.getElementById('root')).render(<BrowserRouter><AuthContext.Provider value={value}><main className="p-4"><TeamList/></main></AuthContext.Provider></BrowserRouter>);
`;
const vite = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, appType: 'custom', plugins: [{
  name: 'team-fixture', enforce: 'pre',
  resolveId(id) { if (id === 'virtual:team-fixture') return '\0team-fixture.jsx'; },
  load(id) { if (id === '\0team-fixture.jsx') return fixture; },
  transform(code, id) {
    if (id === '\0team-fixture.jsx') return transformWithOxc(code, 'team-fixture.jsx');
    if (id.replaceAll('\\', '/').endsWith('/src/context/AuthContext.jsx')) return code + '\nexport {AuthContext};';
  },
  configureServer(server) {
    server.middlewares.use('/__team', async (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/__team', '<html lang="pt-BR"><head><title>Equipe</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:team-fixture"></script></body></html>')); });
  }
}] });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  await context.addCookies([{ name: 'fp_csrf', value: 'SYNTHETIC_CSRF', url: origin }]);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  const users = [{ id: uid(2), name: 'Ana Souza', email: 'ana@example.invalid', is_active: true, role: 'user', groups: [] }, { id: uid(3), name: 'Inativa Silva', email: 'in@example.invalid', is_active: false, role: 'user', groups: [] }, { id: uid(1), name: 'Super', email: 'sa@example.invalid', is_active: true, role: 'admin', is_super_admin: true, groups: [] }];
  const domains = Array.from({ length: 6 }, (_, i) => ({ id: uid(100 + i), name: `site${i}.example.com`, active: true }));

  let moduleOn = true; let prefs = { mailreport_enabled: true, reputation_enabled: false, can_mailreport: true, can_reputation: false, active: true };
  let sendFail = false; const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(); const url = new URL(req.url());
    assert.equal(url.origin, origin);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const body = req.postData() ? req.postDataJSON() : {};
    calls.push({ method: req.method(), path: url.pathname, body });
    const json = (data, status = 200) => route.fulfill({ status, json: data });
    if (url.pathname === '/api/system/modules/menu') return json({ modules: { spfbl: moduleOn } });
    if (url.pathname === '/api/users' && req.method() === 'GET') return json(users);
    if (url.pathname === '/api/groups') return json([]);
    if (url.pathname === '/api/auth/password-policy') return json({ login_min_length: 12, login_rotation_months: 12, vault_min_length: 16, vault_rotation_months: 12 });
    if (url.pathname === '/api/spfbl/domains') return json({ domains });
    if (url.pathname === '/api/spfbl/access' && req.method() === 'GET') return json({ access: [] });
    if (url.pathname.startsWith('/api/spfbl/notifications/users/') && url.pathname.endsWith('/send')) {
      if (sendFail) return json({ error: 'O servidor de e-mail recusou ou não concluiu o envio.' }, 502);
      return json({ ok: true, to_masked: 'a***@example.invalid' });
    }
    if (url.pathname.startsWith('/api/spfbl/notifications/users/')) {
      if (req.method() === 'PUT') { prefs = { ...prefs, mailreport_enabled: body.mailreport_enabled, reputation_enabled: body.reputation_enabled }; return json({ notifications: prefs }); }
      return json({ notifications: prefs });
    }
    if (url.pathname.startsWith('/api/users/') && req.method() === 'PUT') return json({ ok: true });
    throw new Error(`Unexpected fixture endpoint ${req.method()} ${url.pathname}`);
  });
  const open = async (as = '') => { await page.goto(`${origin}/__team${as}`); await page.getByText('Ana Souza').first().waitFor(); };
  const editAna = async () => { await page.getByRole('row', { name: /Ana Souza/ }).getByRole('button', { name: 'Editar' }).click(); await page.getByRole('dialog', { name: 'Editar Usuário' }).waitFor(); };
  const dialog = page.getByRole('dialog', { name: 'Editar Usuário' });

  // 1. the tab exists for a Super Admin; the eligible switch is on, the other explains why it is off
  await open(); await editAna();
  assert.equal(await dialog.getByRole('tab', { name: 'Notificações' }).count(), 1);
  await dialog.getByRole('tab', { name: 'Notificações' }).click();
  const mail = dialog.getByRole('checkbox', { name: /E-mail Report/ }); const rep = dialog.getByRole('checkbox', { name: /Reputação do domínio/ });
  await mail.waitFor();
  assert.equal(await mail.isChecked(), true);
  assert.equal(await rep.isDisabled(), true, 'no Domain Manager access: switch disabled');
  await dialog.getByText('O usuário precisa de acesso ao Domain Manager').waitFor();

  // 2. select + Enviar: both report kinds, in the order the owner asked for
  const kind = dialog.getByLabel('Tipo de relatório');
  assert.deepEqual(await kind.locator('option').allInnerTexts(), ['Falhas de envio e bloqueados (últimas 24 h)', 'Relatório geral semanal (últimos 7 dias)', 'Período personalizado']);
  const sendBtn = dialog.getByRole('button', { name: 'Enviar', exact: true });
  assert.equal(await sendBtn.isEnabled(), true);
  calls.length = 0;
  await sendBtn.click(); await dialog.getByRole('status').filter({ hasText: 'Enviado para a***@example.invalid' }).waitFor();
  await kind.selectOption({ index: 1 }); await sendBtn.click();
  await dialog.getByRole('status').filter({ hasText: 'Enviado para' }).waitFor();
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/send')).map((c) => c.body.kind), ['digest', 'weekly']);
  // custom period: a second select appears with 7, 15 and 30 days; the chosen number goes to the server
  assert.equal(await dialog.getByLabel('Período do relatório').count(), 0, 'no period select for the fixed reports');
  await kind.selectOption('custom');
  const period = dialog.getByLabel('Período do relatório');
  assert.deepEqual(await period.locator('option').allInnerTexts(), ['7 dias', '15 dias', '30 dias']);
  await period.selectOption('30');
  await dialog.getByText('dos últimos 30 dias').waitFor();
  await dialog.getByText('Mesmo resumo de falhas de envio e bloqueados do diário').waitFor();
  calls.length = 0;
  await sendBtn.click(); await dialog.getByRole('status').filter({ hasText: 'Enviado para' }).waitFor();
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/send')).map((c) => c.body), [{ kind: 'custom', days: 30 }]);
  await kind.selectOption('weekly');
  assert.equal(await dialog.getByLabel('Período do relatório').count(), 0, 'the period select goes away again');
  calls.length = 0; await sendBtn.click(); await dialog.getByRole('status').filter({ hasText: 'Enviado para' }).waitFor();
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/send')).map((c) => c.body), [{ kind: 'weekly' }], 'no days sent for a fixed report');
  await kind.selectOption({ index: 0 });

  // 3. an unsaved change blocks sending (the server sends what is SAVED)
  await mail.uncheck();
  assert.equal(await sendBtn.isDisabled(), true);
  await dialog.getByText('Salve as alterações do usuário antes de enviar.').waitFor();

  // 4. saving the user saves the switches after it, then nothing is sent for an untouched tab
  calls.length = 0;
  await dialog.getByRole('button', { name: 'Salvar Alterações' }).click(); await dialog.waitFor({ state: 'detached' });
  const writes = calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path.replace(uid(2), ':id')}`);
  assert.deepEqual(writes, ['PUT /api/users/:id', 'PUT /api/spfbl/notifications/users/:id']);
  assert.deepEqual(calls.find((c) => c.method === 'PUT' && c.path.includes('/notifications/')).body, { mailreport_enabled: false, reputation_enabled: false });

  // 5. nothing saved on: sending is blocked with the reason; a failed send is shown as an alert
  await editAna(); await dialog.getByRole('tab', { name: 'Notificações' }).click();
  await dialog.getByText('Ligue e salve ao menos uma notificação para poder enviar.').waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Enviar', exact: true }).isDisabled(), true);
  await page.keyboard.press('Escape');
  prefs = { ...prefs, mailreport_enabled: true }; sendFail = true;
  await editAna(); await dialog.getByRole('tab', { name: 'Notificações' }).click();
  await dialog.getByRole('button', { name: 'Enviar', exact: true }).click();
  await dialog.getByRole('alert').filter({ hasText: 'O servidor de e-mail recusou' }).waitFor();
  await page.keyboard.press('Escape');

  // 5b. choosing another report and sending is not an edit: closing the dialog does not ask to discard; a real edit still does
  prefs = { ...prefs, mailreport_enabled: true }; sendFail = false;
  await open(); await editAna(); await dialog.getByRole('tab', { name: 'Notificações' }).click();
  await dialog.getByLabel('Tipo de relatório').selectOption({ index: 1 });
  await dialog.getByRole('button', { name: 'Enviar', exact: true }).click(); await dialog.getByRole('status').filter({ hasText: 'Enviado para' }).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('dialog', { name: 'Descartar alterações?' }).count(), 0, 'no discard prompt after only sending a report');
  await editAna(); await dialog.getByRole('tab', { name: 'Notificações' }).click();
  await dialog.getByRole('checkbox', { name: /E-mail Report/ }).uncheck();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Descartar alterações?' }).waitFor();
  await page.getByRole('button', { name: 'Descartar', exact: true }).click(); await dialog.waitFor({ state: 'detached' });

  // 5c. search on the team page: users by name, e-mail or group; groups by name or description
  await open();
  const search = page.getByLabel('Pesquisar usuário');
  await search.fill('INATIVA'); await page.getByText('Inativa Silva').first().waitFor();
  assert.equal(await page.getByText('Ana Souza').count(), 0, 'filtered by name, case-insensitive');
  await search.fill('sa@example'); await page.getByText('Super').first().waitFor();
  assert.equal(await page.getByText('Inativa Silva').count(), 0, 'filtered by e-mail');
  await search.fill('zzz-none'); await page.getByText('Nenhum usuário encontrado.').waitFor();
  await search.fill('');
  await page.getByText('Ana Souza').first().waitFor();

  // 6. module off: no tab; an ordinary admin never sees it
  moduleOn = false; await open(); await editAna();
  assert.equal(await dialog.getByRole('tab', { name: 'Notificações' }).count(), 0);
  await page.keyboard.press('Escape');
  moduleOn = true; await open('?as=admin'); await page.getByRole('row', { name: /Ana Souza/ }).getByRole('button', { name: 'Editar' }).click();
  await dialog.waitFor(); assert.equal(await dialog.getByRole('tab', { name: 'Notificações' }).count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ teamNotifications: 'PASS', send: 'select + Enviar (digest, weekly)', blocked: 'unsaved / nothing saved', order: 'user then notifications' }));
} finally {
  await browser?.close(); await vite.close();
}
