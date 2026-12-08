import { useState } from 'react';
import FormDialog from '../FormDialog';
import { createMonitorCompany, updateMonitorCompany } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { fieldClass, primaryButton, secondaryButton } from './ui';

// A company of the Monitoring module: only a name and a responsible person. It has no link with clients or users.
export default function CompanyDialog({ company, onClose, onDone }) {
  const [name, setName] = useState(company?.name || '');
  const [responsible, setResponsible] = useState(company?.responsible || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim()) { setError('Informe o nome da empresa.'); return; }
    setBusy(true); setError('');
    const payload = { name: name.trim(), responsible: responsible.trim() || null };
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
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </form>
    </FormDialog>
  );
}
