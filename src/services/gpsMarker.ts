import L from 'leaflet';
import { ConductorLiveLocation, LatLngTuple } from '../types/territory';
import { getLocationFreshness } from './liveLocationService';

export interface GpsLayerHandle {
  marker: L.Marker;
  accuracyCircle: L.Circle | null;
  continuousAngle: number | null;
  gradId: string;
}

let gradCounter = 0;

function computeShortestContinuousAngle(
  prevAngle: number | null,
  nextHeading: number
): number {
  const normalizedNext = ((nextHeading % 360) + 360) % 360;
  if (prevAngle === null) return normalizedNext;
  const prevMod = ((prevAngle % 360) + 360) % 360;
  let delta = normalizedNext - prevMod;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return prevAngle + delta;
}

export function syncGpsMarkerOnMap(
  map: L.Map | null,
  handleRef: React.MutableRefObject<GpsLayerHandle | null>,
  coords: LatLngTuple | null,
  heading: number | null,
  accuracy?: number | null
): void {
  if (!map) return;

  if (!coords) {
    if (handleRef.current) {
      map.removeLayer(handleRef.current.marker);
      if (handleRef.current.accuracyCircle) {
        map.removeLayer(handleRef.current.accuracyCircle);
      }
      handleRef.current = null;
    }
    return;
  }

  if (!handleRef.current) {
    const gradId = `gpsBeamGrad_${++gradCounter}`;
    const initialAngle =
      heading !== null ? computeShortestContinuousAngle(null, heading) : null;
    const initialOpacity = heading !== null ? 1 : 0;
    const initialRotate = initialAngle !== null ? initialAngle : 0;

    const gpsIcon = L.divIcon({
      className: 'custom-google-maps-gps',
      html: `<div style="position:relative;width:72px;height:72px;pointer-events:none;">
        <div class="gps-beam-wrapper" style="position:absolute;top:0;left:0;width:72px;height:72px;transform:rotate(${initialRotate}deg);transform-origin:36px 36px;pointer-events:none;transition:transform 0.16s linear,opacity 0.2s ease;opacity:${initialOpacity};">
          <svg width="72" height="72" viewBox="0 0 72 72" style="pointer-events:none;">
            <defs>
              <radialGradient id="${gradId}" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#2563eb" stop-opacity="0.78"/>
                <stop offset="55%" stop-color="#3b82f6" stop-opacity="0.38"/>
                <stop offset="100%" stop-color="#60a5fa" stop-opacity="0"/>
              </radialGradient>
            </defs>
            <path d="M 36 36 L 13 5 A 36 36 0 0 1 59 5 Z" fill="url(#${gradId})" />
            <path d="M 36 16 L 41 24 L 36 22 L 31 24 Z" fill="#ffffff" stroke="#1d4ed8" stroke-width="1.2" stroke-linejoin="round" />
          </svg>
        </div>
        <div style="position:absolute;top:24px;left:24px;width:24px;height:24px;border-radius:9999px;background:rgba(37,99,235,0.28);animation:ping 2s cubic-bezier(0, 0, 0.2, 1) infinite;pointer-events:none;"></div>
        <div style="position:absolute;top:28px;left:28px;width:16px;height:16px;border-radius:9999px;background:#2563eb;border:2.5px solid #ffffff;box-shadow:0 1px 6px rgba(0,0,0,0.48);pointer-events:none;"></div>
      </div>`,
      iconSize: [72, 72],
      iconAnchor: [36, 36],
    });

    const marker = L.marker(coords, {
      icon: gpsIcon,
      zIndexOffset: 600,
      interactive: false,
      keyboard: false,
      rotateWithView: true,
    }).addTo(map);

    let accuracyCircle: L.Circle | null = null;
    if (typeof accuracy === 'number' && accuracy > 12 && accuracy <= 250) {
      accuracyCircle = L.circle(coords, {
        radius: accuracy,
        color: '#2563eb',
        weight: 1,
        opacity: 0.3,
        fillColor: '#3b82f6',
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(map);
    }

    handleRef.current = {
      marker,
      accuracyCircle,
      continuousAngle: initialAngle,
      gradId,
    };
    return;
  }

  // Update position smoothly without recreating layers
  const handle = handleRef.current;
  handle.marker.setLatLng(coords);

  // Update accuracy ring
  if (typeof accuracy === 'number' && accuracy > 12 && accuracy <= 250) {
    if (handle.accuracyCircle) {
      handle.accuracyCircle.setLatLng(coords);
      handle.accuracyCircle.setRadius(accuracy);
    } else {
      handle.accuracyCircle = L.circle(coords, {
        radius: accuracy,
        color: '#2563eb',
        weight: 1,
        opacity: 0.3,
        fillColor: '#3b82f6',
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(map);
    }
  } else if (handle.accuracyCircle) {
    map.removeLayer(handle.accuracyCircle);
    handle.accuracyCircle = null;
  }

  // Rotate beam directly in DOM (no full icon rebuild, smooth across 359° -> 0°)
  const markerEl = handle.marker.getElement();
  const beamEl = markerEl?.querySelector<HTMLDivElement>('.gps-beam-wrapper');
  if (beamEl) {
    if (heading !== null) {
      const nextAngle = computeShortestContinuousAngle(
        handle.continuousAngle,
        heading
      );
      handle.continuousAngle = nextAngle;
      beamEl.style.opacity = '1';
      beamEl.style.transform = `rotate(${nextAngle}deg)`;
    } else {
      beamEl.style.opacity = '0';
    }
  }
}

export function removeGpsMarkerFromMap(
  map: L.Map | null,
  handleRef: React.MutableRefObject<GpsLayerHandle | null>
): void {
  if (!handleRef.current) return;
  if (map) {
    map.removeLayer(handleRef.current.marker);
    if (handleRef.current.accuracyCircle) {
      map.removeLayer(handleRef.current.accuracyCircle);
    }
  }
  handleRef.current = null;
}

export interface ConductorMarkerEntry {
  marker: L.Marker;
  signature: string;
  location: ConductorLiveLocation;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildConductorBeaconIcon(loc: ConductorLiveLocation): {
  icon: L.DivIcon;
  signature: string;
} {
  const freshness = getLocationFreshness(loc.updatedAt);
  const signature = `${loc.conductorName}|${freshness.status}|${freshness.label}`;

  const color =
    freshness.status === 'live'
      ? '#7c3aed'
      : freshness.status === 'recent'
      ? '#d97706'
      : '#64748b';
  const ringRgba =
    freshness.status === 'live'
      ? 'rgba(124,58,237,0.32)'
      : freshness.status === 'recent'
      ? 'rgba(217,119,6,0.28)'
      : 'rgba(100,116,139,0.22)';
  const pingHtml =
    freshness.status === 'live'
      ? `<div style="position:absolute;top:2px;left:50%;transform:translateX(-50%);width:30px;height:30px;border-radius:9999px;background:${ringRgba};animation:ping 2s cubic-bezier(0, 0, 0.2, 1) infinite;pointer-events:none;"></div>`
      : '';

  const safeName = escapeHtml(loc.conductorName || 'Conductor');
  const safeFreshness = escapeHtml(freshness.label);

  const icon = L.divIcon({
    className: 'conductor-live-beacon',
    html: `<div style="position:relative;display:flex;flex-direction:column;align-items:center;pointer-events:auto;cursor:pointer;transform:translate(-50%,-16px);">
      <div style="position:relative;width:34px;height:34px;display:flex;align-items:center;justify-content:center;">
        ${pingHtml}
        <div style="position:relative;width:24px;height:24px;border-radius:9999px;background:${color};border:2.5px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;color:#ffffff;font-size:12px;font-weight:900;line-height:1;">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
        </div>
      </div>
      <div style="margin-top:-2px;background:rgba(15,23,42,0.92);color:#ffffff;padding:2px 7px;border-radius:9999px;border:1.5px solid ${color};box-shadow:0 2px 6px rgba(0,0,0,0.35);white-space:nowrap;font-size:10px;font-weight:800;line-height:1.25;display:flex;align-items:center;gap:4px;">
        <span>${safeName}</span>
        <span style="color:${freshness.status === 'live' ? '#c4b5fd' : freshness.status === 'recent' ? '#fcd34d' : '#cbd5e1'};font-weight:700;">· ${safeFreshness}</span>
      </div>
    </div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });

  return { icon, signature };
}

export function syncConductorLocationsOnMap(
  map: L.Map | null,
  markersMapRef: React.MutableRefObject<Map<string, ConductorMarkerEntry>>,
  locations: ConductorLiveLocation[],
  onSelectConductor?: (loc: ConductorLiveLocation) => void
): void {
  if (!map) return;

  const activeIds = new Set(locations.map((l) => l.conductorId));

  // Remove stale or vanished markers
  for (const [conductorId, entry] of markersMapRef.current.entries()) {
    if (!activeIds.has(conductorId)) {
      map.removeLayer(entry.marker);
      markersMapRef.current.delete(conductorId);
    }
  }

  for (const loc of locations) {
    const existing = markersMapRef.current.get(loc.conductorId);
    const { icon, signature } = buildConductorBeaconIcon(loc);

    if (!existing) {
      const marker = L.marker([loc.lat, loc.lng], {
        icon,
        zIndexOffset: 650,
        interactive: true,
        keyboard: false,
      }).addTo(map);

      const entry: ConductorMarkerEntry = {
        marker,
        signature,
        location: loc,
      };
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        onSelectConductor?.(entry.location);
      });
      markersMapRef.current.set(loc.conductorId, entry);
    } else {
      existing.location = loc;
      existing.marker.setLatLng([loc.lat, loc.lng]);
      if (existing.signature !== signature) {
        existing.marker.setIcon(icon);
        existing.signature = signature;
      }
    }
  }
}

export function removeConductorLocationsFromMap(
  map: L.Map | null,
  markersMapRef: React.MutableRefObject<Map<string, ConductorMarkerEntry>>
): void {
  for (const entry of markersMapRef.current.values()) {
    if (map) {
      map.removeLayer(entry.marker);
    }
  }
  markersMapRef.current.clear();
}
