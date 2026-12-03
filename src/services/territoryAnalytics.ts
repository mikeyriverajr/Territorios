import { AppDatabase, Territory } from '../types/territory';
import { getCurrentServiceYear } from './s13PdfGenerator';
import { getLocalTodayIso, getTerritoryAssignees } from './storageAndSync';

export type TerritoryHealthCategory =
  | 'reciente'
  | 'por_vencer'
  | 'atrasado'
  | 'asignacion_estancada'
  | 'nunca_trabajado';

export interface TerritoryHealthInfo {
  territoryId: string;
  lastCompletedAt: string;
  lastWorkedAt: string;
  daysSinceLastCompleted: number | null;
  daysAssigned: number | null;
  isAssigned: boolean;
  completedBlocks: number;
  totalBlocks: number;
  blockProgressPct: number;
  pendingNotAtHome: number;
  category: TerritoryHealthCategory;
  label: string;
  colorHex: string;
  priorityScore: number;
  reason: string;
}

export interface CongregationCoverageSummary {
  serviceYear: string;
  totalTerritories: number;
  coveredThisServiceYear: number;
  coveredPct: number;
  avgTurnaroundDays: number | null;
  overdueCount: number;
  stalledCount: number;
  neverWorkedCount: number;
  healthByTerritoryId: Record<string, TerritoryHealthInfo>;
  stalledTerritories: Array<{
    territory: Territory;
    health: TerritoryHealthInfo;
  }>;
  overdueTerritories: Array<{
    territory: Territory;
    health: TerritoryHealthInfo;
  }>;
}

/**
 * Calcula la diferencia en días calendario entre dos fechas YYYY-MM-DD.
 */
export function daysBetweenIso(startIso?: string, endIso?: string): number | null {
  if (!startIso || !endIso) return null;
  const s = startIso.trim().slice(0, 10);
  const e = endIso.trim().slice(0, 10);
  const m1 = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const m2 = e.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m1 || !m2) return null;

  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.round((t2 - t1) / 86400000);
}

function getServiceYearDateRange(serviceYear: string): {
  start: string;
  end: string;
} {
  const [startYearStr, endYearStr] = serviceYear.split('-');
  return {
    start: `${startYearStr}-09-01`,
    end: `${endYearStr}-08-31`,
  };
}

/**
 * Evalúa el estado de salud, antigüedad y prioridad de rotación de un territorio.
 */
export function getTerritoryHealth(
  t: Territory,
  db: AppDatabase,
  todayIso: string = getLocalTodayIso()
): TerritoryHealthInfo {
  const completedDates: string[] = [];
  if (t.completedAt) completedDates.push(t.completedAt.slice(0, 10));
  if (t.lastCompletedAt) completedDates.push(t.lastCompletedAt.slice(0, 10));
  db.s13History
    .filter((r) => r.territoryId === t.id && r.completedAt)
    .forEach((r) => completedDates.push(r.completedAt.slice(0, 10)));

  const lastCompletedAt =
    completedDates.length > 0
      ? completedDates.sort((a, b) => b.localeCompare(a))[0]
      : '';

  const terrBlocks = db.blocks.filter((b) => b.territoryId === t.id);
  const completedBlocks = terrBlocks.filter(
    (b) => b.status === 'completada'
  ).length;
  const totalBlocks = terrBlocks.length;
  const blockProgressPct =
    totalBlocks > 0 ? Math.round((completedBlocks / totalBlocks) * 100) : 0;

  const workedDates = [...completedDates];
  terrBlocks.forEach((b) => {
    const d = b.completedAt || b.lastCompletedAt || b.lastWorkedAt;
    if (d) workedDates.push(d.slice(0, 10));
  });
  db.housePoints
    .filter((p) => p.territoryId === t.id && p.category === 'casa_rural')
    .forEach((p) => {
      p.attempts?.forEach((att) => {
        if (att.date) workedDates.push(att.date.slice(0, 10));
      });
    });
  const lastWorkedAt =
    workedDates.length > 0
      ? workedDates.sort((a, b) => b.localeCompare(a))[0]
      : '';

  const pendingNotAtHome = db.housePoints.filter(
    (p) => p.territoryId === t.id && p.status === 'no_en_casa'
  ).length;

  const assignees = getTerritoryAssignees(t);
  const isAssigned = assignees.length > 0;
  const earliestAssignedAt =
    assignees
      .map((a) => a.assignedAt)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b))[0] ||
    t.assignedAt ||
    t.startedAt ||
    '';

  const daysAssigned =
    isAssigned && earliestAssignedAt
      ? daysBetweenIso(earliestAssignedAt, todayIso)
      : null;

  const daysSinceLastCompleted = lastCompletedAt
    ? daysBetweenIso(lastCompletedAt, todayIso)
    : null;

  let category: TerritoryHealthCategory = 'reciente';
  let label = 'Al día';
  let colorHex = '#10b981';
  let reason =
    daysSinceLastCompleted !== null
      ? `Completado hace ${daysSinceLastCompleted}d`
      : 'Al día';

  if (
    isAssigned &&
    t.status !== 'completado' &&
    daysAssigned !== null &&
    daysAssigned >= 120
  ) {
    category = 'asignacion_estancada';
    label = 'Estancado (+4 meses)';
    colorHex = '#7c3aed';
    reason = `Asignado hace ${daysAssigned} días`;
  } else if (!lastCompletedAt) {
    category = 'nunca_trabajado';
    label = 'Nunca trabajado';
    colorHex = '#dc2626';
    reason = 'Sin fecha previa';
  } else if (daysSinceLastCompleted !== null && daysSinceLastCompleted >= 180) {
    category = 'atrasado';
    label = 'Atrasado (+6 meses)';
    colorHex = '#dc2626';
    reason = `Hace ${daysSinceLastCompleted}d`;
  } else if (daysSinceLastCompleted !== null && daysSinceLastCompleted >= 90) {
    category = 'por_vencer';
    label = 'Próximo a vencer';
    colorHex = '#f59e0b';
    reason = `Hace ${daysSinceLastCompleted}d`;
  }

  let priorityScore = 0;
  if (!isAssigned) {
    if (category === 'nunca_trabajado') {
      priorityScore = 1000 - t.number * 0.01;
    } else if (category === 'atrasado') {
      priorityScore = 600 + (daysSinceLastCompleted ?? 180);
    } else if (category === 'por_vencer') {
      priorityScore = 300 + (daysSinceLastCompleted ?? 90);
    } else {
      priorityScore = 50 + (daysSinceLastCompleted ?? 0);
    }
  } else if (category === 'asignacion_estancada') {
    priorityScore = 40 + (daysAssigned ?? 120) * 0.1;
  } else {
    priorityScore = 10 + (daysSinceLastCompleted ?? 0) * 0.05;
  }

  return {
    territoryId: t.id,
    lastCompletedAt,
    lastWorkedAt,
    daysSinceLastCompleted,
    daysAssigned,
    isAssigned,
    completedBlocks,
    totalBlocks,
    blockProgressPct,
    pendingNotAtHome,
    category,
    label,
    colorHex,
    priorityScore,
    reason,
  };
}

