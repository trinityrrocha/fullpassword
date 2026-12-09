import { useState } from 'react';
import FormDialog from '../FormDialog';
import CopyRow from './CopyRow';
import { createMonitorInstallCode } from '../../services/monitorService';
import { describeError, formatDateTime } from '../../utils/spfbl';
import { CODE_VALIDITY, installCommand } from '../../utils/monitor';
import { fieldClass, primaryButton, secondaryButton } from './ui';

// "Adicionar agente": company + agent name -> a one-use installation code. The machine that installs with it arrives approved, in that
// company and already named. The code is shown once; the server keeps only its hash.
export default function AddAgentDialog({ companies, onClose, onDone }) {
  const [companyId, setCompanyId] = useState('');
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const [ttl, setTtl] = useState(10080);
  const [created, setCreated] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const company = companies.find((c) => c.id === companyId);
  const submit = async (event) => {
    event.preventDefault();
    if (!companyId) { setError('Escolha a empresa do agente.'); return; }
    if (!name.trim()) { setError('Informe o nome do agente.'); return; }
    setBusy(true); setError('');
    try {
      const data = await createMonitorInstallCode({ company_id: companyId, name: name.trim(), unit: unit.trim() || null, ttl_minutes: ttl });
      setCreated(data); onDone();
    } catch (e) { setError(describeError(e, 'Não foi possível gerar o código.')); }
    finally { setBusy(false); }
  };
  if (created) {
    return (
      <FormDialog title="Código de instalação gerado" description="Copie agora. O código não será exibido novamente." onClose={onClose} guardChanges={false}
        footer={<button type="button" className={primaryButton} onClick={onClose}>Já copiei</button>}>
        <div role="status" className="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950">
          <CopyRow label="Código de instalação (uso único)" value={created.code} testId="install-code" large />
          <CopyRow label="Comando de instalação (PowerShell como administrador)" value={installCommand(created.code)} testId="install-command" />
          <p className="text-sm">
            Vale para <strong>um único equipamento</strong> e expira em {formatDateTime(created.expires_at)}. O agente que se instalar com ele entra na empresa <strong>{company?.name || 'escolhida'}</strong>,
            com o nome <strong>{created.agent_name}</strong>, já aprovado. Para outro equipamento, gere outro código.
          </p>
        </div>
      </FormDialog>
    );
  }
  return (
    <FormDialog title="Adicionar agente" description="Gera um código de uso único para instalar o agente em um equipamento da empresa." onClose={onClose} busy={busy}
      footer={<><button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>Cancelar</button><button type="submit" form="monitor-add-agent" className={primaryButton} disabled={busy}>{busy ? 'Gerando…' : 'Gerar código'}</button></>}>
      <form id="monitor-add-agent" onSubmit={submit} className="space-y-3">
        <label className="block text-sm font-medium">Empresa
          <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={`${fieldClass} mt-1 w-full`}>
            <option value="">Selecione a empresa</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="block text-sm font-medium">Nome do agente
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={`${fieldClass} mt-1 w-full`} placeholder="Ex.: Caixa 1 - Matriz" autoComplete="off" />
        </label>
        <label className="block text-sm font-medium">Unidade (opcional)
          <input value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={120} className={`${fieldClass} mt-1 w-full`} placeholder="Ex.: Matriz, Filial 2" autoComplete="off" />
        </label>
        <label className="block text-sm font-medium">Validade do código
          <select value={ttl} onChange={(e) => setTtl(Number(e.target.value))} className={`${fieldClass} mt-1 w-full`}>
            {CODE_VALIDITY.map((v) => <option key={v.minutes} value={v.minutes}>{v.label}</option>)}
          </select>
        </label>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </form>
    </FormDialog>
  );
}
