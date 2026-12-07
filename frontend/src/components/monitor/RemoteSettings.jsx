import { useEffect, useState } from 'react';
import { getMonitorRemoteSettings, saveMonitorRemoteSettings } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { validRemoteTemplate } from '../../utils/monitor';
import { cardClass, fieldClass, secondaryButton } from './ui';

// One URL template for every machine: the browser link of the remote tool, with {id} where the machine's ID goes.
export default function RemoteSettings() {
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    getMonitorRemoteSettings().then((s) => { if (!cancelled) { setValue(s.url_template || ''); setSaved(s.url_template || ''); } }).catch((e) => { if (!cancelled) setError(describeError(e, 'Não foi possível carregar o acesso remoto.')); });
    return () => { cancelled = true; };
  }, []);

  const save = async () => {
    if (!validRemoteTemplate(value)) { setError('Modelo inválido: use https, sem usuário e senha, com {id} uma única vez.'); setNotice(''); return; }
    setBusy(true); setError(''); setNotice('');
    try { const s = await saveMonitorRemoteSettings(value.trim()); setSaved(s.url_template || ''); setValue(s.url_template || ''); setNotice(s.url_template ? 'Modelo salvo.' : 'Link do navegador desligado.'); }
    catch (e) { setError(describeError(e, 'Não foi possível salvar o modelo.')); }
    finally { setBusy(false); }
  };

  return (
    <section aria-label="Acesso remoto" className={`${cardClass} space-y-2`}>
      <h2 className="text-base font-semibold">Acesso remoto</h2>
      <p className="text-sm text-slate-600 dark:text-slate-300">Modelo do link do navegador da sua ferramenta de acesso remoto. Escreva <code>{'{id}'}</code> onde entra o ID do equipamento. A forma do link depende da ferramenta: confira na documentação dela. Deixe vazio para desligar.</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 text-sm">Modelo de URL (https)<input value={value} onChange={(e) => setValue(e.target.value)} maxLength={300} autoComplete="off" spellCheck={false} className={`${fieldClass} mt-1 block w-full`} placeholder="https://acesso.exemplo.com/connect/{id}" /></label>
        <button type="button" className={secondaryButton} disabled={busy || saved === null || value.trim() === saved} onClick={save}>Salvar modelo</button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
    </section>
  );
}
