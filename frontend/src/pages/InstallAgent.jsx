import { useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import { getInstallInfo } from '../services/monitorService';
import { installCommand } from '../utils/monitor';
import { formatDateTime } from '../utils/spfbl';

// Public page (no login) opened from a shared install link. The token is in the URL fragment, which browsers never send to servers.
export default function InstallAgent() {
  const [token] = useState(() => window.location.hash.replace(/^#/, '').trim());
  const [state, setState] = useState(token ? { status: 'loading' } : { status: 'invalid' });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    getInstallInfo(token)
      .then((info) => { if (!cancelled) setState({ status: 'ok', info }); })
      .catch((e) => { if (!cancelled) setState({ status: e?.response?.status === 404 ? 'invalid' : 'error' }); });
    return () => { cancelled = true; };
  }, [token]);

  const command = installCommand(token);
  const copy = async () => { try { await navigator.clipboard.writeText(command); setCopied(true); } catch { setCopied(false); } };

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-4 p-4 text-slate-900 dark:text-slate-100">
      <h1 className="flex items-center gap-2 text-xl font-semibold"><Activity className="h-6 w-6" aria-hidden="true" />Instalar o agente de monitoramento</h1>
      {state.status === 'loading' && <p role="status">Verificando o link…</p>}
      {state.status === 'invalid' && <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">Este link é inválido, expirou ou já foi usado o número máximo de vezes. Peça um novo link a quem o enviou.</p>}
      {state.status === 'error' && <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">Não foi possível verificar o link agora. Tente novamente em instantes.</p>}
      {state.status === 'ok' && (
        <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-slate-900">
          <p>Empresa: <strong data-testid="install-company">{state.info.company_name || 'não informada'}</strong>{state.info.unit ? <> · Unidade: <strong>{state.info.unit}</strong></> : null}</p>
          <p className="text-sm text-slate-600">Link válido até {formatDateTime(state.info.expires_at)} · instalações restantes: {state.info.uses_left}</p>
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>No computador Windows, abra o PowerShell como administrador, na mesma pasta em que está o arquivo <code>fpagent.exe</code> (use <code>cd</code> para entrar nela; não execute de <code>C:\Windows\System32</code>). Quem enviou este link fornece o arquivo.</li>
            <li>Execute o comando abaixo. O equipamento é vinculado a esta empresa automaticamente.</li>
          </ol>
          <code data-testid="install-command" className="block break-all rounded bg-slate-100 p-2 text-xs">{command}</code>
          <button type="button" onClick={copy} className="inline-flex h-10 items-center rounded-md border border-slate-300 px-3 text-sm font-medium hover:bg-slate-50">{copied ? 'Copiado' : 'Copiar comando'}</button>
          <p className="text-xs text-slate-600">O download do instalador assinado será disponibilizado por esta página em uma versão futura. Depois da instalação, o equipamento aguarda a aprovação do administrador, a menos que o link tenha aprovação automática.</p>
        </section>
      )}
    </main>
  );
}
