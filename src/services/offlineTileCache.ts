import { Territory } from '../types/territory';

export const TILE_CACHE_NAME = 'territorios-map-tiles-v1';
const OFFLINE_TILES_META_KEY = 'terrimap_offline_tiles_meta_v1';
export const OFFLINE_TILES_UPDATED_EVENT = 'terrimap:offline-tiles-updated';

export type MapTileStyle = 'satelite' | 'calles';

export interface OfflineTerritoryMeta {
  territoryId: string;
  cachedAt: string;
  tileCount: number;
  maxZoom: number;
  styles: MapTileStyle[];
}

export function latLngToTileXY(
  lat: number,
  lng: number,
  zoom: number
): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

function buildTileUrl(style: MapTileStyle, z: number, x: number, y: number): string {
  if (style === 'satelite') {
    return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
  }
  return `https://a.tile.openstreetmap.org/${z}/${x}/${y}.png`;
}

/**
 * Calcula la lista de URLs de mosaicos necesarios para cubrir los polígonos de los territorios dados
 * en niveles de zoom 14..17 respetando un límite máximo de descarga.
 */
export function computeTerritoryTileUrls(
  territories: Territory[],
  styles: MapTileStyle[] = ['satelite'],
  maxTiles = 320
): { urls: string[]; maxZoomUsed: number } {
  const allCoords = territories.flatMap((t) => t.polygon || []);
  if (allCoords.length === 0) {
    return { urls: [], maxZoomUsed: 14 };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (const [lat, lng] of allCoords) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }

  const latSpan = Math.max(0.002, maxLat - minLat);
  const lngSpan = Math.max(0.002, maxLng - minLng);
  const padLat = Math.max(0.001, latSpan * 0.1);
  const padLng = Math.max(0.001, lngSpan * 0.1);

  const south = minLat - padLat;
  const north = maxLat + padLat;
  const west = minLng - padLng;
  const east = maxLng + padLng;

  const activeStyles: MapTileStyle[] =
    styles.length > 0 ? styles : ['satelite'];
  const urls: string[] = [];
  let maxZoomUsed = 14;

  for (const z of [14, 15, 16, 17]) {
    const topLeft = latLngToTileXY(north, west, z);
    const bottomRight = latLngToTileXY(south, east, z);
    const xStart = Math.min(topLeft.x, bottomRight.x);
    const xEnd = Math.max(topLeft.x, bottomRight.x);
    const yStart = Math.min(topLeft.y, bottomRight.y);
    const yEnd = Math.max(topLeft.y, bottomRight.y);

    const levelUrls: string[] = [];
    for (const style of activeStyles) {
      for (let x = xStart; x <= xEnd; x++) {
        for (let y = yStart; y <= yEnd; y++) {
          levelUrls.push(buildTileUrl(style, z, x, y));
        }
      }
    }

    if (z <= 15 || urls.length + levelUrls.length <= maxTiles) {
      urls.push(...levelUrls);
      maxZoomUsed = z;
    } else {
      break;
    }
  }

  return {
    urls: Array.from(new Set(urls)),
    maxZoomUsed,
  };
}

export function getAllOfflineTerritoriesMeta(): Record<
  string,
  OfflineTerritoryMeta
> {
  try {
    const raw = localStorage.getItem(OFFLINE_TILES_META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, OfflineTerritoryMeta>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getOfflineTerritoryMeta(
  territoryId: string
): OfflineTerritoryMeta | null {
  const all = getAllOfflineTerritoriesMeta();
  return all[territoryId] || null;
}

function saveOfflineTerritoriesMeta(
  entries: OfflineTerritoryMeta[]
): void {
  const all = getAllOfflineTerritoriesMeta();
  for (const item of entries) {
    all[item.territoryId] = item;
  }
  try {
    localStorage.setItem(OFFLINE_TILES_META_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OFFLINE_TILES_UPDATED_EVENT));
  }
}

/**
 * Descarga en segundo plano (con concurrencia controlada) los mosaicos de los territorios indicados
 * dentro del Cache API del Service Worker para uso offline en el campo.
 */
export async function downloadTerritoriesOffline(
  territories: Territory[],
  options?: {
    styles?: MapTileStyle[];
    signal?: AbortSignal;
    onProgress?: (p: { completed: number; total: number; failed: number }) => void;
  }
): Promise<{
  total: number;
  cached: number;
  failed: number;
  maxZoomUsed: number;
}> {
  const styles: MapTileStyle[] = options?.styles?.length
    ? options.styles
    : ['satelite'];
  const { urls, maxZoomUsed } = computeTerritoryTileUrls(territories, styles);

  if (typeof caches === 'undefined' || urls.length === 0) {
    return { total: urls.length, cached: 0, failed: 0, maxZoomUsed };
  }

  const cache = await caches.open(TILE_CACHE_NAME);
  let completed = 0;
  let cached = 0;
  let failed = 0;

  options?.onProgress?.({ completed: 0, total: urls.length, failed: 0 });

  let cursor = 0;
  const workerCount = Math.min(6, urls.length);

  const worker = async () => {
    while (cursor < urls.length) {
      if (options?.signal?.aborted) {
        throw new DOMException('Descarga cancelada', 'AbortError');
      }
      const idx = cursor++;
      const url = urls[idx];

      try {
        const existing = await cache.match(url);
        if (existing) {
          cached += 1;
          completed += 1;
          options?.onProgress?.({ completed, total: urls.length, failed });
          continue;
        }

        let response: Response | null = null;
        try {
          response = await fetch(url, { mode: 'cors', signal: options?.signal });
        } catch (err) {
          if (options?.signal?.aborted) throw err;
          response = await fetch(url, {
            mode: 'no-cors',
            signal: options?.signal,
          });
        }

        if (response && (response.status === 200 || response.type === 'opaque')) {
          await cache.put(url, response.clone());
          cached += 1;
        } else {
          failed += 1;
        }
      } catch (err) {
        if (options?.signal?.aborted) throw err;
        failed += 1;
      }

      completed += 1;
      options?.onProgress?.({ completed, total: urls.length, failed });
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (cached > 0) {
    const nowIso = new Date().toISOString();
    saveOfflineTerritoriesMeta(
      territories.map((t) => ({
        territoryId: t.id,
        cachedAt: nowIso,
        tileCount: cached,
        maxZoom: maxZoomUsed,
        styles,
      }))
    );
  }

  if (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    navigator.serviceWorker.controller
  ) {
    navigator.serviceWorker.controller.postMessage({
      type: 'TRIM_TILE_CACHE',
      maxEntries: 1500,
    });
  }

  return { total: urls.length, cached, failed, maxZoomUsed };
}

export async function clearOfflineTileCache(): Promise<void> {
  if (typeof caches !== 'undefined') {
    await caches.delete(TILE_CACHE_NAME);
  }
  try {
    localStorage.removeItem(OFFLINE_TILES_META_KEY);
  } catch {
    // Ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OFFLINE_TILES_UPDATED_EVENT));
  }
}
