import { useState } from 'react';
import FormDialog from '../FormDialog';
import { approveMonitorAgent } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { fieldClass, primaryButton, secondaryButton } from './ui';

// Approval: the Super Admin picks the client (required), the unit (optional) and the profile; the server enforces it all.
export default function ApproveDialog({ agent, companies, profiles, onClose, onDone }) {
  const active = profiles.filter((p) => p.active);
  const [companyId, setCompanyId] = useState(agent.company_id || '');
  const [unit, setUnit] = useState(agent.unit || '');
  const [profileId, setProfileId] = useState(agent.profile_id || active.find((p) => p.slug === 'padrao')?.id || active[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    if (!companyId) { setError('Escolha a empresa deste equipamento.'); return; }
    setBusy(true); setError('');
    try { await approveMonitorAgent(agent.id, { company_id: companyId, unit: unit.trim() || null, profile_id: profileId }); onDone(); }
    catch (e) { setError(describeError(e, 'Não foi possível aprovar o equipamento.')); setBusy(false); }
  };
  return (
    <FormDialog title="Aprovar equipamento" description={`${agent.name} · ${agent.os || 'sistema desconhecido'}`} onClose={onClose} busy={busy}
      footer={<><button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>Cancelar</button><button type="submit" form="monitor-approve" className={primaryButton} disabled={busy}>{busy ? 'Aprovando…' : 'Aprovar'}</button></>}>
      <form id="monitor-approve" onSubmit={submit} className="space-y-3">
        <label className="block text-sm font-medium">Empresa
          <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={`${fieldClass} mt-1 w-full`}>
            <option value="">Selecione a empresa</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="block text-sm font-medium">Unidade (opcional)
          <input value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={120} className={`${fieldClass} mt-1 w-full`} placeholder="Ex.: Matriz, Filial 2" />
        </label>
        <label className="block text-sm font-medium">Perfil de monitoramento
          <select value={profileId} onChange={(e) => setProfileId(e.target.value)} className={`${fieldClass} mt-1 w-full`}>
            {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </form>
    </FormDialog>
  );
}
