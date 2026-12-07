import { useEffect } from 'react';
import { MailSearch, Radar } from 'lucide-react';
import NotificationSender from './NotificationSender';
import { getUserNotifications } from '../../services/spfblService';
import { EMPTY_NOTIFICATIONS, describeError } from '../../utils/spfbl';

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
  const patch = (next) => { onChange({ ...value, ...next, dirty: true }); };
  const savedAny = value.saved.mailreport || value.saved.reputation;
  const blockedReason = !value.active ? 'Ative a conta do usuário para enviar.' : value.dirty ? 'Salve as alterações do usuário antes de enviar.' : !savedAny ? 'Ligue e salve ao menos uma notificação para poder enviar.' : '';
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
      <NotificationSender userId={userId} blockedReason={blockedReason} />
    </div>
  );
}
