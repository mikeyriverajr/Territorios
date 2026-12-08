import { ConductorLiveLocation } from '../types/territory';
import { loadCloudConfig } from './storageAndSync';

export const LIVE_LOCATION_MAX_AGE_MS = 15 * 60 * 1000;

export type LiveLocationFreshnessStatus = 'live' | 'recent' | 'stale' | 'expired';

export interface LiveLocationFreshness {
  ageMs: number;
  ageMinutes: number;
  status: LiveLocationFreshnessStatus;
  label: string;
}

export interface UpsertConductorLiveLocationInput {
  conductorId: string;
  conductorName: string;
  lat: number;
  lng: number;
  accuracy?: number | null;
  heading?: number | null;
  slotId?: string | null;
  territoryId?: string | null;
  territoryName?: string | null;
}

export interface FetchActiveConductorLocationsFilter {
  slotId?: string | null;
  territoryIds?: string[];
  excludeConductorId?: string | null;
}

interface SupabaseLiveLocationRow {
  id: string;
  congregation_id: string;
  conductor_id: string;
  conductor_name: string;
  lat: number;
  lng: number;
  accuracy?: number | null;
  heading?: number | null;
  slot_id?: string | null;
  territory_id?: string | null;
  territory_name?: string | null;
  updated_at: string;
}

let supabaseLiveTableUnavailable = false;

export function isSupabaseLiveTableUnavailable(): boolean {
  return supabaseLiveTableUnavailable;
}

function getCongregationId(): string {
  const cfg = loadCloudConfig();
  return (cfg.congregationId || 'main').trim() || 'main';
}

export function buildLiveLocationRecordId(
  congregationId: string,
  conductorId: string
): string {
  return `${congregationId}:${conductorId}`;
}

async function detectMissingSupabaseTable(res: Response): Promise<boolean> {
  if (res.status === 404) {
    supabaseLiveTableUnavailable = true;
    return true;
  }
  try {
    const text = await res.clone().text();
    if (
      text.includes('PGRST205') ||
      text.includes('42P01') ||
      text.includes('conductor_live_locations')
    ) {
      if (res.status >= 400) {
        supabaseLiveTableUnavailable = true;
        return true;
      }
    }
  } catch {
    // Ignore body parse errors
  }
  return false;
}

function mapSupabaseRow(row: SupabaseLiveLocationRow): ConductorLiveLocation {
  return {
    id: row.id,
    congregationId: row.congregation_id,
    conductorId: row.conductor_id,
    conductorName: row.conductor_name,
    lat: row.lat,
    lng: row.lng,
    accuracy: row.accuracy ?? null,
    heading: row.heading ?? null,
    slotId: row.slot_id ?? null,
    territoryId: row.territory_id ?? null,
    territoryName: row.territory_name ?? null,
    updatedAt: row.updated_at,
  };
}

export function getLocationFreshness(
  updatedAt: string,
  nowMs: number = Date.now()
): LiveLocationFreshness {
  const parsed = Date.parse(updatedAt);
  const ageMs = Number.isFinite(parsed) ? Math.max(0, nowMs - parsed) : Infinity;
  const ageMinutes = Math.max(1, Math.floor(ageMs / 60000));

  if (ageMs < 2 * 60 * 1000) {
    return {
      ageMs,
      ageMinutes: 0,
      status: 'live',
      label: 'En vivo',
    };
  }
  if (ageMs < 10 * 60 * 1000) {
    return {
      ageMs,
      ageMinutes,
      status: 'recent',
      label: `Hace ${ageMinutes} min`,
    };
  }
  if (ageMs < LIVE_LOCATION_MAX_AGE_MS) {
    return {
      ageMs,
      ageMinutes,
      status: 'stale',
      label: `Última vez hace ${ageMinutes} min`,
    };
  }
  return {
    ageMs,
    ageMinutes,
    status: 'expired',
    label: 'Inactivo',
  };
}

