import { useCallback, useEffect, useState } from 'react';
import FormDialog from '../FormDialog';
import StatusBadge from './StatusBadge';
import TelemetryPanel from './TelemetryPanel';
import RemoteAccess from './RemoteAccess';
import { getMonitorAgent, monitorAgentAction, renameMonitorAgent, linkMonitorAgent, setMonitorAgentProfile, setMonitorAgentOverrides, removeMonitorAgent } from '../../services/monitorService';
import { describeError, formatDateTime } from '../../utils/spfbl';
import { eventLabel, formatSettingsJson, parseSettingsJson } from '../../utils/monitor';
import { cardClass, dangerButton, fieldClass, primaryButton, secondaryButton, textareaClass } from './ui';

const APPLY_LABELS = { waiting: 'Aguardando o agente', applying: 'Aplicando', applied: 'Aplicada', rejected: 'Rejeitada pelo agente', failed: 'Falhou no agente' };
const Field = ({ label, children }) => <div><dt className="text-xs text-slate-500">{label}</dt><dd className="text-sm text-slate-900 dark:text-slate-100">{children || '—'}</dd></div>;

// Everything about one agent: summary, desired-vs-applied configuration, history and the actions allowed in its current state.
export default function AgentDetail({ agentId, companies, profiles, onClose, onChanged, onApprove }) {
  const [agent, setAgent] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState('');
  const [name, setName] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [unit, setUnit] = useState('');
  const [profileId, setProfileId] = useState('');
  const [overridesText, setOverridesText] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await getMonitorAgent(agentId);
      setAgent(data); setName(data.display_name || ''); setCompanyId(data.company_id || ''); setUnit(data.unit || ''); setProfileId(data.profile_id || '');
      setOverridesText(formatSettingsJson(data.overrides)); setError('');
    } catch (e) { setError(describeError(e, 'Não foi possível carregar o equipamento.')); }
  }, [agentId]);
  useEffect(() => { let cancelled = false; getMonitorAgent(agentId).then((data) => { if (cancelled) return; setAgent(data); setName(data.display_name || ''); setCompanyId(data.company_id || ''); setUnit(data.unit || ''); setProfileId(data.profile_id || ''); setOverridesText(formatSettingsJson(data.overrides)); }).catch((e) => { if (!cancelled) setError(describeError(e, 'Não foi possível carregar o equipamento.')); }); return () => { cancelled = true; }; }, [agentId]);

  const run = async (fn, done) => {
    setBusy(true); setError(''); setNotice('');
    try { await fn(); setConfirming(''); setNotice(done); onChanged(); await load(); }
    catch (e) { setError(describeError(e, 'Não foi possível concluir a ação.')); }
    finally { setBusy(false); }
  };
  const saveOverrides = () => {
    const parsed = parseSettingsJson(overridesText);
    if (parsed.error) { setError(parsed.error); return; }
    run(() => setMonitorAgentOverrides(agent.id, parsed.value), 'Configuração do equipamento salva.');
  };
  const confirmable = (key, label, action, done, danger = true) => confirming === key
    ? <button type="button" className={dangerButton} disabled={busy} onClick={() => run(action, done)}>Confirmar: {label}</button>
    : <button type="button" className={danger ? dangerButton : secondaryButton} disabled={busy} onClick={() => setConfirming(key)}>{label}</button>;

  const managed = agent && ['approved', 'suspended'].includes(agent.state);
  return (
    <FormDialog title={agent?.name || 'Equipamento'} description="Detalhes do agente de monitoramento" onClose={onClose} busy={busy} guardChanges={false} size="xl"
      footer={<button type="button" className={secondaryButton} onClick={onClose}>Fechar</button>}>
      {!agent && !error && <p className="text-sm text-slate-600">Carregando…</p>}
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mb-3 text-sm text-emerald-800">{notice}</p>}
      {agent && (
        <div className="space-y-4">
          <section aria-label="Resumo" className={cardClass}>
            <div className="mb-3 flex items-center gap-2"><h3 className="text-sm font-semibold">Resumo</h3><StatusBadge agent={agent} /></div>
            <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
              <Field label="Hostname">{agent.hostname}</Field>
              <Field label="Sistema">{[agent.os, agent.os_version].filter(Boolean).join(' ')}</Field>
              <Field label="Versão do agente">{agent.agent_version}</Field>
              <Field label="Empresa">{agent.company_name}</Field>
              <Field label="Unidade">{agent.unit}</Field>
              <Field label="Perfil">{agent.profile_name}</Field>
              <Field label="IPs locais">{(agent.local_ips || []).join(', ')}</Field>
              <Field label="IP observado pelo servidor">{agent.observed_ip}</Field>
              <Field label="Última comunicação">{formatDateTime(agent.last_seen_at)}</Field>
              <Field label="Impressão digital da chave"><span className="break-all font-mono text-xs">{agent.key_fingerprint}</span></Field>
              <Field label="Cadastrado em">{formatDateTime(agent.created_at)}</Field>
              <Field label="Aprovado em">{formatDateTime(agent.approved_at)}</Field>
            </dl>
            {agent.duplicate_flag && <p role="alert" className="mt-3 text-sm text-red-800">Identidade duplicada: dois equipamentos usam esta mesma chave. O agente foi suspenso até a revisão.</p>}
          </section>

          <section aria-label="Internet e hardware" className={cardClass}>
            <h3 className="mb-1 text-sm font-semibold">Internet e hardware</h3>
            {agent.state === 'approved' || agent.state === 'suspended'
              ? <TelemetryPanel agentId={agent.id} />
              : <p className="text-sm text-slate-600 dark:text-slate-300">As leituras começam depois que o equipamento é aprovado.</p>}
          </section>

          {managed && <RemoteAccess key={`${agent.remote_id || ''}|${agent.mesh_node_id || ''}`} agent={agent} onSaved={async () => { onChanged(); await load(); }} />}

          {agent.state === 'pending' && (
            <div className="flex gap-2">
              <button type="button" className={primaryButton} onClick={() => onApprove(agent)}>Aprovar…</button>
              {confirmable('reject', 'Rejeitar', () => monitorAgentAction(agent.id, 'reject'), 'Equipamento rejeitado.')}
            </div>
          )}

          {managed && (
            <section aria-label="Gerenciamento" className={`${cardClass} space-y-4`}>
              <h3 className="text-sm font-semibold">Gerenciamento</h3>
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-sm">Nome de exibição<input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={`${fieldClass} mt-1 block w-64`} /></label>
                <button type="button" className={secondaryButton} disabled={busy || !name.trim()} onClick={() => run(() => renameMonitorAgent(agent.id, name), 'Nome salvo.')}>Salvar nome</button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-sm">Empresa
                  <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={`${fieldClass} mt-1 block w-56`}>
                    <option value="">Sem vínculo</option>
                    {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </label>
                <label className="text-sm">Unidade<input value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={120} className={`${fieldClass} mt-1 block w-48`} /></label>
                <button type="button" className={secondaryButton} disabled={busy} onClick={() => run(() => linkMonitorAgent(agent.id, { company_id: companyId || null, unit: unit.trim() || null }), 'Vínculo salvo.')}>Salvar vínculo</button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-sm">Perfil
                  <select value={profileId} onChange={(e) => setProfileId(e.target.value)} className={`${fieldClass} mt-1 block w-56`}>
                    {profiles.filter((p) => p.active || p.id === agent.profile_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                <button type="button" className={secondaryButton} disabled={busy || !profileId || profileId === agent.profile_id} onClick={() => run(() => setMonitorAgentProfile(agent.id, profileId), 'Perfil alterado.')}>Alterar perfil</button>
              </div>
              <div>
                <label className="block text-sm">Ajustes só deste equipamento (JSON, opcional)
                  <textarea value={overridesText} onChange={(e) => setOverridesText(e.target.value)} rows={4} spellCheck={false} className={`${textareaClass} mt-1 block w-full`} placeholder='{"ping_interval": 5}' />
                </label>
                <button type="button" className={`${secondaryButton} mt-2`} disabled={busy} onClick={saveOverrides}>Salvar ajustes</button>
              </div>
              <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-3 dark:border-slate-700">
                {agent.state === 'approved'
                  ? confirmable('suspend', 'Suspender', () => monitorAgentAction(agent.id, 'suspend'), 'Equipamento suspenso.', false)
                  : <button type="button" className={secondaryButton} disabled={busy} onClick={() => run(() => monitorAgentAction(agent.id, 'resume'), 'Equipamento reativado.')}>Reativar</button>}
                {confirmable('revoke', 'Revogar', () => monitorAgentAction(agent.id, 'revoke'), 'Equipamento revogado.')}
              </div>
            </section>
          )}

          {['revoked', 'rejected'].includes(agent.state) && (
            <div>{confirmable('remove', 'Remover do painel', async () => { await removeMonitorAgent(agent.id); onChanged(); onClose(); }, 'Equipamento removido.')}</div>
          )}

          <section aria-label="Configuração" className={cardClass}>
            <h3 className="mb-2 text-sm font-semibold">Configuração</h3>
            <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
              <Field label="Revisão desejada">{String(agent.config_revision)}</Field>
              <Field label="Revisão aplicada">{agent.applied_revision === null || agent.applied_revision === undefined ? '' : String(agent.applied_revision)}</Field>
              <Field label="Situação">{APPLY_LABELS[agent.apply_state] || agent.apply_state}</Field>
            </dl>
            {agent.apply_error && <p className="mt-2 text-sm text-red-800">Erro informado pelo agente: {agent.apply_error}</p>}
            {agent.effective_config && <details className="mt-3"><summary className="cursor-pointer text-sm text-indigo-800 dark:text-indigo-300">Configuração efetiva</summary><pre className="mt-2 max-h-64 overflow-auto rounded bg-slate-100 p-2 text-xs dark:bg-slate-800">{JSON.stringify(agent.effective_config, null, 2)}</pre></details>}
          </section>

          <section aria-label="Histórico" className={cardClass}>
            <h3 className="mb-2 text-sm font-semibold">Histórico</h3>
            {agent.events?.length ? (
              <ul className="divide-y divide-slate-200 text-sm dark:divide-slate-700">
                {agent.events.map((ev) => <li key={ev.id} className="flex justify-between gap-3 py-1.5"><span>{eventLabel(ev.kind)}</span><span className="text-xs text-slate-500">{formatDateTime(ev.created_at)}</span></li>)}
              </ul>
            ) : <p className="text-sm text-slate-600">Sem eventos.</p>}
          </section>
        </div>
      )}
    </FormDialog>
  );
}
