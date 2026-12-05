import { useEffect, useState } from 'react';
import SpfblHistory from './SpfblHistory';
import SpfblSent from './SpfblSent';
import { getReceiveSources } from '../../services/spfblService';

// "Recebidos": the mail that arrived. A server with a spam service (SPFBL) has the provider's history, with the actions on a record; a server without one has the
// arrivals the cPanel recorded, read only. A person whose domains are on both kinds of server picks which one to look at.
export default function SpfblReceived() {
  const [sources, setSources] = useState(null);
  const [view, setView] = useState('');
  useEffect(() => {
    let active = true;
    getReceiveSources().then((next) => { if (active) setSources(next); }).catch(() => { if (active) setSources({}); });
    return () => { active = false; };
  }, []);
  if (!sources) return <p role="status" className="text-sm text-slate-600">Carregando…</p>;
  const cpanel = Object.entries(sources).filter(([, source]) => source === 'cpanel').map(([name]) => name).sort();
  const provider = Object.values(sources).some((source) => source === 'spfbl');
  // Only the provider (or nothing to choose from): the history as it has always been.
  if (cpanel.length === 0) return <SpfblHistory />;
  if (!provider) return <SpfblSent direction="in" onlyDomains={cpanel} />;
  const current = view || 'spfbl';
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Fonte dos e-mails recebidos" className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
        <span>Fonte:</span>
        <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5">
          {[['spfbl', 'SPFBL (serviço de SPAM)'], ['cpanel', 'cPanel']].map(([key, label]) => (
            <button key={key} type="button" aria-pressed={current === key} onClick={() => setView(key)}
              className={`rounded px-3 py-1 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 ${current === key ? 'bg-indigo-600 text-white' : 'text-slate-700 hover:bg-slate-50'}`}>{label}</button>
          ))}
        </div>
        <span className="text-xs text-slate-600">{current === 'cpanel' ? 'Domínios de servidores sem serviço de SPAM.' : 'Domínios de servidores com o serviço de SPAM ativo.'}</span>
      </div>
      {current === 'cpanel' ? <SpfblSent key="cpanel" direction="in" onlyDomains={cpanel} /> : <SpfblHistory key="spfbl" />}
    </div>
  );
}
