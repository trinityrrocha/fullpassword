// Telemetry of the Monitor Agent: strict validation of what an agent sends, idempotent storage, bucketed reads and retention.
// An agent sends AGGREGATES (one row per window, kind and target), never raw probes. Everything is validated again here.
const MAX_SAMPLES = 200;                       // per request (the body limit is 64 KiB)
const MAX_AGE_MS = 48 * 3600 * 1000;           // older samples are not accepted (the agent drops its own queue at 24 h)
const MAX_FUTURE_MS = 5 * 60 * 1000;           // clock skew allowance
const RETENTION_DAYS = 30;
const KINDS = Object.freeze(['ping', 'cpu', 'memory', 'disk']);
const RANGES = Object.freeze({ '1h': { ms: 3600e3, bucket: 60 }, '6h': { ms: 6 * 3600e3, bucket: 300 }, '24h': { ms: 24 * 3600e3, bucket: 900 }, '7d': { ms: 7 * 24 * 3600e3, bucket: 3600 } });

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]{2,39}$/i;
// A Windows drive (C:) or an absolute mount point; never a relative path.
const VOLUME = /^([A-Za-z]:|\/[A-Za-z0-9_./-]{0,31})$/;

const inRange = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const optional = (v, min, max) => v === undefined || v === null || inRange(v, min, max);
const bytes = (v) => Number.isSafeInteger(v) && v >= 0;
const clean = (v) => (v === undefined || v === null ? null : v);

// Returns the row to store, or null when the sample is not valid (it is counted and dropped; one bad sample never blocks a queue).
const validateSample = (s, nowMs) => {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  if (!KINDS.includes(s.kind)) return null;
  const at = typeof s.t === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(s.t) ? Date.parse(s.t) : NaN;
  if (!Number.isFinite(at) || at < nowMs - MAX_AGE_MS || at > nowMs + MAX_FUTURE_MS) return null;
  const n = s.n === undefined ? 1 : s.n;
  if (!Number.isInteger(n) || n < 1 || n > 1000) return null;
  const row = { kind: s.kind, target: '', collected_at: new Date(at), n, loss_pct: null, latency_ms: null, jitter_ms: null, used_pct: null, max_pct: null, total_bytes: null, free_bytes: null };
  if (s.kind === 'ping') {
    const t = s.target;
    if (typeof t !== 'string' || !(HOSTNAME.test(t) || IPV4.test(t) || (t.includes(':') && IPV6.test(t)))) return null;
    if (!inRange(s.loss_pct, 0, 100) || !optional(s.latency_ms, 0, 60000) || !optional(s.jitter_ms, 0, 60000)) return null;
    Object.assign(row, { target: t.toLowerCase(), loss_pct: s.loss_pct, latency_ms: clean(s.latency_ms), jitter_ms: clean(s.jitter_ms) });
    return row;
  }
  if (!inRange(s.used_pct, 0, 100) || !optional(s.max_pct, 0, 100)) return null;
  row.used_pct = s.used_pct; row.max_pct = clean(s.max_pct);
  if (s.kind === 'memory' || s.kind === 'disk') {
    if (s.total_bytes !== undefined && s.total_bytes !== null && !bytes(s.total_bytes)) return null;
    if (s.free_bytes !== undefined && s.free_bytes !== null && !bytes(s.free_bytes)) return null;
    if (clean(s.total_bytes) !== null && clean(s.free_bytes) !== null && s.free_bytes > s.total_bytes) return null;
    row.total_bytes = clean(s.total_bytes); row.free_bytes = clean(s.free_bytes);
  }
  if (s.kind === 'disk') {
    if (typeof s.target !== 'string' || !VOLUME.test(s.target) || s.target.includes('..')) return null;
    row.target = s.target;
  }
  return row;
};

