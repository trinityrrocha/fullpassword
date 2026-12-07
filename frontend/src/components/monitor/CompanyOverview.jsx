import { useCallback, useEffect, useState } from 'react';
import FormDialog from '../FormDialog';
import StatusBadge from './StatusBadge';
import { getMonitorCompanyOverview } from '../../services/monitorService';
import { ageLabel, formatMs, formatPct, levelTone, lossTone, TONE_TEXT } from '../../utils/monitor';
import { describeError } from '../../utils/spfbl';
import { secondaryButton } from './ui';

const REFRESH_MS = 60 * 1000;

function Level({ pct, tone = levelTone(pct) }) {
  return <span className={`font-medium ${TONE_TEXT[tone]}`}>{formatPct(pct)}</span>;
}

// The dashboard of one company: how many machines are up, and the latest vital signs of each. It refreshes itself while open.
export default function CompanyOverview({ company, onClose, onOpenAgent }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const load = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let cancelled = false;
    getMonitorCompanyOverview(company.id)
      .then((d) => { if (!cancelled) { setData(d); setError(''); } })
      .catch((e) => { if (!cancelled) setError(describeError(e, 'Não foi possível carregar o painel da empresa.')); });
    return () => { cancelled = true; };
  }, [company.id, tick]);
  useEffect(() => { const timer = setInterval(load, REFRESH_MS); return () => clearInterval(timer); }, [load]);

  const totals = data?.totals;
  return (
    <FormDialog title={company.name} description={company.responsible ? `Responsável: ${company.responsible}` : 'Painel da empresa'} onClose={onClose} guardChanges={false} size="xl"
      footer={<><button type="button" className={secondaryButton} onClick={load}>Atualizar</button><button type="button" className={secondaryButton} onClick={onClose}>Fechar</button></>}>
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
      {!data && !error && <p className="text-sm text-slate-600" role="status">Carregando…</p>}
      {data && (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Resumo da empresa">
            {[['Equipamentos', totals.agents], ['Online', totals.online], ['Offline', totals.offline], ['Aguardando aprovação', totals.pending]].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700"><dt className="text-xs text-slate-600 dark:text-slate-300">{label}</dt><dd className="text-2xl font-semibold" data-testid={`total-${label}`}>{value}</dd></div>
            ))}
          </dl>
          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Equipamentos da empresa e últimas leituras</caption>
              <thead className="bg-slate-50 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <tr><th scope="col" className="p-2">Equipamento</th><th scope="col" className="p-2">Status</th><th scope="col" className="p-2">CPU</th><th scope="col" className="p-2">Memória</th><th scope="col" className="p-2">Disco</th><th scope="col" className="p-2">Latência</th><th scope="col" className="p-2">Perda</th><th scope="col" className="p-2">Leitura</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {data.agents.map((a) => (
                  <tr key={a.id}>
                    <td className="p-2"><button type="button" className="text-left font-medium text-indigo-800 underline dark:text-indigo-300" onClick={() => onOpenAgent(a.id)}>{a.name}</button>{a.unit ? <span className="block text-xs text-slate-600 dark:text-slate-300">{a.unit}</span> : null}</td>
                    <td className="p-2"><StatusBadge agent={a} /></td>
                    <td className="p-2">{a.metrics ? <Level pct={a.metrics.cpu_pct} /> : '—'}</td>
                    <td className="p-2">{a.metrics ? <Level pct={a.metrics.memory_pct} /> : '—'}</td>
                    <td className="p-2">{a.metrics ? <Level pct={a.metrics.disk_pct} /> : '—'}</td>
                    <td className="p-2">{a.metrics ? formatMs(a.metrics.latency_ms) : '—'}</td>
                    <td className="p-2">{a.metrics ? <Level pct={a.metrics.loss_pct} tone={lossTone(a.metrics.loss_pct)} /> : '—'}</td>
                    <td className="p-2 text-xs text-slate-600 dark:text-slate-300">{a.metrics ? ageLabel(a.metrics.collected_at) : 'sem leitura recente'}</td>
                  </tr>
                ))}
                {data.agents.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-slate-600">Nenhum equipamento vinculado a esta empresa.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">CPU, memória e disco: verde até 75 %, amarelo de 75 % a 90 %, vermelho a partir de 90 %. Perda de pacotes: verde abaixo de 5 %, amarelo de 5 % a 20 %, vermelho a partir de 20 %. Leituras com mais de 10 minutos aparecem como &quot;sem leitura recente&quot;. Atualiza sozinho a cada minuto.</p>
        </div>
      )}
    </FormDialog>
  );
}
