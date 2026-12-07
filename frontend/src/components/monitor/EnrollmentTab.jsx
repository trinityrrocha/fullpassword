import { useEffect, useState } from 'react';
import { closeMonitorWindow, createMonitorInvite, getMonitorWindow, listMonitorInvites, openMonitorWindow, revokeMonitorInvite } from '../../services/monitorService';
import { describeError, formatDateTime } from '../../utils/spfbl';
import { INVITE_STATUS } from '../../utils/monitor';
import { cardClass, fieldClass, primaryButton, secondaryButton } from './ui';

// Two ways to let agents in: a short enrollment window (any agent that knows the server may ask) or one-use invites (token shown once).
export default function EnrollmentTab({ onChanged }) {
  const [win, setWin] = useState(null);
  const [invites, setInvites] = useState([]);
  const [tick, setTick] = useState(0);
  const [minutes, setMinutes] = useState(30);
  const [max, setMax] = useState(10);
  const [label, setLabel] = useState('');
  const [ttl, setTtl] = useState(1440);
  const [created, setCreated] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getMonitorWindow(), listMonitorInvites()])
      .then(([w, list]) => { if (!cancelled) { setWin(w); setInvites(list); } })
      .catch((e) => { if (!cancelled) setError(describeError(e, 'Não foi possível carregar a inscrição.')); });
    return () => { cancelled = true; };
  }, [tick]);

  const run = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); setTick((t) => t + 1); onChanged(); } catch (e) { setError(describeError(e, 'Não foi possível concluir a ação.')); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <section aria-label="Janela de inscrição" className={cardClass}>
        <h2 className="text-base font-semibold">Janela de inscrição</h2>
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">Enquanto aberta, novos equipamentos podem se registrar e ficam aguardando sua aprovação. Feche assim que terminar.</p>
        {win?.open ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="status" className="text-sm">Aberta até {formatDateTime(win.open_until)} · vagas restantes: {win.remaining}</p>
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => run(closeMonitorWindow)}>Fechar janela</button>
          </div>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm">Minutos (até 120)<input type="number" min={1} max={120} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className={`${fieldClass} mt-1 block w-28`} /></label>
            <label className="text-sm">Máx. de equipamentos (até 50)<input type="number" min={1} max={50} value={max} onChange={(e) => setMax(Number(e.target.value))} className={`${fieldClass} mt-1 block w-28`} /></label>
            <button type="button" className={primaryButton} disabled={busy} onClick={() => run(() => openMonitorWindow({ minutes, max }))}>Abrir janela</button>
          </div>
        )}
      </section>

      <section aria-label="Convites" className={cardClass}>
        <h2 className="text-base font-semibold">Convites de uso único</h2>
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">O código do convite é exibido uma única vez, ao criar. Entregue-o por um canal seguro.</p>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <label className="text-sm">Identificação<input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} className={`${fieldClass} mt-1 block w-56`} placeholder="Ex.: Servidor do cliente X" /></label>
          <label className="text-sm">Validade (minutos)<input type="number" min={5} max={10080} value={ttl} onChange={(e) => setTtl(Number(e.target.value))} className={`${fieldClass} mt-1 block w-32`} /></label>
          <button type="button" className={primaryButton} disabled={busy} onClick={() => run(async () => setCreated(await createMonitorInvite({ label: label.trim() || null, ttl_minutes: ttl })))}>Criar convite</button>
        </div>
        {created && (
          <div role="status" className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            <p className="font-medium">Copie o código agora. Ele não será exibido novamente.</p>
            <code data-testid="invite-token" className="mt-1 block break-all rounded bg-white p-2 text-xs text-slate-900">{created.token}</code>
            <button type="button" className={`${secondaryButton} mt-2`} onClick={() => setCreated(null)}>Já copiei</button>
          </div>
        )}
        {invites.length === 0 ? <p className="text-sm text-slate-600">Nenhum convite criado.</p> : (
          <ul className="divide-y divide-slate-200 text-sm dark:divide-slate-700">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span><strong>{i.label || 'Sem identificação'}</strong> · {INVITE_STATUS[i.status]} · expira {formatDateTime(i.expires_at)}</span>
                {i.status === 'active' && <button type="button" className="text-sm font-medium text-red-800 underline" disabled={busy} onClick={() => run(() => revokeMonitorInvite(i.id))} aria-label={`Revogar convite ${i.label || ''}`}>Revogar</button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
