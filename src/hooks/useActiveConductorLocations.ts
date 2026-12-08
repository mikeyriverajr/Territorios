import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConductorLiveLocation } from '../types/territory';
import {
  fetchActiveConductorLocations,
  getLocationFreshness,
} from '../services/liveLocationService';

interface UseActiveConductorLocationsOptions {
  enabled: boolean;
  slotId?: string | null;
  territoryIds?: string[];
  excludeConductorId?: string | null;
  pollIntervalMs?: number;
}

export function useActiveConductorLocations(
  options: UseActiveConductorLocationsOptions
): {
  locations: ConductorLiveLocation[];
  refreshNow: () => Promise<void>;
} {
  const {
    enabled,
    slotId = null,
    territoryIds = [],
    excludeConductorId = null,
    pollIntervalMs = 10_000,
  } = options;

  const [locations, setLocations] = useState<ConductorLiveLocation[]>([]);
  const [, setFreshnessTick] = useState(0);

  const territoryIdsKey = territoryIds.join(',');
  const stableTerritoryIds = useMemo(
    () => (territoryIdsKey ? territoryIdsKey.split(',') : []),
    [territoryIdsKey]
  );

  const refreshNow = useCallback(async () => {
    if (!enabled) {
      setLocations([]);
      return;
    }
    const fetched = await fetchActiveConductorLocations({
      slotId,
      territoryIds: stableTerritoryIds,
      excludeConductorId,
    });
    setLocations(fetched);
  }, [enabled, slotId, stableTerritoryIds, excludeConductorId]);

  useEffect(() => {
    if (!enabled) {
      setLocations([]);
      return;
    }

    let active = true;

    const pollIfVisible = async () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      const fetched = await fetchActiveConductorLocations({
        slotId,
        territoryIds: stableTerritoryIds,
        excludeConductorId,
      });
      if (active) {
        setLocations(fetched);
      }
    };

    void pollIfVisible();

    const pollTimer = window.setInterval(() => {
      void pollIfVisible();
    }, pollIntervalMs);

    const freshnessTimer = window.setInterval(() => {
      if (!active) return;
      const now = Date.now();
      setLocations((prev) =>
        prev.filter((loc) => getLocationFreshness(loc.updatedAt, now).status !== 'expired')
      );
      setFreshnessTick((t) => t + 1);
    }, 15_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void pollIfVisible();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      active = false;
      window.clearInterval(pollTimer);
      window.clearInterval(freshnessTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled, slotId, stableTerritoryIds, excludeConductorId, pollIntervalMs]);

  return {
    locations,
    refreshNow,
  };
}
