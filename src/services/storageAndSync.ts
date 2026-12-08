import {
  AppDatabase,
  Block,
  BlockStatus,
  ConductorUser,
  HousePoint,
  HousePointStatus,
  LatLngTuple,
  MeetingLocation,
  PushNotificationTemplate,
  S13Record,
  ScheduleSlot,
  Territory,
  TerritoryAssignee,
} from '../types/territory';
import { isPointInPolygon } from './kmlImporter';

const STORAGE_KEY = 'territorios_congregacion_db_v3';
const SUPABASE_CONFIG_KEY = 'territorios_supabase_config_v1';
const AUTH_SESSION_KEY = 'territorios_auth_session_v1';
const PENDING_CLOUD_PUSH_KEY = 'territorios_pending_cloud_push_v1';
export const PUBLISHER_STORAGE_KEY = 'territorios_publisher_cache_v1';
const PUBLISHER_PENDING_MUTATIONS_KEY = 'terrimap_publisher_pending_mutations_v1';
export const DB_MERGED_EVENT = 'terrimap:db-merged';

export function getLocalTodayIso(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalTimeOfDay(date: Date = new Date()): {
  time: string;
  timeOfDay: 'mañana' | 'tarde' | 'noche';
} {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const hour = date.getHours();
  const timeOfDay =
    hour < 12 ? 'mañana' : hour < 19 ? 'tarde' : 'noche';
  return { time: `${hh}:${mm}`, timeOfDay };
}

export function addDaysToIsoDate(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return getLocalTodayIso(new Date(y, m - 1, d + days));
}

export interface StoredAuthSession {
  role: 'admin' | 'conductor';
  conductorId?: string;
  verifier?: string;
  pin?: string;
}

export function loadSavedAuthSession(): StoredAuthSession | null {
  try {
    const raw = localStorage.getItem(AUTH_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAuthSession>;
    const hasVerifier =
      typeof parsed.verifier === 'string' && parsed.verifier.trim().length > 0;
    const hasLegacyPin =
      typeof parsed.pin === 'string' && parsed.pin.trim().length > 0;
    if (
      (parsed.role === 'admin' || parsed.role === 'conductor') &&
      (hasVerifier || hasLegacyPin)
    ) {
      return {
        role: parsed.role,
        conductorId:
          typeof parsed.conductorId === 'string' ? parsed.conductorId : undefined,
        verifier: hasVerifier ? parsed.verifier!.trim() : undefined,
        pin: hasLegacyPin ? parsed.pin!.trim() : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveAuthSession(session: StoredAuthSession): void {
  try {
    localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage errors (e.g. private browsing quota)
  }
}

export function clearAuthSession(): void {
  try {
    localStorage.removeItem(AUTH_SESSION_KEY);
  } catch {
    // Ignore storage errors
  }
}

export const DAYS_OF_WEEK = [
  'Domingo',
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
];

export function dayOfWeekFromDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return 'Lunes';
  return DAYS_OF_WEEK[new Date(y, m - 1, d).getDay()];
}

export interface CloudSyncConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  enabled: boolean;
  congregationId?: string;
}

export function getEnvCloudConfig(): CloudSyncConfig {
  const envUrl = (
    import.meta.env.VITE_SUPABASE_URL ||
    'https://dhfouiudukuehkrynher.supabase.co'
  ).trim();
  const envKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const envCongId =
    (import.meta.env.VITE_CONGREGATION_ID || 'main').trim() || 'main';
  return {
    supabaseUrl: envUrl,
    supabaseAnonKey: envKey,
    enabled: Boolean(envUrl && envKey),
    congregationId: envCongId,
  };
}

function getSupabaseRowId(cfg: CloudSyncConfig): string {
  return (cfg.congregationId || 'main').trim() || 'main';
}

export function getDefaultNotificationTemplates(): PushNotificationTemplate[] {
  return [
    {
      id: 'tpl-antes',
      type: 'antes_salida',
      name: '1. Recordatorio Previo a la Salida',
      description: 'Se envía antes de la salida al celular del conductor.',
      titleTemplate: '📅 Salida de hoy ({hora} hs) — {territorio}',
      bodyTemplate:
        'Hola {conductor}, te recordamos tu salida hoy ({dia} a las {hora} hs). Punto de encuentro: {punto_encuentro}. Territorio asignado: {territorio}.',
      triggerTimingLabel: '2 horas antes de la salida',
      enabled: true,
    },
    {
      id: 'tpl-inicio',
      type: 'inicio_alertas',
      name: '2. Aviso de Inicio: NO VISITAR y No en Casa',
      description:
        'Recuerda al conductor las casas NO VISITAR y las casas No en casa pendientes al iniciar.',
      titleTemplate: '⚠️ Avisos importantes en {territorio}',
      bodyTemplate:
        '{conductor}: En {territorio} hay {no_visitar} dirección(es) NO VISITAR y {no_en_casa_pendientes} casa(s) No en casa pendientes en la nube. Comparte el link del grupo con los publicadores.',
      triggerTimingLabel: 'Al iniciar la hora de la salida',
      enabled: true,
    },
    {
      id: 'tpl-cierre',
      type: 'cierre_salida',
      name: '3. Recordatorio al Finalizar la Predicación',
      description:
        'Recuerda al conductor marcar las manzanas completadas hoy o si se terminó todo el territorio.',
      titleTemplate: '✅ ¿Terminó la predicación en {territorio}?',
      bodyTemplate:
        'Hola {conductor}, por favor recuerda marcar en la app qué manzanas se completaron hoy en {territorio} (o si se completó todo el territorio).',
      triggerTimingLabel: '90 minutos después de iniciar la salida',
      enabled: true,
    },
  ];
}

export function getDefaultCustomLocations(): MeetingLocation[] {
  return [
    {
      id: 'loc-arroyo',
      name: 'Arroyo Porã',
      url: 'https://maps.app.goo.gl/GFt712zxPGqS6JVy6',
    },
    {
      id: 'loc-salon',
      name: 'Salón del Reino',
      url: '',
    },
  ];
}

/**
 * Base de datos limpia para el Asistente de Configuración Inicial (Startup Wizard)
 */
export function getBlankLiveDatabase(): AppDatabase {
  return {
    isConfigured: false,
    congregationName: '',
    adminPin: '',
    conductors: [],
    territories: [],
    blocks: [],
    housePoints: [],
    schedule: [],
    customLocations: getDefaultCustomLocations(),
    notificationTemplates: getDefaultNotificationTemplates(),
    pushNotifications: [],
    s13History: [],
    offlineQueue: [],
    lastUpdated: new Date().toISOString(),
  };
}

/**
 * Base de datos de demostración opcional (por si desean cargar datos de ejemplo desde el asistente)
 */
export function getDemoDatabase(): AppDatabase {
  const today = getLocalTodayIso();

  const conductors: ConductorUser[] = [
    { id: 'cond-1', name: 'Hno. Carlos Gómez', pin: '1111', isAdmin: true },
    { id: 'cond-2', name: 'Hno. Daniel Paredes', pin: '2222' },
    { id: 'cond-3', name: 'Hno. Marcos Silva', pin: '3333' },
    { id: 'cond-4', name: 'Hno. Roberto Fernández', pin: '4444' },
  ];

  const territories: Territory[] = [
    {
      id: 'terr-1',
      number: 1,
      name: 'Territorio 1',
      description: 'Zona Urbana Centro — Manzanas 1A a 1D',
      type: 'urbano',
      status: 'en_curso',
      startedAt: '2026-11-01',
      lastConductor: 'Hno. Carlos Gómez',
      polygon: [
        [-34.6110, -58.4455],
        [-34.6110, -58.4405],
        [-34.6150, -58.4405],
        [-34.6150, -58.4455],
      ],
    },
    {
      id: 'terr-2',
      number: 2,
      name: 'Territorio 2',
      description: 'Zona Urbana Norte — Manzanas 2A a 2C',
      type: 'urbano',
      status: 'en_curso',
      startedAt: '2026-10-18',
      lastConductor: 'Hno. Daniel Paredes',
      polygon: [
        [-34.6072, -58.4455],
        [-34.6072, -58.4405],
        [-34.6108, -58.4405],
        [-34.6108, -58.4455],
      ],
    },
    {
      id: 'terr-3',
      number: 3,
      name: 'Territorio 3 (Rural)',
      description: 'Sector Rural Camino Viejo — Casas marcadas individualmente',
      type: 'rural',
      status: 'en_curso',
      startedAt: '2026-11-03',
      lastConductor: 'Hno. Marcos Silva',
      polygon: [
        [-34.6085, -58.4525],
        [-34.6085, -58.4460],
        [-34.6145, -58.4460],
        [-34.6145, -58.4525],
      ],
    },
  ];

  const blocks: Block[] = [
    {
      id: 'block-1A',
      territoryId: 'terr-1',
      code: '1A',
      name: 'Manzana 1A',
      description: 'Av. Rivadavia y Cachimayo',
      status: 'completada',
      lastWorkedAt: '2026-11-05',
      lastConductor: 'Hno. Carlos Gómez',
      polygon: [
        [-34.6112, -58.4452],
        [-34.6112, -58.4431],
        [-34.6129, -58.4431],
        [-34.6129, -58.4452],
      ],
    },
    {
      id: 'block-1B',
      territoryId: 'terr-1',
      code: '1B',
      name: 'Manzana 1B',
      description: 'Cachimayo y Nicolás Videla',
      status: 'en_progreso',
      lastWorkedAt: '2026-11-05',
      lastConductor: 'Hno. Carlos Gómez',
      polygon: [
        [-34.6112, -58.4429],
        [-34.6112, -58.4408],
        [-34.6129, -58.4408],
        [-34.6129, -58.4429],
      ],
    },
    {
      id: 'block-1C',
      territoryId: 'terr-1',
      code: '1C',
      name: 'Manzana 1C',
      description: 'Valle y Cachimayo',
      status: 'pendiente',
      polygon: [
        [-34.6131, -58.4452],
        [-34.6131, -58.4431],
        [-34.6148, -58.4431],
        [-34.6148, -58.4452],
      ],
    },
    {
      id: 'block-1D',
      territoryId: 'terr-1',
      code: '1D',
      name: 'Manzana 1D',
      description: 'José Bonifacio y Riglos',
      status: 'pendiente',
      polygon: [
        [-34.6131, -58.4429],
        [-34.6131, -58.4408],
        [-34.6148, -58.4408],
        [-34.6148, -58.4429],
      ],
    },
    {
      id: 'block-2A',
      territoryId: 'terr-2',
      code: '2A',
      name: 'Manzana 2A',
      status: 'completada',
      lastWorkedAt: '2026-10-25',
      lastConductor: 'Hno. Daniel Paredes',
      polygon: [
        [-34.6075, -58.4452],
        [-34.6075, -58.4431],
        [-34.6091, -58.4431],
        [-34.6091, -58.4452],
      ],
    },
    {
      id: 'block-2B',
      territoryId: 'terr-2',
      code: '2B',
      name: 'Manzana 2B',
      status: 'completada',
      lastWorkedAt: '2026-10-29',
      lastConductor: 'Hno. Daniel Paredes',
      polygon: [
        [-34.6075, -58.4429],
        [-34.6075, -58.4408],
        [-34.6091, -58.4408],
        [-34.6091, -58.4429],
      ],
    },
    {
      id: 'block-2C',
      territoryId: 'terr-2',
      code: '2C',
      name: 'Manzana 2C',
      status: 'pendiente',
      lastWorkedAt: '2026-11-02',
      lastConductor: 'Hno. Daniel Paredes',
      polygon: [
        [-34.6093, -58.4452],
        [-34.6093, -58.4408],
        [-34.6106, -58.4408],
        [-34.6106, -58.4452],
      ],
    },
  ];

  const housePoints: HousePoint[] = [
    {
      id: 'hp-1',
      territoryId: 'terr-1',
      blockId: 'block-1A',
      blockCode: '1A',
      seqNumber: 1,
      shortCode: '1A-1',
      lat: -34.6118,
      lng: -58.4445,
      category: 'no_en_casa',
      status: 'no_en_casa',
      label: 'N° 432 — Casa reja negra (2 timbres)',
      recordedByRole: 'publicador',
      createdAt: '2026-11-05T10:15:00Z',
      updatedAt: '2026-11-05T10:15:00Z',
      attempts: [{ date: '2026-11-05', outcome: 'no_en_casa' }],
    },
    {
      id: 'hp-3',
      territoryId: 'terr-1',
      blockId: 'block-1B',
      blockCode: '1B',
      seqNumber: 1,
      shortCode: '1B-NV1',
      lat: -34.6116,
      lng: -58.4418,
      category: 'no_visitar',
      status: 'permanente',
      label: 'Cachimayo 215 (Puerta roja esq.) — NO VISITAR',
      recordedByRole: 'conductor',
      createdAt: '2026-03-14T11:00:00Z',
      updatedAt: '2026-03-14T11:00:00Z',
      attempts: [],
    },
    {
      id: 'hp-rural-1',
      territoryId: 'terr-3',
      seqNumber: 1,
      shortCode: 'T3-1',
      lat: -34.6098,
      lng: -58.4508,
      category: 'casa_rural',
      status: 'pendiente',
      label: 'Casa Rural 1 — Tranquera Roja',
      createdAt: '2026-11-03T09:40:00Z',
      updatedAt: '2026-11-03T09:40:00Z',
      attempts: [],
    },
    {
      id: 'hp-rural-2',
      territoryId: 'terr-3',
      seqNumber: 2,
      shortCode: 'T3-2',
      lat: -34.6105,
      lng: -58.4488,
      category: 'casa_rural',
      status: 'no_en_casa',
      label: 'Casa Rural 2 — Quinta Los Pinos',
      createdAt: '2026-11-03T10:05:00Z',
      updatedAt: '2026-11-03T10:05:00Z',
      attempts: [{ date: '2026-11-03', outcome: 'no_en_casa' }],
    },
  ];

  const schedule: ScheduleSlot[] = [
    {
      id: 'sched-1',
      dayName: 'Martes',
      dayOfWeek: 'Martes',
      date: today,
      time: '09:30',
      conductorId: 'cond-1',
      conductorName: 'Hno. Carlos Gómez',
      meetingPointName: 'Plaza Primera Junta (Av. Rivadavia y Cachimayo)',
      meetingPointUrl:
        'https://www.google.com/maps/search/?api=1&query=-34.6120,-58.4430',
      territoryIds: ['terr-1'],
      notes: 'Hacer el No en casa de 1A y continuar por 1B, 1C y 1D.',
    },
    {
      id: 'sched-2',
      dayName: 'Jueves',
      dayOfWeek: 'Jueves',
      date: today,
      time: '17:00',
      conductorId: 'cond-2',
      conductorName: 'Hno. Daniel Paredes',
      meetingPointName: 'Esquina Cachimayo y Méndez de Andes',
      meetingPointUrl:
        'https://www.google.com/maps/search/?api=1&query=-34.6088,-58.4430',
      territoryIds: ['terr-2'],
    },
  ];

  return {
    isConfigured: true,
    congregationName: 'Congregación Central',
    adminPin: '1914',
    conductors,
    territories,
    blocks,
    housePoints,
    schedule,
    customLocations: getDefaultCustomLocations(),
    notificationTemplates: getDefaultNotificationTemplates(),
    pushNotifications: [],
    s13History: [],
    offlineQueue: [],
    lastUpdated: new Date().toISOString(),
  };
}

/**
 * Devuelve la lista ordenada de personas asignadas a un territorio (índice 0 = primer asignado para S-13).
 */
export function getTerritoryAssignees(t: Territory): TerritoryAssignee[] {
  if (Array.isArray(t.assignees) && t.assignees.length > 0) {
    return t.assignees.filter((a) => Boolean(a && (a.id || a.name)));
  }
  if (t.assignedToId || t.assignedToName) {
    return [
      {
        id: t.assignedToId || '',
        name: t.assignedToName || '',
        assignedAt: t.assignedAt || t.startedAt || '',
      },
    ];
  }
  return [];
}

/**
 * Comprueba si un territorio está asignado a un conductor dado (entre cualquiera de sus asignados).
 */
export function isTerritoryAssignedTo(
  t: Territory,
  conductor: { id: string; name: string }
): boolean {
  const list = getTerritoryAssignees(t);
  return list.some(
    (a) =>
      (Boolean(a.id) && a.id === conductor.id) ||
      (Boolean(a.name) && a.name === conductor.name)
  );
}

/**
 * Devuelve el nombre del primer asignado del territorio en el ciclo actual (usado para el registro S-13).
 */
export function getFirstAssigneeName(t: Territory, fallback?: string): string {
  const first = getTerritoryAssignees(t)[0];
  return (
    first?.name ||
    t.assignedToName ||
    fallback ||
    t.lastConductor ||
    'Conductor asignado'
  );
}

/**
 * Devuelve todos los conductores asignados a una salida del programa semanal.
 */
export function getSlotConductors(
  slot: ScheduleSlot
): Array<{ id: string; name: string }> {
  if (Array.isArray(slot.conductorIds) && slot.conductorIds.length > 0) {
    return slot.conductorIds
      .map((id, idx) => ({
        id,
        name:
          slot.conductorNames?.[idx] ||
          (id === slot.conductorId ? slot.conductorName : '') ||
          '',
      }))
      .filter((c) => Boolean(c.id || c.name));
  }
  if (slot.conductorId || slot.conductorName) {
    return [{ id: slot.conductorId || '', name: slot.conductorName || '' }];
  }
  return [];
}

/**
 * Comprueba si una salida del programa semanal pertenece al conductor indicado.
 */
export function isSlotAssignedTo(
  slot: ScheduleSlot,
  conductor: { id: string; name: string }
): boolean {
  return getSlotConductors(slot).some(
    (c) =>
      (Boolean(c.id) && c.id === conductor.id) ||
      (Boolean(c.name) && c.name === conductor.name)
  );
}

/**
 * Etiqueta legible con todos los conductores de una salida separados por " / ".
 */
export function getSlotConductorLabel(slot: ScheduleSlot): string {
  const names = getSlotConductors(slot)
    .map((c) => c.name.trim())
    .filter(Boolean);
  return names.length > 0 ? names.join(' / ') : slot.conductorName || 'Por asignar';
}

/**
 * Sincroniza la lista de asignados en un territorio preservando el orden original
 * para mantener al primer asignado como índice 0 (para el S-13).
 */
export function syncTerritoryAssigneeFields(
  t: Territory,
  assignees: TerritoryAssignee[],
  assignmentNotes?: string
): Territory {
  const seenIds = new Set<string>();
  const seenNameIndex = new Map<string, number>();
  const deduped: TerritoryAssignee[] = [];
  for (const a of assignees) {
    if (!a || (!a.id && !a.name)) continue;
    const normName = (a.name || '').trim().toLowerCase();
    if (a.id && seenIds.has(a.id)) continue;
    if (normName && seenNameIndex.has(normName)) {
      const existingIdx = seenNameIndex.get(normName)!;
      if (!deduped[existingIdx].id && a.id) {
        deduped[existingIdx] = { ...deduped[existingIdx], id: a.id };
        seenIds.add(a.id);
      }
      continue;
    }
    if (a.id) seenIds.add(a.id);
    if (normName) seenNameIndex.set(normName, deduped.length);
    deduped.push(a);
  }

  const first = deduped[0];
  const cleanNotes =
    assignmentNotes !== undefined ? assignmentNotes.trim() || undefined : t.assignmentNotes;

  if (!first) {
    return {
      ...t,
      assignees: [],
      assignedToId: undefined,
      assignedToName: undefined,
      assignedAt: undefined,
      assignmentNotes: undefined,
    };
  }

  return {
    ...t,
    assignees: deduped,
    assignedToId: first.id || undefined,
    assignedToName: first.name || undefined,
    assignedAt: first.assignedAt || t.assignedAt,
    assignmentNotes: cleanNotes,
    lastConductor: first.name || t.lastConductor,
    startedAt: t.startedAt || first.assignedAt || undefined,
  };
}

/**
 * Asegura que una base de datos deserializada tenga todas sus colecciones como arrays válidos
 */
export function sanitizeDatabase(parsed: Partial<AppDatabase>): AppDatabase {
  const blank = getBlankLiveDatabase();
  const rawConductors = Array.isArray(parsed.conductors)
    ? parsed.conductors
    : [];
  const hasAnyAdmin = rawConductors.some((c) => Boolean(c?.isAdmin));
  const normalizedConductors: ConductorUser[] = rawConductors.map((c, idx) => ({
    ...c,
    isAdmin: hasAnyAdmin ? Boolean(c.isAdmin) : idx === 0,
  }));

  const normalizedTerritories: Territory[] = Array.isArray(parsed.territories)
    ? parsed.territories.map((t) => {
        const assignees = getTerritoryAssignees(t);
        if (assignees.length > 0) {
          return {
            ...t,
            assignees,
            assignedToId: assignees[0].id || t.assignedToId,
            assignedToName: assignees[0].name || t.assignedToName,
            assignedAt: assignees[0].assignedAt || t.assignedAt,
          };
        }
        return { ...t, assignees: [] };
      })
    : [];

  const normalizedSchedule: ScheduleSlot[] = Array.isArray(parsed.schedule)
    ? parsed.schedule.map((s) => {
        const conds = getSlotConductors(s);
        return {
          ...s,
          conductorId: conds[0]?.id || s?.conductorId || '',
          conductorName: conds[0]?.name || s?.conductorName || '',
          conductorIds: conds.map((c) => c.id),
          conductorNames: conds.map((c) => c.name),
          meetingPointName: s?.meetingPointName || '',
          meetingPointUrl: s?.meetingPointUrl || '',
          territoryIds: Array.isArray(s?.territoryIds) ? s.territoryIds : [],
        };
      })
    : [];

  const nowMs = Date.now();
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
  const cleanedDeletedIds: Record<string, string> = {};
  if (parsed.deletedIds && typeof parsed.deletedIds === 'object') {
    for (const [k, ts] of Object.entries(parsed.deletedIds)) {
      if (typeof ts !== 'string') continue;
      const ms = Date.parse(ts);
      if (!Number.isNaN(ms) && nowMs - ms <= THIRTY_DAYS_MS) {
        cleanedDeletedIds[k] = ts;
      }
    }
  }

  return {
    ...blank,
    ...parsed,
    isConfigured: parsed.isConfigured ?? false,
    congregationName: parsed.congregationName || '',
    adminPin: parsed.adminPin || '',
    conductors: normalizedConductors,
    territories: normalizedTerritories,
    blocks: Array.isArray(parsed.blocks) ? parsed.blocks : [],
    housePoints: Array.isArray(parsed.housePoints) ? parsed.housePoints : [],
    schedule: normalizedSchedule,
    customLocations: Array.isArray(parsed.customLocations)
      ? parsed.customLocations
      : getDefaultCustomLocations(),
    notificationTemplates:
      Array.isArray(parsed.notificationTemplates) &&
      parsed.notificationTemplates.length > 0
        ? parsed.notificationTemplates
        : getDefaultNotificationTemplates(),
    pushNotifications: Array.isArray(parsed.pushNotifications)
      ? parsed.pushNotifications
      : [],
    s13History: Array.isArray(parsed.s13History) ? parsed.s13History : [],
    offlineQueue: Array.isArray(parsed.offlineQueue) ? parsed.offlineQueue : [],
    deletedIds: cleanedDeletedIds,
    lastUpdated: parsed.lastUpdated || new Date().toISOString(),
  };
}

export function loadDatabase(): AppDatabase {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return getBlankLiveDatabase();
    }
    const parsed = JSON.parse(raw) as Partial<AppDatabase>;
    return sanitizeDatabase(parsed);
  } catch {
    return getBlankLiveDatabase();
  }
}

export async function pushDatabaseToSupabase(
  db: AppDatabase,
  customCfg?: CloudSyncConfig
): Promise<{ ok: boolean; error?: string }> {
  const supa = customCfg || loadCloudConfig();
  const cleanUrl = supa.supabaseUrl.trim().replace(/\/$/, '');
  const cleanKey = supa.supabaseAnonKey.trim();
  const rowId = getSupabaseRowId(supa);

  if (!supa.enabled || !cleanUrl || !cleanKey) {
    return {
      ok: false,
      error: 'Falta ingresar Supabase Project URL y Anon Key.',
    };
  }

  try {
    const res = await fetch(
      `${cleanUrl}/rest/v1/congregation_state?on_conflict=id`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cleanKey,
          Authorization: `Bearer ${cleanKey}`,
          Prefer: 'resolution=merge-duplicates',
        },
        body: JSON.stringify({
          id: rowId,
          payload: db,
          updated_at: db.lastUpdated || new Date().toISOString(),
        }),
      }
    );

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        error: `Error Supabase (${res.status}): ${text || res.statusText}`,
      };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Error de red al conectar con Supabase.',
    };
  }
}

