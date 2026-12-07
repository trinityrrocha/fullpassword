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
import{AuthContext}from'/src/context/AuthContext.jsx';import Monitoring from'/src/pages/Monitoring.jsx';import api from'/src/services/api.js';import'/src/index.css';api.defaults.baseURL='/api';
const value={user:{id:'sa',name:'Admin fictício',email:'admin@example.invalid',role:'admin',is_super_admin:true},masterKey:null,identityKeys:null,registerVaultLockCleanup:()=>()=>{}};
createRoot(document.getElementById('root')).render(<BrowserRouter><AuthContext.Provider value={value}><main className="p-4"><Monitoring/></main></AuthContext.Provider></BrowserRouter>);
`;
const vite = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, appType: 'custom', plugins: [{
  name: 'monitor-fixture', enforce: 'pre',
  resolveId(id) { if (id === 'virtual:monitor-fixture') return '\0monitor-fixture.jsx'; },
  load(id) { if (id === '\0monitor-fixture.jsx') return fixture; },
  transform(code, id) {
    if (id === '\0monitor-fixture.jsx') return transformWithOxc(code, 'monitor-fixture.jsx');
    if (id.replaceAll('\\', '/').endsWith('/src/context/AuthContext.jsx')) return code + '\nexport {AuthContext};';
  },
  configureServer(server) {
    server.middlewares.use('/__monitor', async (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/__monitor', '<html lang="pt-BR"><head><title>Monitoramento</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:monitor-fixture"></script></body></html>')); });
  }
}] });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  await context.addCookies([{ name: 'fp_csrf', value: 'SYNTHETIC_CSRF', url: origin }]);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  const clients = [{ id: uid(900), name: 'Cliente Alfa' }, { id: uid(901), name: 'Cliente Beta' }];
  let profiles = [
    { id: uid(800), slug: 'economico', name: 'Econômico', description: 'Menos coletas', builtin: true, active: true, settings: {}, agents: 0 },
    { id: uid(801), slug: 'padrao', name: 'Padrão', description: 'Equilíbrio', builtin: true, active: true, settings: {}, agents: 2 },
    { id: uid(802), slug: 'critico', name: 'Crítico', description: 'Coleta intensa', builtin: true, active: true, settings: {}, agents: 0 }
  ];
  const mk = (n, extra) => ({ id: uid(n), state: 'approved', hostname: `PC-${n}`, display_name: null, name: `PC-${n}`, os: 'Windows 11', os_version: '23H2', agent_version: '0.1.0', client_id: uid(900), client_name: 'Cliente Alfa', unit: 'Matriz', profile_id: uid(801), profile_name: 'Padrão', config_revision: 1, applied_revision: 1, apply_state: 'applied', apply_error: null, local_ips: ['10.0.0.' + n], observed_ip: '203.0.113.' + n, last_seen_at: new Date().toISOString(), duplicate_flag: false, created_at: new Date().toISOString(), approved_at: new Date().toISOString(), key_fingerprint: 'ab:cd', online: true, ...extra });
  let agents = [mk(1, {}), mk(2, { online: false, last_seen_at: null }), mk(3, { state: 'pending', client_id: null, client_name: null, unit: null, profile_id: null, profile_name: null, online: false }), mk(4, { state: 'revoked', online: false })];
  let invites = []; let win = { open: false, open_until: null, remaining: 0 };
  const calls = [];
  const counts = () => ({ all: agents.length, pending: agents.filter((a) => a.state === 'pending').length, unlinked: agents.filter((a) => !a.client_id).length, online: agents.filter((a) => a.online).length, offline: agents.filter((a) => a.state === 'approved' && !a.online).length, suspended: agents.filter((a) => a.state === 'suspended').length, revoked: agents.filter((a) => a.state === 'revoked').length });
  await page.route('**/*', async (route) => {
    const req = route.request(); const url = new URL(req.url());
    assert.equal(url.origin, origin);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const body = req.postData() ? req.postDataJSON() : {};
    calls.push({ method: req.method(), path: url.pathname, body });
    const json = (data, status = 200) => route.fulfill({ status, json: data });
    const m = req.method(); const p = url.pathname.replace('/api/monitor', '');
    if (url.pathname === '/api/clients') return json(clients);
    if (p === '/profiles' && m === 'GET') return json({ profiles });
    if (p === '/profiles' && m === 'POST') { profiles = [...profiles, { id: uid(850), slug: null, name: body.name, description: body.description, builtin: false, active: true, settings: body.settings, agents: 0 }]; return json({ id: uid(850) }, 201); }
    if (p === '/agents' && m === 'GET') {
      const f = url.searchParams.get('filter') || 'all'; const q = (url.searchParams.get('search') || '').toLowerCase();
      let list = agents.filter((a) => f === 'all' || (f === 'pending' && a.state === 'pending') || (f === 'online' && a.online) || (f === 'offline' && a.state === 'approved' && !a.online) || (f === 'revoked' && a.state === 'revoked') || (f === 'unlinked' && !a.client_id) || (f === 'suspended' && a.state === 'suspended'));
      if (q) list = list.filter((a) => `${a.name} ${a.hostname} ${a.client_name} ${a.observed_ip}`.toLowerCase().includes(q));
      return json({ agents: list, total: list.length, page: 1, page_size: 20, counts: counts() });
    }
    let match = p.match(/^\/agents\/([^/]+)\/(approve|reject|suspend|resume|revoke)$/);
    if (match && m === 'POST') {
      const a = agents.find((x) => x.id === match[1]);
      if (match[2] === 'approve') Object.assign(a, { state: 'approved', client_id: body.client_id, client_name: clients.find((c) => c.id === body.client_id).name, unit: body.unit, profile_id: body.profile_id, profile_name: 'Padrão', online: false });
      if (match[2] === 'suspend') Object.assign(a, { state: 'suspended', online: false });
      if (match[2] === 'revoke') Object.assign(a, { state: 'revoked', online: false });
      if (match[2] === 'reject') Object.assign(a, { state: 'rejected' });
      return json({ id: a.id, state: a.state });
    }
    match = p.match(/^\/agents\/([^/]+)$/);
    if (match && m === 'GET') { const a = agents.find((x) => x.id === match[1]); return json({ ...a, overrides: {}, effective_config: a.state === 'approved' ? { ping_interval: 10 } : null, events: [{ id: 1, kind: 'enrolled', created_at: new Date().toISOString() }] }); }
    if (p === '/invites' && m === 'GET') return json({ invites });
    if (p === '/invites' && m === 'POST') { invites = [{ id: uid(700), label: body.label, expires_at: new Date(Date.now() + 3600e3).toISOString(), status: 'active' }]; return json({ id: uid(700), token: 'fpinv_SYNTHETIC_TOKEN_ONCE', expires_at: invites[0].expires_at }, 201); }
    if (p === '/window' && m === 'GET') return json(win);
    if (p === '/window' && m === 'POST') { win = { open: true, open_until: new Date(Date.now() + 600e3).toISOString(), remaining: body.max }; return json(win); }
    if (p === '/window' && m === 'DELETE') { win = { open: false, open_until: null, remaining: 0 }; return json(win); }
    return json({ error: 'rota não simulada' }, 404);
  });
  await page.goto(`${origin}/__monitor`);
  await page.getByRole('heading', { name: 'Monitoramento' }).waitFor();

  // list + filters
  await page.getByRole('row', { name: /PC-1/ }).waitFor();
  assert.equal(await page.getByRole('tab', { name: /Aguardando aprovação/ }).textContent(), 'Aguardando aprovação (1)');
  await page.getByRole('tab', { name: /^Offline/ }).click();
  await page.getByRole('row', { name: /PC-1/ }).waitFor({ state: 'detached' }); await page.getByRole('row', { name: /PC-2/ }).waitFor();
  await page.getByRole('tab', { name: /^Revogados/ }).click(); await page.getByRole('row', { name: /PC-4/ }).waitFor(); await page.getByRole('row', { name: /PC-2/ }).waitFor({ state: 'detached' });
  await page.getByRole('tab', { name: /^Todos/ }).click(); await page.getByRole('row', { name: /PC-1/ }).waitFor();
  await page.getByLabel('Buscar equipamentos').fill('203.0.113.2'); await page.getByRole('row', { name: /PC-1/ }).waitFor({ state: 'detached' });
  await page.getByRole('row', { name: /PC-2/ }).waitFor(); assert.equal(await page.getByRole('row', { name: /PC-1/ }).count(), 0, 'search by observed IP');
  await page.getByLabel('Buscar equipamentos').fill('');
  await page.getByRole('row', { name: /PC-1/ }).waitFor();

  // approve: client is required, then approval posts client/unit/profile
  await page.getByRole('row', { name: /PC-3/ }).getByRole('button', { name: 'Aprovar' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Aprovar', exact: true }).click();
  await dialog.getByText('Escolha o cliente deste equipamento.').waitFor();
  await dialog.getByLabel('Cliente').selectOption({ label: 'Cliente Beta' }); await dialog.getByLabel(/Unidade/).fill('Filial 2');
  await dialog.getByRole('button', { name: 'Aprovar', exact: true }).click(); await dialog.waitFor({ state: 'detached' });
  const approve = calls.find((c) => c.path.endsWith('/approve'));
  assert.deepEqual(approve.body, { client_id: uid(901), unit: 'Filial 2', profile_id: uid(801) });
  assert.equal(await page.getByRole('tab', { name: /Aguardando aprovação/ }).textContent(), 'Aguardando aprovação (0)');

  // detail: sections, two-step revoke
  await page.getByRole('button', { name: 'Detalhes de PC-1' }).click();
  await dialog.getByRole('heading', { name: 'Histórico' }).waitFor();
  await dialog.getByRole('heading', { name: 'Internet e hardware' }).waitFor();
  await dialog.getByRole('button', { name: 'Revogar', exact: true }).click();
  assert.equal(calls.filter((c) => c.path.endsWith('/revoke')).length, 0, 'revoke needs confirmation');
  await dialog.getByRole('button', { name: 'Confirmar: Revogar' }).click();
  await dialog.getByText('Equipamento revogado.').waitFor();
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click(); await dialog.waitFor({ state: 'detached' });

  // enrollment: window + invite token shown once
  await page.getByRole('tab', { name: 'Inscrição e convites' }).click();
  await page.getByRole('button', { name: 'Abrir janela' }).click(); await page.getByRole('status').filter({ hasText: 'Aberta até' }).waitFor();
  await page.getByRole('button', { name: 'Fechar janela' }).click(); await page.getByRole('button', { name: 'Abrir janela' }).waitFor();
  await page.getByLabel('Identificação').fill('Servidor X'); await page.getByRole('button', { name: 'Criar convite' }).click();
  assert.equal(await page.getByTestId('invite-token').textContent(), 'fpinv_SYNTHETIC_TOKEN_ONCE');
  await page.getByRole('button', { name: 'Já copiei' }).click();
  assert.equal(await page.getByTestId('invite-token').count(), 0, 'token is not shown again');
  await page.getByText('Servidor X').waitFor();

  // profiles: built-ins are read-only, custom profile created
  await page.getByRole('tab', { name: 'Perfis' }).click();
  await page.getByText('Crítico').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Editar perfil Padrão' }).count(), 0);
  await page.getByRole('button', { name: 'Novo perfil' }).first().click();
  await dialog.getByLabel('Nome').fill('Meu perfil'); await dialog.getByLabel(/Parâmetros/).fill('{ "ping_interval": 5 }');
  await dialog.getByRole('button', { name: 'Salvar' }).click(); await dialog.waitFor({ state: 'detached' });
  await page.getByText('Meu perfil').first().waitFor();
  assert.deepEqual(calls.find((c) => c.method === 'POST' && c.path === '/api/monitor/profiles').body, { name: 'Meu perfil', description: null, settings: { ping_interval: 5 } });
  await page.getByRole('button', { name: 'Novo perfil' }).first().click();
  await dialog.getByLabel('Nome').fill('Quebrado'); await dialog.getByLabel(/Parâmetros/).fill('{ nao-json');
  await dialog.getByRole('button', { name: 'Salvar' }).click(); await dialog.getByText('JSON inválido.').waitFor();
  assert.equal(calls.filter((c) => c.method === 'POST' && c.path === '/api/monitor/profiles').length, 1, 'invalid JSON never reaches the server');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ monitoring: 'PASS', list: 'filters + search + counts', approve: 'client required', detail: 'two-step revoke', enrollment: 'window + token once', profiles: 'builtin read-only, JSON validated' }));
} finally {
  await browser?.close(); await vite.close();
}
