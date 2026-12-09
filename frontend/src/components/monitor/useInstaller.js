import { useCallback, useEffect, useState } from 'react';
import { getMonitorInstaller } from '../../services/monitorService';

// The current installer (or why there is none) and a way to ask again. Never throws: the panel works without it.
export function useInstaller() {
  const [info, setInfo] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    getMonitorInstaller().then((data) => { if (alive) setInfo(data); }).catch(() => { if (alive) setInfo({ state: 'unavailable' }); });
    return () => { alive = false; };
  }, [tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return [info, reload];
}
