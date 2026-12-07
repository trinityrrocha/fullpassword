import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import MeshSessionDialog from './MeshSessionDialog';
import { getMonitorMeshSettings, getMonitorRemoteSettings, openMonitorMeshSession, setMonitorAgentMeshNode, setMonitorAgentRemote } from '../../services/monitorService';
import { describeError } from '../../utils/spfbl';
import { isMeshNodeId, isRemoteId, remoteLinks } from '../../utils/monitor';
import { cardClass, fieldClass, primaryButton, secondaryButton } from './ui';

// Remote access is done by another tool (RustDesk, CortenDesk, DWService...). Here the machine's ID in that tool is kept and its link is opened.
export default function RemoteAccess({ agent, onSaved }) {
  const [value, setValue] = useState(agent.remote_id || '');
  const [meshValue, setMeshValue] = useState(agent.mesh_node_id || '');
  const [meshCfg, setMeshCfg] = useState(null);
  const [session, setSession] = useState(null);
  const [template, setTemplate] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getMonitorRemoteSettings().then((s) => { if (!cancelled) setTemplate(s.url_template || ''); }).catch(() => { if (!cancelled) setTemplate(''); });
    getMonitorMeshSettings().then((m) => { if (!cancelled) setMeshCfg(m); }).catch(() => { if (!cancelled) setMeshCfg(null); });
    return () => { cancelled = true; };
  }, []);

  const cleaned = value.replace(/\s/g, '');
  const save = async () => {
    if (cleaned && !isRemoteId(cleaned)) { setError('ID inválido: use de 3 a 64 letras, números, ponto, traço ou sublinhado.'); return; }
    setBusy(true); setError('');
    try { await setMonitorAgentRemote(agent.id, cleaned); await onSaved(); }
    catch (e) { setError(describeError(e, 'Não foi possível salvar o ID de acesso remoto.')); }
    finally { setBusy(false); }
  };
  const meshCleaned = meshValue.trim();
  const saveMesh = async () => {
    if (meshCleaned && !isMeshNodeId(meshCleaned)) { setError('ID inválido: ele começa com node// e tem 64 caracteres, como o MeshCentral mostra.'); return; }
    setBusy(true); setError('');
    try { await setMonitorAgentMeshNode(agent.id, meshCleaned); await onSaved(); }
    catch (e) { setError(describeError(e, 'Não foi possível salvar o ID do MeshCentral.')); }
    finally { setBusy(false); }
  };
  // One click, one single-use login. With "embedded" on it opens here; otherwise in a new tab (no frame permission needed).
  const openSession = async (view, control) => {
    setBusy(true); setError('');
    try {
      const result = await openMonitorMeshSession(agent.id, view, control);
      if (result.embed) setSession(result);
      else window.open(result.url, '_blank', 'noopener,noreferrer');
    } catch (e) { setError(describeError(e, 'Não foi possível abrir a sessão remota.')); }
    finally { setBusy(false); }
  };
  const meshReady = Boolean(agent.mesh_node_id && meshCfg?.base_url && meshCfg?.key_configured);
  const links = remoteLinks(agent.remote_id, template);

  return (
    <section aria-label="Acesso remoto" className={`${cardClass} space-y-3`}>
      <h3 className="text-sm font-semibold">Acesso remoto</h3>
      <p className="text-sm text-slate-600 dark:text-slate-300">O FullPassword não faz acesso remoto. Informe o ID deste equipamento na ferramenta que você usa (RustDesk, CortenDesk, DWService…) para abrir a sessão a partir daqui.</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-sm">ID na ferramenta de acesso remoto<input value={value} onChange={(e) => setValue(e.target.value)} maxLength={70} autoComplete="off" spellCheck={false} className={`${fieldClass} mt-1 block w-56`} placeholder="Ex.: 123 456 789" /></label>
        <button type="button" className={secondaryButton} disabled={busy || cleaned === (agent.remote_id || '')} onClick={save}>Salvar ID</button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 text-sm">ID do dispositivo no MeshCentral<input value={meshValue} onChange={(e) => setMeshValue(e.target.value)} maxLength={80} autoComplete="off" spellCheck={false} className={`${fieldClass} mt-1 block w-full font-mono text-xs`} placeholder="node//…" /></label>
        <button type="button" className={secondaryButton} disabled={busy || meshCleaned === (agent.mesh_node_id || '')} onClick={saveMesh}>Salvar ID do MeshCentral</button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {meshReady && (
        <div className="space-y-1">
          <div className="flex flex-wrap gap-2">
            {meshCfg.user_view && <button type="button" className={secondaryButton} disabled={busy} onClick={() => openSession('desktop', false)}>Ver a tela</button>}
            {meshCfg.user_control && <button type="button" className={primaryButton} disabled={busy} onClick={() => openSession('desktop', true)}>Controlar a tela</button>}
            {meshCfg.user_control && <button type="button" className={secondaryButton} disabled={busy} onClick={() => openSession('terminal', true)}>Terminal</button>}
            {meshCfg.user_control && <button type="button" className={secondaryButton} disabled={busy} onClick={() => openSession('files', true)}>Arquivos</button>}
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">Cada sessão pede a sua senha e usa um acesso de uso único. {meshCfg.embed ? 'Abre nesta página.' : 'Abre em nova aba.'}</p>
        </div>
      )}
      {session && <MeshSessionDialog session={session} deviceName={agent.name} onClose={() => setSession(null)} />}
      {links.desktop && (
        <div className="flex flex-wrap gap-2">
          <a href={links.desktop} className={secondaryButton}><ExternalLink className="mr-1 h-4 w-4" aria-hidden="true" />Abrir no RustDesk</a>
          {links.browser
            ? <a href={links.browser} target="_blank" rel="noopener noreferrer" className={secondaryButton}><ExternalLink className="mr-1 h-4 w-4" aria-hidden="true" />Abrir no navegador</a>
            : <span className="self-center text-xs text-slate-600 dark:text-slate-300">Para abrir no navegador, configure o modelo de URL em Empresas.</span>}
        </div>
      )}
    </section>
  );
}
