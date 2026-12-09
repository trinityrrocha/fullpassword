import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import PaginationBar from '../PaginationBar';
import StatusBadge from './StatusBadge';
import ApproveDialog from './ApproveDialog';
import AgentDetail from './AgentDetail';
import BulkProfileDialog from './BulkProfileDialog';
import AddAgentDialog from './AddAgentDialog';
import InstallerDialog from './InstallerDialog';
import { InstallerButton } from './InstallerDownload';
import { useInstaller } from './useInstaller';
import { listMonitorAgents } from '../../services/monitorService';
import { AGENT_FILTERS } from '../../utils/monitor';
import { describeError, formatDateTime } from '../../utils/spfbl';
import { fieldClass, primaryButton, secondaryButton } from './ui';

export default function AgentsTab({ companies, profiles, refreshKey, onChanged }) {
  const [installer, reloadInstaller] = useInstaller();
  const [installerOpen, setInstallerOpen] = useState(false);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [tick, setTick] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [detailId, setDetailId] = useState(null);
  const [approving, setApproving] = useState(null);
  const [selected, setSelected] = useState([]);
  const [bulk, setBulk] = useState(false);
  const [adding, setAdding] = useState(false);

  useEffect(() => { const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 250); return () => clearTimeout(timer); }, [search]);
  const key = `${filter}|${query}|${page}|${size}|${tick}|${refreshKey}`;
  useEffect(() => {
    let cancelled = false;
    listMonitorAgents({ filter, search: query || undefined, page, page_size: size })
      .then((data) => { if (!cancelled) { setResult({ key, ...data }); setError(''); } })
      .catch((e) => { if (!cancelled) setError(describeError(e, 'Não foi possível carregar os equipamentos.')); });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const changed = () => { setTick((t) => t + 1); onChanged(); };
  const counts = result?.counts || {};
  const agents = result?.agents || [];
  const total = result?.total || 0;
  const pages = Math.max(1, Math.ceil(total / size));
  const toggle = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const eligible = (a) => ['approved', 'suspended'].includes(a.state);

  return (
    <div className="space-y-3">
      <div role="tablist" aria-label="Filtros de equipamentos" className="flex flex-wrap gap-1.5">
        {AGENT_FILTERS.map((f) => (
          <button key={f.value} type="button" role="tab" aria-selected={filter === f.value} onClick={() => { setFilter(f.value); setPage(1); setSelected([]); }}
            className={`rounded-full border px-3 py-1 text-sm ${filter === f.value ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800'}`}>
            {f.label}{counts[f.value] !== undefined ? ` (${counts[f.value]})` : ''}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-3 h-4 w-4 text-slate-400" aria-hidden="true" />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} autoComplete="off" placeholder="Buscar por nome, hostname, empresa, unidade ou IP" aria-label="Buscar equipamentos" className={`${fieldClass} w-full pl-8`} />
        </div>
        <span className="ml-auto flex flex-wrap gap-2">
          <InstallerButton info={installer} className={secondaryButton} />
          <button type="button" className={secondaryButton} onClick={() => setInstallerOpen(true)}>Instalador (enviar)</button>
        </span>
        <button type="button" className={primaryButton} onClick={() => setAdding(true)}>Adicionar agente</button>
        {selected.length > 0 && <button type="button" className={secondaryButton} onClick={() => setBulk(true)}>Alterar perfil de {selected.length} selecionado(s)</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Equipamentos monitorados</caption>
          <thead className="bg-slate-50 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            <tr>
              <th scope="col" className="w-8 p-2"><span className="sr-only">Selecionar</span></th>
              <th scope="col" className="p-2">Status</th><th scope="col" className="p-2">Nome</th><th scope="col" className="p-2">Hostname</th>
              <th scope="col" className="p-2">Empresa</th><th scope="col" className="p-2">Unidade</th><th scope="col" className="hidden p-2 xl:table-cell">Sistema</th>
              <th scope="col" className="hidden p-2 xl:table-cell">IP local</th><th scope="col" className="hidden p-2 xl:table-cell">IP observado</th>
              <th scope="col" className="hidden p-2 lg:table-cell">Versão</th><th scope="col" className="p-2">Perfil</th><th scope="col" className="p-2">Última comunicação</th>
              <th scope="col" className="p-2"><span className="sr-only">Ações</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
            {agents.map((a) => (
              <tr key={a.id}>
                <td className="p-2">{eligible(a) && <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggle(a.id)} aria-label={`Selecionar ${a.name}`} />}</td>
                <td className="p-2"><StatusBadge agent={a} /></td>
                <td className="p-2 font-medium">{a.name}</td>
                <td className="p-2">{a.hostname}</td>
                <td className="p-2">{a.company_name || '—'}</td>
                <td className="p-2">{a.unit || '—'}</td>
                <td className="hidden p-2 xl:table-cell">{a.os || '—'}</td>
                <td className="hidden p-2 xl:table-cell">{(a.local_ips || [])[0] || '—'}</td>
                <td className="hidden p-2 xl:table-cell">{a.observed_ip || '—'}</td>
                <td className="hidden p-2 lg:table-cell">{a.agent_version || '—'}</td>
                <td className="p-2">{a.profile_name || '—'}</td>
                <td className="p-2">{formatDateTime(a.last_seen_at) || '—'}</td>
                <td className="whitespace-nowrap p-2 text-right">
                  {a.state === 'pending' && <button type="button" className="mr-2 text-sm font-medium text-indigo-800 underline dark:text-indigo-300" onClick={() => setApproving(a)}>Aprovar</button>}
                  <button type="button" className="text-sm font-medium text-indigo-800 underline dark:text-indigo-300" onClick={() => setDetailId(a.id)} aria-label={`Detalhes de ${a.name}`}>Detalhes</button>
                </td>
              </tr>
            ))}
            {result && agents.length === 0 && <tr><td colSpan={13} className="p-4 text-center text-slate-600">Nenhum equipamento neste filtro.</td></tr>}
            {!result && !error && <tr><td colSpan={13} className="p-4 text-center text-slate-600">Carregando…</td></tr>}
          </tbody>
        </table>
      </div>
      <PaginationBar label="Equipamentos" page={page} pages={pages} total={total} pageSize={size} onPage={setPage} onPageSize={(s) => { setSize(s); setPage(1); }} />
      {approving && <ApproveDialog agent={approving} companies={companies} profiles={profiles} onClose={() => setApproving(null)} onDone={() => { setApproving(null); changed(); }} />}
      {detailId && <AgentDetail agentId={detailId} companies={companies} profiles={profiles} onClose={() => setDetailId(null)} onChanged={changed} onApprove={(a) => { setDetailId(null); setApproving(a); }} />}
      {installerOpen && <InstallerDialog onClose={() => setInstallerOpen(false)} onChanged={reloadInstaller} />}
      {adding && <AddAgentDialog companies={companies} onClose={() => setAdding(false)} onDone={changed} />}
      {bulk && <BulkProfileDialog agentIds={selected} profiles={profiles} onClose={() => setBulk(false)} onDone={() => { setBulk(false); setSelected([]); changed(); }} />}
    </div>
  );
}
