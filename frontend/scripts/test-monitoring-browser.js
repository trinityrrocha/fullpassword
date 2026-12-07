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
  let companies = [{ id: uid(900), name: 'Empresa Alfa', responsible: 'Ana', agents: 2, active_links: 0 }, { id: uid(901), name: 'Empresa Beta', responsible: null, agents: 0, active_links: 0 }];
  let profiles = [
    { id: uid(800), slug: 'economico', name: 'Econômico', description: 'Menos coletas', builtin: true, active: true, settings: {}, agents: 0 },
    { id: uid(801), slug: 'padrao', name: 'Padrão', description: 'Equilíbrio', builtin: true, active: true, settings: {}, agents: 2 },
    { id: uid(802), slug: 'critico', name: 'Crítico', description: 'Coleta intensa', builtin: true, active: true, settings: {}, agents: 0 }
  ];
  const mk = (n, extra) => ({ id: uid(n), state: 'approved', hostname: `PC-${n}`, display_name: null, name: `PC-${n}`, os: 'Windows 11', os_version: '23H2', agent_version: '0.1.0', company_id: uid(900), company_name: 'Empresa Alfa', unit: 'Matriz', profile_id: uid(801), profile_name: 'Padrão', config_revision: 1, applied_revision: 1, apply_state: 'applied', apply_error: null, local_ips: ['10.0.0.' + n], observed_ip: '203.0.113.' + n, last_seen_at: new Date().toISOString(), duplicate_flag: false, created_at: new Date().toISOString(), approved_at: new Date().toISOString(), key_fingerprint: 'ab:cd', online: true, ...extra });
  let agents = [mk(1, {}), mk(2, { online: false, last_seen_at: null }), mk(3, { state: 'pending', company_id: null, company_name: null, unit: null, profile_id: null, profile_name: null, online: false }), mk(4, { state: 'revoked', online: false })];
  let remoteTemplate = null;
  const mesh = { base_url: null, domain: '', user_view: null, user_control: null, token_minutes: 5, embed: false, key: null };
  const meshState = () => ({ base_url: mesh.base_url, domain: mesh.domain, user_view: mesh.user_view, user_control: mesh.user_control, token_minutes: mesh.token_minutes, embed: mesh.embed, key_configured: Boolean(mesh.key), key_fingerprint: mesh.key ? 'ab12cd34' : null });
  let invites = []; let win = { open: false, open_until: null, remaining: 0 };
  const calls = []; const meshHits = [];
  const counts = () => ({ all: agents.length, pending: agents.filter((a) => a.state === 'pending').length, unlinked: agents.filter((a) => !a.company_id).length, online: agents.filter((a) => a.online).length, offline: agents.filter((a) => a.state === 'approved' && !a.online).length, suspended: agents.filter((a) => a.state === 'suspended').length, revoked: agents.filter((a) => a.state === 'revoked').length });
  await page.route('**/*', async (route) => {
    const req = route.request(); const url = new URL(req.url());
    if (url.origin === 'https://acesso.exemplo.com') { meshHits.push(url.pathname); return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>MeshCentral</title>' }); } // the stand-in MeshCentral
    assert.equal(url.origin, origin);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const body = req.postData() ? req.postDataJSON() : {};
    calls.push({ method: req.method(), path: url.pathname, search: url.search, body });
    const json = (data, status = 200) => route.fulfill({ status, json: data });
    const m = req.method(); const p = url.pathname.replace('/api/monitor', '');
    if (url.pathname === '/api/clients') return json({ error: 'o painel não depende de clientes' }, 500);
    if (p === '/companies' && m === 'GET') return json({ companies });
    if (p === '/companies' && m === 'POST') { companies = [...companies, { id: uid(902), name: body.name, responsible: body.responsible, remote_install_url: body.remote_install_url, agents: 0, active_links: 0 }]; return json(companies.at(-1), 201); }
    const companyPut = p.match(/^\/companies\/([^/]+)$/);
    if (companyPut && m === 'PUT') { const c = companies.find((x) => x.id === companyPut[1]); Object.assign(c, { name: body.name, responsible: body.responsible, remote_install_url: body.remote_install_url }); return json(c); }
    if (p === '/profiles' && m === 'GET') return json({ profiles });
    if (p === '/profiles' && m === 'POST') { profiles = [...profiles, { id: uid(850), slug: null, name: body.name, description: body.description, builtin: false, active: true, settings: body.settings, agents: 0 }]; return json({ id: uid(850) }, 201); }
    if (p === '/agents' && m === 'GET') {
      const f = url.searchParams.get('filter') || 'all'; const q = (url.searchParams.get('search') || '').toLowerCase();
      let list = agents.filter((a) => f === 'all' || (f === 'pending' && a.state === 'pending') || (f === 'online' && a.online) || (f === 'offline' && a.state === 'approved' && !a.online) || (f === 'revoked' && a.state === 'revoked') || (f === 'unlinked' && !a.company_id) || (f === 'suspended' && a.state === 'suspended'));
      if (q) list = list.filter((a) => `${a.name} ${a.hostname} ${a.company_name} ${a.observed_ip}`.toLowerCase().includes(q));
      return json({ agents: list, total: list.length, page: 1, page_size: 20, counts: counts() });
    }
    let match = p.match(/^\/agents\/([^/]+)\/(approve|reject|suspend|resume|revoke)$/);
    if (match && m === 'POST') {
      const a = agents.find((x) => x.id === match[1]);
      if (match[2] === 'approve') Object.assign(a, { state: 'approved', company_id: body.company_id, company_name: companies.find((c) => c.id === body.company_id).name, unit: body.unit, profile_id: body.profile_id, profile_name: 'Padrão', online: false });
      if (match[2] === 'suspend') Object.assign(a, { state: 'suspended', online: false });
      if (match[2] === 'revoke') Object.assign(a, { state: 'revoked', online: false });
      if (match[2] === 'reject') Object.assign(a, { state: 'rejected' });
      return json({ id: a.id, state: a.state });
    }
    const telem = url.pathname.match(/^\/api\/monitor\/agents\/([^/]+)\/telemetry$/);
    if (telem && m === 'GET') {
      if (telem[1] === uid(2)) return json({ agent_id: telem[1], range: url.searchParams.get('range'), bucket_seconds: 900, series: { ping: {}, cpu: [], memory: [], disk: {} } });
      const pts = (fn) => Array.from({ length: 12 }, (_, i) => ({ t: new Date(Date.now() - (11 - i) * 300e3).toISOString(), ...fn(i) }));
      return json({ agent_id: telem[1], range: url.searchParams.get('range'), bucket_seconds: 300, series: {
        ping: { '1.1.1.1': pts((i) => (i === 5 ? { loss_pct: 100, latency_ms: null, jitter_ms: null } : { loss_pct: 0, latency_ms: 20 + i, jitter_ms: 2 })) },
        cpu: pts((i) => ({ used_pct: 30 + i * 2, max_pct: 80 })), memory: pts(() => ({ used_pct: 71, max_pct: 74, total_bytes: 16 * 2 ** 30, free_bytes: 4.6 * 2 ** 30 })),
        disk: { 'C:': pts(() => ({ used_pct: 61, max_pct: 61, total_bytes: 500e9, free_bytes: 195e9 })), 'D:': pts(() => ({ used_pct: 92, max_pct: 92, total_bytes: 1e12, free_bytes: 80e9 })) }
      } });
    }
    const dash = url.pathname.match(/^\/api\/monitor\/companies\/([^/]+)\/overview$/);
    if (dash && m === 'GET') {
      const now = new Date().toISOString();
      return json({ company: { id: dash[1], name: 'Empresa Alfa' }, totals: { agents: 3, online: 1, offline: 1, pending: 1 }, agents: [
        { id: uid(1), name: 'PC-1', hostname: 'PC-1', unit: 'Matriz', state: 'approved', online: true, last_seen_at: now, os: 'windows', metrics: { collected_at: now, cpu_pct: 95, memory_pct: 71, disk_pct: 92, loss_pct: 25, latency_ms: 40, ping: [] } },
        { id: uid(2), name: 'PC-2', hostname: 'PC-2', unit: null, state: 'approved', online: false, last_seen_at: null, os: 'windows', metrics: null },
        { id: uid(3), name: 'PC-3', hostname: 'PC-3', unit: null, state: 'pending', online: false, last_seen_at: null, os: 'windows', metrics: null }
      ] });
    }
    match = p.match(/^\/agents\/([^/]+)$/);
    if (match && m === 'GET') { const a = agents.find((x) => x.id === match[1]); return json({ ...a, overrides: {}, effective_config: a.state === 'approved' ? { ping_interval: 10 } : null, events: [{ id: 1, kind: 'enrolled', created_at: new Date().toISOString() }] }); }
    if (p === '/invites' && m === 'GET') return json({ invites });
    if (p === '/invites' && m === 'POST') { invites = [{ id: uid(700), label: null, company_name: companies.find((c) => c.id === body.company_id).name, unit: body.unit, max_uses: body.max_uses, uses: 0, auto_approve: body.auto_approve, expires_at: new Date(Date.now() + 3600e3).toISOString(), status: 'active' }]; return json({ id: uid(700), token: 'fpmi_SYNTHETIC_TOKEN_ONCE', expires_at: invites[0].expires_at }, 201); }
    if (p === '/mesh-settings' && m === 'GET') return json(meshState());
    if (p === '/mesh-settings' && m === 'PUT') { Object.assign(mesh, Object.fromEntries(Object.entries(body).filter(([k]) => ['base_url', 'domain', 'user_view', 'user_control', 'token_minutes', 'embed'].includes(k)).map(([k, v]) => [k, v === '' ? null : v]))); if (body.login_key) mesh.key = body.login_key; if (body.clear_key) mesh.key = null; return json(meshState()); }
    if (p === '/mesh-settings/test' && m === 'POST') return json({ ok: true, status: 200, ms: 42 });
    const sessionRoute = p.match(/^\/agents\/([^/]+)\/mesh-session$/);
    if (sessionRoute && m === 'POST') return json({ url: `https://acesso.exemplo.com/?login=SYNTHETIC_TOKEN&viewmode=${body.view === 'desktop' ? 11 : 12}&gotonode=x&hide=15`, embed: mesh.embed, view: body.view, control: body.control, expires_in: 300, logout_url: 'https://acesso.exemplo.com/logout' });
    const meshNodeRoute = p.match(/^\/agents\/([^/]+)\/mesh-node$/);
    if (meshNodeRoute && m === 'PUT') { const a = agents.find((x) => x.id === meshNodeRoute[1]); a.mesh_node_id = body.mesh_node_id || null; return json({ ...a, overrides: {}, effective_config: null, events: [] }); }
    if (p === '/remote-settings' && m === 'GET') return json({ url_template: remoteTemplate });
    if (p === '/remote-settings' && m === 'PUT') { if (!/^https:\/\/[^/ {}]+\.[^/ {}]+\/[^ ]*\{id\}[^ ]*$/.test(body.url_template || 'https://a.b/{id}')) return json({ code: 'MONITOR_REMOTE_TEMPLATE_INVALID', error: 'Modelo de URL inválido.' }, 400); remoteTemplate = body.url_template || null; return json({ url_template: remoteTemplate }); }
    const remoteRoute = p.match(/^\/agents\/([^/]+)\/remote$/);
    if (remoteRoute && m === 'PUT') { const a = agents.find((x) => x.id === remoteRoute[1]); a.remote_id = (body.remote_id || '').replace(/\s/g, '') || null; return json({ ...a, overrides: {}, effective_config: null, events: [] }); }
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

  // dark mode: the status badges stay readable (the green "Online" was dark green on dark green)
  const luminance = (css) => { const m = css.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
  const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const badge = page.getByRole('row', { name: /PC-1/ }).getByText('Online', { exact: true });
  const [fg, bg] = await badge.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
  assert.ok(ratio(fg, bg) >= 4.5, `dark mode Online badge contrast ${ratio(fg, bg).toFixed(2)} (${fg} on ${bg})`);
  await page.evaluate(() => document.documentElement.classList.remove('dark'));

  // approve: company is required, then approval posts company/unit/profile
  await page.getByRole('row', { name: /PC-3/ }).getByRole('button', { name: 'Aprovar' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Aprovar', exact: true }).click();
  await dialog.getByText('Escolha a empresa deste equipamento.').waitFor();
  await dialog.getByLabel('Empresa').selectOption({ label: 'Empresa Beta' }); await dialog.getByLabel(/Unidade/).fill('Filial 2');
  await dialog.getByRole('button', { name: 'Aprovar', exact: true }).click(); await dialog.waitFor({ state: 'detached' });
  const approve = calls.find((c) => c.path.endsWith('/approve'));
  assert.deepEqual(approve.body, { company_id: uid(901), unit: 'Filial 2', profile_id: uid(801) });
  await page.getByRole('tab', { name: 'Aguardando aprovação (0)' }).waitFor(); // the counts refresh after the list is reloaded
  assert.equal(await page.getByRole('tab', { name: /Aguardando aprovação/ }).textContent(), 'Aguardando aprovação (0)');

  // detail: sections, two-step revoke
  await page.getByRole('button', { name: 'Detalhes de PC-1' }).click();
  await dialog.getByRole('heading', { name: 'Histórico' }).waitFor();
  await dialog.getByRole('heading', { name: 'Internet e hardware' }).waitFor();
  // telemetry of the machine: latest values as gauges, history as charts, every number also as text
  await dialog.getByRole('img', { name: /^Latência \(ms\)\./ }).waitFor();
  assert.equal(await dialog.getByRole('progressbar', { name: 'CPU' }).getAttribute('aria-valuenow'), '52');
  assert.equal(await dialog.getByRole('progressbar', { name: 'Disco D:' }).getAttribute('aria-valuenow'), '92');
  assert.match(await dialog.getByRole('img', { name: /^Latência \(ms\)\./ }).locator('title').textContent(), /1\.1\.1\.1: último 31\.0, mínimo 20\.0, máximo 31\.0/, 'the chart states its numbers');
  await dialog.getByRole('img', { name: /^Perda de pacotes/ }).waitFor();
  await dialog.getByRole('img', { name: /^CPU \(%\)\./ }).waitFor();
  await dialog.getByLabel('Período da telemetria').selectOption('6h');
  await dialog.getByRole('img', { name: /^Latência \(ms\)\./ }).waitFor();
  assert.ok(calls.some((c) => c.path.endsWith(`/agents/${uid(1)}/telemetry`) && c.body !== undefined), 'the panel reads the agent telemetry');
  assert.ok(calls.some((c) => c.path.endsWith(`/agents/${uid(1)}/telemetry`) && c.search === '?range=6h'), 'changing the period asks the server for that period');
  // dark mode: the red value (92 % disk) stays readable on the dialog background
  const effective = (el) => { let bg = 'rgba(0, 0, 0, 0)'; for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return [getComputedStyle(el).color, bg]; };
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const [dfg, dbg] = await dialog.getByText('92%', { exact: true }).first().evaluate(effective);
  assert.ok(ratio(dfg, dbg) >= 4.5, `dark mode red value contrast ${ratio(dfg, dbg).toFixed(2)} (${dfg} on ${dbg})`);
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.setViewportSize({ width: 420, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal page scroll on a phone with the charts open');
  await page.setViewportSize({ width: 1400, height: 900 });
  await dialog.getByRole('button', { name: 'Revogar', exact: true }).click();
  assert.equal(calls.filter((c) => c.path.endsWith('/revoke')).length, 0, 'revoke needs confirmation');
  await dialog.getByRole('button', { name: 'Confirmar: Revogar' }).click();
  await dialog.getByText('Equipamento revogado.').waitFor();
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click(); await dialog.waitFor({ state: 'detached' });

  // an approved machine that has not sent readings yet says so, it does not show empty charts
  await page.getByRole('button', { name: 'Detalhes de PC-2' }).click();
  await dialog.getByText(/Ainda não há leituras neste período/).waitFor();
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click(); await dialog.waitFor({ state: 'detached' });

  // companies: own registry (name + responsible), then a shareable link bound to it
  await page.getByRole('tab', { name: 'Empresas' }).click();
  await page.getByRole('button', { name: 'Nova empresa' }).click();
  await dialog.getByRole('button', { name: 'Salvar' }).click(); await dialog.getByText('Informe o nome da empresa.').waitFor();
  await dialog.getByLabel('Nome').fill('Padaria Central'); await dialog.getByLabel('Responsável').fill('Maria'); await dialog.getByRole('button', { name: 'Salvar' }).click(); await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(calls.find((c) => c.method === 'POST' && c.path === '/api/monitor/companies').body, { name: 'Padaria Central', responsible: 'Maria', remote_install_url: null });
  // the install link of the remote-access agent: validated here, shown as a safe external link
  await page.getByRole('button', { name: 'Editar Padaria Central' }).click();
  await dialog.getByLabel(/Link de instalação do acesso remoto/).fill('http://acesso.exemplo.com/agentinvite?c=x'); await dialog.getByRole('button', { name: 'Salvar' }).click();
  await dialog.getByText(/Link de instalação inválido/).waitFor();
  assert.equal(calls.filter((c) => c.method === 'PUT' && c.path.startsWith('/api/monitor/companies/')).length, 0, 'an invalid link never reaches the server');
  await dialog.getByLabel(/Link de instalação do acesso remoto/).fill('https://acesso.exemplo.com/agentinvite?c=AbC123'); await dialog.getByRole('button', { name: 'Salvar' }).click(); await dialog.waitFor({ state: 'detached' });
  const installLink = page.getByRole('link', { name: 'Instalar o acesso remoto em Padaria Central' }); await installLink.waitFor();
  assert.equal(await installLink.getAttribute('href'), 'https://acesso.exemplo.com/agentinvite?c=AbC123'); assert.equal(await installLink.getAttribute('rel'), 'noopener noreferrer');
  await page.getByRole('row', { name: /Padaria Central/ }).getByRole('button', { name: /Gerar link/ }).click();
  await dialog.getByLabel('Unidade (opcional)').fill('Matriz'); await dialog.getByLabel(/Máx\. de equipamentos/).fill('3');
  assert.equal(await dialog.getByLabel(/Aprovar automaticamente/).isChecked(), false, 'auto-approve is off by default');
  await dialog.getByRole('button', { name: 'Gerar link', exact: true }).click();
  const link = await dialog.getByTestId('install-link').textContent();
  assert.equal(link, `${origin}/instalar-agente#fpmi_SYNTHETIC_TOKEN_ONCE`);
  assert.equal(await dialog.getByTestId('install-command').textContent(), `.\\fpagent.exe install -server ${origin} -invite fpmi_SYNTHETIC_TOKEN_ONCE`);
  const made = calls.find((c) => c.method === 'POST' && c.path === '/api/monitor/invites').body;
  assert.deepEqual({ ...made, company_id: undefined }, { company_id: undefined, unit: 'Matriz', profile_id: null, ttl_minutes: 1440, max_uses: 3, auto_approve: false });
  await dialog.getByRole('button', { name: 'Já copiei' }).click(); await dialog.waitFor({ state: 'detached' });

  // company dashboard: totals and the latest values of every machine, stale data is not shown as current
  await page.getByRole('row', { name: /Empresa Alfa/ }).getByRole('button', { name: /^Painel de/ }).click();
  await dialog.getByTestId('total-Equipamentos').waitFor();
  assert.deepEqual(await Promise.all(['Equipamentos', 'Online', 'Offline', 'Aguardando aprovação'].map((l) => dialog.getByTestId(`total-${l}`).textContent())), ['3', '1', '1', '1']);
  const row1 = dialog.getByRole('row', { name: /PC-1/ });
  assert.match(await row1.textContent(), /95%.*71%.*92%.*40(\.0)? ms.*25%/);
  assert.match(await dialog.getByRole('row', { name: /PC-2/ }).textContent(), /sem leitura recente/);
  assert.ok(calls.some((c) => c.path === `/api/monitor/companies/${uid(900)}/overview`), 'reads the overview by company id');
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const [ofg, obg] = await row1.getByText('95%', { exact: true }).evaluate(effective);
  assert.ok(ratio(ofg, obg) >= 4.5, `dark mode dashboard value contrast ${ratio(ofg, obg).toFixed(2)}`);
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await dialog.getByRole('button', { name: 'PC-1', exact: true }).click(); // opens the machine from the dashboard
  await dialog.getByRole('heading', { name: 'Internet e hardware' }).waitFor();
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await dialog.getByTestId('total-Equipamentos').waitFor(); // closing the machine returns to the company dashboard
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click(); await dialog.waitFor({ state: 'detached' });

  // remote access: the tool is another product; FullPassword keeps the machine's ID there and opens the link
  await page.getByRole('tab', { name: 'Empresas' }).click();
  const tplInput = page.getByLabel('Modelo de URL (https)');
  await tplInput.fill('http://acesso.exemplo.com/{id}'); await page.getByRole('button', { name: 'Salvar modelo' }).click();
  await page.getByText(/Modelo inválido/).waitFor();
  await tplInput.fill('javascript:alert({id})'); await page.getByRole('button', { name: 'Salvar modelo' }).click();
  await page.getByText(/Modelo inválido/).waitFor();
  assert.equal(calls.filter((c) => c.method === 'PUT' && c.path === '/api/monitor/remote-settings').length, 0, 'an unsafe template never reaches the server');
  await tplInput.fill('https://acesso.exemplo.com/connect/{id}'); await page.getByRole('button', { name: 'Salvar modelo' }).click();
  await page.getByRole('status').filter({ hasText: 'Modelo salvo.' }).waitFor();
  // MeshCentral settings: client checks first, the key is write-only and never comes back
  const KEY = 'ab'.repeat(80);
  const meshCard = page.getByRole('region', { name: 'MeshCentral' });
  await meshCard.getByLabel('Endereço do MeshCentral (https)').fill('http://acesso.exemplo.com'); await meshCard.getByRole('button', { name: 'Salvar', exact: true }).click();
  await meshCard.getByText(/Endereço inválido/).waitFor();
  await meshCard.getByLabel('Endereço do MeshCentral (https)').fill('https://10.0.0.5'); await meshCard.getByRole('button', { name: 'Salvar', exact: true }).click();
  await meshCard.getByText(/Endereço inválido/).waitFor();
  await meshCard.getByLabel('Endereço do MeshCentral (https)').fill('https://acesso.exemplo.com');
  await meshCard.getByLabel(/Chave de token/).fill('curta'); await meshCard.getByRole('button', { name: 'Salvar', exact: true }).click();
  await meshCard.getByText(/Chave inválida/).waitFor();
  assert.equal(calls.filter((c) => c.method === 'PUT' && c.path === '/api/monitor/mesh-settings').length, 0, 'invalid values never reach the server');
  await meshCard.getByLabel(/Chave de token/).fill(KEY);
  await meshCard.getByLabel(/só para ver a tela/).fill('visualizador'); await meshCard.getByLabel(/com controle total/).fill('tecnico');
  await meshCard.getByRole('button', { name: 'Salvar', exact: true }).click();
  await meshCard.getByRole('status').filter({ hasText: 'Configuração do MeshCentral salva.' }).waitFor();
  const meshPut = calls.find((c) => c.method === 'PUT' && c.path === '/api/monitor/mesh-settings');
  assert.deepEqual({ ...meshPut.body, login_key: meshPut.body.login_key === KEY ? 'KEY' : 'wrong' }, { base_url: 'https://acesso.exemplo.com', domain: '', user_view: 'visualizador', user_control: 'tecnico', token_minutes: 5, embed: false, login_key: 'KEY' });
  assert.equal(await meshCard.getByLabel(/Chave de token/).inputValue(), '', 'the key field is emptied after saving');
  assert.equal((await page.content()).includes(KEY), false, 'the key is nowhere in the page after saving');
  assert.match(await meshCard.getByLabel(/Chave de token/).getAttribute('placeholder'), /Configurada \(impressão ab12cd34\)/);
  await meshCard.getByRole('button', { name: 'Testar conexão' }).click();
  await meshCard.getByText(/O MeshCentral respondeu \(42 ms\)/).waitFor();
  await meshCard.getByRole('button', { name: 'Remover a chave' }).click();
  await meshCard.getByRole('status').filter({ hasText: 'Configuração do MeshCentral salva.' }).waitFor();
  assert.ok(calls.some((c) => c.method === 'PUT' && c.path === '/api/monitor/mesh-settings' && c.body.clear_key === true), 'removing the key is explicit');
  await meshCard.getByLabel(/Chave de token/).waitFor();
  assert.match(await meshCard.getByLabel(/Chave de token/).getAttribute('placeholder'), /Cole a chave/);
  Object.assign(mesh, { base_url: 'https://acesso.exemplo.com', user_view: 'visualizador', user_control: 'tecnico', embed: true, key: KEY }); // configured again for the session part
  await page.getByRole('tab', { name: 'Agentes' }).click();
  await page.getByRole('button', { name: 'Detalhes de PC-2' }).click();
  await dialog.getByRole('heading', { name: 'Acesso remoto' }).waitFor();
  assert.equal(await dialog.getByRole('link', { name: /Abrir no RustDesk/ }).count(), 0, 'no ID, no links');
  await dialog.getByLabel('ID na ferramenta de acesso remoto').fill('../etc'); await dialog.getByRole('button', { name: 'Salvar ID', exact: true }).click();
  await dialog.getByText(/ID inválido/).waitFor();
  assert.equal(calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/remote')).length, 0, 'an invalid ID never reaches the server');
  await dialog.getByLabel('ID na ferramenta de acesso remoto').fill('123 456 789'); await dialog.getByRole('button', { name: 'Salvar ID', exact: true }).click();
  await dialog.getByRole('link', { name: /Abrir no RustDesk/ }).waitFor();
  assert.deepEqual(calls.find((c) => c.method === 'PUT' && c.path.endsWith('/remote')).body, { remote_id: '123456789' }, 'spaces are removed before sending');
  assert.equal(await dialog.getByRole('link', { name: /Abrir no RustDesk/ }).getAttribute('href'), 'rustdesk://connection/new/123456789');
  const NODE = 'node//' + 'Zy9$@abc'.repeat(8);
  await dialog.getByLabel('ID do dispositivo no MeshCentral').fill('node//curto'); await dialog.getByRole('button', { name: 'Salvar ID do MeshCentral' }).click();
  await dialog.getByText(/ID inválido: ele começa com node/).waitFor();
  assert.equal(calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/mesh-node')).length, 0, 'an invalid node ID never reaches the server');
  await dialog.getByLabel('ID do dispositivo no MeshCentral').fill(NODE); await dialog.getByRole('button', { name: 'Salvar ID do MeshCentral' }).click();
  await dialog.getByRole('button', { name: 'Salvar ID do MeshCentral' }).waitFor({ state: 'visible' });
  assert.deepEqual(calls.find((c) => c.method === 'PUT' && c.path.endsWith('/mesh-node')).body, { mesh_node_id: NODE });
  assert.equal(await dialog.getByLabel('ID do dispositivo no MeshCentral').inputValue(), NODE, 'the saved ID is shown again');
  const web = dialog.getByRole('link', { name: /Abrir no navegador/ });
  assert.equal(await web.getAttribute('href'), 'https://acesso.exemplo.com/connect/123456789');
  assert.equal(await web.getAttribute('rel'), 'noopener noreferrer'); assert.equal(await web.getAttribute('target'), '_blank');
  // remote session: one click, one single-use login, shown inside the panel
  await dialog.getByRole('button', { name: 'Terminal' }).waitFor(); // the buttons appear once the MeshCentral settings have loaded
  await dialog.getByRole('button', { name: 'Controlar a tela' }).click();
  const frameEl = page.locator('iframe[title^="Tela remota"]'); await frameEl.waitFor();
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/mesh-session')).map((c) => c.body), [{ view: 'desktop', control: true }]);
  assert.match(await frameEl.getAttribute('src'), /^https:\/\/acesso\.exemplo\.com\/\?login=SYNTHETIC_TOKEN/);
  assert.equal(await frameEl.getAttribute('referrerpolicy'), 'no-referrer');
  assert.match(await frameEl.getAttribute('sandbox'), /allow-scripts/); assert.doesNotMatch(await frameEl.getAttribute('sandbox'), /allow-top-navigation/);
  await page.getByRole('button', { name: 'Encerrar sessão' }).click();
  await frameEl.waitFor({ state: 'detached' });
  assert.ok(meshHits.includes('/logout'), 'closing sends the frame to the MeshCentral logout');
  assert.equal(await page.getByText('SYNTHETIC_TOKEN').count(), 0, 'the login address does not stay in the page');
  // without embedding it opens a new tab (no frame permission needed)
  mesh.embed = false;
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click(); await dialog.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Detalhes de PC-2' }).click();
  // the browser's own popup handling is not what is under test: record what the panel asks window.open to do
  await page.evaluate(() => { window.__opened = []; window.open = (...args) => { window.__opened.push(args); return null; }; });
  await dialog.getByRole('button', { name: 'Ver a tela' }).click();
  await page.waitForFunction(() => window.__opened.length === 1);
  const [openedUrl, openedTarget, openedFeatures] = await page.evaluate(() => window.__opened[0]);
  assert.match(openedUrl, /^https:\/\/acesso\.exemplo\.com\/\?login=SYNTHETIC_TOKEN/); assert.equal(openedTarget, '_blank'); assert.equal(openedFeatures, 'noopener,noreferrer');
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/mesh-session')).at(-1).body, { view: 'desktop', control: false }, 'looking asks for the view-only user');
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click(); await dialog.waitFor({ state: 'detached' });

  // enrollment: window + the link list (token is never listed again)
  await page.getByRole('tab', { name: 'Inscrição e links' }).click();
  await page.getByRole('button', { name: 'Abrir janela' }).click(); await page.getByRole('status').filter({ hasText: 'Aberta até' }).waitFor();
  await page.getByRole('button', { name: 'Fechar janela' }).click(); await page.getByRole('button', { name: 'Abrir janela' }).waitFor();
  await page.getByText(/Padaria Central · Matriz · Ativo · 0\/3 usos/).waitFor();
  assert.equal(await page.getByText('fpmi_SYNTHETIC_TOKEN_ONCE').count(), 0, 'token is not shown again');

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
  console.log(JSON.stringify({ monitoring: 'PASS', list: 'filters + search + counts', approve: 'company required', detail: 'two-step revoke', companies: 'own registry + link + dashboard', remote: 'ID + links, unsafe values never sent', mesh: 'settings (write-only key) + node id', telemetry: 'gauges, charts, periods, empty state, dark contrast, phone', enrollment: 'window + links', profiles: 'builtin read-only, JSON validated' }));
} finally {
  await browser?.close(); await vite.close();
}
