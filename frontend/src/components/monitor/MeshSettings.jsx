import { useEffect, useState } from 'react';
import { getMonitorMeshSettings, saveMonitorMeshSettings, testMonitorMesh } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { isMeshBaseUrl, isMeshKey } from '../../utils/monitor';
import { cardClass, fieldClass, primaryButton, secondaryButton } from './ui';

const EMPTY = { base_url: '', domain: '', user_view: '', user_control: '', token_minutes: 5, embed: false };

// The MeshCentral that shows the remote screen. The login-token key is write-only: it is never shown again, only whether it is set and a fingerprint.
export default function MeshSettings() {
  const [form, setForm] = useState(EMPTY);
  const [saved, setSaved] = useState(null);
  const [newKey, setNewKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [probe, setProbe] = useState(null);

  useEffect(() => {
    let cancelled = false;
    getMonitorMeshSettings()
      .then((s) => { if (!cancelled) { setSaved(s); setForm({ base_url: s.base_url || '', domain: s.domain || '', user_view: s.user_view || '', user_control: s.user_control || '', token_minutes: s.token_minutes, embed: s.embed }); } })
      .catch((e) => { if (!cancelled) setError(describeError(e, 'Não foi possível carregar a configuração do MeshCentral.')); });
    return () => { cancelled = true; };
  }, []);

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const save = async (extra = {}) => {
    if (!isMeshBaseUrl(form.base_url)) { setError('Endereço inválido: use https e um nome de host, sem IP, usuário, senha ou caminho.'); return; }
    if (newKey.trim() && !isMeshKey(newKey)) { setError('Chave inválida: são 160 caracteres hexadecimais (80 bytes).'); return; }
    setBusy(true); setError(''); setNotice(''); setProbe(null);
    const payload = { base_url: form.base_url.trim(), domain: form.domain.trim(), user_view: form.user_view.trim(), user_control: form.user_control.trim(), token_minutes: Number(form.token_minutes), embed: form.embed, ...extra };
    if (newKey.trim()) payload.login_key = newKey.trim();
    try { const s = await saveMonitorMeshSettings(payload); setSaved(s); setNewKey(''); setNotice('Configuração do MeshCentral salva.'); }
    catch (e) { setError(describeError(e, 'Não foi possível salvar a configuração do MeshCentral.')); }
    finally { setBusy(false); }
  };
  const test = async () => {
    setBusy(true); setError(''); setNotice(''); setProbe(null);
    try { setProbe(await testMonitorMesh()); } catch (e) { setError(describeError(e, 'Não foi possível testar a conexão.')); } finally { setBusy(false); }
  };

  return (
    <section aria-label="MeshCentral" className={`${cardClass} space-y-3`}>
      <h2 className="text-base font-semibold">MeshCentral (acesso remoto na tela)</h2>
      <p className="text-sm text-slate-600 dark:text-slate-300">O FullPassword não faz acesso remoto: ele abre a tela do MeshCentral, que roda em outro servidor, num subdomínio do mesmo domínio deste painel. A chave de token pode personificar usuários do MeshCentral, por isso fica cifrada, nunca é exibida e alterar estes dados pede a sua senha.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm sm:col-span-2">Endereço do MeshCentral (https)<input value={form.base_url} onChange={(e) => set('base_url', e.target.value)} maxLength={200} autoComplete="off" spellCheck={false} className={`${fieldClass} mt-1 block w-full`} placeholder="https://acesso.exemplo.com" /></label>
        <label className="text-sm sm:col-span-2">Chave de token (160 caracteres hexadecimais)
          <input type="password" value={newKey} onChange={(e) => setNewKey(e.target.value)} maxLength={200} autoComplete="new-password" spellCheck={false} className={`${fieldClass} mt-1 block w-full font-mono`} placeholder={saved?.key_configured ? `Configurada (impressão ${saved.key_fingerprint}). Preencha só para trocar.` : 'Cole a chave configurada no MeshCentral'} />
        </label>
        <label className="text-sm">Usuário do MeshCentral só para ver a tela<input value={form.user_view} onChange={(e) => set('user_view', e.target.value)} maxLength={64} autoComplete="off" className={`${fieldClass} mt-1 block w-full`} /></label>
        <label className="text-sm">Usuário do MeshCentral com controle total<input value={form.user_control} onChange={(e) => set('user_control', e.target.value)} maxLength={64} autoComplete="off" className={`${fieldClass} mt-1 block w-full`} /></label>
        <label className="text-sm">Domínio do MeshCentral (vazio é o padrão)<input value={form.domain} onChange={(e) => set('domain', e.target.value)} maxLength={32} autoComplete="off" className={`${fieldClass} mt-1 block w-full`} /></label>
        <label className="text-sm">Validade do token (minutos, de 1 a 30)<input type="number" min={1} max={30} value={form.token_minutes} onChange={(e) => set('token_minutes', e.target.value)} className={`${fieldClass} mt-1 block w-28`} /></label>
      </div>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={form.embed} onChange={(e) => set('embed', e.target.checked)} className="mt-1" /><span>Permitir abrir <strong>dentro desta página</strong>. Só ative depois de liberar o endereço do MeshCentral em <code>frame-src</code> na política de conteúdo do nginx deste painel (veja a documentação). Sem isso, use &quot;nova aba&quot;.</span></label>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
      {probe && <p role="status" className={`text-sm ${probe.ok ? 'text-emerald-800' : 'text-red-700'}`}>{probe.ok ? `O MeshCentral respondeu (${probe.ms} ms).` : 'O MeshCentral não respondeu como esperado. Confira o endereço, o certificado e se o servidor aceita conexões deste painel.'}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primaryButton} disabled={busy || saved === null} onClick={() => save()}>Salvar</button>
        <button type="button" className={secondaryButton} disabled={busy || !saved?.base_url} onClick={test}>Testar conexão</button>
        {saved?.key_configured && <button type="button" className={secondaryButton} disabled={busy} onClick={() => save({ clear_key: true })}>Remover a chave</button>}
      </div>
    </section>
  );
}
