const fs = require('fs');
const os = require('os');

// Host metrics for the dashboard. Everything is read from /proc, statfs and os-release: no shell, no user input, no secrets.
// /proc/meminfo, /proc/stat and the kernel release describe the host even inside a container; the root filesystem is the one the
// container writes to. The distribution name only describes the host when its os-release is mounted read-only (HOST_OS_RELEASE_PATH);
// otherwise the file inside the container is used and flagged as such, because it names the image, not the server.
const HOST_OS_RELEASE_PATH = process.env.HOST_OS_RELEASE_PATH || '/host/etc/os-release';
const CONTAINER_OS_RELEASE_PATH = '/etc/os-release';
const SAMPLE_MS = 300;
const CACHE_MS = 5000;

const parseKeyValues = (text) => {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (match) out[match[1]] = match[2].replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  return out;
};
const parseMeminfo = (text) => {
  const kb = {};
  for (const line of String(text || '').split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)\s*kB/);
    if (match) kb[match[1]] = Number(match[2]) * 1024;
  }
  const total = kb.MemTotal;
  if (!Number.isFinite(total) || total <= 0) return null;
  const available = Number.isFinite(kb.MemAvailable) ? kb.MemAvailable : (kb.MemFree || 0) + (kb.Buffers || 0) + (kb.Cached || 0);
  const memory = { total, available: Math.min(available, total), used: Math.max(0, total - Math.min(available, total)) };
  const swapTotal = kb.SwapTotal || 0;
  const swapFree = Math.min(kb.SwapFree || 0, swapTotal);
  return { memory, swap: { total: swapTotal, free: swapFree, used: swapTotal - swapFree } };
};
// "cpu  user nice system idle iowait irq softirq steal ..." lines; idle counts idle + iowait.
const parseCpuStat = (text) => {
  const lines = {};
  for (const line of String(text || '').split('\n')) {
    const match = line.match(/^(cpu\d*)\s+(.*)$/);
    if (!match) continue;
    const values = match[2].trim().split(/\s+/).slice(0, 8).map(Number);
    if (values.length < 4 || values.some((n) => !Number.isFinite(n))) continue;
    const total = values.reduce((sum, n) => sum + n, 0);
    lines[match[1]] = { total, idle: values[3] + (values[4] || 0) };
  }
  return lines;
};
const cpuUsage = (before, after) => {
  const pct = (a, b) => {
    const total = b.total - a.total;
    if (!(total > 0)) return null;
    return Math.min(100, Math.max(0, Math.round(((total - (b.idle - a.idle)) / total) * 1000) / 10));
  };
  const cores = Object.keys(after).filter((key) => /^cpu\d+$/.test(key) && before[key]).sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
  return { overall: before.cpu && after.cpu ? pct(before.cpu, after.cpu) : null, cores: cores.map((key) => pct(before[key], after[key])) };
};
const describeOs = (text, source) => {
  const data = parseKeyValues(text);
  const name = data.NAME || data.ID || '';
  const version = data.VERSION_ID || '';
  if (!name) return null;
  return { id: data.ID || '', name, version, pretty: data.PRETTY_NAME || [name, version].filter(Boolean).join(' '), source };
};

const readText = async (file) => fs.promises.readFile(file, 'utf8');
const readOs = async () => {
  for (const [file, source] of [[HOST_OS_RELEASE_PATH, 'host'], [CONTAINER_OS_RELEASE_PATH, 'container']]) {
    try { const found = describeOs(await readText(file), source); if (found) return found; } catch { /* try the next source */ }
  }
  return null;
};
const readDisk = async () => {
  try {
    const stat = await fs.promises.statfs('/');
    const total = Number(stat.blocks) * Number(stat.bsize);
    const free = Number(stat.bavail) * Number(stat.bsize);
    if (!(total > 0)) return null;
    return { path: '/', total, free: Math.min(free, total), used: Math.max(0, total - Number(stat.bfree) * Number(stat.bsize)) };
  } catch { return null; }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const createService = ({ read = readText, now = Date.now, wait = sleep } = {}) => {
  let cache = null;
  const collect = async () => {
    const [mem, first, osInfo, disk] = await Promise.all([
      read('/proc/meminfo').then(parseMeminfo).catch(() => null),
      read('/proc/stat').then(parseCpuStat).catch(() => null),
      readOs(), readDisk()
    ]);
    let cpu = null;
    if (first && first.cpu) {
      await wait(SAMPLE_MS);
      const second = await read('/proc/stat').then(parseCpuStat).catch(() => null);
      if (second && second.cpu) cpu = cpuUsage(first, second);
    }
    return {
      os: osInfo,
      kernel: os.release() || null,
      arch: os.arch(),
      uptime_seconds: Math.floor(os.uptime()),
      cpu: cpu ? { ...cpu, count: cpu.cores.length || os.cpus().length || null, load: os.loadavg().map((n) => Math.round(n * 100) / 100) } : null,
      memory: mem ? mem.memory : null,
      swap: mem ? mem.swap : null,
      disk,
      collected_at: new Date(now()).toISOString()
    };
  };
  // One collection serves every viewer for a few seconds, so many open dashboards do not multiply the sampling.
  const snapshot = async () => {
    if (cache && now() - cache.at < CACHE_MS) return cache.promise;
    const promise = collect();
    cache = { at: now(), promise };
    promise.catch(() => { if (cache && cache.promise === promise) cache = null; });
    return promise;
  };
  return { snapshot };
};

let shared = null;
const getService = () => { shared = shared || createService(); return shared; };

module.exports = { createService, getService, parseMeminfo, parseCpuStat, cpuUsage, parseKeyValues, describeOs };
