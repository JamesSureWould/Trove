import { useCallback, useState } from 'react';
import type { UnitSystem } from '@/src/lib/performerStats';

const UNIT_STORAGE_KEY = 'trove_unit_system';

export function useUnitSystem() {
  const [unitSystem, setUnitSystemState] = useState<UnitSystem>(() => {
    try {
      const saved = window.localStorage.getItem(UNIT_STORAGE_KEY);
      return saved === 'imperial' ? 'imperial' : 'metric';
    } catch {
      return 'metric';
    }
  });

  const setUnitSystem = useCallback((next: UnitSystem) => {
    setUnitSystemState(next);
    try {
      window.localStorage.setItem(UNIT_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  return { unitSystem, setUnitSystem };
}
