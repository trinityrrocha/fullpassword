import { useEffect, useState } from 'react';
import { getMonitorInstaller } from '../../services/monitorService';

// The current installer (or why there is none). Never throws: the panel works without it.
export function useInstaller() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let alive = true;
    getMonitorInstaller().then((data) => { if (alive) setInfo(data); }).catch(() => { if (alive) setInfo({ state: 'unavailable' }); });
    return () => { alive = false; };
  }, []);
  return info;
}
