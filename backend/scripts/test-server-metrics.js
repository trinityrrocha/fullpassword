const assert = require('node:assert/strict');
const m = require('../src/services/serverMetricsService');

const MEMINFO = 'MemTotal:        8000000 kB\nMemFree:          500000 kB\nMemAvailable:    3000000 kB\nBuffers: 1 kB\nSwapTotal:       2000000 kB\nSwapFree:        1500000 kB\n';
const stat = (a, b) => `cpu  ${a} 0 ${a} ${b} 0 0 0 0 0 0\ncpu0 ${a} 0 0 ${b} 0 0 0 0 0 0\ncpu1 0 0 0 ${b} 0 0 0 0 0 0\nintr 1\n`;

(async () => {
  // meminfo: used = total - available; swap used = total - free; fallback when MemAvailable is missing
  const parsed = m.parseMeminfo(MEMINFO);
  assert.deepEqual(parsed.memory, { total: 8000000 * 1024, available: 3000000 * 1024, used: 5000000 * 1024 });
  assert.deepEqual(parsed.swap, { total: 2000000 * 1024, free: 1500000 * 1024, used: 500000 * 1024 });
  const noAvail = m.parseMeminfo('MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 100 kB\nCached: 300 kB\n');
  assert.equal(noAvail.memory.available, 500 * 1024);
  assert.deepEqual(noAvail.swap, { total: 0, free: 0, used: 0 }, 'no swap is zeros, not an error');
  assert.equal(m.parseMeminfo('garbage'), null);

  // cpu usage from two samples, overall and per core; no elapsed time gives null instead of NaN
  const before = m.parseCpuStat(stat(0, 0));
  const after = m.parseCpuStat(stat(50, 50));
  const usage = m.cpuUsage(before, after);
  assert.equal(usage.overall, 66.7);
  assert.deepEqual(usage.cores, [50, 0]);
  assert.equal(m.cpuUsage(before, before).overall, null);

  // os-release parsing, quotes removed
  const debian = m.describeOs('PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nNAME="Debian GNU/Linux"\nVERSION_ID="13"\nID=debian\n', 'host');
  assert.deepEqual([debian.id, debian.version, debian.pretty, debian.source], ['debian', '13', 'Debian GNU/Linux 13 (trixie)', 'host']);
  assert.equal(m.describeOs('', 'host'), null);

  // service: samples twice, caches a few seconds, survives unreadable sources
  let reads = 0; let clock = 1000;
  const files = { '/proc/meminfo': MEMINFO };
  const service = m.createService({
    read: async (file) => {
      if (file === '/proc/stat') { reads += 1; return reads === 1 ? stat(0, 0) : stat(50, 50); }
      if (files[file]) return files[file];
      throw new Error('ENOENT');
    },
    now: () => clock, wait: async () => {}
  });
  const first = await service.snapshot();
  assert.equal(first.cpu.overall, 66.7);
  assert.equal(first.cpu.count, 2);
  assert.equal(first.memory.used, 5000000 * 1024);
  assert.equal(first.swap.used, 500000 * 1024);
  assert.ok(typeof first.kernel === 'string' && first.kernel.length > 0);
  assert.ok(first.disk === null || (first.disk.total > 0 && first.disk.free <= first.disk.total));
  assert.equal(await service.snapshot(), first, 'a second call inside the cache window reuses the sample');
  assert.equal(reads, 2);
  clock += 6000;
  assert.notEqual(await service.snapshot(), first, 'after the window a new sample is taken');

  const blind = m.createService({ read: async () => { throw new Error('denied'); }, now: () => 1, wait: async () => {} });
  const empty = await blind.snapshot();
  assert.deepEqual([empty.cpu, empty.memory, empty.swap], [null, null, null], 'unreadable /proc yields nulls, not a thrown error');
  const serialized = JSON.stringify(first);
  assert.ok(!/password|secret|token/i.test(serialized));
  console.log('test-server-metrics: ok');
})().catch((error) => { console.error(error); process.exit(1); });
