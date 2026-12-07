import { useState } from 'react';
import FormDialog from '../FormDialog';
import { createMonitorInvite } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { installCommand, installLink } from '../../utils/monitor';
import { fieldClass, primaryButton, secondaryButton } from './ui';

function CopyRow({ label, value, testId }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); } catch { setCopied(false); } };
  return (
    <div>
      <p className="text-sm font-medium">{label}</p>
      <code data-testid={testId} className="mt-1 block break-all rounded bg-white p-2 text-xs text-slate-900">{value}</code>
      <button type="button" className={`${secondaryButton} mt-1`} onClick={copy}>{copied ? 'Copiado' : 'Copiar'}</button>
    </div>
  );
}

// Creates a shareable install link bound to a company (and optionally unit and profile). The link is shown once.
export default function LinkDialog({ company, companies, profiles, onClose, onDone }) {
  const active = profiles.filter((p) => p.active);
  const [companyId, setCompanyId] = useState(company?.id || '');
  const [unit, setUnit] = useState('');
  const [profileId, setProfileId] = useState('');
  const [ttl, setTtl] = useState(1440);
  const [maxUses, setMaxUses] = useState(1);
  const [autoApprove, setAutoApprove] = useState(false);
  const [created, setCreated] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    if (!companyId) { setError('Escolha a empresa do link.'); return; }
    setBusy(true); setError('');
    try {
      const data = await createMonitorInvite({ company_id: companyId, unit: unit.trim() || null, profile_id: profileId || null, ttl_minutes: ttl, max_uses: maxUses, auto_approve: autoApprove });
      setCreated(data); onDone();
    } catch (e) { setError(describeError(e, 'Não foi possível criar o link.')); }
    finally { setBusy(false); }
  };
  if (created) {
    return (
      <FormDialog title="Link de instalação criado" description="Copie agora. O código não será exibido novamente." onClose={onClose} guardChanges={false}
        footer={<button type="button" className={primaryButton} onClick={onClose}>Já copiei</button>}>
        <div role="status" className="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950">
          <CopyRow label="Link para compartilhar (não exige login)" value={installLink(created.token)} testId="install-link" />
          <CopyRow label="Comando de instalação (PowerShell como administrador)" value={installCommand(created.token)} testId="install-command" />
          <p className="text-sm">Quem tiver o link pode registrar equipamentos nesta empresa, no máximo {maxUses} equipamento(s). {autoApprove ? 'Os equipamentos entram aprovados automaticamente.' : 'Os equipamentos aguardam a sua aprovação.'}</p>
        </div>
      </FormDialog>
    );
  }
  return (
    <FormDialog title="Gerar link de instalação" description="O link vincula o agente à empresa. Não exige login de quem instala." onClose={onClose} busy={busy}
      footer={<><button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>Cancelar</button><button type="submit" form="monitor-link" className={primaryButton} disabled={busy}>{busy ? 'Gerando…' : 'Gerar link'}</button></>}>
      <form id="monitor-link" onSubmit={submit} className="space-y-3">
        <label className="block text-sm font-medium">Empresa
          <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} disabled={Boolean(company)} className={`${fieldClass} mt-1 w-full`}>
            <option value="">Selecione a empresa</option>
            {(company ? [company] : companies).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="block text-sm font-medium">Unidade (opcional)
          <input value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={120} className={`${fieldClass} mt-1 w-full`} placeholder="Ex.: Matriz, Filial 2" />
        </label>
        <label className="block text-sm font-medium">Perfil de monitoramento
          <select value={profileId} onChange={(e) => setProfileId(e.target.value)} className={`${fieldClass} mt-1 w-full`}>
            <option value="">Padrão</option>
            {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-3">
          <label className="text-sm font-medium">Validade (minutos)
            <input type="number" min={5} max={43200} value={ttl} onChange={(e) => setTtl(Number(e.target.value))} className={`${fieldClass} mt-1 block w-32`} />
          </label>
          <label className="text-sm font-medium">Máx. de equipamentos
            <input type="number" min={1} max={100} value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))} className={`${fieldClass} mt-1 block w-32`} />
          </label>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={autoApprove} onChange={(e) => setAutoApprove(e.target.checked)} className="mt-1" />
          <span><strong>Aprovar automaticamente</strong> — quem tiver o link entra sem a sua revisão. Deixe desmarcado, a menos que o link seja entregue só a quem você confia.</span>
        </label>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </form>
    </FormDialog>
  );
}
