import { useEffect, useRef, useState } from 'react';
import { LatLngTuple } from '../types/territory';
import { getDistanceMeters } from '../services/kmlImporter';
import {
  clearConductorLiveLocation,
  isSupabaseLiveTableUnavailable,
  upsertConductorLiveLocation,
} from '../services/liveLocationService';

const MIN_MOVED_METERS = 10;
const MIN_MOVE_INTERVAL_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 45_000;

interface UseConductorLocationBroadcastOptions {
  enabled: boolean;
  conductorId?: string | null;
  conductorName?: string | null;
  coords: LatLngTuple | null;
  accuracy?: number | null;
  heading?: number | null;
  slotId?: string | null;
  territoryId?: string | null;
  territoryName?: string | null;
}

export interface ConductorLocationBroadcastState {
  isBroadcasting: boolean;
  lastSentAt: string | null;
  unavailable: boolean;
}

export function useConductorLocationBroadcast(
  options: UseConductorLocationBroadcastOptions
): ConductorLocationBroadcastState {
  const {
    enabled,
    conductorId,
    conductorName,
    coords,
    accuracy = null,
    heading = null,
    slotId = null,
    territoryId = null,
    territoryName = null,
  } = options;

  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const [lastSentAt, setLastSentAt] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  const lastSentCoordsRef = useRef<LatLngTuple | null>(null);
  const lastSentTimeRef = useRef<number>(0);
  const lastContextRef = useRef<string>('');
  const hasSentRef = useRef<boolean>(false);
  const activeConductorIdRef = useRef<string | null>(null);

  const latestDataRef = useRef({
    enabled,
    conductorId,
    conductorName,
    coords,
    accuracy,
    heading,
    slotId,
    territoryId,
    territoryName,
  });
  latestDataRef.current = {
    enabled,
    conductorId,
    conductorName,
    coords,
    accuracy,
    heading,
    slotId,
    territoryId,
    territoryName,
  };

  useEffect(() => {
    if (!enabled || !conductorId) {
      setIsBroadcasting(false);
      if (hasSentRef.current && activeConductorIdRef.current) {
        const prevId = activeConductorIdRef.current;
        hasSentRef.current = false;
        lastSentCoordsRef.current = null;
        lastSentTimeRef.current = 0;
        lastContextRef.current = '';
        void clearConductorLiveLocation(prevId, { keepalive: true });
      }
      return;
    }

    activeConductorIdRef.current = conductorId;

    const sendIfNeeded = async (forceHeartbeat: boolean) => {
      const data = latestDataRef.current;
      if (!data.enabled || !data.conductorId || !data.coords) return;

      const now = Date.now();
      const contextKey = `${data.slotId || ''}|${data.territoryId || ''}`;
      const contextChanged = contextKey !== lastContextRef.current;
      const elapsed = now - lastSentTimeRef.current;
      const movedMeters = lastSentCoordsRef.current
        ? getDistanceMeters(lastSentCoordsRef.current, data.coords)
        : Infinity;

      const shouldSend =
        !lastSentCoordsRef.current ||
        contextChanged ||
        (elapsed >= MIN_MOVE_INTERVAL_MS && movedMeters >= MIN_MOVED_METERS) ||
        (forceHeartbeat && elapsed >= HEARTBEAT_INTERVAL_MS) ||
        elapsed >= HEARTBEAT_INTERVAL_MS;

      if (!shouldSend) return;

      // Update gate eagerly to avoid duplicate concurrent uploads on rapid GPS ticks
      lastSentTimeRef.current = now;
      lastSentCoordsRef.current = data.coords;
      lastContextRef.current = contextKey;

      const ok = await upsertConductorLiveLocation({
        conductorId: data.conductorId,
        conductorName: data.conductorName || 'Conductor',
        lat: data.coords[0],
        lng: data.coords[1],
        accuracy: data.accuracy,
        heading: data.heading,
        slotId: data.slotId,
        territoryId: data.territoryId,
        territoryName: data.territoryName,
      });

      if (ok) {
        hasSentRef.current = true;
        setIsBroadcasting(true);
        setLastSentAt(new Date(now).toISOString());
        setUnavailable(false);
      } else if (isSupabaseLiveTableUnavailable()) {
        setUnavailable(true);
        setIsBroadcasting(false);
      }
    };

    void sendIfNeeded(false);

    const heartbeatTimer = window.setInterval(() => {
      void sendIfNeeded(true);
    }, HEARTBEAT_INTERVAL_MS);

    return () => {
      window.clearInterval(heartbeatTimer);
    };
  }, [
    enabled,
    conductorId,
    conductorName,
    coords,
    accuracy,
    heading,
    slotId,
    territoryId,
    territoryName,
  ]);

  // Clear live pin on pagehide (tab close / navigation) and unmount
  useEffect(() => {
    const handlePageHide = () => {
      if (hasSentRef.current && activeConductorIdRef.current) {
        const id = activeConductorIdRef.current;
        hasSentRef.current = false;
        void clearConductorLiveLocation(id, { keepalive: true });
      }
    };

    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      if (hasSentRef.current && activeConductorIdRef.current) {
        const id = activeConductorIdRef.current;
        hasSentRef.current = false;
        void clearConductorLiveLocation(id, { keepalive: true });
      }
    };
  }, []);

  return {
    isBroadcasting,
    lastSentAt,
    unavailable,
  };
}
