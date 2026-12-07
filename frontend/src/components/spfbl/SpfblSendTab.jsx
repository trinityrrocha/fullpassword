import { useEffect, useMemo, useState } from 'react';
import { getUserNotifications } from '../../services/spfblService';
import { describeError } from '../../utils/spfbl';
import NotificationSender from './NotificationSender';

function DomainList({ title, domains, empty }) {
  return (
    <div className="min-w-0">
      <p className="text-sm font-medium text-slate-800">{title}</p>
      {domains.length === 0
        ? <p className="mt-1 text-xs text-slate-600">{empty}</p>
        : <ul className="mt-1 flex flex-wrap gap-1.5">{domains.map((name) => <li key={name} className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-800">{name}</li>)}</ul>}
    </div>
  );
}

// "Envio de relatórios": the Super Admin picks an account and the report; the domains that account receives are shown first.
export default function SpfblSendTab({ users = [] }) {
  const [userId, setUserId] = useState('');
  const [loaded, setLoaded] = useState({ id: '', prefs: null, error: '' });
  const sorted = useMemo(() => [...users].sort((a, b) => String(a.name || a.email).localeCompare(String(b.name || b.email), 'pt-BR')), [users]);
  useEffect(() => {
    if (!userId) return undefined;
    let active = true;
    getUserNotifications(userId)
      .then((data) => { if (active) setLoaded({ id: userId, prefs: data, error: '' }); })
      .catch((failure) => { if (active) setLoaded({ id: userId, prefs: null, error: describeError(failure, 'Não foi possível carregar os dados deste usuário.') }); });
    return () => { active = false; };
  }, [userId]);
  // Only what was loaded for the CURRENT selection is shown; a stale answer for a previous user never is.
  const current = loaded.id === userId ? loaded : { prefs: null, error: '' };
  const prefs = userId ? current.prefs : null;
  const error = userId ? current.error : '';
  const savedAny = prefs ? prefs.mailreport_enabled || prefs.reputation_enabled : false;
  const blockedReason = !prefs ? '' : !prefs.active ? 'A conta do usuário está inativa.' : !savedAny ? 'Ligue e salve ao menos uma notificação do usuário (Gestão de Equipe > Notificações) para poder enviar.' : '';
  return (
    <section aria-labelledby="send-title" className="space-y-4 rounded-md border border-slate-200 bg-white p-4">
      <div>
        <h2 id="send-title" className="text-base font-semibold text-slate-900">Envio de relatórios</h2>
        <p className="mt-0.5 text-xs text-slate-600">Escolha o usuário para ver quais domínios ele recebe e envie o relatório na hora, para o e-mail dele.</p>
      </div>
      <div>
        <label htmlFor="send-user" className="text-sm font-medium text-slate-800">Usuário</label>
        <select id="send-user" value={userId} onChange={(event) => setUserId(event.target.value)} className="mt-1 block min-h-10 w-full max-w-md rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500">
          <option value="">Selecione um usuário</option>
          {sorted.map((item) => <option key={item.id} value={item.id}>{item.name ? `${item.name} (${item.email})` : item.email}{item.is_active === false ? ' — inativo' : ''}</option>)}
        </select>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {userId && !prefs && !error && <p role="status" className="text-sm text-slate-600">Carregando...</p>}
      {prefs && (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <DomainList title={`Domínios do Mail Report (${prefs.mailreport_domains.length})`} domains={prefs.mailreport_domains} empty="Este usuário não tem domínios do Mail Report." />
            <DomainList title={`Domínios com reputação (${prefs.reputation_domains.length})`} domains={prefs.reputation_domains} empty="Este usuário não tem domínios do Domain Manager." />
          </div>
          <p className="text-xs text-slate-600">
            Notificações salvas: E-mail Report {prefs.mailreport_enabled ? 'ligado' : 'desligado'}; Reputação do domínio {prefs.reputation_enabled ? 'ligada' : 'desligada'}.
          </p>
          <NotificationSender key={userId} userId={userId} blockedReason={blockedReason} />
        </div>
      )}
    </section>
  );
}
