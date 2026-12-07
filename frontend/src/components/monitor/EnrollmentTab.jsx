import { useEffect, useState } from 'react';
import { closeMonitorWindow, getMonitorWindow, listMonitorInvites, openMonitorWindow, revokeMonitorInvite } from '../../services/monitorService';
import { describeError, formatDateTime } from '../../utils/spfbl';
import { INVITE_STATUS } from '../../utils/monitor';
import LinkDialog from './LinkDialog';
import { cardClass, fieldClass, primaryButton, secondaryButton } from './ui';

// Two ways to let agents in: a short enrollment window (any agent that knows the server may ask) or shareable install links bound to a company.
export default function EnrollmentTab({ companies, profiles, onChanged }) {
  const [win, setWin] = useState(null);
  const [invites, setInvites] = useState([]);
  const [tick, setTick] = useState(0);
  const [minutes, setMinutes] = useState(30);
  const [max, setMax] = useState(10);
  const [error, setError] = useState('');
  const [linking, setLinking] = useState(false);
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

      <section aria-label="Links de instalação" className={cardClass}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">Links de instalação</h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">Cada link vincula o agente a uma empresa e pode ser compartilhado sem login. O código aparece uma única vez, ao gerar.</p>
          </div>
          <button type="button" className={primaryButton} disabled={companies.length === 0} onClick={() => setLinking(true)}>Gerar link</button>
        </div>
        {companies.length === 0 && <p className="mb-2 text-sm text-slate-600">Cadastre uma empresa na aba Empresas para gerar links.</p>}
        {invites.length === 0 ? <p className="text-sm text-slate-600">Nenhum link criado.</p> : (
          <ul className="divide-y divide-slate-200 text-sm dark:divide-slate-700">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <strong>{i.company_name || i.label || 'Sem empresa'}</strong>{i.unit ? ` · ${i.unit}` : ''} · {INVITE_STATUS[i.status]} · {i.uses}/{i.max_uses} usos{i.auto_approve ? ' · aprovação automática' : ''} · expira {formatDateTime(i.expires_at)}
                </span>
                {i.status === 'active' && <button type="button" className="text-sm font-medium text-red-800 underline" disabled={busy} onClick={() => run(() => revokeMonitorInvite(i.id))} aria-label={`Revogar link ${i.company_name || i.label || ''}`}>Revogar</button>}
              </li>
            ))}
          </ul>
        )}
      </section>
      {linking && <LinkDialog companies={companies} profiles={profiles} onClose={() => setLinking(false)} onDone={() => { setTick((t) => t + 1); onChanged(); }} />}
    </div>
  );
}