/**
 * Resume la salud de cobertura de toda la congregación para el año de servicio actual.
 */
export function getCongregationCoverageSummary(
  db: AppDatabase,
  todayIso: string = getLocalTodayIso()
): CongregationCoverageSummary {
  const serviceYear = getCurrentServiceYear();
  const { start, end } = getServiceYearDateRange(serviceYear);
  const healthByTerritoryId: Record<string, TerritoryHealthInfo> = {};
  const stalledTerritories: Array<{
    territory: Territory;
    health: TerritoryHealthInfo;
  }> = [];
  const overdueTerritories: Array<{
    territory: Territory;
    health: TerritoryHealthInfo;
  }> = [];

  let coveredThisServiceYear = 0;
  let overdueCount = 0;
  let stalledCount = 0;
  let neverWorkedCount = 0;

  for (const t of db.territories) {
    const health = getTerritoryHealth(t, db, todayIso);
    healthByTerritoryId[t.id] = health;

    const coveredInS13 = db.s13History.some(
      (r) =>
        r.territoryId === t.id &&
        r.completedAt &&
        r.completedAt.slice(0, 10) >= start &&
        r.completedAt.slice(0, 10) <= end
    );
    const coveredByField =
      (t.completedAt &&
        t.completedAt.slice(0, 10) >= start &&
        t.completedAt.slice(0, 10) <= end) ||
      (t.lastCompletedAt &&
        t.lastCompletedAt.slice(0, 10) >= start &&
        t.lastCompletedAt.slice(0, 10) <= end);

    if (coveredInS13 || coveredByField) {
      coveredThisServiceYear += 1;
    }

    if (health.category === 'asignacion_estancada') {
      stalledCount += 1;
      stalledTerritories.push({ territory: t, health });
    }
    if (
      health.category === 'atrasado' ||
      health.category === 'nunca_trabajado'
    ) {
      overdueCount += 1;
      overdueTerritories.push({ territory: t, health });
    }
    if (health.category === 'nunca_trabajado') {
      neverWorkedCount += 1;
    }
  }

  stalledTerritories.sort(
    (a, b) => (b.health.daysAssigned ?? 0) - (a.health.daysAssigned ?? 0)
  );
  overdueTerritories.sort(
    (a, b) => b.health.priorityScore - a.health.priorityScore
  );

  const durations = db.s13History
    .map((r) => daysBetweenIso(r.startedAt, r.completedAt))
    .filter((d): d is number => d !== null && d >= 0);

  const avgTurnaroundDays =
    durations.length > 0
      ? Math.round(durations.reduce((sum, d) => sum + d, 0) / durations.length)
      : null;

  const totalTerritories = db.territories.length;
  const coveredPct =
    totalTerritories > 0
      ? Math.round((coveredThisServiceYear / totalTerritories) * 100)
      : 0;

  return {
    serviceYear,
    totalTerritories,
    coveredThisServiceYear,
    coveredPct,
    avgTurnaroundDays,
    overdueCount,
    stalledCount,
    neverWorkedCount,
    healthByTerritoryId,
    stalledTerritories,
    overdueTerritories,
  };
}

/**
 * Sugiere territorios prioritarios (sin asignar primero, nunca trabajados o más atrasados)
 * para acelerar la programación semanal.
 */
export function getSuggestedPriorityTerritories(
  db: AppDatabase,
  excludeIds: string[] = [],
  limit = 5
): Array<{ territory: Territory; health: TerritoryHealthInfo }> {
  const excluded = new Set(excludeIds);
  const todayIso = getLocalTodayIso();

  return db.territories
    .filter((t) => !excluded.has(t.id))
    .map((territory) => ({
      territory,
      health: getTerritoryHealth(territory, db, todayIso),
    }))
    .filter((item) => !item.health.isAssigned)
    .sort((a, b) => b.health.priorityScore - a.health.priorityScore)
    .slice(0, limit);
}