const createTelemetry = ({ q, now, error: makeError }) => {
  // Stores a batch for an APPROVED agent. Idempotent: the key (agent, kind, target, window) makes a re-sent batch a no-op.
  const ingest = async (agent, input) => {
    if (agent.state !== 'approved') throw makeError('O equipamento ainda não foi aprovado.', 'MONITOR_AGENT_NOT_APPROVED', 403, { agentState: agent.state });
    const list = input?.samples;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_SAMPLES) throw makeError(`Envie de 1 a ${MAX_SAMPLES} amostras.`, 'MONITOR_FIELD_INVALID');
    const nowMs = now();
    const rows = []; let rejected = 0;
    for (const item of list) { const row = validateSample(item, nowMs); if (row) rows.push(row); else rejected += 1; }
    let accepted = 0;
    if (rows.length) {
      // One statement for the whole batch: UNNEST keeps it a single round trip. The company is stamped NOW (history keeps the company of the time).
      const res = await q(`INSERT INTO monitor_samples (agent_id, kind, target, collected_at, company_id, n, loss_pct, latency_ms, jitter_ms, used_pct, max_pct, total_bytes, free_bytes)
        SELECT $1::uuid, t.kind, t.target, t.collected_at, $2::uuid, t.n, t.loss_pct, t.latency_ms, t.jitter_ms, t.used_pct, t.max_pct, t.total_bytes, t.free_bytes
        FROM jsonb_to_recordset($3::jsonb) AS t(kind text, target text, collected_at timestamptz, n int, loss_pct real, latency_ms real, jitter_ms real, used_pct real, max_pct real, total_bytes bigint, free_bytes bigint)
        ON CONFLICT DO NOTHING`, [agent.id, agent.company_id || null, JSON.stringify(rows)]);
      accepted = res.rowCount;
    }
    return { accepted, duplicate: rows.length - accepted, rejected, server_time: new Date(nowMs).toISOString() };
  };

  const rangeOf = (name) => {
    const range = RANGES[name || '24h'];
    if (!range) throw makeError('Período inválido. Use 1h, 6h, 24h ou 7d.', 'MONITOR_FIELD_INVALID');
    return { name: name || '24h', ...range };
  };

  // Time series of one agent, bucketed on the server (bounded: at most a few hundred points per series).
  const agentSeries = async (agentId, rangeName) => {
    const range = rangeOf(rangeName);
    const since = new Date(now() - range.ms);
    const rows = (await q(`SELECT kind, target, to_timestamp(floor(extract(epoch FROM collected_at) / $3) * $3) AS bucket,
        SUM(loss_pct * n) / NULLIF(SUM(CASE WHEN loss_pct IS NOT NULL THEN n END), 0) AS loss_pct,
        SUM(latency_ms * n) / NULLIF(SUM(CASE WHEN latency_ms IS NOT NULL THEN n END), 0) AS latency_ms,
        AVG(jitter_ms) AS jitter_ms, AVG(used_pct) AS used_pct, MAX(COALESCE(max_pct, used_pct)) AS max_pct,
        MAX(total_bytes) AS total_bytes, MIN(free_bytes) AS free_bytes
      FROM monitor_samples WHERE agent_id = $1 AND collected_at >= $2 GROUP BY kind, target, bucket ORDER BY kind, target, bucket`, [agentId, since, range.bucket])).rows;
    const series = { ping: {}, cpu: [], memory: [], disk: {} };
    const num = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);
    for (const r of rows) {
      const t = new Date(r.bucket).toISOString();
      if (r.kind === 'ping') (series.ping[r.target] ||= []).push({ t, loss_pct: num(r.loss_pct), latency_ms: num(r.latency_ms), jitter_ms: num(r.jitter_ms) });
      else if (r.kind === 'disk') (series.disk[r.target] ||= []).push({ t, used_pct: num(r.used_pct), max_pct: num(r.max_pct), total_bytes: r.total_bytes === null ? null : Number(r.total_bytes), free_bytes: r.free_bytes === null ? null : Number(r.free_bytes) });
      else series[r.kind].push({ t, used_pct: num(r.used_pct), max_pct: num(r.max_pct), total_bytes: r.total_bytes === null ? null : Number(r.total_bytes), free_bytes: r.free_bytes === null ? null : Number(r.free_bytes) });
    }
    return { range: range.name, bucket_seconds: range.bucket, series };
  };

  // The latest values of every agent of a company in ONE query (the base of the company dashboard; keyed by company id so a read-only link can reuse it).
  const FRESH_MS = 10 * 60 * 1000;
  const latestByAgent = async (agentIds) => {
    if (!agentIds.length) return new Map();
    const rows = (await q(`SELECT DISTINCT ON (agent_id, kind, target) agent_id, kind, target, collected_at, loss_pct, latency_ms, jitter_ms, used_pct, total_bytes, free_bytes
      FROM monitor_samples WHERE agent_id = ANY($1::uuid[]) AND collected_at >= $2 ORDER BY agent_id, kind, target, collected_at DESC`, [agentIds, new Date(now() - FRESH_MS)])).rows;
    const map = new Map();
    for (const r of rows) {
      const m = map.get(r.agent_id) || { ping: [], cpu_pct: null, memory_pct: null, disk_pct: null, collected_at: null };
      const at = new Date(r.collected_at).toISOString();
      if (!m.collected_at || at > m.collected_at) m.collected_at = at;
      if (r.kind === 'ping') m.ping.push({ target: r.target, loss_pct: r.loss_pct, latency_ms: r.latency_ms, jitter_ms: r.jitter_ms });
      else if (r.kind === 'cpu') m.cpu_pct = r.used_pct;
      else if (r.kind === 'memory') m.memory_pct = r.used_pct;
      else if (r.kind === 'disk') m.disk_pct = Math.max(m.disk_pct ?? 0, r.used_pct);
      map.set(r.agent_id, m);
    }
    return map;
  };

  const purge = async () => {
    const res = await q('DELETE FROM monitor_samples WHERE collected_at < $1', [new Date(now() - RETENTION_DAYS * 24 * 3600e3)]);
    return { deleted: res.rowCount };
  };

  return { ingest, agentSeries, latestByAgent, purge, rangeOf };
};

module.exports = { createTelemetry, validateSample, MAX_SAMPLES, MAX_AGE_MS, MAX_FUTURE_MS, RETENTION_DAYS, RANGES, KINDS };
