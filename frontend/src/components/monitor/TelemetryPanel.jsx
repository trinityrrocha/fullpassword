import { useEffect, useState } from 'react';
import LineChart from './LineChart';
import { getMonitorAgentTelemetry } from '../../services/monitorService';
import { ageLabel, formatBytes, formatMs, formatPct, lastValue, levelTone, RANGES, TONE_BAR, TONE_TEXT } from '../../utils/monitor';
import { describeError } from '../../utils/spfbl';
import { fieldClass } from './ui';

function Gauge({ label, pct, detail }) {
  const tone = levelTone(pct);
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 text-sm"><span>{label}</span><strong className={`font-semibold ${TONE_TEXT[tone]}`}>{formatPct(pct)}</strong></div>
      {/* The bar is SVG (width as an attribute): the app's CSP forbids inline style attributes. */}
      <div className="mt-1" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct === null || pct === undefined ? undefined : Math.round(pct)}>
        <svg viewBox="0 0 100 8" preserveAspectRatio="none" className="block h-2 w-full" aria-hidden="true">
          <rect x="0" y="0" width="100" height="8" rx="4" className="fill-slate-200 dark:fill-slate-700" />
          <rect x="0" y="0" width={Math.max(0, Math.min(100, pct ?? 0))} height="8" rx="4" className={TONE_BAR[tone]} />
        </svg>
      </div>
      {detail && <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{detail}</p>}
    </div>
  );
}

// "Internet e hardware" of one agent: latest values, then the history of the chosen period. Everything comes from the server already bucketed.
export default function TelemetryPanel({ agentId }) {
  const [range, setRange] = useState('24h');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getMonitorAgentTelemetry(agentId, range)
      .then((d) => { if (!cancelled) { setData({ ...d, key: `${agentId}|${range}` }); setError(''); } })
      .catch((e) => { if (!cancelled) setError(describeError(e, 'Não foi possível carregar a telemetria.')); });
    return () => { cancelled = true; };
  }, [agentId, range]);

  const loading = !data || data.key !== `${agentId}|${range}`;
  const s = data?.series;
  const pingTargets = s ? Object.keys(s.ping || {}) : [];
  const diskVolumes = s ? Object.keys(s.disk || {}) : [];
  const latestCpu = s && lastValue(s.cpu, 'used_pct');
  const latestMem = s && lastValue(s.memory, 'used_pct');
  const disks = diskVolumes.map((v) => ({ volume: v, last: lastValue(s.disk[v], 'used_pct') }));
  const empty = s && !pingTargets.length && !s.cpu.length && !s.memory.length && !diskVolumes.length;
  const pts = (arr, key) => arr.map((p) => ({ t: p.t, v: p[key] }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm">Período
          <select value={range} onChange={(e) => setRange(e.target.value)} className={`${fieldClass} w-32`} aria-label="Período da telemetria">
            {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </label>
        {latestCpu && <span className="text-xs text-slate-600 dark:text-slate-300">Última leitura: {ageLabel(latestCpu.t)}</span>}
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {loading && !error && <p className="text-sm text-slate-600" role="status">Carregando…</p>}
      {!loading && empty && <p className="text-sm text-slate-600 dark:text-slate-300">Ainda não há leituras neste período. Elas aparecem alguns minutos depois que o equipamento é aprovado e passa a coletar.</p>}
      {!loading && !empty && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Gauge label="CPU" pct={latestCpu?.used_pct} />
            <Gauge label="Memória" pct={latestMem?.used_pct} detail={latestMem && latestMem.total_bytes ? `${formatBytes(latestMem.total_bytes - (latestMem.free_bytes ?? 0))} de ${formatBytes(latestMem.total_bytes)}` : null} />
            {disks.map((d) => <Gauge key={d.volume} label={`Disco ${d.volume}`} pct={d.last?.used_pct} detail={d.last?.total_bytes ? `${formatBytes(d.last.free_bytes)} livres de ${formatBytes(d.last.total_bytes)}` : null} />)}
          </div>
          {pingTargets.length > 0 && (
            <>
              <LineChart title="Latência (ms)" unit="" format={(v) => (v >= 100 ? v.toFixed(0) : v.toFixed(1))} series={pingTargets.map((t) => ({ label: t, points: pts(s.ping[t], 'latency_ms') }))} />
              <LineChart title="Perda de pacotes (%)" max={100} format={(v) => `${v.toFixed(v >= 10 ? 0 : 1)}%`} series={pingTargets.map((t) => ({ label: t, points: pts(s.ping[t], 'loss_pct') }))} />
              <p className="text-xs text-slate-600 dark:text-slate-300">Última medição:{' '}
                {pingTargets.map((t) => { const l = lastValue(s.ping[t], 'loss_pct'); const m = lastValue(s.ping[t], 'latency_ms'); return `${t} ${formatMs(m?.latency_ms)} / ${formatPct(l?.loss_pct)} de perda`; }).join(' · ')}
              </p>
            </>
          )}
          {s.cpu.length > 0 && <LineChart title="CPU (%)" max={100} threshold={90} format={(v) => `${v.toFixed(0)}%`} series={[{ label: 'Média', points: pts(s.cpu, 'used_pct') }, { label: 'Pico', points: pts(s.cpu, 'max_pct') }]} />}
          {s.memory.length > 0 && <LineChart title="Memória (%)" max={100} threshold={90} format={(v) => `${v.toFixed(0)}%`} series={[{ label: 'Uso', points: pts(s.memory, 'used_pct') }]} />}
          {diskVolumes.length > 0 && <LineChart title="Disco (%)" max={100} threshold={90} format={(v) => `${v.toFixed(0)}%`} series={diskVolumes.map((v) => ({ label: v, points: pts(s.disk[v], 'used_pct') }))} />}
        </>
      )}
    </div>
  );
}