export async function upsertConductorLiveLocation(
  input: UpsertConductorLiveLocationInput
): Promise<boolean> {
  if (
    !input.conductorId ||
    !Number.isFinite(input.lat) ||
    !Number.isFinite(input.lng)
  ) {
    return false;
  }

  const supa = loadCloudConfig();
  const congregationId = getCongregationId();
  const id = buildLiveLocationRecordId(congregationId, input.conductorId);
  const nowIso = new Date().toISOString();

  if (supa.enabled && supa.supabaseUrl && supa.supabaseAnonKey) {
    if (supabaseLiveTableUnavailable) return false;
    const cleanUrl = supa.supabaseUrl.trim().replace(/\/$/, '');
    const cleanKey = supa.supabaseAnonKey.trim();

    try {
      const res = await fetch(
        `${cleanUrl}/rest/v1/conductor_live_locations?on_conflict=id`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: cleanKey,
            Authorization: `Bearer ${cleanKey}`,
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify({
            id,
            congregation_id: congregationId,
            conductor_id: input.conductorId,
            conductor_name: input.conductorName,
            lat: input.lat,
            lng: input.lng,
            accuracy:
              typeof input.accuracy === 'number' && Number.isFinite(input.accuracy)
                ? input.accuracy
                : null,
            heading:
              typeof input.heading === 'number' && Number.isFinite(input.heading)
                ? input.heading
                : null,
            slot_id: input.slotId || null,
            territory_id: input.territoryId || null,
            territory_name: input.territoryName || null,
            updated_at: nowIso,
          }),
        }
      );

      if (!res.ok) {
        await detectMissingSupabaseTable(res);
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  try {
    const payload: ConductorLiveLocation = {
      id,
      congregationId,
      conductorId: input.conductorId,
      conductorName: input.conductorName,
      lat: input.lat,
      lng: input.lng,
      accuracy: input.accuracy ?? null,
      heading: input.heading ?? null,
      slotId: input.slotId || null,
      territoryId: input.territoryId || null,
      territoryName: input.territoryName || null,
      updatedAt: nowIso,
    };

    const res = await fetch('/api/live-locations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function clearConductorLiveLocation(
  conductorId: string,
  opts?: { keepalive?: boolean }
): Promise<void> {
  if (!conductorId) return;

  const supa = loadCloudConfig();
  const congregationId = getCongregationId();
  const id = buildLiveLocationRecordId(congregationId, conductorId);
  const keepalive = Boolean(opts?.keepalive);

  if (supa.enabled && supa.supabaseUrl && supa.supabaseAnonKey) {
    if (supabaseLiveTableUnavailable) return;
    const cleanUrl = supa.supabaseUrl.trim().replace(/\/$/, '');
    const cleanKey = supa.supabaseAnonKey.trim();

    try {
      const res = await fetch(
        `${cleanUrl}/rest/v1/conductor_live_locations?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
          headers: {
            apikey: cleanKey,
            Authorization: `Bearer ${cleanKey}`,
          },
          keepalive,
        }
      );
      if (!res.ok) {
        await detectMissingSupabaseTable(res);
      }
    } catch {
      // Ignore network errors on cleanup
    }
    return;
  }

  try {
    await fetch(`/api/live-locations?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      keepalive,
    });
  } catch {
    // Ignore network errors on cleanup
  }
}

export async function fetchActiveConductorLocations(
  filter: FetchActiveConductorLocationsFilter = {}
): Promise<ConductorLiveLocation[]> {
  const { slotId, territoryIds, excludeConductorId } = filter;
  const supa = loadCloudConfig();
  const congregationId = getCongregationId();
  const nowMs = Date.now();
  const cutoffIso = new Date(nowMs - LIVE_LOCATION_MAX_AGE_MS).toISOString();

  let rows: ConductorLiveLocation[] = [];

  if (supa.enabled && supa.supabaseUrl && supa.supabaseAnonKey) {
    if (supabaseLiveTableUnavailable) return [];
    const cleanUrl = supa.supabaseUrl.trim().replace(/\/$/, '');
    const cleanKey = supa.supabaseAnonKey.trim();

    try {
      const url = `${cleanUrl}/rest/v1/conductor_live_locations?congregation_id=eq.${encodeURIComponent(
        congregationId
      )}&updated_at=gte.${encodeURIComponent(cutoffIso)}&order=updated_at.desc`;
      const res = await fetch(url, {
        headers: {
          apikey: cleanKey,
          Authorization: `Bearer ${cleanKey}`,
        },
        cache: 'no-store',
      });
      if (!res.ok) {
        await detectMissingSupabaseTable(res);
        return [];
      }
      const data = (await res.json()) as SupabaseLiveLocationRow[];
      if (Array.isArray(data)) {
        rows = data.map(mapSupabaseRow);
      }
    } catch {
      return [];
    }
  } else {
    try {
      const params = new URLSearchParams();
      params.set('congregationId', congregationId);
      if (slotId) params.set('slotId', slotId);
      if (territoryIds && territoryIds.length > 0) {
        params.set('territoryIds', territoryIds.join(','));
      }
      const res = await fetch(`/api/live-locations?${params.toString()}`, {
        cache: 'no-store',
      });
      if (!res.ok) return [];
      const data = (await res.json()) as ConductorLiveLocation[];
      if (Array.isArray(data)) {
        rows = data;
      }
    } catch {
      return [];
    }
  }

  const allowedTerrSet =
    territoryIds && territoryIds.length > 0 ? new Set(territoryIds) : null;
  const hasScopeFilter = Boolean(slotId || allowedTerrSet);

  return rows.filter((loc) => {
    if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) return false;
    if (excludeConductorId && loc.conductorId === excludeConductorId) {
      return false;
    }
    const freshness = getLocationFreshness(loc.updatedAt, nowMs);
    if (freshness.status === 'expired') return false;

    if (hasScopeFilter) {
      const matchesSlot = Boolean(slotId && loc.slotId === slotId);
      const matchesTerritory = Boolean(
        allowedTerrSet && loc.territoryId && allowedTerrSet.has(loc.territoryId)
      );
      return matchesSlot || matchesTerritory;
    }
    return true;
  });
}
