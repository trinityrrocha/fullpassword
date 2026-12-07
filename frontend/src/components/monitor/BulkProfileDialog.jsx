import { useState } from 'react';
import FormDialog from '../FormDialog';
import { bulkMonitorProfile } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { fieldClass, primaryButton, secondaryButton } from './ui';

// Two steps: preview the impact (nothing changes), then confirm.
export default function BulkProfileDialog({ agentIds, profiles, onClose, onDone }) {
  const active = profiles.filter((p) => p.active);
  const [profileId, setProfileId] = useState(active[0]?.id || '');
  const [impact, setImpact] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const call = async (confirm) => {
    setBusy(true); setError('');
    try {
      const data = await bulkMonitorProfile({ profile_id: profileId, agent_ids: agentIds, confirm });
      if (confirm) onDone(); else { setImpact(data.impact); setBusy(false); }
    } catch (e) { setError(describeError(e, 'Não foi possível aplicar o perfil.')); setBusy(false); }
  };
  return (
    <FormDialog title="Alterar perfil em lote" description={`${agentIds.length} equipamento(s) selecionado(s)`} onClose={onClose} busy={busy}
      footer={<><button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>Cancelar</button>
        {impact ? <button type="button" className={primaryButton} disabled={busy || impact.eligible === 0} onClick={() => call(true)}>Confirmar alteração</button>
          : <button type="button" className={primaryButton} disabled={busy || !profileId} onClick={() => call(false)}>Ver impacto</button>}</>}>
      <div className="space-y-3">
        <label className="block text-sm font-medium">Novo perfil
          <select value={profileId} onChange={(e) => { setProfileId(e.target.value); setImpact(null); }} className={`${fieldClass} mt-1 w-full`}>
            {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {impact && (
          <div role="status" className="rounded-md bg-slate-100 p-3 text-sm dark:bg-slate-800">
            <p>Perfil <strong>{impact.profile}</strong>: {impact.eligible} equipamento(s) elegível(is), {impact.unchanged} já usam este perfil, {impact.refused.length} não serão alterados.</p>
            {impact.refused.length > 0 && <p className="mt-1 text-xs">Motivos: {[...new Set(impact.refused.map((r) => r.reason))].join(', ')}.</p>}
          </div>
        )}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </div>
    </FormDialog>
  );
}
