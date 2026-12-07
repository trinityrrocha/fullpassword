import { useState } from 'react';
import { Send, CircleCheck, TriangleAlert } from 'lucide-react';
import { sendUserNotification } from '../../services/spfblService';
import { CUSTOM_PERIOD_DAYS, NOTIFICATION_KINDS, describeError } from '../../utils/spfbl';

// "Enviar agora": the report type (and period) select plus the Send button, shared by the user dialog and the Mail Report send tab.
// Changing these controls is not an edit of the form they sit in, hence data-ignore-dirty.
export default function NotificationSender({ userId, blockedReason = '' }) {
  const [kind, setKind] = useState(NOTIFICATION_KINDS[0].value);
  const [days, setDays] = useState(String(CUSTOM_PERIOD_DAYS[0]));
  const [status, setStatus] = useState({ type: '', text: '' });
  const [sending, setSending] = useState(false);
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
    <div data-ignore-dirty className="rounded-md bg-slate-50 p-3">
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
      {kind === 'custom' && <p className="mt-2 text-xs text-slate-600">Mesmo resumo de falhas de envio e bloqueados do diário, dos últimos {days} dias.</p>}
      {blockedReason && <p className="mt-2 text-xs text-slate-600">{blockedReason}</p>}
      {status.text && <p role={status.type === 'error' ? 'alert' : 'status'} className={`mt-2 flex items-center gap-1.5 text-sm ${status.type === 'error' ? 'text-red-700' : 'text-green-700'}`}>{status.type === 'error' ? <TriangleAlert className="h-4 w-4" aria-hidden="true" /> : <CircleCheck className="h-4 w-4" aria-hidden="true" />}{status.text}</p>}
    </div>
  );
}
