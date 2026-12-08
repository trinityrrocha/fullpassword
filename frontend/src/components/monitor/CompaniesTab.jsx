import { useState } from 'react';
import { Link2, Plus } from 'lucide-react';
import CompanyDialog from './CompanyDialog';
import LinkDialog from './LinkDialog';
import CompanyOverview from './CompanyOverview';
import AgentDetail from './AgentDetail';
import ApproveDialog from './ApproveDialog';
import RemoteSettings from './RemoteSettings';
import MeshSettings from './MeshSettings';
import { removeMonitorCompany } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { dangerButton, primaryButton, secondaryButton } from './ui';

export default function CompaniesTab({ companies, profiles, onChanged }) {
  const [editing, setEditing] = useState(undefined); // undefined: closed, null: new, object: edit
  const [linking, setLinking] = useState(null);
  const [overview, setOverview] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const [approving, setApproving] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const remove = async (c) => {
    if (!window.confirm(`Remover a empresa "${c.name}" e os links de instalação dela?`)) return;
    setBusy(true); setError('');
    try { await removeMonitorCompany(c.id); onChanged(); } catch (e) { setError(describeError(e, 'Não foi possível remover a empresa.')); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600 dark:text-slate-300">Empresas monitoradas. Cada uma pode ter links de instalação que vinculam o agente automaticamente.</p>
        <button type="button" className={primaryButton} onClick={() => setEditing(null)}><Plus className="mr-1 h-4 w-4" aria-hidden="true" />Nova empresa</button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <RemoteSettings />
      <MeshSettings />
      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Empresas monitoradas</caption>
          <thead className="bg-slate-50 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            <tr><th scope="col" className="p-2">Empresa</th><th scope="col" className="p-2">Responsável</th><th scope="col" className="p-2">Equipamentos</th><th scope="col" className="p-2">Links ativos</th><th scope="col" className="p-2"><span className="sr-only">Ações</span></th></tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
            {companies.map((c) => (
              <tr key={c.id}>
                <td className="p-2 font-medium">{c.name}
                  {c.remote_install_url && <a href={c.remote_install_url} target="_blank" rel="noopener noreferrer" className="ml-2 text-xs font-normal text-blue-700 underline dark:text-blue-300" aria-label={`Instalar o acesso remoto em ${c.name}`}>Instalar acesso remoto</a>}
                </td>
                <td className="p-2">{c.responsible || '—'}</td>
                <td className="p-2">{c.agents}</td>
                <td className="p-2">{c.active_links}</td>
                <td className="whitespace-nowrap p-2 text-right">
                  <button type="button" className={`${primaryButton} mr-2 h-8`} onClick={() => setOverview(c)} aria-label={`Painel de ${c.name}`}>Painel</button>
                  <button type="button" className={`${secondaryButton} mr-2 h-8`} onClick={() => setLinking(c)} aria-label={`Gerar link de instalação de ${c.name}`}><Link2 className="mr-1 h-4 w-4" aria-hidden="true" />Gerar link</button>
                  <button type="button" className={`${secondaryButton} mr-2 h-8`} onClick={() => setEditing(c)} aria-label={`Editar ${c.name}`}>Editar</button>
                  <button type="button" className={`${dangerButton} h-8`} disabled={busy} onClick={() => remove(c)} aria-label={`Remover ${c.name}`}>Remover</button>
                </td>
              </tr>
            ))}
            {companies.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-slate-600">Nenhuma empresa cadastrada.</td></tr>}
          </tbody>
        </table>
      </div>
      {editing !== undefined && <CompanyDialog company={editing} onClose={() => setEditing(undefined)} onDone={() => { setEditing(undefined); onChanged(); }} />}
      {overview && !detailId && !approving && <CompanyOverview company={overview} onClose={() => setOverview(null)} onOpenAgent={setDetailId} />}
      {detailId && <AgentDetail agentId={detailId} companies={companies} profiles={profiles} onClose={() => setDetailId(null)} onChanged={onChanged} onApprove={(a) => { setDetailId(null); setApproving(a); }} />}
      {approving && <ApproveDialog agent={approving} companies={companies} profiles={profiles} onClose={() => setApproving(null)} onDone={() => { setApproving(null); onChanged(); }} />}
      {linking && <LinkDialog company={linking} companies={companies} profiles={profiles} onClose={() => setLinking(null)} onDone={onChanged} />}
    </div>
  );
}
