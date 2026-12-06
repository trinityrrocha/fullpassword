import { useEffect, useState } from 'react';
import { MailSearch, Radar, Send, CircleCheck, TriangleAlert } from 'lucide-react';
import { getUserNotifications, sendUserNotification } from '../../services/spfblService';
import { CUSTOM_PERIOD_DAYS, EMPTY_NOTIFICATIONS, NOTIFICATION_KINDS, describeError } from '../../utils/spfbl';

// One switch with its explanation; when the account cannot receive it, the card says why instead.
function Option({ id, icon: Icon, title, text, checked, disabled, why, onToggle }) {
  return (
    <label htmlFor={id} className={`flex items-start gap-3 rounded-md border p-3 ${disabled ? 'border-slate-200 bg-slate-50 opacity-80' : 'border-slate-200 bg-white'}`}>
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onToggle(event.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-sm font-medium text-slate-800"><Icon className="h-4 w-4 text-slate-500" aria-hidden="true" />{title}</span>
        <span className="mt-0.5 block text-xs text-slate-600">{disabled ? why : text}</span>
      </span>
    </label>
  );
}

// Notification switches of ONE account, edited inside the user dialog. The parent keeps the draft and saves it with the user; the manual
// send reads what is SAVED on the server, so it is blocked while there are unsaved changes.
export default function UserNotifications({ userId, value, onChange }) {
  const [kind, setKind] = useState(NOTIFICATION_KINDS[0].value);
  const [days, setDays] = useState(String(CUSTOM_PERIOD_DAYS[0]));
  const [status, setStatus] = useState({ type: '', text: '' });
  const [sending, setSending] = useState(false);
  useEffect(() => {
    let active = true;
    getUserNotifications(userId)
      .then((prefs) => { if (active) onChange({ loaded: true, mailreport: prefs.mailreport_enabled, reputation: prefs.reputation_enabled, canMailreport: prefs.can_mailreport, canReputation: prefs.can_reputation, active: prefs.active, saved: { mailreport: prefs.mailreport_enabled, reputation: prefs.reputation_enabled }, dirty: false, error: '' }); })
      .catch((error) => { if (active) onChange({ ...EMPTY_NOTIFICATIONS, error: describeError(error, 'Não foi possível carregar as notificações deste usuário.') }); });
    return () => { active = false; };
    // Loads once per dialog (and per target); the parent owns the draft afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (value.error) return <p role="alert" className="text-sm text-red-700">{value.error}</p>;
  if (!value.loaded) return <p role="status" className="text-sm text-slate-600">Carregando...</p>;
  const patch = (next) => { setStatus({ type: '', text: '' }); onChange({ ...value, ...next, dirty: true }); };
  const savedAny = value.saved.mailreport || value.saved.reputation;
  const blockedReason = !value.active ? 'Ative a conta do usuário para enviar.' : value.dirty ? 'Salve as alterações do usuário antes de enviar.' : !savedAny ? 'Ligue e salve ao menos uma notificação para poder enviar.' : '';
  const send = async () => {
    setSending(true); setStatus({ type: '', text: '' });
    try {
      const result = await sendUserNotification(userId, kind, Number(days));
      setStatus({ type: 'success', text: `Enviado para ${result.to_masked}.` });
    } catch (error) {
      setStatus({ type: 'error', text: describeError(error, 'Não foi possível enviar agora.') });
    } finally { setSending(false); }
  };
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Option id={`notif-mailreport-${userId}`} icon={MailSearch} title="E-mail Report" checked={value.mailreport} disabled={!value.canMailreport}
          why="O usuário precisa de acesso ao Mailreport (aba Mailreport) e a conta precisa estar ativa."
          text="Resumo diário nos horários agendados com falhas no envio e bloqueios de remetentes que parecem válidos, e um relatório geral toda semana." onToggle={(checked) => patch({ mailreport: checked })} />
        <Option id={`notif-reputation-${userId}`} icon={Radar} title="Reputação do domínio" checked={value.reputation} disabled={!value.canReputation}
          why="O usuário precisa de acesso ao Domain Manager (aba Domain Manager) e a conta precisa estar ativa."
          text="Lista, no mesmo resumo, os domínios dele com a reputação de cada um: lista de bloqueio, SPF, DKIM e DMARC." onToggle={(checked) => patch({ reputation: checked })} />
      </div>
      <div className="rounded-md bg-slate-50 p-3">
        <p className="text-sm font-medium text-slate-800">Enviar agora</p>
        <p className="mt-0.5 text-xs text-slate-600">Envia na hora, para o e-mail do usuário, o mesmo relatório que o agendamento enviaria.</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`notif-kind-${userId}`}>Tipo de relatório</label>
          <select id={`notif-kind-${userId}`} value={kind} onChange={(event) => { setKind(event.target.value); setStatus({ type: '', text: '' }); }} className="min-h-10 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500">
            {NOTIFICATION_KINDS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
          {kind === 'custom' && (
            <>
              <label className="sr-only" htmlFor={`notif-days-${userId}`}>Período do relatório</label>
              <select id={`notif-days-${userId}`} value={days} onChange={(event) => { setDays(event.target.value); setStatus({ type: '', text: '' }); }} className="min-h-10 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500">
                {CUSTOM_PERIOD_DAYS.map((count) => <option key={count} value={count}>{count} dias</option>)}
              </select>
            </>
          )}
          <button type="button" onClick={send} disabled={Boolean(blockedReason) || sending} className="inline-flex min-h-10 items-center gap-1.5 rounded-md bg-indigo-600 px-3 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-50">
            <Send className="h-4 w-4" aria-hidden="true" />{sending ? 'Enviando…' : 'Enviar'}
          </button>
        </div>
        {kind === 'custom' && <p className="mt-2 text-xs text-slate-600">Relatório geral com os totais e o detalhe em anexo (.txt), igual ao semanal, dos últimos {days} dias.</p>}
        {blockedReason && <p className="mt-2 text-xs text-slate-600">{blockedReason}</p>}
        {status.text && <p role={status.type === 'error' ? 'alert' : 'status'} className={`mt-2 flex items-center gap-1.5 text-sm ${status.type === 'error' ? 'text-red-700' : 'text-green-700'}`}>{status.type === 'error' ? <TriangleAlert className="h-4 w-4" aria-hidden="true" /> : <CircleCheck className="h-4 w-4" aria-hidden="true" />}{status.text}</p>}
      </div>
    </div>
  );
}
