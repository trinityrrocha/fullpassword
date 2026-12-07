/* global process */
// Public install page (/instalar-agente): reads the token from the URL fragment, asks the server what the link is for through a
// body-only POST (the token never appears in a request URL), and shows an honest message for a bad link.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer, transformWithOxc } from 'vite';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = `
import React from'react';import{createRoot}from'react-dom/client';import InstallAgent from'/src/pages/InstallAgent.jsx';import api from'/src/services/api.js';import'/src/index.css';api.defaults.baseURL='/api';
createRoot(document.getElementById('root')).render(<InstallAgent/>);
`;
const vite = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, appType: 'custom', plugins: [{
  name: 'install-fixture', enforce: 'pre',
  resolveId(id) { if (id === 'virtual:install-fixture') return '\0install-fixture.jsx'; },
  load(id) { if (id === '\0install-fixture.jsx') return fixture; },
  transform(code, id) { if (id === '\0install-fixture.jsx') return transformWithOxc(code, 'install-fixture.jsx'); },
  configureServer(server) {
    server.middlewares.use('/__install', async (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/__install', '<html lang="pt-BR"><head><title>Instalar</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:install-fixture"></script></body></html>')); });
  }
}] });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const GOOD = 'fpmi_SYNTHETIC_GOOD_TOKEN';
  const open = async (hash) => {
    const context = await browser.newContext({ viewport: { width: 420, height: 800 } });
    const page = await context.newPage(); const calls = []; const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const req = route.request(); const url = new URL(req.url());
      if (!url.pathname.startsWith('/api/')) return route.continue();
      calls.push({ method: req.method(), url: req.url(), body: req.postData() ? req.postDataJSON() : null });
      if (url.pathname !== '/api/monitor/agent/install-info') return route.fulfill({ status: 500, json: { error: 'rota inesperada' } });
      if (req.postDataJSON().token === GOOD) return route.fulfill({ json: { company_name: 'Padaria Central', unit: 'Matriz', expires_at: new Date(Date.now() + 3600e3).toISOString(), uses_left: 2 } });
      return route.fulfill({ status: 404, json: { error: 'Link inválido, expirado ou esgotado.', code: 'MONITOR_INVITE_INVALID' } });
    });
    await page.goto(`${origin}/__install${hash}`);
    return { page, calls, errors, context };
  };

  const ok = await open(`#${GOOD}`);
  await ok.page.getByTestId('install-company').waitFor();
  assert.equal(await ok.page.getByTestId('install-company').textContent(), 'Padaria Central');
  assert.equal(await ok.page.getByTestId('install-command').textContent(), `.\\fpagent.exe install -server ${origin} -invite ${GOOD}`);
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].method, 'POST');
  assert.ok(!ok.calls[0].url.includes(GOOD), 'token must not be in the request URL');
  assert.deepEqual(ok.calls[0].body, { token: GOOD });
  assert.deepEqual(ok.errors, []);
  assert.equal(await ok.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on a phone');
  await ok.context.close();

  const bad = await open('#fpmi_SYNTHETIC_UNKNOWN');
  await bad.page.getByRole('alert').getByText(/inválido, expirou/).waitFor();
  assert.equal(await bad.page.getByTestId('install-command').count(), 0, 'no command for a bad link');
  await bad.context.close();

  const none = await open('');
  await none.page.getByRole('alert').getByText(/inválido, expirou/).waitFor();
  assert.equal(none.calls.length, 0, 'no request without a token');
  await none.context.close();
  console.log(JSON.stringify({ installPage: 'PASS', link: 'token from fragment, body-only POST', invalid: 'honest message, no command', empty: 'no request' }));
} finally {
  await browser?.close(); await vite.close();
}
