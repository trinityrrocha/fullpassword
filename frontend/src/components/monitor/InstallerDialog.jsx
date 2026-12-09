import { useEffect, useState } from 'react';
import FormDialog from '../FormDialog';
import { deleteMonitorInstaller, getMonitorInstaller, uploadMonitorInstaller } from '../../services/monitorService';
import { describeError, formatDateTime } from '../../utils/spfbl';
import { formatBytes } from '../../utils/monitor';
import { InstallerButton, InstallerDetails } from './InstallerDownload';
import { fieldClass, primaryButton, secondaryButton } from './ui';

const MAX_BYTES = 40 * 1024 * 1024;
const versionOf = (name) => (/(\d{1,4}\.\d{1,4}\.\d{1,4})/.exec(name || '') || [])[1] || '';

// The Super Admin hands the panel the installer (MSI) of the agent. It is kept by the server and offered for download; the server checks the
// shape and the SHA-256 but not the digital signature, and says so.
export default function InstallerDialog({ onClose, onChanged }) {
  const [info, setInfo] = useState(null);
  const [file, setFile] = useState(null);
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    getMonitorInstaller().then((data) => { if (alive) setInfo(data); }).catch((e) => { if (alive) setError(describeError(e, 'Não foi possível consultar o instalador.')); });
    return () => { alive = false; };
  }, [tick]);
  const pick = (event) => {
    const chosen = event.target.files?.[0] || null;
    setFile(chosen); setError(''); setMessage('');
    if (chosen && !version) setVersion(versionOf(chosen.name));
  };
  const submit = async (event) => {
    event.preventDefault();
    if (!file) { setError('Escolha o arquivo do instalador (.msi).'); return; }
    if (!/\.msi$/i.test(file.name)) { setError('O arquivo precisa ser um instalador .msi.'); return; }
    if (file.size > MAX_BYTES) { setError('O instalador excede 40 MB.'); return; }
    if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version.trim())) { setError('Informe a versão no formato 1.2.3.'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      await uploadMonitorInstaller(file, version.trim());
      setMessage(`Instalador ${version.trim()} enviado.`); setFile(null); setVersion(''); event.target.reset();
      setTick((n) => n + 1); onChanged?.();
    } catch (e) { setError(describeError(e, 'Não foi possível enviar o instalador.')); }
    finally { setBusy(false); }
  };
  const remove = async (id) => {
    setBusy(true); setError(''); setMessage('');
    try { await deleteMonitorInstaller(id); setMessage('Instalador removido.'); setTick((n) => n + 1); onChanged?.(); }
    catch (e) { setError(describeError(e, 'Não foi possível remover o instalador.')); }
    finally { setBusy(false); }
  };
  return (
    <FormDialog title="Instalador do agente" description="O MSI que os clientes executam para instalar o agente. Envie aqui o arquivo, ou use o da release publicada." onClose={onClose} busy={busy}
      footer={<><button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>Fechar</button><button type="submit" form="monitor-installer-upload" className={primaryButton} disabled={busy || !file}>{busy ? 'Enviando…' : 'Enviar instalador'}</button></>}>
      <div className="space-y-4">
        <section className="space-y-2" aria-label="Instalador disponível">
          <h3 className="text-sm font-semibold">Disponível para download</h3>
          <InstallerDetails info={info} />
          <InstallerButton info={info} />
        </section>
        {info?.uploads?.length > 0 && (
          <section className="space-y-1" aria-label="Arquivos enviados">
            <h3 className="text-sm font-semibold">Enviados pelo painel (os 5 mais novos)</h3>
            <ul className="divide-y divide-slate-200 text-sm dark:divide-slate-700" data-testid="installer-uploads">
              {info.uploads.map((u) => (
                <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span>v{u.version} · {formatBytes(u.size)} · {formatDateTime(u.uploaded_at)}{u.uploaded_by ? ` · ${u.uploaded_by}` : ''}</span>
                  <span className="flex gap-2">
                    <a className={`${secondaryButton} no-underline`} href={`/api/monitor/installer/files/${u.id}`} download>Baixar</a>
                    <button type="button" className={secondaryButton} onClick={() => remove(u.id)} disabled={busy} aria-label={`Remover versão ${u.version}`}>Remover</button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <form id="monitor-installer-upload" onSubmit={submit} className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-700">
          <h3 className="text-sm font-semibold">Enviar um instalador</h3>
          <label className="block text-sm font-medium">Arquivo (.msi, até 40 MB)
            <input type="file" accept=".msi" onChange={pick} className={`${fieldClass} mt-1 w-full`} />
          </label>
          <label className="block text-sm font-medium">Versão
            <input value={version} onChange={(e) => setVersion(e.target.value)} maxLength={14} className={`${fieldClass} mt-1 w-full`} placeholder="Ex.: 0.3.0" autoComplete="off" />
          </label>
          <p className="text-xs text-slate-600 dark:text-slate-400">O servidor confere o formato e guarda o SHA-256, mas <strong>não verifica a assinatura digital</strong>. Envie apenas um arquivo que você mesmo gerou ou assinou. O envio pede a confirmação da sua senha.</p>
        </form>
        {message && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{message}</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </div>
    </FormDialog>
  );
}