export type SyncState = 'synced' | 'syncing' | 'offline' | 'error';

export interface SyncStatusSnapshot {
  state: SyncState;
  pendingCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  isOnline: boolean;
}

const initialOnline =
  typeof navigator !== 'undefined' ? navigator.onLine : true;

let syncStatusSnapshot: SyncStatusSnapshot = {
  state: initialOnline ? 'synced' : 'offline',
  pendingCount: 0,
  lastSyncedAt: null,
  lastError: null,
  isOnline: initialOnline,
};

const syncStatusListeners = new Set<(s: SyncStatusSnapshot) => void>();

function emitSyncStatus(patch: Partial<SyncStatusSnapshot>): void {
  const isOnline =
    patch.isOnline !== undefined
      ? patch.isOnline
      : typeof navigator !== 'undefined'
      ? navigator.onLine
      : syncStatusSnapshot.isOnline;
  syncStatusSnapshot = {
    ...syncStatusSnapshot,
    ...patch,
    isOnline,
  };
  if (!syncStatusSnapshot.isOnline && syncStatusSnapshot.state !== 'syncing') {
    syncStatusSnapshot = { ...syncStatusSnapshot, state: 'offline' };
  }
  syncStatusListeners.forEach((listener) => {
    try {
      listener(syncStatusSnapshot);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function getSyncStatusSnapshot(): SyncStatusSnapshot {
  return syncStatusSnapshot;
}

export function subscribeSyncStatus(
  listener: (s: SyncStatusSnapshot) => void
): () => void {
  syncStatusListeners.add(listener);
  listener(syncStatusSnapshot);
  return () => {
    syncStatusListeners.delete(listener);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    emitSyncStatus({
      isOnline: true,
      state: getPendingCloudPushFlag() ? 'syncing' : 'synced',
      lastError: null,
    });
  });
  window.addEventListener('offline', () => {
    emitSyncStatus({
      isOnline: false,
      state: 'offline',
    });
  });
}

export function recordDeletion(
  db: AppDatabase,
  prefix: string,
  id: string
): AppDatabase {
  if (!id) return db;
  return {
    ...db,
    deletedIds: {
      ...(db.deletedIds || {}),
      [`${prefix}:${id}`]: new Date().toISOString(),
    },
  };
}

function parseIsoMs(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function mergeHousePoints(localPt: HousePoint, remotePt: HousePoint): HousePoint {
  const localMs = parseIsoMs(localPt.updatedAt || localPt.createdAt);
  const remoteMs = parseIsoMs(remotePt.updatedAt || remotePt.createdAt);
  const base = remoteMs >= localMs ? remotePt : localPt;

  const attemptMap = new Map<string, HousePoint['attempts'][number]>();
  for (const att of [...(localPt.attempts || []), ...(remotePt.attempts || [])]) {
    if (!att) continue;
    const key = `${att.date}|${att.time || ''}|${att.outcome}|${att.note || ''}`;
    if (!attemptMap.has(key)) {
      attemptMap.set(key, att);
    }
  }
  const mergedAttempts = Array.from(attemptMap.values()).sort((a, b) =>
    `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`)
  );

  return {
    ...base,
    attempts: mergedAttempts,
    updatedAt:
      new Date(Math.max(localMs, remoteMs) || Date.now()).toISOString(),
  };
}

function mergeById<T extends { id: string; updatedAt?: string }>(
  localArr: T[],
  remoteArr: T[],
  prefix: string,
  deletedIds: Record<string, string>,
  localFallbackTs: string,
  remoteFallbackTs: string,
  customMerge?: (localItem: T, remoteItem: T) => T
): T[] {
  const localMap = new Map<string, T>();
  const remoteMap = new Map<string, T>();
  for (const item of localArr) {
    if (item?.id) localMap.set(item.id, item);
  }
  for (const item of remoteArr) {
    if (item?.id) remoteMap.set(item.id, item);
  }

  const allIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()]);
  const result: T[] = [];

  for (const id of allIds) {
    const localItem = localMap.get(id);
    const remoteItem = remoteMap.get(id);
    const delMs = parseIsoMs(deletedIds[`${prefix}:${id}`]);

    let winner: T | undefined;
    let winnerMs = 0;

    if (localItem && remoteItem) {
      const lMs = parseIsoMs(localItem.updatedAt || localFallbackTs);
      const rMs = parseIsoMs(remoteItem.updatedAt || remoteFallbackTs);
      winner = customMerge
        ? customMerge(localItem, remoteItem)
        : rMs > lMs
        ? remoteItem
        : localItem;
      winnerMs = Math.max(lMs, rMs);
    } else if (localItem) {
      winner = localItem;
      winnerMs = parseIsoMs(localItem.updatedAt || localFallbackTs);
    } else if (remoteItem) {
      winner = remoteItem;
      winnerMs = parseIsoMs(remoteItem.updatedAt || remoteFallbackTs);
    }

    if (!winner) continue;
    if (delMs > 0 && delMs >= winnerMs) {
      continue;
    }
    result.push(winner);
  }

  return result;
}

/**
 * Combina dos estados completos de la base de datos por entidad y timestamp,
 * preservando intentos de casas y respetando eliminaciones (tombstones).
 */
export function mergeDatabases(
  localRaw: AppDatabase,
  remoteRaw: AppDatabase
): AppDatabase {
  const local = sanitizeDatabase(localRaw);
  const remote = sanitizeDatabase(remoteRaw);

  const mergedDeletedIds: Record<string, string> = {
    ...(local.deletedIds || {}),
  };
  for (const [key, ts] of Object.entries(remote.deletedIds || {})) {
    const existingMs = parseIsoMs(mergedDeletedIds[key]);
    const incomingMs = parseIsoMs(ts);
    if (incomingMs > existingMs) {
      mergedDeletedIds[key] = ts;
    }
  }

  const localTs = local.lastUpdated || new Date(0).toISOString();
  const remoteTs = remote.lastUpdated || new Date(0).toISOString();
  const remoteWinsScalars = parseIsoMs(remoteTs) > parseIsoMs(localTs);
  const scalarSource = remoteWinsScalars ? remote : local;

  const mergedTerritories = mergeById(
    local.territories,
    remote.territories,
    'terr',
    mergedDeletedIds,
    localTs,
    remoteTs
  ).sort((a, b) => a.number - b.number);

  const mergedBlocks = mergeById(
    local.blocks,
    remote.blocks,
    'blk',
    mergedDeletedIds,
    localTs,
    remoteTs
  );

  const mergedHousePoints = mergeById(
    local.housePoints,
    remote.housePoints,
    'hp',
    mergedDeletedIds,
    localTs,
    remoteTs,
    mergeHousePoints
  ).sort((a, b) =>
    (b.updatedAt || b.createdAt || '').localeCompare(
      a.updatedAt || a.createdAt || ''
    )
  );

  const mergedConductors = mergeById(
    local.conductors,
    remote.conductors,
    'cond',
    mergedDeletedIds,
    localTs,
    remoteTs
  );

  const mergedSchedule = mergeById(
    local.schedule,
    remote.schedule,
    'slot',
    mergedDeletedIds,
    localTs,
    remoteTs
  );

  const mergedLocations = mergeById(
    local.customLocations || [],
    remote.customLocations || [],
    'loc',
    mergedDeletedIds,
    localTs,
    remoteTs
  );

  const mergedPush = mergeById(
    local.pushNotifications,
    remote.pushNotifications,
    'push',
    mergedDeletedIds,
    localTs,
    remoteTs
  ).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  const mergedS13 = mergeById(
    local.s13History,
    remote.s13History,
    's13',
    mergedDeletedIds,
    localTs,
    remoteTs
  ).sort((a, b) =>
    `${b.completedAt || ''} ${b.id}`.localeCompare(
      `${a.completedAt || ''} ${a.id}`
    )
  );

  const maxUpdatedMs = Math.max(parseIsoMs(localTs), parseIsoMs(remoteTs));

  return sanitizeDatabase({
    ...scalarSource,
    isConfigured: Boolean(local.isConfigured || remote.isConfigured),
    conductors: mergedConductors,
    territories: mergedTerritories,
    blocks: mergedBlocks,
    housePoints: mergedHousePoints,
    schedule: mergedSchedule,
    customLocations: mergedLocations,
    pushNotifications: mergedPush,
    s13History: mergedS13,
    offlineQueue: local.offlineQueue || [],
    deletedIds: mergedDeletedIds,
    lastUpdated: new Date(maxUpdatedMs || Date.now()).toISOString(),
  });
}

let latestPendingPushDb: AppDatabase | null = null;
let isPushingToCloud = false;
let lastLocalSaveVersion = 0;
let lastLocalSaveTimeMs = 0;

function getPendingCloudPushFlag(): boolean {
  try {
    return localStorage.getItem(PENDING_CLOUD_PUSH_KEY) === '1';
  } catch {
    return false;
  }
}

function setPendingCloudPushFlag(pending: boolean): void {
  try {
    if (pending) {
      localStorage.setItem(PENDING_CLOUD_PUSH_KEY, '1');
    } else {
      localStorage.removeItem(PENDING_CLOUD_PUSH_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getLocalSaveVersion(): number {
  return lastLocalSaveVersion;
}

export function hasPendingCloudPush(): boolean {
  return isPushingToCloud || latestPendingPushDb !== null;
}

export function hasFailedCloudPush(): boolean {
  return getPendingCloudPushFlag();
}

export function isCloudNewerThanLocal(
  cloudLastUpdated?: string,
  localLastUpdated?: string
): boolean {
  const cloudMs = Date.parse(cloudLastUpdated || '');
  if (Number.isNaN(cloudMs)) return false;
  const localMs = Date.parse(localLastUpdated || '');
  if (Number.isNaN(localMs)) return true;
  return cloudMs > localMs;
}

async function fetchRawCloudDatabase(): Promise<AppDatabase | null> {
  try {
    const supa = loadCloudConfig();
    if (supa.enabled && supa.supabaseUrl && supa.supabaseAnonKey) {
      const cleanUrl = supa.supabaseUrl.trim().replace(/\/$/, '');
      const cleanKey = supa.supabaseAnonKey.trim();
      const rowId = getSupabaseRowId(supa);
      const res = await fetch(
        `${cleanUrl}/rest/v1/congregation_state?id=eq.${encodeURIComponent(
          rowId
        )}&select=payload`,
        {
          headers: {
            apikey: cleanKey,
            Authorization: `Bearer ${cleanKey}`,
          },
          cache: 'no-store',
        }
      );
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows[0]?.payload) {
          return sanitizeDatabase(rows[0].payload as AppDatabase);
        }
      }
      return null;
    }

    const res = await fetch('/api/cloud-state', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as AppDatabase | null;
    if (data && data.isConfigured) {
      return sanitizeDatabase(data);
    }
    return null;
  } catch {
    return null;
  }
}

async function flushCloudPushQueue(): Promise<void> {
  if (isPushingToCloud || typeof window === 'undefined') return;
  isPushingToCloud = true;
  emitSyncStatus({ state: 'syncing', lastError: null });
  try {
    while (latestPendingPushDb) {
      const nextToPush = latestPendingPushDb;
      latestPendingPushDb = null;
      if (!nextToPush.isConfigured) {
        if (!latestPendingPushDb) {
          setPendingCloudPushFlag(false);
        }
        continue;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setPendingCloudPushFlag(true);
        emitSyncStatus({
          state: 'offline',
          isOnline: false,
          pendingCount: Math.max(1, nextToPush.offlineQueue?.length || 0),
        });
        continue;
      }

      let dbReadyToPush = nextToPush;
      const remoteBeforePush = await fetchRawCloudDatabase();
      if (remoteBeforePush && remoteBeforePush.isConfigured) {
        const merged = mergeDatabases(nextToPush, remoteBeforePush);
        const mergedWithCurrentTs: AppDatabase = {
          ...merged,
          lastUpdated: new Date(
            Math.max(
              Date.now(),
              parseIsoMs(nextToPush.lastUpdated),
              parseIsoMs(remoteBeforePush.lastUpdated) + 1
            )
          ).toISOString(),
        };
        dbReadyToPush = mergedWithCurrentTs;
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(mergedWithCurrentTs));
        } catch {
          // Ignore storage errors
        }
        if (mergedWithCurrentTs.lastUpdated !== nextToPush.lastUpdated) {
          window.dispatchEvent(
            new CustomEvent(DB_MERGED_EVENT, { detail: mergedWithCurrentTs })
          );
        }
      }

      const supa = loadCloudConfig();
      let pushedOk = false;
      let pushErrorMsg: string | null = null;
      if (supa.enabled && supa.supabaseUrl && supa.supabaseAnonKey) {
        try {
          const res = await pushDatabaseToSupabase(dbReadyToPush, supa);
          pushedOk = res.ok;
          pushErrorMsg = res.ok ? null : res.error || 'Error de Supabase';
        } catch {
          pushedOk = false;
          pushErrorMsg = 'Error de red con Supabase';
        }
      } else {
        try {
          const res = await fetch('/api/cloud-state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(dbReadyToPush),
          });
          pushedOk = res.ok;
          pushErrorMsg = res.ok ? null : `HTTP ${res.status}`;
        } catch {
          pushedOk = false;
          pushErrorMsg = 'Sin conexión con el servidor';
        }
      }

      if (pushedOk) {
        if (!latestPendingPushDb) {
          setPendingCloudPushFlag(false);
        }
        emitSyncStatus({
          state: 'synced',
          pendingCount: 0,
          lastSyncedAt: new Date().toISOString(),
          lastError: null,
        });
      } else {
        setPendingCloudPushFlag(true);
        emitSyncStatus({
          state:
            typeof navigator !== 'undefined' && !navigator.onLine
              ? 'offline'
              : 'error',
          pendingCount: Math.max(1, dbReadyToPush.offlineQueue?.length || 0),
          lastError: pushErrorMsg,
        });
      }
    }
  } finally {
    isPushingToCloud = false;
  }
}

function enqueueCloudPush(dbToPush: AppDatabase): void {
  if (typeof window === 'undefined') return;
  latestPendingPushDb = dbToPush;
  if (!isPushingToCloud) {
    void flushCloudPushQueue();
  }
}

export async function retryPendingCloudPush(): Promise<boolean> {
  if (typeof window === 'undefined') return true;
  if (isPushingToCloud) return false;
  if (!getPendingCloudPushFlag()) return true;
  const localDb = loadDatabase();
  if (!localDb.isConfigured) {
    setPendingCloudPushFlag(false);
    return true;
  }
  latestPendingPushDb = localDb;
  await flushCloudPushQueue();
  return !getPendingCloudPushFlag();
}

export function saveDatabase(db: AppDatabase): AppDatabase {
  const nowMs = Date.now();
  const prevMs = Date.parse(db.lastUpdated || '');
  const nextMs = Math.max(
    nowMs,
    Number.isNaN(prevMs) ? 0 : prevMs + 1,
    lastLocalSaveTimeMs + 1
  );
  lastLocalSaveTimeMs = nextMs;
  lastLocalSaveVersion += 1;

  const updated: AppDatabase = {
    ...db,
    lastUpdated: new Date(nextMs).toISOString(),
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.error('Error guardando en almacenamiento local:', e);
  }

  if (updated.isConfigured) {
    setPendingCloudPushFlag(true);
    emitSyncStatus({
      state:
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'offline'
          : 'syncing',
      pendingCount: Math.max(1, updated.offlineQueue?.length || 0),
    });
  }
  enqueueCloudPush(updated);

  return updated;
}

export async function fetchCloudDatabase(): Promise<AppDatabase | null> {
  if (hasPendingCloudPush()) {
    return null;
  }
  const versionAtStart = lastLocalSaveVersion;

  const acceptRemoteDb = (remoteDb: AppDatabase): AppDatabase | null => {
    if (lastLocalSaveVersion !== versionAtStart || hasPendingCloudPush()) {
      return null;
    }
    const localDb = loadDatabase();
    let nextDb: AppDatabase;
    if (localDb.isConfigured && remoteDb.isConfigured) {
      const localHadNewer = isCloudNewerThanLocal(
        localDb.lastUpdated,
        remoteDb.lastUpdated
      );
      const remoteIsNewer = isCloudNewerThanLocal(
        remoteDb.lastUpdated,
        localDb.lastUpdated
      );
      if (!remoteIsNewer && !localHadNewer) {
        emitSyncStatus({
          state: 'synced',
          pendingCount: 0,
          lastSyncedAt: new Date().toISOString(),
          lastError: null,
        });
        return null;
      }
      nextDb = mergeDatabases(localDb, remoteDb);
    } else if (remoteDb.isConfigured) {
      nextDb = remoteDb;
    } else {
      return null;
    }

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextDb));
    } catch (e) {
      console.error('Error actualizando almacenamiento local:', e);
    }
    emitSyncStatus({
      state: 'synced',
      pendingCount: 0,
      lastSyncedAt: new Date().toISOString(),
      lastError: null,
    });
    return nextDb;
  };

  try {
    const remoteDb = await fetchRawCloudDatabase();
    if (!remoteDb || !remoteDb.isConfigured) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        emitSyncStatus({ isOnline: false, state: 'offline' });
      }
      return null;
    }
    return acceptRemoteDb(remoteDb);
  } catch {
    emitSyncStatus({
      state:
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'offline'
          : 'error',
    });
    return null;
  }
}

