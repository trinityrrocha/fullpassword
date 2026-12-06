import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { getNotificationSettings, saveNotificationSettings } from '../../services/spfblService';
import { MAX_NOTIFICATION_TIMES, WEEKDAYS, describeError, validNotificationSettings } from '../../utils/spfbl';

const inputClass = 'min-h-10 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500';

// The global schedule of the e-mail notifications (Super Admin): the times of the daily report and the weekday and time of the weekly one,
// all in Brasília time. Who receives them is chosen per user, in Gestão de Equipe.
export default function NotificationSchedule() {
  const [form, setForm] = useState(null);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    getNotificationSettings()
      .then((settings) => { if (active) setForm({ times: settings.digest_times, day: String(settings.weekly_day), weeklyTime: settings.weekly_time }); })
      .catch((error) => { if (active) setMessage({ type: 'error', text: describeError(error, 'Não foi possível carregar os horários.') }); });
    return () => { active = false; };
  }, []);
  if (!form) return message.text ? <p role="alert" className="text-sm text-red-700">{message.text}</p> : <p role="status" className="text-sm text-slate-600">Carregando...</p>;
  const edit = (next) => { setMessage({ type: '', text: '' }); setForm({ ...form, ...next }); };
  const payload = { digest_times: form.times, weekly_day: Number(form.day), weekly_time: form.weeklyTime };
  const valid = validNotificationSettings(payload);
  const save = async (event) => {
    event.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    try {
      const saved = await saveNotificationSettings(payload);
      setForm({ times: saved.digest_times, day: String(saved.weekly_day), weeklyTime: saved.weekly_time });
      setMessage({ type: 'success', text: 'Horários salvos.' });
    } catch (error) { setMessage({ type: 'error', text: describeError(error, 'Não foi possível salvar os horários.') }); } finally { setSaving(false); }
  };
  return (
    <form onSubmit={save} className="space-y-5" aria-label="Horários das notificações">
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-slate-900">Resumo diário</legend>
        <p className="text-xs text-slate-600">Falhas no envio e bloqueios de remetentes que parecem válidos. Cada horário cobre o período desde o envio anterior; sem ocorrências, nada é enviado.</p>
        <ul className="space-y-2">
          {form.times.map((time, index) => (
            <li key={index} className="flex items-center gap-2">
              <label className="sr-only" htmlFor={`digest-time-${index}`}>Horário {index + 1}</label>
              <input id={`digest-time-${index}`} type="time" value={time} onChange={(event) => edit({ times: form.times.map((item, i) => (i === index ? event.target.value : item)) })} className={inputClass} />
              <button type="button" onClick={() => edit({ times: form.times.filter((_, i) => i !== index) })} disabled={form.times.length <= 1} aria-label={`Remover horário ${time}`} title="Remover horário"
                className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"><X className="h-4 w-4" aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => edit({ times: [...form.times, '12:00'] })} disabled={form.times.length >= MAX_NOTIFICATION_TIMES}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40"><Plus className="h-4 w-4" aria-hidden="true" />Adicionar horário</button>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-slate-900">Relatório semanal</legend>
        <p className="text-xs text-slate-600">Totais da semana com o detalhe em anexo (.txt). Cobre os 7 dias anteriores ao horário escolhido.</p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="weekly-day">Dia da semana</label>
          <select id="weekly-day" value={form.day} onChange={(event) => edit({ day: event.target.value })} className={inputClass}>{WEEKDAYS.map((name, index) => <option key={name} value={index}>{name}</option>)}</select>
          <label className="sr-only" htmlFor="weekly-time">Horário do relatório semanal</label>
          <input id="weekly-time" type="time" value={form.weeklyTime} onChange={(event) => edit({ weeklyTime: event.target.value })} className={inputClass} />
        </div>
      </fieldset>
      <p className="text-xs text-slate-600">Horário de Brasília. Quem recebe é escolhido em Gestão de Equipe, na aba Notificações de cada usuário.</p>
      {message.text && <p role={message.type === 'error' ? 'alert' : 'status'} className={`text-sm ${message.type === 'error' ? 'text-red-700' : 'text-green-700'}`}>{message.text}</p>}
      <div className="flex justify-end"><button type="submit" disabled={!valid || saving} className="min-h-10 rounded-md bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">{saving ? 'Salvando…' : 'Salvar horários'}</button></div>
    </form>
  );
}
