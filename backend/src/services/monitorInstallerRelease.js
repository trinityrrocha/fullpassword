// "Baixar instalador": which signed MSI of the Monitor Agent is the current one. The source is the published GitHub releases of the project
// (tags agent-vX.Y.Z); the panel never serves the file itself, it only points at the release asset, with the checksum GitHub computed for it.
// Drafts (not yet signed and verified) are invisible to this call by construction: the API lists only published releases without a token.
const repo = 'trinityrrocha/fullpassword';
const TTL = 10 * 60000;
const FAILURE_TTL = 2 * 60000;
const TAG = /^agent-v(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;

const compare = (a, b) => a.parts[0] - b.parts[0] || a.parts[1] - b.parts[1] || a.parts[2] - b.parts[2];

async function readJson(response) {
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw Error('RESPONSE_TOO_LARGE');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

// Pure: picks the newest published agent release that carries the expected MSI, and builds the download address ITSELF from the tag and the
// file name instead of trusting a URL inside the answer.
function pickInstaller(releases) {
  const candidates = [];
  for (const release of Array.isArray(releases) ? releases : []) {
    const m = TAG.exec(release?.tag_name || '');
    if (!m || release.draft === true) continue;
    const version = `${m[1]}.${m[2]}.${m[3]}`;
    const name = `FullPassword-Agent-${version}.msi`;
    const asset = (release.assets || []).find((a) => a?.name === name && a.state === 'uploaded');
    if (!asset) continue;
    const digest = /^sha256:([a-f0-9]{64})$/.exec(asset.digest || '');
    candidates.push({
      parts: [Number(m[1]), Number(m[2]), Number(m[3])],
      info: {
        version, tag: release.tag_name, name,
        url: `https://github.com/${repo}/releases/download/${release.tag_name}/${name}`,
        notes_url: `https://github.com/${repo}/releases/tag/${release.tag_name}`,
        size: Number.isSafeInteger(asset.size) ? asset.size : null,
        sha256: digest ? digest[1] : null,
        published_at: release.published_at || null,
        // Self-signed releases are published as pre-releases: the panel warns that Windows will show an unknown publisher.
        self_signed: release.prerelease === true
      }
    });
  }
  candidates.sort(compare);
  return candidates.length ? candidates[candidates.length - 1].info : null;
}

async function discover(fetcher = fetch, now = Date.now()) {
  const checkedAt = new Date(now).toISOString();
  const response = await fetcher(`https://api.github.com/repos/${repo}/releases?per_page=50`,
    { redirect: 'error', signal: AbortSignal.timeout(7000), headers: { Accept: 'application/vnd.github+json' } });
  if (!response.ok) throw Error('GITHUB_UNAVAILABLE');
  const installer = pickInstaller(await readJson(response));
  return installer ? { state: 'available', installer, checkedAt } : { state: 'none', installer: null, checkedAt };
}

function cachedDiscovery(fetcher = fetch) {
  let cached; let pending; let until = 0;
  return async () => {
    if (cached && Date.now() < until) return cached;
    if (!pending) {
      pending = discover(fetcher).catch(() => ({ state: 'unavailable', installer: null, checkedAt: new Date().toISOString() }))
        .then((value) => { cached = value; until = Date.now() + (value.state === 'unavailable' ? FAILURE_TTL : TTL); })
        .finally(() => { pending = null; });
    }
    await pending;
    return cached;
  };
}

module.exports = { pickInstaller, discover, cachedDiscovery, repo };
