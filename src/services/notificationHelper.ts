import {
  HousePoint,
  LatLngTuple,
  PushNotificationTemplate,
  ScheduleSlot,
  Territory,
} from '../types/territory';
import { getDistanceMeters } from './kmlImporter';
import { getSlotConductorLabel } from './storageAndSync';

export type RouteTravelMode = 'walking' | 'driving';

/**
 * Genera el enlace directo de navegación en Google Maps hacia una coordenada GPS exacta
 */
export function getGoogleMapsNavigationUrl(
  lat: number,
  lng: number,
  travelMode: RouteTravelMode = 'walking'
): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=${travelMode}`;
}

export function formatDistanceLabel(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '';
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

/**
 * Ordena una lista de coordenadas mediante vecino más cercano desde el origen GPS (o el primer punto).
 */
export function orderPointsByNearestRoute<
  T extends { lat: number; lng: number }
>(origin: LatLngTuple | null, points: T[]): T[] {
  if (points.length <= 1) return [...points];
  const remaining = [...points];
  const ordered: T[] = [];

  let currentCoords: LatLngTuple = origin
    ? origin
    : [remaining[0].lat, remaining[0].lng];

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const dist = getDistanceMeters(currentCoords, [
        remaining[i].lat,
        remaining[i].lng,
      ]);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    const [chosen] = remaining.splice(bestIdx, 1);
    ordered.push(chosen);
    currentCoords = [chosen.lat, chosen.lng];
  }

  return ordered;
}

/**
 * Genera una ruta multi-parada en Google Maps (hasta 9 paradas).
 */
export function getGoogleMapsMultiStopRouteUrl(
  origin: LatLngTuple | null,
  points: Array<{ lat: number; lng: number }>,
  travelMode: RouteTravelMode = 'walking'
): string {
  if (points.length === 0) return '';
  const ordered = orderPointsByNearestRoute(origin, points).slice(0, 9);
  if (ordered.length === 1) {
    return getGoogleMapsNavigationUrl(ordered[0].lat, ordered[0].lng, travelMode);
  }
  const dest = ordered[ordered.length - 1];
  const waypoints = ordered
    .slice(0, -1)
    .map((p) => `${p.lat},${p.lng}`)
    .join('|');
  const originParam = origin
    ? `&origin=${origin[0]},${origin[1]}`
    : '';
  return `https://www.google.com/maps/dir/?api=1${originParam}&destination=${dest.lat},${dest.lng}&waypoints=${encodeURIComponent(
    waypoints
  )}&travelmode=${travelMode}`;
}

export function buildOverdueReminderWhatsAppMessage(
  territoryName: string,
  conductorName: string,
  daysAssigned: number
): string {
  const greeting = conductorName ? `Hola ${conductorName}, ` : 'Hola, ';
  return `${greeting}te consultamos cómo va el avance en *${territoryName}* (asignado hace ${daysAssigned} días). Si ya lo completaron o necesitan ayuda para terminarlo, avísanos o márcalo en TerriMap. ¡Muchas gracias!`;
}

/**
 * Genera el enlace especial del grupo para que el Conductor lo comparta con los publicadores de su salida
 */
export function getPublisherGroupLink(slotId: string): string {
  return `${window.location.origin}${window.location.pathname}?grupo=${encodeURIComponent(
    slotId
  )}`;
}

/**
 * Genera el enlace especial de territorio personal para compartir con publicadores sin login
 */
export function getPublisherTerritoryLink(territoryId: string): string {
  return `${window.location.origin}${window.location.pathname}?territorio=${encodeURIComponent(
    territoryId
  )}`;
}

/**
 * Construye el mensaje de WhatsApp con el link del grupo para publicadores
 */
export function buildPublisherLinkWhatsAppMessage(
  slot: ScheduleSlot,
  territoryNames?: string[]
): string {
  const link = getPublisherGroupLink(slot.id);
  const dayLabel = slot.dayName || slot.dayOfWeek || 'hoy';
  const terrInfo =
    territoryNames && territoryNames.length > 0
      ? ` — ${territoryNames.join(', ')}`
      : '';
  return `🗺️ Link para anotar casas "No en casa" (${dayLabel} ${slot.time} hs${terrInfo}):\n${link}`;
}

/**
 * Construye el mensaje de WhatsApp con el link de un territorio personal para publicadores
 */
export function buildPublisherTerritoryWhatsAppMessage(
  territory: Territory,
  conductorName?: string
): string {
  const link = getPublisherTerritoryLink(territory.id);
  const byLabel = conductorName ? ` (Encargado: ${conductorName})` : '';
  if (territory.type === 'rural') {
    return `🏡 Link del territorio rural ${territory.name}${byLabel}:\n${link}`;
  }
  return `🗺️ Link para anotar casas "No en casa" en ${territory.name}${byLabel}:\n${link}`;
}

/**
 * Formatea una salida individual exactamente con la plantilla requerida para WhatsApp
 */
export function formatScheduleSlotMessage(slot: ScheduleSlot): string {
  if (!slot) return '';
  const dayLabel = slot.dayOfWeek || slot.dayName || 'Día por definir';
  const time = slot.time || '00:00';
  const conductor = getSlotConductorLabel(slot);
  const location = slot.meetingPointName?.trim() || 'Por asignar';
  const url = slot.meetingPointUrl?.trim() || '';
  const lines = [
    `🔹 ${dayLabel} - ${time} hs`,
    `👤 Encargado: ${conductor}`,
    `🗺️ Localidad: ${location}`,
  ];
  if (url) {
    lines.push(`📍 Punto de Encuentro: ${url}`);
  }
  return lines.join('\n');
}

/**
 * Construye el mensaje completo del Programa Semanal de Predicación para que el Admin lo comparta por WhatsApp con 1 botón
 */
export function buildWeeklyScheduleWhatsAppMessage(
  _congregationName?: string,
  schedule?: ScheduleSlot[],
  _territories?: Territory[]
): string {
  const safeList = Array.isArray(schedule) ? schedule.filter(Boolean) : [];
  if (safeList.length === 0) {
    return 'No hay salidas programadas.';
  }

  return safeList.map(formatScheduleSlotMessage).filter(Boolean).join('\n\n');
}

export function openWhatsAppShare(text: string): void {
  const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Copia texto al portapapeles con compatibilidad nativa y fallback
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Intentar fallback
  }

  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.left = '-9999px';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const successful = document.execCommand('copy');
    document.body.removeChild(textArea);
    return successful;
  } catch {
    return false;
  }
}

/**
 * Rellena una plantilla de Notificación Push editable por el Admin con los datos reales de la salida
 */
export function renderPushTemplate(
  template: PushNotificationTemplate,
  slot: ScheduleSlot,
  territories: Territory[],
  housePoints: HousePoint[],
  conductorOverrideName?: string
): { title: string; body: string } {
  const slotTerritoryIds = Array.isArray(slot.territoryIds)
    ? slot.territoryIds
    : [];
  const assignedTerritories = territories.filter((t) =>
    slotTerritoryIds.includes(t.id)
  );
  const terrNames =
    assignedTerritories.map((t) => t.name).join(', ') ||
    'Sin territorio asignado';

  const relevantPoints = housePoints.filter((p) =>
    slotTerritoryIds.includes(p.territoryId)
  );
  const noVisitarCount = relevantPoints.filter(
    (p) => p.category === 'no_visitar'
  ).length;
  const noEnCasaCount = relevantPoints.filter(
    (p) => p.status === 'no_en_casa'
  ).length;

  const conductorLabel = conductorOverrideName || getSlotConductorLabel(slot);
  const dayLabel = slot.dayOfWeek || slot.dayName || 'Día por definir';
  const meetingPointLabel = slot.meetingPointName?.trim() || 'Por asignar';

  const replaceVars = (text: string) =>
    text
      .replace(/\{conductor\}/g, conductorLabel)
      .replace(/\{dia\}/g, dayLabel)
      .replace(/\{hora\}/g, slot.time)
      .replace(/\{punto_encuentro\}/g, meetingPointLabel)
      .replace(/\{territorio\}/g, terrNames)
      .replace(/\{no_en_casa_pendientes\}/g, String(noEnCasaCount))
      .replace(/\{no_visitar\}/g, String(noVisitarCount));

  return {
    title: replaceVars(template.titleTemplate),
    body: replaceVars(template.bodyTemplate),
  };
}

/**
 * Dispara una Notificación Push nativa en el navegador / celular
 */
export async function triggerBrowserNotification(
  title: string,
  body: string
): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }

  if (permission !== 'granted') {
    return false;
  }

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.showNotification(title, {
          body,
          icon: './icon-192.png',
          vibrate: [200, 100, 200],
        } as NotificationOptions);
        return true;
      }
    }
    new Notification(title, { body });
    return true;
  } catch {
    return false;
  }
}
