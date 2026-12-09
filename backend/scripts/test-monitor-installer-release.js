const assert = require('node:assert/strict');
const { pickInstaller, discover, cachedDiscovery } = require('../src/services/monitorInstallerRelease');
const repo = 'trinityrrocha/fullpassword';
const sha = 'a'.repeat(64);
const release = (version, extra = {}, assetExtra = {}) => ({
  tag_name: `agent-v${version}`, draft: false, prerelease: false, published_at: '2026-01-02T03:04:05Z',
  assets: [{ name: `FullPassword-Agent-${version}.msi`, state: 'uploaded', size: 4096, digest: `sha256:${sha}`, browser_download_url: 'https://evil.example/x.msi', ...assetExtra },
    { name: 'SHA256SUMS.txt', state: 'uploaded' }],
  ...extra
});

(async () => {
  // Newest version wins by NUMBER, not by text or list order.
  const picked = pickInstaller([release('0.9.0'), release('0.10.0'), release('0.2.5')]);
  assert.equal(picked.version, '0.10.0');
  assert.equal(picked.name, 'FullPassword-Agent-0.10.0.msi');
  assert.equal(picked.url, `https://github.com/${repo}/releases/download/agent-v0.10.0/FullPassword-Agent-0.10.0.msi`, 'the address is built from the tag, never taken from the answer');
  assert.equal(picked.sha256, sha);
  assert.equal(picked.size, 4096);
  assert.equal(picked.self_signed, false);
  assert.equal(pickInstaller([release('1.0.0', { prerelease: true })]).self_signed, true, 'pre-releases are the self-signed ones');

  // Things that must never be offered.
  assert.equal(pickInstaller([release('1.0.0', { draft: true })]), null, 'draft');
  assert.equal(pickInstaller([release('1.0.0', { tag_name: 'v1.0.0' })]), null, 'not an agent tag');
  assert.equal(pickInstaller([release('1.0.0', { tag_name: 'agent-v1.0.0-rc1' })]), null, 'not a plain version');
  assert.equal(pickInstaller([release('1.0.0', {}, { state: 'open' })]), null, 'upload not finished');
  assert.equal(pickInstaller([release('1.0.0', {}, { name: 'fpagent.exe' })]), null, 'no MSI in the release');
  assert.equal(pickInstaller([release('1.0.0', { tag_name: 'agent-v1.0.0' }, { name: 'FullPassword-Agent-2.0.0.msi' })]), null, 'MSI of another version');
  assert.equal(pickInstaller(null), null);
  assert.equal(pickInstaller([release('1.0.0', {}, { digest: 'md5:zz' })]).sha256, null, 'an unexpected digest is dropped, not shown');
  assert.equal(pickInstaller([release('1.0.0', {}, { size: 'big' })]).size, null);
  assert.equal(pickInstaller([release('1.0.0')], null).version, '1.0.0');

  // The call to GitHub: fixed repository, no redirects, answers mapped to states.
  const seen = [];
  const ok = (body) => async (url, opts) => { seen.push([url, opts.redirect]); return new Response(JSON.stringify(body)); };
  const found = await discover(ok([release('1.2.3')]));
  assert.equal(found.state, 'available');
  assert.equal(found.installer.version, '1.2.3');
  assert.deepEqual(seen[0], [`https://api.github.com/repos/${repo}/releases?per_page=50`, 'error']);
  assert.equal((await discover(ok([]))).state, 'none');
  await assert.rejects(discover(async () => new Response('x', { status: 500 })));

  // Cache: one call serves many requests; a failure becomes "unavailable" without throwing.
  let calls = 0;
  const cached = cachedDiscovery(async () => { calls += 1; return new Response(JSON.stringify([release('1.0.0')])); });
  const [a, b] = await Promise.all([cached(), cached()]);
  await cached();
  assert.equal(calls, 1);
  assert.equal(a.installer.version, '1.0.0');
  assert.equal(a, b);
  const failing = cachedDiscovery(async () => { throw new Error('offline'); });
  assert.equal((await failing()).state, 'unavailable');
  console.log('PASS monitor installer release: newest MSI, built address, drafts and odd assets refused, cache');
})().catch((e) => { console.error(e); process.exitCode = 1; });
