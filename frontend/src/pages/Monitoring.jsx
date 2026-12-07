import { useCallback, useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import PageTitle from '../components/PageTitle';
import AgentsTab from '../components/monitor/AgentsTab';
import EnrollmentTab from '../components/monitor/EnrollmentTab';
import ProfilesTab from '../components/monitor/ProfilesTab';
import CompaniesTab from '../components/monitor/CompaniesTab';
import { listMonitorCompanies, listMonitorProfiles } from '../services/monitorService';
import { describeError } from '../utils/spfbl';

const TABS = [{ id: 'agents', label: 'Agentes' }, { id: 'companies', label: 'Empresas' }, { id: 'enrollment', label: 'Inscrição e links' }, { id: 'profiles', label: 'Perfis' }];

export default function Monitoring() {
  const [tab, setTab] = useState('agents');
  const [companies, setCompanies] = useState([]);
  const [profiles, setProfiles] = useState([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    Promise.all([listMonitorCompanies(), listMonitorProfiles()])
      .then(([c, p]) => { if (!cancelled) { setCompanies(c); setProfiles(p); } })
      .catch((e) => { if (!cancelled) setError(describeError(e, 'Não foi possível carregar empresas e perfis.')); });
    return () => { cancelled = true; };
  }, [refreshKey]);
  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  return (
    <div className="space-y-4">
      <PageTitle icon={Activity} description="Equipamentos com o agente de monitoramento: aprovação, vínculo com empresas, perfis e links de instalação.">Monitoramento</PageTitle>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div role="tablist" aria-label="Seções do monitoramento" className="flex gap-1 border-b border-slate-200 dark:border-slate-700">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`mon-tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`mon-panel-${t.id}`} onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab === t.id ? 'border-indigo-600 text-indigo-800 dark:text-indigo-300' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-300'}`}>{t.label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`mon-panel-${tab}`} aria-labelledby={`mon-tab-${tab}`}>
        {tab === 'agents' && <AgentsTab companies={companies} profiles={profiles} refreshKey={refreshKey} onChanged={refresh} />}
        {tab === 'companies' && <CompaniesTab companies={companies} profiles={profiles} onChanged={refresh} />}
        {tab === 'enrollment' && <EnrollmentTab companies={companies} profiles={profiles} onChanged={refresh} />}
        {tab === 'profiles' && <ProfilesTab profiles={profiles} onChanged={refresh} />}
      </div>
    </div>
  );
}
