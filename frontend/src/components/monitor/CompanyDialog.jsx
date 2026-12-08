import { useState } from 'react';
import FormDialog from '../FormDialog';
import { createMonitorCompany, updateMonitorCompany } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { isMeshInstallUrl } from '../../utils/monitor';
import { fieldClass, primaryButton, secondaryButton } from './ui';

// A company of the Monitoring module: only a name and a responsible person. It has no link with clients or users.
export default function CompanyDialog({ company, onClose, onDone }) {
  const [name, setName] = useState(company?.name || '');
  const [responsible, setResponsible] = useState(company?.responsible || '');
  const [installUrl, setInstallUrl] = useState(company?.remote_install_url || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim()) { setError('Informe o nome da empresa.'); return; }
    if (!isMeshInstallUrl(installUrl)) { setError('Link de instalação inválido: use um endereço https com nome de host (sem IP, usuário ou senha).'); return; }
    setBusy(true); setError('');
    const payload = { name: name.trim(), responsible: responsible.trim() || null, remote_install_url: installUrl.trim() || null };
    try { if (company) await updateMonitorCompany(company.id, payload); else await createMonitorCompany(payload); onDone(); }
    catch (e) { setError(describeError(e, 'Não foi possível salvar a empresa.')); setBusy(false); }
  };
  return (
    <FormDialog title={company ? 'Editar empresa' : 'Nova empresa'} description="Empresa monitorada. Não tem relação com os clientes do cofre." onClose={onClose} busy={busy}
      footer={<><button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>Cancelar</button><button type="submit" form="monitor-company" className={primaryButton} disabled={busy}>{busy ? 'Salvando…' : 'Salvar'}</button></>}>
      <form id="monitor-company" onSubmit={submit} className="space-y-3">
        <label className="block text-sm font-medium">Nome
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={`${fieldClass} mt-1 w-full`} placeholder="Ex.: Padaria Central" />
        </label>
        <label className="block text-sm font-medium">Responsável
          <input value={responsible} onChange={(e) => setResponsible(e.target.value)} maxLength={120} className={`${fieldClass} mt-1 w-full`} placeholder="Ex.: Maria Souza" />
        </label>
        <label className="block text-sm font-medium">Link de instalação do acesso remoto (opcional)
          <input value={installUrl} onChange={(e) => setInstallUrl(e.target.value)} maxLength={300} className={`${fieldClass} mt-1 w-full`} placeholder="https://acesso.exemplo.com/agentinvite?c=…" inputMode="url" autoComplete="off" />
          <span className="mt-1 block text-xs font-normal text-slate-600 dark:text-slate-300">O convite de agente criado no MeshCentral para o grupo desta empresa. Quem instala o equipamento abre este link.</span>
        </label>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </form>
    </FormDialog>
  );
}
