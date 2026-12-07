import { useState } from 'react';
import FormDialog from '../FormDialog';
import { createMonitorProfile, duplicateMonitorProfile, listMonitorProfileAgents, setMonitorProfileActive, updateMonitorProfile } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { formatSettingsJson, parseSettingsJson } from '../../utils/monitor';
import { cardClass, fieldClass, primaryButton, secondaryButton, textareaClass } from './ui';

function ProfileDialog({ profile, onClose, onDone }) {
  const [name, setName] = useState(profile?.name || '');
  const [description, setDescription] = useState(profile?.description || '');
  const [settings, setSettings] = useState(formatSettingsJson(profile?.settings));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    const parsed = parseSettingsJson(settings);
    if (parsed.error) { setError(parsed.error); return; }
    setBusy(true); setError('');
    try {
      const payload = { name: name.trim(), description: description.trim() || null, settings: parsed.value };
      if (profile) await updateMonitorProfile(profile.id, payload); else await createMonitorProfile(payload);
      onDone();
    } catch (e) { setError(describeError(e, 'Não foi possível salvar o perfil.')); setBusy(false); }
  };
  return (
    <FormDialog title={profile ? 'Editar perfil' : 'Novo perfil'} onClose={onClose} busy={busy}
      footer={<><button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>Cancelar</button><button type="submit" form="monitor-profile" className={primaryButton} disabled={busy}>Salvar</button></>}>
      <form id="monitor-profile" onSubmit={submit} className="space-y-3">
        <label className="block text-sm font-medium">Nome<input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className={`${fieldClass} mt-1 w-full`} /></label>
        <label className="block text-sm font-medium">Descrição<input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} className={`${fieldClass} mt-1 w-full`} /></label>
        <label className="block text-sm font-medium">Parâmetros (JSON)
          <textarea value={settings} onChange={(e) => setSettings(e.target.value)} rows={10} spellCheck={false} className={`${textareaClass} mt-1 w-full`} placeholder='{"ping_interval": 10, "cpu_pct": 85}' />
        </label>
        <p className="text-xs text-slate-600 dark:text-slate-300">Parâmetros não informados usam o padrão do sistema. O servidor valida faixas e chaves desconhecidas.</p>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </form>
    </FormDialog>
  );
}

export default function ProfilesTab({ profiles, onChanged }) {
  const [editing, setEditing] = useState(undefined);
  const [using, setUsing] = useState(null);
  const [error, setError] = useState('');
  const run = async (fn) => { setError(''); try { await fn(); onChanged(); } catch (e) { setError(describeError(e, 'Não foi possível concluir a ação.')); } };
  const showAgents = async (p) => { setError(''); try { setUsing({ profile: p, agents: await listMonitorProfileAgents(p.id) }); } catch (e) { setError(describeError(e, 'Não foi possível listar os equipamentos.')); } };
  const duplicate = (p) => { const name = window.prompt('Nome do novo perfil', `${p.name} (cópia)`); if (name?.trim()) run(() => duplicateMonitorProfile(p.id, name.trim())); };
  const link = 'text-sm font-medium text-indigo-800 underline dark:text-indigo-300';
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-600 dark:text-slate-300">Perfis definem a frequência e os limites do monitoramento. Os três perfis padrão não podem ser editados; duplique para personalizar.</p>
        <button type="button" className={primaryButton} onClick={() => setEditing(null)}>Novo perfil</button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <ul className="space-y-2">
        {profiles.map((p) => (
          <li key={p.id} className={`${cardClass} flex flex-wrap items-center justify-between gap-2`}>
            <div>
              <p className="font-medium">{p.name}{p.builtin && <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-xs text-slate-800">Padrão do sistema</span>}{!p.active && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">Desativado</span>}</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">{p.description || 'Sem descrição'} · {p.agents} equipamento(s)</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <button type="button" className={link} onClick={() => showAgents(p)} aria-label={`Equipamentos do perfil ${p.name}`}>Equipamentos</button>
              <button type="button" className={link} onClick={() => duplicate(p)} aria-label={`Duplicar perfil ${p.name}`}>Duplicar</button>
              {!p.builtin && <button type="button" className={link} onClick={() => setEditing(p)} aria-label={`Editar perfil ${p.name}`}>Editar</button>}
              {!p.builtin && <button type="button" className={link} onClick={() => run(() => setMonitorProfileActive(p.id, !p.active))}>{p.active ? 'Desativar' : 'Ativar'}</button>}
            </div>
          </li>
        ))}
      </ul>
      {editing !== undefined && <ProfileDialog profile={editing} onClose={() => setEditing(undefined)} onDone={() => { setEditing(undefined); onChanged(); }} />}
      {using && (
        <FormDialog title={`Equipamentos: ${using.profile.name}`} onClose={() => setUsing(null)} guardChanges={false} footer={<button type="button" className={secondaryButton} onClick={() => setUsing(null)}>Fechar</button>}>
          {using.agents.length ? <ul className="text-sm">{using.agents.map((a) => <li key={a.id} className="py-1">{a.name}</li>)}</ul> : <p className="text-sm text-slate-600">Nenhum equipamento usa este perfil.</p>}
        </FormDialog>
      )}
    </div>
  );
}