export async function forceSyncNow(): Promise<AppDatabase | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    emitSyncStatus({ isOnline: false, state: 'offline' });
    return null;
  }
  emitSyncStatus({ state: 'syncing', lastError: null });
  if (hasFailedCloudPush()) {
    await retryPendingCloudPush();
  }
  return await fetchCloudDatabase();
}

export function appendSyncAction(
  db: AppDatabase,
  actionDescription: string
): AppDatabase {
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  if (isOnline) return db;

  const newItem = {
    id: `sync-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    actionDescription,
    synced: false,
  };
  return {
    ...db,
    offlineQueue: [newItem, ...db.offlineQueue],
  };
}

export function markWholeTerritoryCompleted(
  db: AppDatabase,
  territoryId: string,
  conductorName?: string
): AppDatabase {
  const territory = db.territories.find((t) => t.id === territoryId);
  if (!territory) return db;

  const nowIso = new Date().toISOString();
  const todayStr = getLocalTodayIso();
  const terrBlocks = db.blocks.filter((b) => b.territoryId === territoryId);
  const terrPoints = db.housePoints.filter((p) => p.territoryId === territoryId);
  const resolvedCount = terrPoints.filter(
    (p) => p.status === 'atendido'
  ).length;

  const firstAssignee = getFirstAssigneeName(territory, conductorName);
  const firstEntry = getTerritoryAssignees(territory)[0];
  const startedAt =
    firstEntry?.assignedAt || territory.assignedAt || territory.startedAt || todayStr;

  const updatedTerritories = db.territories.map((t) =>
    t.id === territoryId
      ? {
          ...t,
          status: 'completado' as const,
          completedAt: todayStr,
          lastCompletedAt: todayStr,
          lastConductor: firstAssignee || t.lastConductor,
          updatedAt: nowIso,
        }
      : t
  );

  const updatedBlocks = db.blocks.map((b) =>
    b.territoryId === territoryId
      ? {
          ...b,
          status: 'completada' as BlockStatus,
          lastWorkedAt: todayStr,
          completedAt: todayStr,
          lastCompletedAt: todayStr,
          lastConductor: conductorName || firstAssignee || b.lastConductor,
          updatedAt: nowIso,
        }
      : b
  );

  const newS13Record: S13Record = {
    id: `s13-${Date.now()}`,
    territoryId: territory.id,
    territoryName: territory.name,
    assignedTo: firstAssignee,
    startedAt,
    completedAt: todayStr,
    totalBlocks: terrBlocks.length,
    totalNotAtHomeResolved: resolvedCount,
    notes: 'Marcado como completado',
    updatedAt: nowIso,
  };

  return saveDatabase({
    ...db,
    territories: updatedTerritories,
    blocks: updatedBlocks,
    s13History: [newS13Record, ...db.s13History],
  });
}

export function resetTerritoryForNewCycle(
  db: AppDatabase,
  territoryId: string,
  newConductor?: string
): AppDatabase {
  const nowIso = new Date().toISOString();
  const todayStr = getLocalTodayIso();

  const updatedTerritories = db.territories.map((t) => {
    if (t.id !== territoryId) return t;
    const hasAssignees = getTerritoryAssignees(t).length > 0;
    return {
      ...t,
      status: 'en_curso' as const,
      startedAt: hasAssignees ? todayStr : undefined,
      completedAt: undefined,
      lastCompletedAt: t.completedAt || t.lastCompletedAt,
      lastConductor:
        newConductor && newConductor !== 'Administrador'
          ? newConductor
          : t.lastConductor,
      updatedAt: nowIso,
    };
  });

  const updatedBlocks = db.blocks.map((b) =>
    b.territoryId === territoryId
      ? {
          ...b,
          status: 'pendiente' as BlockStatus,
          lastWorkedAt: undefined,
          completedAt: undefined,
          lastCompletedAt: b.completedAt || b.lastWorkedAt || b.lastCompletedAt,
          updatedAt: nowIso,
        }
      : b
  );

  const nextDeletedIds = { ...(db.deletedIds || {}) };
  const updatedPoints = db.housePoints
    .filter((p) => {
      if (p.territoryId !== territoryId) return true;
      const keep = p.category === 'no_visitar' || p.category === 'casa_rural';
      if (!keep) {
        nextDeletedIds[`hp:${p.id}`] = nowIso;
      }
      return keep;
    })
    .map((p) => {
      if (p.territoryId === territoryId && p.category === 'casa_rural') {
        return {
          ...p,
          status: 'pendiente' as HousePointStatus,
          attempts: [],
          updatedAt: nowIso,
        };
      }
      return p;
    });

  return saveDatabase({
    ...db,
    territories: updatedTerritories,
    blocks: updatedBlocks,
    housePoints: updatedPoints,
    deletedIds: nextDeletedIds,
  });
}

/**
 * Marca un territorio como completado en el historial S-13 y retira todas las
 * asignaciones y salidas asociadas para que los conductores dejen de verlo.
 * NO reinicia las manzanas ni las casas: eso lo hace manualmente un Administrador.
 */
export function completeAndReturnTerritory(
  db: AppDatabase,
  territoryId: string,
  conductorName?: string
): AppDatabase {
  const territory = db.territories.find((t) => t.id === territoryId);
  if (!territory) return db;

  const nowIso = new Date().toISOString();
  const todayStr = getLocalTodayIso();
  const terrBlocks = db.blocks.filter((b) => b.territoryId === territoryId);
  const terrPoints = db.housePoints.filter((p) => p.territoryId === territoryId);
  const resolvedCount = terrPoints.filter(
    (p) => p.status === 'atendido'
  ).length;

  const firstAssignee = getFirstAssigneeName(territory, conductorName);
  const firstEntry = getTerritoryAssignees(territory)[0];
  const startedAt =
    firstEntry?.assignedAt || territory.assignedAt || territory.startedAt || todayStr;

  const newS13Record: S13Record = {
    id: `s13-${Date.now()}`,
    territoryId: territory.id,
    territoryName: territory.name,
    assignedTo: firstAssignee,
    startedAt,
    completedAt: todayStr,
    totalBlocks: terrBlocks.length,
    totalNotAtHomeResolved: resolvedCount,
    notes: 'Completado y devuelto por el conductor',
    updatedAt: nowIso,
  };

  const updatedTerritories = db.territories.map((t) =>
    t.id === territoryId
      ? {
          ...t,
          status: 'completado' as const,
          completedAt: todayStr,
          lastCompletedAt: todayStr,
          lastConductor: firstAssignee,
          assignees: [],
          assignedToId: undefined,
          assignedToName: undefined,
          assignedAt: undefined,
          assignmentNotes: undefined,
          updatedAt: nowIso,
        }
      : t
  );

  const nextDeletedIds = { ...(db.deletedIds || {}) };
  const updatedSchedule = (db.schedule || []).reduce<ScheduleSlot[]>(
    (acc, s) => {
      const origIds = Array.isArray(s.territoryIds) ? s.territoryIds : [];
      const hadTerritory = origIds.includes(territoryId);
      const nextIds = hadTerritory
        ? origIds.filter((id) => id !== territoryId)
        : origIds;
      if (hadTerritory && nextIds.length === 0) {
        nextDeletedIds[`slot:${s.id}`] = nowIso;
        return acc;
      }
      acc.push(
        hadTerritory
          ? { ...s, territoryIds: nextIds, updatedAt: nowIso }
          : s
      );
      return acc;
    },
    []
  );

  return saveDatabase({
    ...db,
    territories: updatedTerritories,
    schedule: updatedSchedule,
    s13History: [newS13Record, ...db.s13History],
    deletedIds: nextDeletedIds,
  });
}

export function findBlockForCoordinates(
  blocks: Block[],
  territoryId: string,
  point: LatLngTuple
): Block | undefined {
  const terrBlocks = blocks.filter((b) => b.territoryId === territoryId);
  return terrBlocks.find((b) => isPointInPolygon(point, b.polygon));
}

/**
 * Genera el identificador único por Manzana + Número correlativo (ej. "1A-1", "1A-2", o "T3-1" en rural)
 */
export function generateHouseShortCode(
  db: AppDatabase,
  territoryId: string,
  blockCode?: string,
  category?: string
): { seqNumber: number; shortCode: string } {
  const territory = db.territories.find((t) => t.id === territoryId);
  const prefix = blockCode
    ? blockCode.toUpperCase()
    : `T${territory?.number ?? 1}`;

  if (category === 'no_visitar') {
    const existingNV = db.housePoints.filter(
      (p) =>
        p.territoryId === territoryId &&
        (blockCode ? p.blockCode === blockCode : !p.blockCode) &&
        p.category === 'no_visitar'
    );
    const maxNVSeq = existingNV.reduce((max, p, idx) => {
      const parsedFromCode = p.shortCode?.match(/-NV(\d+)$/i)?.[1];
      const val =
        p.seqNumber ?? (parsedFromCode ? parseInt(parsedFromCode, 10) : idx + 1);
      return Math.max(max, Number.isFinite(val) ? val : 0);
    }, 0);
    const nextNum = maxNVSeq + 1;
    return { seqNumber: nextNum, shortCode: `${prefix}-NV${nextNum}` };
  }

  const sameGroupPoints = db.housePoints.filter(
    (p) =>
      p.territoryId === territoryId &&
      (blockCode ? p.blockCode === blockCode : !p.blockCode) &&
      p.category !== 'no_visitar'
  );

  const maxSeq = sameGroupPoints.reduce(
    (max, p, idx) => Math.max(max, p.seqNumber ?? idx + 1),
    0
  );
  const nextSeq = maxSeq + 1;
  return {
    seqNumber: nextSeq,
    shortCode: `${prefix}-${nextSeq}`,
  };
}

export function loadCloudConfig(): CloudSyncConfig {
  const envCfg = getEnvCloudConfig();
  try {
    const raw = localStorage.getItem(SUPABASE_CONFIG_KEY);
    if (!raw) return envCfg;
    const parsed = JSON.parse(raw) as Partial<CloudSyncConfig>;
    const supabaseUrl = (parsed.supabaseUrl || envCfg.supabaseUrl || '').trim();
    const supabaseAnonKey = (
      parsed.supabaseAnonKey ||
      envCfg.supabaseAnonKey ||
      ''
    ).trim();
    const congregationId =
      (parsed.congregationId || envCfg.congregationId || 'main').trim() ||
      'main';
    const enabled =
      parsed.enabled !== undefined
        ? Boolean(parsed.enabled && supabaseUrl && supabaseAnonKey)
        : Boolean(supabaseUrl && supabaseAnonKey);
    return {
      supabaseUrl,
      supabaseAnonKey,
      enabled,
      congregationId,
    };
  } catch {
    return envCfg;
  }
}

export function saveCloudConfig(cfg: CloudSyncConfig): void {
  localStorage.setItem(
    SUPABASE_CONFIG_KEY,
    JSON.stringify({
      ...cfg,
      supabaseUrl: cfg.supabaseUrl.trim(),
      supabaseAnonKey: cfg.supabaseAnonKey.trim(),
      congregationId: (cfg.congregationId || 'main').trim() || 'main',
    })
  );
}

export const CONDUCTOR_LIVE_LOCATIONS_SQL = `create table if not exists public.conductor_live_locations (
  id text primary key,
  congregation_id text not null,
  conductor_id text not null,
  conductor_name text not null,
  lat double precision not null,
  lng double precision not null,
  accuracy double precision,
  heading double precision,
  slot_id text,
  territory_id text,
  territory_name text,
  updated_at timestamptz not null default now()
);

create index if not exists idx_conductor_live_locations_cong_updated
  on public.conductor_live_locations (congregation_id, updated_at desc);

alter table public.conductor_live_locations enable row level security;

drop policy if exists "Allow anon read conductor_live_locations" on public.conductor_live_locations;
create policy "Allow anon read conductor_live_locations"
  on public.conductor_live_locations
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Allow anon insert conductor_live_locations" on public.conductor_live_locations;
create policy "Allow anon insert conductor_live_locations"
  on public.conductor_live_locations
  for insert
  to anon, authenticated
  with check (true);

drop policy if exists "Allow anon update conductor_live_locations" on public.conductor_live_locations;
create policy "Allow anon update conductor_live_locations"
  on public.conductor_live_locations
  for update
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow anon delete conductor_live_locations" on public.conductor_live_locations;
create policy "Allow anon delete conductor_live_locations"
  on public.conductor_live_locations
  for delete
  to anon, authenticated
  using (true);`;

export const CONGREGATION_STATE_SQL = `create table if not exists public.congregation_state (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz default now()
);

alter table public.congregation_state enable row level security;

drop policy if exists "Allow anon read congregation_state" on public.congregation_state;
create policy "Allow anon read congregation_state"
  on public.congregation_state
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Allow anon insert congregation_state" on public.congregation_state;
create policy "Allow anon insert congregation_state"
  on public.congregation_state
  for insert
  to anon, authenticated
  with check (true);

drop policy if exists "Allow anon update congregation_state" on public.congregation_state;
create policy "Allow anon update congregation_state"
  on public.congregation_state
  for update
  to anon, authenticated
  using (true)
  with check (true);

${CONDUCTOR_LIVE_LOCATIONS_SQL}`;

export interface SupabaseConnectResult {
  status: 'loaded' | 'empty' | 'missing_table' | 'error';
  db?: AppDatabase;
  message: string;
  existingTables?: string[];
}

export async function connectAndFetchFromSupabase(
  cfg: CloudSyncConfig
): Promise<SupabaseConnectResult> {
  const cleanUrl = cfg.supabaseUrl.trim().replace(/\/$/, '');
  const cleanKey = cfg.supabaseAnonKey.trim();
  const rowId = getSupabaseRowId(cfg);

  if (!cleanUrl || !cleanKey) {
    return {
      status: 'error',
      message: '❌ Ingrese Supabase Project URL y Anon Key.',
    };
  }

  saveCloudConfig({
    supabaseUrl: cleanUrl,
    supabaseAnonKey: cleanKey,
    enabled: true,
    congregationId: rowId,
  });

  const fetchExistingTables = async (): Promise<string[]> => {
    try {
      const schemaRes = await fetch(`${cleanUrl}/rest/v1/`, {
        headers: {
          apikey: cleanKey,
          Authorization: `Bearer ${cleanKey}`,
        },
        cache: 'no-store',
      });
      if (!schemaRes.ok) return [];
      const spec = (await schemaRes.json()) as {
        paths?: Record<string, unknown>;
      };
      if (!spec?.paths) return [];
      return Object.keys(spec.paths)
        .map((p) => p.replace(/^\//, ''))
        .filter((name) => Boolean(name) && !name.startsWith('rpc/'));
    } catch {
      return [];
    }
  };

  try {
    const res = await fetch(
      `${cleanUrl}/rest/v1/congregation_state?id=eq.${encodeURIComponent(
        rowId
      )}&select=payload`,
      {
        headers: {
          apikey: cleanKey,
          Authorization: `Bearer ${cleanKey}`,
        },
        cache: 'no-store',
      }
    );

    if (res.ok) {
      const rows = (await res.json()) as Array<{ payload?: AppDatabase }>;
      if (Array.isArray(rows) && rows[0]?.payload) {
        const remoteDb = sanitizeDatabase({
          ...rows[0].payload,
          isConfigured: true,
        });
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(remoteDb));
        } catch {
          // Ignore storage quota issues
        }
        return {
          status: 'loaded',
          db: remoteDb,
          message: '✅ ¡Datos de la congregación cargados desde Supabase!',
        };
      }

      const existingTables = await fetchExistingTables();
      return {
        status: 'empty',
        existingTables,
        message: `✅ Conectado a Supabase correctamente, pero la tabla "congregation_state" aún no tiene datos guardados para el ID "${rowId}".`,
      };
    }

    const errText = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      return {
        status: 'error',
        message:
          '❌ Clave Supabase Anon Key inválida o sin permisos (401/403). Verifica que copiaste la clave "anon public".',
      };
    }

    if (
      res.status === 404 ||
      errText.includes('PGRST205') ||
      errText.includes('congregation_state')
    ) {
      const existingTables = await fetchExistingTables();
      return {
        status: 'missing_table',
        existingTables,
        message:
          '⚠️ Conectado a tu proyecto de Supabase, pero aún no existe la tabla "congregation_state".',
      };
    }

    return {
      status: 'error',
      message: `❌ Error de Supabase (${res.status}): ${errText || res.statusText}`,
    };
  } catch (err) {
    return {
      status: 'error',
      message: `❌ No se pudo conectar con Supabase: ${
        err instanceof Error ? err.message : 'Error de red'
      }`,
    };
  }
}

/**
 * Filtra una base de datos para entregar a enlaces de publicadores (?grupo= / ?territorio=)
 * únicamente los territorios, manzanas y casas permitidos, eliminando PINs e historial S-13.
 */
export function stripSensitiveDataForPublisher(
  db: AppDatabase,
  slotId: string | null,
  territoryId: string | null
): AppDatabase {
  const sanitized = sanitizeDatabase(db);
  const matchedSlot = slotId
    ? sanitized.schedule.find((s) => s.id === slotId)
    : undefined;
  const allowedTerrIds = new Set<string>(
    matchedSlot?.territoryIds || (territoryId ? [territoryId] : [])
  );

  return sanitizeDatabase({
    ...sanitized,
    isConfigured: sanitized.isConfigured,
    adminPin: '',
    conductors: [],
    s13History: [],
    pushNotifications: [],
    customLocations: [],
    schedule: matchedSlot ? [matchedSlot] : [],
    territories: sanitized.territories.filter((t) => allowedTerrIds.has(t.id)),
    blocks: sanitized.blocks.filter((b) => allowedTerrIds.has(b.territoryId)),
    housePoints: sanitized.housePoints.filter((p) =>
      allowedTerrIds.has(p.territoryId)
    ),
  });
}

export function loadPublisherCache(): AppDatabase {
  try {
    const raw = localStorage.getItem(PUBLISHER_STORAGE_KEY);
    if (!raw) return getBlankLiveDatabase();
    return sanitizeDatabase(JSON.parse(raw) as Partial<AppDatabase>);
  } catch {
    return getBlankLiveDatabase();
  }
}

export function savePublisherCache(scopedDb: AppDatabase): void {
  try {
    localStorage.setItem(PUBLISHER_STORAGE_KEY, JSON.stringify(scopedDb));
  } catch {
    // Ignore storage quota errors
  }
}

export interface PublisherHouseMutation {
  type: 'add' | 'update_status' | 'edit';
  point: HousePoint;
  blockInProgressId?: string;
  todayStr: string;
}

function loadPendingPublisherMutations(): PublisherHouseMutation[] {
  try {
    const raw = localStorage.getItem(PUBLISHER_PENDING_MUTATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePendingPublisherMutations(list: PublisherHouseMutation[]): void {
  try {
    if (list.length === 0) {
      localStorage.removeItem(PUBLISHER_PENDING_MUTATIONS_KEY);
    } else {
      localStorage.setItem(PUBLISHER_PENDING_MUTATIONS_KEY, JSON.stringify(list));
    }
  } catch {
    // Ignore storage errors
  }
}

function applyPublisherMutationToFullDb(
  fullDb: AppDatabase,
  mutation: PublisherHouseMutation
): AppDatabase {
  const nowIso = mutation.point.updatedAt || new Date().toISOString();
  const exists = fullDb.housePoints.some((p) => p.id === mutation.point.id);
  let nextPoints: HousePoint[];

  if (exists) {
    nextPoints = fullDb.housePoints.map((p) =>
      p.id === mutation.point.id ? mergeHousePoints(p, mutation.point) : p
    );
  } else {
    nextPoints = [mutation.point, ...fullDb.housePoints];
  }

  const nextBlocks = mutation.blockInProgressId
    ? fullDb.blocks.map((b) =>
        b.id === mutation.blockInProgressId && b.status === 'pendiente'
          ? {
              ...b,
              status: 'en_progreso' as BlockStatus,
              lastWorkedAt: mutation.todayStr,
              updatedAt: nowIso,
            }
          : b
      )
    : fullDb.blocks;

  return {
    ...fullDb,
    housePoints: nextPoints,
    blocks: nextBlocks,
    lastUpdated: new Date(
      Math.max(Date.now(), parseIsoMs(fullDb.lastUpdated) + 1)
    ).toISOString(),
  };
}

export async function fetchPublisherScopedDatabase(
  slotId: string | null,
  territoryId: string | null
): Promise<AppDatabase | null> {
  try {
    const supa = loadCloudConfig();
    if (supa.enabled && supa.supabaseUrl && supa.supabaseAnonKey) {
      const cleanUrl = supa.supabaseUrl.trim().replace(/\/$/, '');
      const cleanKey = supa.supabaseAnonKey.trim();
      const rowId = getSupabaseRowId(supa);

      // Intentar RPC con alcance restringido si está instalada en Supabase
      try {
        const rpcRes = await fetch(
          `${cleanUrl}/rest/v1/rpc/get_publisher_view`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: cleanKey,
              Authorization: `Bearer ${cleanKey}`,
            },
            body: JSON.stringify({
              p_congregation_id: rowId,
              p_slot_id: slotId,
              p_territory_id: territoryId,
            }),
            cache: 'no-store',
          }
        );
        if (rpcRes.ok) {
          const payload = (await rpcRes.json()) as AppDatabase | null;
          if (payload && payload.isConfigured) {
            const scoped = stripSensitiveDataForPublisher(
              payload,
              slotId,
              territoryId
            );
            savePublisherCache(scoped);
            emitSyncStatus({
              state: 'synced',
              pendingCount: loadPendingPublisherMutations().length,
              lastSyncedAt: new Date().toISOString(),
              lastError: null,
            });
            return scoped;
          }
        }
      } catch {
        // Fallback al método estándar si la RPC no existe o falla
      }

      const rawDb = await fetchRawCloudDatabase();
      if (rawDb && rawDb.isConfigured) {
        const scoped = stripSensitiveDataForPublisher(
          rawDb,
          slotId,
          territoryId
        );
        savePublisherCache(scoped);
        emitSyncStatus({
          state: 'synced',
          pendingCount: loadPendingPublisherMutations().length,
          lastSyncedAt: new Date().toISOString(),
          lastError: null,
        });
        return scoped;
      }
      return null;
    }

    // Servidor local (/api/publisher-state o fallback a /api/cloud-state)
    const params = new URLSearchParams();
    if (slotId) params.set('grupo', slotId);
    if (territoryId) params.set('territorio', territoryId);

    const scopedRes = await fetch(`/api/publisher-state?${params.toString()}`, {
      cache: 'no-store',
    });
    if (scopedRes.ok) {
      const data = (await scopedRes.json()) as AppDatabase | null;
      if (data && data.isConfigured) {
        const scoped = stripSensitiveDataForPublisher(data, slotId, territoryId);
        savePublisherCache(scoped);
        emitSyncStatus({
          state: 'synced',
          pendingCount: loadPendingPublisherMutations().length,
          lastSyncedAt: new Date().toISOString(),
          lastError: null,
        });
        return scoped;
      }
    }

    const rawDb = await fetchRawCloudDatabase();
    if (rawDb && rawDb.isConfigured) {
      const scoped = stripSensitiveDataForPublisher(rawDb, slotId, territoryId);
      savePublisherCache(scoped);
      emitSyncStatus({
        state: 'synced',
        pendingCount: loadPendingPublisherMutations().length,
        lastSyncedAt: new Date().toISOString(),
        lastError: null,
      });
      return scoped;
    }
    return null;
  } catch {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      emitSyncStatus({ isOnline: false, state: 'offline' });
    }
    return null;
  }
}

async function sendSinglePublisherMutation(
  mutation: PublisherHouseMutation
): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  const supa = loadCloudConfig();
  if (supa.enabled && supa.supabaseUrl && supa.supabaseAnonKey) {
    const cleanUrl = supa.supabaseUrl.trim().replace(/\/$/, '');
    const cleanKey = supa.supabaseAnonKey.trim();
    const rowId = getSupabaseRowId(supa);

    try {
      const rpcRes = await fetch(
        `${cleanUrl}/rest/v1/rpc/publisher_upsert_house_point`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: cleanKey,
            Authorization: `Bearer ${cleanKey}`,
          },
          body: JSON.stringify({
            p_congregation_id: rowId,
            p_point: mutation.point,
            p_block_id: mutation.blockInProgressId || null,
            p_today: mutation.todayStr,
          }),
        }
      );
      if (rpcRes.ok) {
        return true;
      }
    } catch {
      // Fallback si la RPC no está instalada
    }

    const fullRemote = await fetchRawCloudDatabase();
    if (!fullRemote || !fullRemote.isConfigured) return false;
    const updatedFull = applyPublisherMutationToFullDb(fullRemote, mutation);
    const pushRes = await pushDatabaseToSupabase(updatedFull, supa);
    return pushRes.ok;
  }

  const fullRemote = await fetchRawCloudDatabase();
  if (!fullRemote || !fullRemote.isConfigured) return false;
  const updatedFull = applyPublisherMutationToFullDb(fullRemote, mutation);
  try {
    const res = await fetch('/api/cloud-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updatedFull),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function flushPendingPublisherMutations(): Promise<void> {
  const queue = loadPendingPublisherMutations();
  if (queue.length === 0) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    emitSyncStatus({
      isOnline: false,
      state: 'offline',
      pendingCount: queue.length,
    });
    return;
  }

  emitSyncStatus({ state: 'syncing', pendingCount: queue.length });
  const remaining: PublisherHouseMutation[] = [];
  for (let i = 0; i < queue.length; i++) {
    const ok = await sendSinglePublisherMutation(queue[i]);
    if (!ok) {
      remaining.push(...queue.slice(i));
      break;
    }
  }
  savePendingPublisherMutations(remaining);
  emitSyncStatus({
    state: remaining.length === 0 ? 'synced' : 'error',
    pendingCount: remaining.length,
    lastSyncedAt: remaining.length === 0 ? new Date().toISOString() : undefined,
    lastError:
      remaining.length > 0 ? 'Pendiente de sincronizar con la nube' : null,
  });
}

export async function pushPublisherHouseMutation(
  mutation: PublisherHouseMutation
): Promise<{ ok: boolean }> {
  emitSyncStatus({
    state:
      typeof navigator !== 'undefined' && !navigator.onLine
        ? 'offline'
        : 'syncing',
    pendingCount: loadPendingPublisherMutations().length + 1,
  });

  const ok = await sendSinglePublisherMutation(mutation);
  if (ok) {
    await flushPendingPublisherMutations();
    emitSyncStatus({
      state: 'synced',
      pendingCount: loadPendingPublisherMutations().length,
      lastSyncedAt: new Date().toISOString(),
      lastError: null,
    });
    return { ok: true };
  }

  const nextQueue = [...loadPendingPublisherMutations(), mutation];
  savePendingPublisherMutations(nextQueue);
  emitSyncStatus({
    state:
      typeof navigator !== 'undefined' && !navigator.onLine
        ? 'offline'
        : 'error',
    pendingCount: nextQueue.length,
    lastError: 'Guardado localmente; se enviará al recuperar señal.',
  });
  return { ok: false };
}

export const SECURE_SUPABASE_SQL = `-- Opcional: Funciones RPC seguras para enlaces de Publicadores (?grupo= / ?territorio=)
-- Evita que los enlaces de publicadores descarguen PINs, historial S-13 o territorios ajenos.
create or replace function public.get_publisher_view(
  p_congregation_id text,
  p_slot_id text default null,
  p_territory_id text default null
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_payload jsonb;
  v_slot jsonb;
  v_terr_ids jsonb;
begin
  select payload into v_payload
  from public.congregation_state
  where id = coalesce(nullif(trim(p_congregation_id), ''), 'main');

  if v_payload is null then
    return null;
  end if;

  if p_slot_id is not null and p_slot_id <> '' then
    select elem into v_slot
    from jsonb_array_elements(coalesce(v_payload->'schedule', '[]'::jsonb)) elem
    where elem->>'id' = p_slot_id
    limit 1;
    v_terr_ids := coalesce(v_slot->'territoryIds', '[]'::jsonb);
  elsif p_territory_id is not null and p_territory_id <> '' then
    v_slot := null;
    v_terr_ids := jsonb_build_array(p_territory_id);
  else
    return null;
  end if;

  return jsonb_build_object(
    'isConfigured', coalesce(v_payload->'isConfigured', 'true'::jsonb),
    'congregationName', coalesce(v_payload->'congregationName', '""'::jsonb),
    'adminPin', '""'::jsonb,
    'conductors', '[]'::jsonb,
    's13History', '[]'::jsonb,
    'pushNotifications', '[]'::jsonb,
    'customLocations', '[]'::jsonb,
    'notificationTemplates', '[]'::jsonb,
    'offlineQueue', '[]'::jsonb,
    'lastUpdated', coalesce(v_payload->'lastUpdated', to_jsonb(now())),
    'schedule', case when v_slot is not null then jsonb_build_array(v_slot) else '[]'::jsonb end,
    'territories', coalesce((
      select jsonb_agg(t)
      from jsonb_array_elements(coalesce(v_payload->'territories', '[]'::jsonb)) t
      where t->>'id' in (select jsonb_array_elements_text(v_terr_ids))
    ), '[]'::jsonb),
    'blocks', coalesce((
      select jsonb_agg(b)
      from jsonb_array_elements(coalesce(v_payload->'blocks', '[]'::jsonb)) b
      where b->>'territoryId' in (select jsonb_array_elements_text(v_terr_ids))
    ), '[]'::jsonb),
    'housePoints', coalesce((
      select jsonb_agg(h)
      from jsonb_array_elements(coalesce(v_payload->'housePoints', '[]'::jsonb)) h
      where h->>'territoryId' in (select jsonb_array_elements_text(v_terr_ids))
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.publisher_upsert_house_point(
  p_congregation_id text,
  p_point jsonb,
  p_block_id text default null,
  p_today text default null
)
returns boolean
language plpgsql
security definer
as $$
declare
  v_id text := coalesce(nullif(trim(p_congregation_id), ''), 'main');
  v_payload jsonb;
  v_point_id text := p_point->>'id';
  v_points jsonb;
  v_blocks jsonb;
  v_now text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  select payload into v_payload from public.congregation_state where id = v_id for update;
  if v_payload is null or v_point_id is null then
    return false;
  end if;

  if coalesce(p_point->>'category', '') = 'no_visitar' then
    return false;
  end if;

  select coalesce(jsonb_agg(elem), '[]'::jsonb) into v_points
  from jsonb_array_elements(coalesce(v_payload->'housePoints', '[]'::jsonb)) elem
  where elem->>'id' <> v_point_id;

  v_points := jsonb_build_array(p_point) || v_points;

  if p_block_id is not null and p_block_id <> '' then
    select coalesce(jsonb_agg(
      case
        when b->>'id' = p_block_id and b->>'status' = 'pendiente' then
          b || jsonb_build_object('status', 'en_progreso', 'lastWorkedAt', coalesce(p_today, ''), 'updatedAt', v_now)
        else b
      end
    ), '[]'::jsonb) into v_blocks
    from jsonb_array_elements(coalesce(v_payload->'blocks', '[]'::jsonb)) b;
  else
    v_blocks := coalesce(v_payload->'blocks', '[]'::jsonb);
  end if;

  v_payload := jsonb_set(v_payload, '{housePoints}', v_points);
  v_payload := jsonb_set(v_payload, '{blocks}', v_blocks);
  v_payload := jsonb_set(v_payload, '{lastUpdated}', to_jsonb(v_now));

  update public.congregation_state
  set payload = v_payload, updated_at = now()
  where id = v_id;

  return true;
end;
$$;

grant execute on function public.get_publisher_view(text, text, text) to anon, authenticated;
grant execute on function public.publisher_upsert_house_point(text, jsonb, text, text) to anon, authenticated;`;
