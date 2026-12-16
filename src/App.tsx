import React, { useEffect, useState } from 'react';
import { HelpCircle, LogOut, RefreshCw, ShieldCheck, User } from 'lucide-react';
import {
  AppDatabase,
  Block,
  BlockStatus,
  ConductorUser,
  HousePoint,
  HousePointCategory,
  HousePointStatus,
  MeetingLocation,
  PushNotificationItem,
  PushNotificationTemplate,
  ScheduleSlot,
  Territory,
  TerritoryAssignee,
} from './types/territory';
import {
  appendSyncAction,
  clearAuthSession,
  completeAndReturnTerritory,
  DB_MERGED_EVENT,
  fetchCloudDatabase,
  fetchPublisherScopedDatabase,
  findBlockForCoordinates,
  flushPendingPublisherMutations,
  forceSyncNow,
  generateHouseShortCode,
  getLocalSaveVersion,
  getLocalTimeOfDay,
  getLocalTodayIso,
  getSlotConductors,
  getTerritoryAssignees,
  hasFailedCloudPush,
  hasPendingCloudPush,
  isCloudNewerThanLocal,
  isTerritoryAssignedTo,
  loadDatabase,
  loadPublisherCache,
  loadSavedAuthSession,
  markWholeTerritoryCompleted,
  mergeDatabases,
  pushPublisherHouseMutation,
  recordDeletion,
  resetTerritoryForNewCycle,
  retryPendingCloudPush,
  sanitizeDatabase,
  saveAuthSession,
  saveDatabase,
  savePublisherCache,
  syncTerritoryAssigneeFields,
} from './services/storageAndSync';
import {
  createSessionVerifier,
  hashPin,
  isHashedPin,
  verifyPin,
} from './services/pinSecurity';
import {
  isPointInPolygon
} from './services/kmlImporter';
import { clearConductorLiveLocation } from './services/liveLocationService';
import { StartupWizard } from './components/StartupWizard';
import { LoginView } from './components/LoginView';
import { ConductorPortal } from './components/ConductorPortal';
import { PublisherLightView } from './components/PublisherLightView';
import { FieldMapView } from './components/FieldMapView';
import { GeneralMapView } from './components/GeneralMapView';
import { AdminDashboard } from './components/AdminDashboard';
import { HelpCenterModal } from './components/HelpCenterModal';
import { WeeklyScheduleModal } from './components/WeeklyScheduleModal';
import { HelpCategoryId } from './services/helpContent';
import { TerriMapLogo } from './components/TerriMapLogo';
import { SyncStatusPill } from './components/SyncStatusPill';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('Error no controlado capturado por ErrorBoundary:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-900 text-white flex items-center justify-center p-4">
          <div className="bg-slate-800 border-2 border-red-500 rounded-3xl p-6 sm:p-8 max-w-lg w-full space-y-4 shadow-2xl text-center">
            <div className="w-16 h-16 rounded-2xl bg-red-900/60 text-red-400 flex items-center justify-center mx-auto text-3xl">
              ⚠️
            </div>
            <h1 className="text-xl font-black">Se produjo un problema al cargar el panel</h1>
            <p className="text-xs text-slate-300">
              El sistema ha evitado que la pantalla quede en blanco.
            </p>
            <div className="p-3 bg-slate-950 rounded-xl border border-slate-700 text-left font-mono text-xs text-red-300 max-h-40 overflow-y-auto">
              {this.state.error?.message || 'Error desconocido'}
            </div>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, error: null });
                  window.location.reload();
                }}
                className="flex-1 py-3 bg-blue-600 hover:bg-blue-700 font-extrabold text-xs rounded-xl cursor-pointer"
              >
                Reintentar / Recargar
              </button>
              <button
                type="button"
                onClick={() => {
                  window.location.href = window.location.pathname;
                }}
                className="flex-1 py-3 bg-slate-700 hover:bg-slate-600 font-bold text-xs rounded-xl cursor-pointer"
              >
                Volver al Inicio
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function isPublisherLinkUrl(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return Boolean(
    params.get('grupo') || params.get('salida') || params.get('territorio')
  );
}

function dbMatchesPublisherLink(
  database: AppDatabase,
  slotId: string | null,
  territoryId: string | null
): boolean {
  if (!database.isConfigured) return false;
  if (slotId) {
    const slot = (database.schedule || []).find((s) => s.id === slotId);
    if (
      slot &&
      Array.isArray(slot.territoryIds) &&
      slot.territoryIds.some((tid) =>
        database.territories.some((t) => t.id === tid)
      )
    ) {
      return true;
    }
  }
  if (territoryId) {
    if (database.territories.some((t) => t.id === territoryId)) {
      return true;
    }
  }
  return false;
}

export const App: React.FC = () => {
  const [authRole, setAuthRole] = useState<
    'admin' | 'conductor' | 'publisher_link' | null
  >(() => (isPublisherLinkUrl() ? 'publisher_link' : null));

  const [db, setDb] = useState<AppDatabase>(() =>
    isPublisherLinkUrl() ? loadPublisherCache() : loadDatabase()
  );

  const [loggedConductor, setLoggedConductor] = useState<ConductorUser | null>(
    null
  );

  const [publisherSlotId, setPublisherSlotId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('grupo') || params.get('salida') || null;
  });

  const [publisherTerritoryId, setPublisherTerritoryId] = useState<
    string | null
  >(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('territorio') || null;
  });

  const [mapOpenForTerritoryId, setMapOpenForTerritoryId] = useState<
    string | null
  >(null);
  const [activeSlotForMap, setActiveSlotForMap] = useState<ScheduleSlot | null>(
    null
  );
  const [isGeneralMapOpen, setIsGeneralMapOpen] = useState<boolean>(false);

  const [initialCloudCheckDone, setInitialCloudCheckDone] = useState<boolean>(
    () =>
      isPublisherLinkUrl()
        ? dbMatchesPublisherLink(
            loadPublisherCache(),
            publisherSlotId,
            publisherTerritoryId
          )
        : Boolean(loadDatabase().isConfigured)
  );
  const [publisherFetchFailed, setPublisherFetchFailed] = useState<boolean>(false);
  const [isWizardOpen, setIsWizardOpen] = useState<boolean>(false);
  const [helpModalCategory, setHelpModalCategory] =
    useState<HelpCategoryId | null>(null);
  const [isWeeklyScheduleOpen, setIsWeeklyScheduleOpen] =
    useState<boolean>(false);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [authRole, isGeneralMapOpen, mapOpenForTerritoryId, isWizardOpen]);

  // Sincronización periódica con la nube (alcance restringido para publicadores, fusión segura para admin/conductores)
  useEffect(() => {
    let active = true;

    const syncFromCloud = async () => {
      try {
        if (authRole === 'publisher_link') {
          await flushPendingPublisherMutations();
          const scopedDb = await fetchPublisherScopedDatabase(
            publisherSlotId,
            publisherTerritoryId
          );
          if (!active) return;
          if (!scopedDb || !scopedDb.isConfigured) {
            setPublisherFetchFailed(true);
            return;
          }
          setPublisherFetchFailed(false);
          setDb((prev) => {
            if (
              !prev.isConfigured ||
              !dbMatchesPublisherLink(prev, publisherSlotId, publisherTerritoryId)
            ) {
              return scopedDb;
            }
            if (isCloudNewerThanLocal(scopedDb.lastUpdated, prev.lastUpdated)) {
              return mergeDatabases(prev, scopedDb);
            }
            return prev;
          });
          return;
        }

        if (hasPendingCloudPush()) return;
        if (hasFailedCloudPush()) {
          const pushed = await retryPendingCloudPush();
          if (!pushed || !active) return;
        }
        const versionBefore = getLocalSaveVersion();
        const cloudDb = await fetchCloudDatabase();
        if (!active) return;
        if (getLocalSaveVersion() !== versionBefore || hasPendingCloudPush()) {
          return;
        }
        if (cloudDb && cloudDb.isConfigured) {
          setDb(cloudDb);
        }
      } finally {
        if (active) {
          setInitialCloudCheckDone(true);
        }
      }
    };

    const handleDbMerged = (event: Event) => {
      if (!active || authRole === 'publisher_link') return;
      const custom = event as CustomEvent<AppDatabase>;
      if (custom.detail) {
        setDb(custom.detail);
      }
    };

    window.addEventListener(DB_MERGED_EVENT, handleDbMerged);
    syncFromCloud();
    const interval = setInterval(syncFromCloud, 4000);
    return () => {
      active = false;
      window.removeEventListener(DB_MERGED_EVENT, handleDbMerged);
      clearInterval(interval);
    };
  }, [authRole, publisherSlotId, publisherTerritoryId]);

  // Restaurar sesión guardada (auto log-in) usando verificador seguro (con migración de sesiones heredadas)
  useEffect(() => {
    if (authRole !== null || !db.isConfigured) return;
    const saved = loadSavedAuthSession();
    if (!saved) return;

    let cancelled = false;

    const restoreSession = async () => {
      if (saved.conductorId) {
        const matched = db.conductors.find((c) => c.id === saved.conductorId);
        if (matched) {
          let valid = false;
          if (saved.verifier) {
            const expected = await createSessionVerifier(
              matched.id,
              matched.pin
            );
            valid = saved.verifier === expected;
          } else if (saved.pin) {
            valid = await verifyPin(saved.pin, matched.pin);
            if (valid) {
              const verifier = await createSessionVerifier(
                matched.id,
                matched.pin
              );
              saveAuthSession({
                role: saved.role === 'admin' && matched.isAdmin ? 'admin' : 'conductor',
                conductorId: matched.id,
                verifier,
              });
            }
          }
          if (!cancelled && valid) {
            setLoggedConductor(matched);
            setAuthRole(
              saved.role === 'admin' && matched.isAdmin ? 'admin' : 'conductor'
            );
            return;
          }
        }
      } else if (saved.role === 'admin' && db.adminPin) {
        let valid = false;
        if (saved.verifier) {
          const expected = await createSessionVerifier('admin', db.adminPin);
          valid = saved.verifier === expected;
        } else if (saved.pin) {
          valid = await verifyPin(saved.pin, db.adminPin);
          if (valid) {
            const verifier = await createSessionVerifier('admin', db.adminPin);
            saveAuthSession({ role: 'admin', verifier });
          }
        }
        if (!cancelled && valid) {
          setLoggedConductor(null);
          setAuthRole('admin');
          return;
        }
      }

      if (!cancelled && initialCloudCheckDone) {
        clearAuthSession();
      }
    };

    void restoreSession();
    return () => {
      cancelled = true;
    };
  }, [
    authRole,
    db.isConfigured,
    db.conductors,
    db.adminPin,
    initialCloudCheckDone,
  ]);

  // Mantener sincronizado el conductor logueado si cambian sus datos o permisos de Admin
  useEffect(() => {
    if (!loggedConductor) return;
    const updated = db.conductors.find((c) => c.id === loggedConductor.id);
    if (!updated) {
      clearAuthSession();
      setLoggedConductor(null);
      setAuthRole(null);
      return;
    }
    if (
      updated.isAdmin !== loggedConductor.isAdmin ||
      updated.name !== loggedConductor.name ||
      updated.pin !== loggedConductor.pin
    ) {
      setLoggedConductor(updated);
      const nextRole: 'admin' | 'conductor' =
        authRole === 'admin' && updated.isAdmin ? 'admin' : 'conductor';
      if (authRole === 'admin' && !updated.isAdmin) {
        setAuthRole('conductor');
      }
      void createSessionVerifier(updated.id, updated.pin).then((verifier) => {
        saveAuthSession({
          role: nextRole,
          conductorId: updated.id,
          verifier,
        });
      });
    }
  }, [db.conductors, loggedConductor, authRole]);

  useEffect(() => {
    const handleOnline = () => {
      if (authRole === 'publisher_link') {
        void flushPendingPublisherMutations();
        return;
      }
      void retryPendingCloudPush();
      setDb((prev) => {
        if (prev.offlineQueue.length === 0) return prev;
        return saveDatabase({ ...prev, offlineQueue: [] });
      });
    };

    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [authRole]);

  const handleAddHousePoint = (
    pointData: {
      territoryId: string;
      blockId?: string;
      blockCode?: string;
      lat: number;
      lng: number;
      category: HousePointCategory;
      initialStatus?: HousePointStatus;
      label: string;
      notes?: string;
    },
    recordedByRole: 'publicador' | 'conductor' | 'admin'
  ) => {
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const todayStr = getLocalTodayIso(nowDate);
    const { time, timeOfDay } = getLocalTimeOfDay(nowDate);
    const safeCategory: HousePointCategory =
      recordedByRole === 'publicador'
        ? pointData.category === 'casa_rural'
          ? 'casa_rural'
          : 'no_en_casa'
        : pointData.category;
    const isPermanent = safeCategory === 'no_visitar';

    const initialStatus: HousePointStatus = isPermanent
      ? 'permanente'
      : safeCategory === 'casa_rural'
      ? pointData.initialStatus ?? 'pendiente'
      : 'no_en_casa';

    const initialAttempts: HousePoint['attempts'] =
      initialStatus === 'atendido' || initialStatus === 'no_en_casa'
        ? [{ date: todayStr, time, timeOfDay, outcome: initialStatus }]
        : [];

    const { seqNumber, shortCode } = generateHouseShortCode(
      db,
      pointData.territoryId,
      pointData.blockCode,
      safeCategory
    );

    const newPoint: HousePoint = {
      id: `hp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      territoryId: pointData.territoryId,
      blockId: pointData.blockId,
      blockCode: pointData.blockCode,
      lat: pointData.lat,
      lng: pointData.lng,
      category: safeCategory,
      status: initialStatus,
      label: pointData.label?.trim() ? pointData.label : `#${shortCode}`,
      notes: pointData.notes,
      seqNumber,
      shortCode,
      recordedByRole,
      createdAt: now,
      updatedAt: now,
      attempts: initialAttempts,
    };

    const blockInProgress = pointData.blockId
      ? db.blocks.find(
          (b) => b.id === pointData.blockId && b.status === 'pendiente'
        )
      : undefined;

    if (recordedByRole === 'publicador') {
      setDb((prev) => {
        let nextDb: AppDatabase = {
          ...prev,
          housePoints: [newPoint, ...prev.housePoints],
          lastUpdated: now,
        };
        if (blockInProgress) {
          nextDb = {
            ...nextDb,
            blocks: nextDb.blocks.map((b) =>
              b.id === blockInProgress.id && b.status === 'pendiente'
                ? {
                    ...b,
                    status: 'en_progreso',
                    lastWorkedAt: todayStr,
                    updatedAt: now,
                  }
                : b
            ),
          };
        }
        savePublisherCache(nextDb);
        return nextDb;
      });
      void pushPublisherHouseMutation({
        type: 'add',
        point: newPoint,
        blockInProgressId: blockInProgress?.id,
        todayStr,
      });
      return;
    }

    setDb((prev) => {
      let nextDb: AppDatabase = {
        ...prev,
        housePoints: [newPoint, ...prev.housePoints],
      };

      if (pointData.blockId) {
        nextDb = {
          ...nextDb,
          blocks: nextDb.blocks.map((b) =>
            b.id === pointData.blockId && b.status === 'pendiente'
              ? {
                  ...b,
                  status: 'en_progreso',
                  lastWorkedAt: todayStr,
                  updatedAt: now,
                }
              : b
          ),
        };
      }

      nextDb = appendSyncAction(
        nextDb,
        `Registró ${safeCategory} (${pointData.label})`
      );
      return saveDatabase(nextDb);
    });
  };

  const handleUpdateHouseStatus = (
    pointId: string,
    newStatus: HousePointStatus,
    note?: string
  ) => {
    const targetPoint = db.housePoints.find((p) => p.id === pointId);
    if (!targetPoint) return;

    const nowDate = new Date();
    const now = nowDate.toISOString();
    const todayStr = getLocalTodayIso(nowDate);
    const { time, timeOfDay } = getLocalTimeOfDay(nowDate);

    const shouldRecordAttempt =
      newStatus === 'atendido' || newStatus === 'no_en_casa';

    const updatedPoint: HousePoint = {
      ...targetPoint,
      status: newStatus,
      updatedAt: now,
      attempts: shouldRecordAttempt
        ? [
            ...targetPoint.attempts,
            {
              date: todayStr,
              time,
              timeOfDay,
              outcome: newStatus,
              note,
            },
          ]
        : targetPoint.attempts,
    };

    if (authRole === 'publisher_link') {
      setDb((prev) => {
        const nextDb: AppDatabase = {
          ...prev,
          housePoints: prev.housePoints.map((p) =>
            p.id === pointId ? updatedPoint : p
          ),
          lastUpdated: now,
        };
        savePublisherCache(nextDb);
        return nextDb;
      });
      void pushPublisherHouseMutation({
        type: 'update_status',
        point: updatedPoint,
        todayStr,
      });
      return;
    }

    setDb((prev) => {
      const nextDb: AppDatabase = appendSyncAction(
        {
          ...prev,
          housePoints: prev.housePoints.map((p) =>
            p.id === pointId ? updatedPoint : p
          ),
        },
        `Actualizó casa "${targetPoint.label}" a ${newStatus}`
      );
      return saveDatabase(nextDb);
    });
  };

  const handleEditHousePoint = (
    pointId: string,
    updates: {
      label?: string;
      notes?: string;
      category?: HousePointCategory;
      lat?: number;
      lng?: number;
      blockId?: string;
      blockCode?: string;
    }
  ) => {
    const target = db.housePoints.find((p) => p.id === pointId);
    if (!target) return;

    if (authRole === 'publisher_link') {
      if (target.category === 'no_visitar' || updates.category === 'no_visitar') {
        return;
      }
    }

    const nowDate = new Date();
    const now = nowDate.toISOString();
    const todayStr = getLocalTodayIso(nowDate);

    const nextLat = updates.lat ?? target.lat;
    const nextLng = updates.lng ?? target.lng;
    const coordsChanged =
      updates.lat !== undefined || updates.lng !== undefined;

    let nextBlockId =
      updates.blockId !== undefined ? updates.blockId : target.blockId;
    let nextBlockCode =
      updates.blockCode !== undefined ? updates.blockCode : target.blockCode;

    if (coordsChanged && updates.blockId === undefined) {
      const matched = findBlockForCoordinates(db.blocks, target.territoryId, [
        nextLat,
        nextLng,
      ]);
      nextBlockId = matched?.id;
      nextBlockCode = matched?.code;
    }

    const nextCategory =
      authRole === 'publisher_link'
        ? target.category
        : updates.category ?? target.category;
    const nextStatus: HousePointStatus =
      nextCategory === 'no_visitar'
        ? 'permanente'
        : target.status === 'permanente'
        ? nextCategory === 'casa_rural'
          ? 'pendiente'
          : 'no_en_casa'
        : target.status;

    const updatedPoint: HousePoint = {
      ...target,
      label:
        updates.label !== undefined
          ? updates.label.trim() || target.label
          : target.label,
      notes: updates.notes !== undefined ? updates.notes.trim() || undefined : target.notes,
      category: nextCategory,
      status: nextStatus,
      lat: Number(nextLat.toFixed(6)),
      lng: Number(nextLng.toFixed(6)),
      blockId: nextBlockId,
      blockCode: nextBlockCode,
      updatedAt: now,
    };

    if (authRole === 'publisher_link') {
      setDb((prev) => {
        const nextDb: AppDatabase = {
          ...prev,
          housePoints: prev.housePoints.map((p) =>
            p.id === pointId ? updatedPoint : p
          ),
          lastUpdated: now,
        };
        savePublisherCache(nextDb);
        return nextDb;
      });
      void pushPublisherHouseMutation({
        type: 'edit',
        point: updatedPoint,
        todayStr,
      });
      return;
    }

    setDb((prev) => {
      const nextDb = appendSyncAction(
        {
          ...prev,
          housePoints: prev.housePoints.map((p) =>
            p.id === pointId ? updatedPoint : p
          ),
        },
        `Editó casa "${updatedPoint.label}"`
      );
      return saveDatabase(nextDb);
    });
  };

  const handleDeleteHousePoint = (pointId: string) => {
    setDb((prev) => {
      const withDeletion = recordDeletion(prev, 'hp', pointId);
      const nextDb: AppDatabase = {
        ...withDeletion,
        housePoints: withDeletion.housePoints.filter((p) => p.id !== pointId),
      };
      return saveDatabase(nextDb);
    });
  };

  const handleUpdateBlockStatus = (
    blockId: string,
    status: BlockStatus,
    conductorName?: string
  ) => {
    setDb((prev) => {
      const targetBlock = prev.blocks.find((b) => b.id === blockId);
      if (!targetBlock) return prev;

      const nowIso = new Date().toISOString();
      const todayStr = getLocalTodayIso();
      let nextDb: AppDatabase = {
        ...prev,
        blocks: prev.blocks.map((b) => {
          if (b.id !== blockId) return b;
          if (status === 'completada') {
            return {
              ...b,
              status,
              lastWorkedAt: todayStr,
              completedAt: todayStr,
              lastCompletedAt: todayStr,
              lastConductor: conductorName || b.lastConductor,
              updatedAt: nowIso,
            };
          }
          return {
            ...b,
            status,
            completedAt: undefined,
            lastCompletedAt: b.completedAt || b.lastCompletedAt || b.lastWorkedAt,
            lastConductor: conductorName || b.lastConductor,
            updatedAt: nowIso,
          };
        }),
      };

      nextDb = appendSyncAction(
        nextDb,
        `Marcó Manzana ${targetBlock.code} como ${status}`
      );
      return saveDatabase(nextDb);
    });
  };

  const handleUpdateTerritoryAssignees = (
    territoryId: string,
    assignees: TerritoryAssignee[],
    assignmentNotes?: string
  ) => {
    const nowIso = new Date().toISOString();
    setDb((prev) =>
      saveDatabase({
        ...prev,
        territories: prev.territories.map((t) =>
          t.id === territoryId
            ? {
                ...syncTerritoryAssigneeFields(t, assignees, assignmentNotes),
                updatedAt: nowIso,
              }
            : t
        ),
      })
    );
  };

  const handleCompleteWholeTerritory = (
    territoryId: string,
    conductorName?: string
  ) => {
    setDb((prev) =>
      markWholeTerritoryCompleted(
        prev,
        territoryId,
        conductorName || loggedConductor?.name || 'Administrador'
      )
    );
  };

  const handleResetTerritory = (
    territoryId: string,
    conductorName?: string
  ) => {
    setDb((prev) => resetTerritoryForNewCycle(prev, territoryId, conductorName));
  };

  const handleCompleteAndReturnTerritory = (
    territoryId: string,
    conductorName?: string
  ) => {
    setDb((prev) =>
      completeAndReturnTerritory(
        prev,
        territoryId,
        conductorName || loggedConductor?.name || 'Conductor'
      )
    );
    setMapOpenForTerritoryId(null);
    setActiveSlotForMap(null);
  };

  // ESPERA INICIAL DE SINCRONIZACIÓN CON LA NUBE ANTES DE MOSTRAR EL ASISTENTE
  if (!db.isConfigured && !initialCloudCheckDone && !isWizardOpen) {
    return (
      <div className="min-h-screen bg-slate-900 text-white flex items-center justify-center p-4">
        <div className="bg-slate-800 border border-slate-700 rounded-3xl p-8 max-w-sm w-full text-center space-y-3 shadow-2xl">
          <TerriMapLogo className="w-14 h-14 mx-auto animate-pulse" />
          <h1 className="text-lg font-black">
            Sincronizando datos de la congregación...
          </h1>
          <p className="text-xs text-slate-300">
            Conectando con la nube para cargar territorios y salidas.
          </p>
        </div>
      </div>
    );
  }

  // PROTECCIÓN PARA LINKS DE PUBLICADOR (?grupo=...): Nunca enviar a un publicador al Asistente Admin si está offline
  if (
    authRole === 'publisher_link' &&
    !isWizardOpen &&
    (!db.isConfigured ||
      (publisherFetchFailed &&
        !dbMatchesPublisherLink(db, publisherSlotId, publisherTerritoryId)))
  ) {
    return (
      <div className="min-h-screen bg-slate-900 text-white flex items-center justify-center p-4">
        <div className="bg-slate-800 border border-slate-700 rounded-3xl p-6 sm:p-8 max-w-md w-full text-center space-y-4 shadow-2xl">
          <div className="w-14 h-14 rounded-2xl bg-amber-600 flex items-center justify-center mx-auto text-3xl">
            📡
          </div>
          <h1 className="text-xl font-black">
            No se pudo cargar la salida desde la nube
          </h1>
          <p className="text-sm text-slate-300">
            Verifique su conexión a Internet y vuelva a intentar para abrir el
            mapa del grupo.
          </p>
          <button
            type="button"
            onClick={async () => {
              setInitialCloudCheckDone(false);
              const scopedDb = await fetchPublisherScopedDatabase(
                publisherSlotId,
                publisherTerritoryId
              );
              if (scopedDb && scopedDb.isConfigured) {
                setPublisherFetchFailed(false);
                setDb(scopedDb);
              } else {
                setPublisherFetchFailed(true);
              }
              setInitialCloudCheckDone(true);
            }}
            className="w-full py-3.5 bg-blue-600 hover:bg-blue-700 text-white font-black text-sm rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            Reintentar Conexión
          </button>
        </div>
      </div>
    );
  }

  // ASISTENTE DE CONFIGURACIÓN INICIAL (STARTUP WIZARD) CUANDO LA APP NO HA SIDO CONFIGURADA O EL ADMIN LO ABRE
  if (!db.isConfigured || isWizardOpen) {
    return (
      <StartupWizard
        onCancel={db.isConfigured ? () => setIsWizardOpen(false) : undefined}
        onCompleteWizard={async (configuredDb) => {
          const sanitized = sanitizeDatabase(configuredDb);
          const nowIso = new Date().toISOString();
          const hashedConductors = await Promise.all(
            sanitized.conductors.map(async (c) => ({
              ...c,
              pin: c.pin ? await hashPin(c.pin) : c.pin,
              updatedAt: c.updatedAt || nowIso,
            }))
          );
          const hashedAdminPin = sanitized.adminPin
            ? await hashPin(sanitized.adminPin)
            : sanitized.adminPin;

          const saved = saveDatabase({
            ...sanitized,
            conductors: hashedConductors,
            adminPin: hashedAdminPin,
          });
          setDb(saved);
          setIsWizardOpen(false);
          const firstAdmin =
            saved.conductors.find((c) => c.isAdmin) ||
            saved.conductors[0] ||
            null;
          setLoggedConductor(firstAdmin);
          setAuthRole('admin');
          const verifier = await createSessionVerifier(
            firstAdmin ? firstAdmin.id : 'admin',
            firstAdmin ? firstAdmin.pin : saved.adminPin
          );
          saveAuthSession({
            role: 'admin',
            conductorId: firstAdmin?.id,
            verifier,
          });
          setMapOpenForTerritoryId(null);
          setIsGeneralMapOpen(false);
        }}
      />
    );
  }

  // ROL 3: Si es un Publicador que entró con el link especial (?grupo=ID o ?territorio=ID), mostrar la vista Ultra-Ligera sin Login
  if (authRole === 'publisher_link') {
    const slotList = db.schedule || [];
    const slot = publisherSlotId
      ? slotList.find((s) => s.id === publisherSlotId)
      : undefined;
    const slotHasTerritories = Boolean(
      slot &&
        Array.isArray(slot.territoryIds) &&
        slot.territoryIds.some((tid) =>
          db.territories.some((t) => t.id === tid)
        )
    );
    const hasPersonalTerr = Boolean(
      publisherTerritoryId &&
        db.territories.some((t) => t.id === publisherTerritoryId)
    );
    if ((slot && slotHasTerritories) || hasPersonalTerr) {
      return (
        <ErrorBoundary>
          <PublisherLightView
            slot={slot}
            personalTerritoryId={publisherTerritoryId}
            territories={db.territories}
            blocks={db.blocks}
            housePoints={db.housePoints}
            onAddNotAtHome={(pt) =>
              handleAddHousePoint(
                {
                  ...pt,
                  category:
                    pt.category === 'casa_rural' ? 'casa_rural' : 'no_en_casa',
                },
                'publicador'
              )
            }
            onMarkHouseVisited={(pointId, newStatus) =>
              handleUpdateHouseStatus(pointId, newStatus)
            }
            onEditHousePoint={handleEditHousePoint}
            onForceSync={async () => {
              await flushPendingPublisherMutations();
              const scoped = await fetchPublisherScopedDatabase(
                publisherSlotId,
                publisherTerritoryId
              );
              if (scoped && scoped.isConfigured) {
                setDb(scoped);
              }
            }}
          />
        </ErrorBoundary>
      );
    }

    return (
      <div className="min-h-screen bg-slate-900 text-white flex items-center justify-center p-4">
        <div className="bg-slate-800 border border-slate-700 rounded-3xl p-6 sm:p-8 max-w-md w-full text-center space-y-4 shadow-2xl">
          <TerriMapLogo className="w-12 h-12 mx-auto" />
          <h1 className="text-xl font-black">
            {slot && !slotHasTerritories
              ? 'Esta salida aún no tiene territorio asignado'
              : 'Este enlace ya no está activo'}
          </h1>
          <p className="text-sm text-slate-300 leading-relaxed">
            {slot && !slotHasTerritories
              ? 'El encargado todavía no asignó un territorio para esta salida. Pide el enlace actualizado al conductor del grupo.'
              : 'La salida o territorio de este enlace ya fue completado, eliminado o el link está incompleto. Solicita un enlace nuevo al conductor.'}
          </p>
          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              onClick={async () => {
                setInitialCloudCheckDone(false);
                const scopedDb = await fetchPublisherScopedDatabase(
                  publisherSlotId,
                  publisherTerritoryId
                );
                if (scopedDb && scopedDb.isConfigured) {
                  setPublisherFetchFailed(false);
                  setDb(scopedDb);
                } else {
                  setPublisherFetchFailed(true);
                }
                setInitialCloudCheckDone(true);
              }}
              className="w-full py-3.5 bg-blue-600 hover:bg-blue-700 text-white font-black text-sm rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer transition"
            >
              <RefreshCw className="w-4 h-4" />
              Reintentar
            </button>
            <button
              type="button"
              onClick={() => {
                window.history.replaceState({}, '', window.location.pathname);
                setPublisherSlotId(null);
                setPublisherTerritoryId(null);
                setAuthRole(null);
              }}
              className="w-full py-3.5 bg-slate-700 hover:bg-slate-600 text-white font-black text-sm rounded-xl cursor-pointer transition"
            >
              Ir al Inicio
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Si no ha iniciado sesión, mostrar la pantalla de Login para Conductores y Siervo de Territorios / Admin
  if (!authRole) {
    return (
      <ErrorBoundary>
        <div className="min-h-screen flex flex-col bg-slate-100">
          <header className="h-16 bg-slate-900 text-white px-4 sm:px-6 flex items-center justify-between shadow-md">
            <div className="flex items-center gap-2.5">
              <TerriMapLogo className="w-9 h-9 shrink-0" />
              <div>
                <div className="font-black text-base leading-tight tracking-tight">
                  Terri<span className="text-amber-300">Map</span>
                </div>
                {db.congregationName && (
                  <div className="text-[11px] font-semibold text-slate-300 leading-tight">
                    {db.congregationName}
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setHelpModalCategory('inicio_rapido')}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 cursor-pointer"
            >
              <HelpCircle className="w-4 h-4 text-amber-300" />
              <span>Ayuda</span>
            </button>
          </header>

          <LoginView
            congregationName={db.congregationName}
            adminPin={db.adminPin}
            conductors={db.conductors}
            onLoginSuccess={async (role, conductor, rawPinUsed) => {
              let effectiveConductor = conductor;
              let effectiveAdminPin = db.adminPin;

              // Migrar PIN heredado en texto plano a hash salteado al iniciar sesión
              if (rawPinUsed) {
                const nowIso = new Date().toISOString();
                if (conductor && !isHashedPin(conductor.pin)) {
                  const hashed = await hashPin(rawPinUsed);
                  effectiveConductor = {
                    ...conductor,
                    pin: hashed,
                    updatedAt: nowIso,
                  };
                  setDb((prev) =>
                    saveDatabase({
                      ...prev,
                      conductors: prev.conductors.map((c) =>
                        c.id === conductor.id ? effectiveConductor! : c
                      ),
                    })
                  );
                } else if (!conductor && db.adminPin && !isHashedPin(db.adminPin)) {
                  const hashed = await hashPin(rawPinUsed);
                  effectiveAdminPin = hashed;
                  setDb((prev) =>
                    saveDatabase({
                      ...prev,
                      adminPin: hashed,
                    })
                  );
                }
              }

              setAuthRole(role);
              setLoggedConductor(effectiveConductor || null);
              setMapOpenForTerritoryId(null);
              setIsGeneralMapOpen(false);
              const verifier = await createSessionVerifier(
                effectiveConductor ? effectiveConductor.id : 'admin',
                effectiveConductor ? effectiveConductor.pin : effectiveAdminPin
              );
              saveAuthSession({
                role,
                conductorId: effectiveConductor?.id,
                verifier,
              });
            }}
            onOpenWeeklySchedule={() => setIsWeeklyScheduleOpen(true)}
          />

          <WeeklyScheduleModal
            isOpen={isWeeklyScheduleOpen}
            onClose={() => setIsWeeklyScheduleOpen(false)}
            congregationName={db.congregationName}
            schedule={db.schedule}
            territories={db.territories}
          />

          <HelpCenterModal
            isOpen={helpModalCategory !== null}
            initialCategory={helpModalCategory || 'inicio_rapido'}
            congregationName={db.congregationName}
            onClose={() => setHelpModalCategory(null)}
          />
        </div>
      </ErrorBoundary>
    );
  }

  const hideGlobalHeaderOnMobile = Boolean(
    mapOpenForTerritoryId && !isGeneralMapOpen
  );

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-slate-100">
      <header
        className={`h-16 bg-slate-900 text-white px-3 sm:px-6 ${
          hideGlobalHeaderOnMobile ? 'hidden lg:flex' : 'flex'
        } items-center justify-between shadow-md z-30 shrink-0`}
      >
        <button
          type="button"
          onClick={() => {
            setMapOpenForTerritoryId(null);
            setActiveSlotForMap(null);
            setIsGeneralMapOpen(false);
          }}
          className="rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-300/70 cursor-pointer shrink-0 transition hover:opacity-90"
          title={`TerriMap${db.congregationName ? ` — ${db.congregationName}` : ''}`}
          aria-label="TerriMap — Inicio"
        >
          <TerriMapLogo className="w-9 h-9 sm:w-10 sm:h-10" />
        </button>

        <div className="flex items-center gap-2">
          <SyncStatusPill
            pendingOfflineActions={db.offlineQueue.length}
            onForceSync={async () => {
              const merged = await forceSyncNow();
              if (merged) setDb(merged);
            }}
          />

          <button
            type="button"
            onClick={() =>
              setHelpModalCategory(
                authRole === 'admin' ? 'admin' : 'conductor'
              )
            }
            className="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 inline-flex items-center justify-center cursor-pointer transition shrink-0"
            title="Abrir Centro de Ayuda y Manuales"
            aria-label="Abrir Centro de Ayuda y Manuales"
          >
            <HelpCircle className="w-4 h-4 text-amber-300" />
          </button>

          {loggedConductor?.isAdmin && (
            <button
              onClick={() => {
                setMapOpenForTerritoryId(null);
                setActiveSlotForMap(null);
                setIsGeneralMapOpen(false);
                const nextRole: 'admin' | 'conductor' =
                  authRole === 'admin' ? 'conductor' : 'admin';
                setAuthRole(nextRole);
                void createSessionVerifier(
                  loggedConductor.id,
                  loggedConductor.pin
                ).then((verifier) => {
                  saveAuthSession({
                    role: nextRole,
                    conductorId: loggedConductor.id,
                    verifier,
                  });
                });
              }}
              className={`px-3 py-2 rounded-xl font-extrabold text-xs sm:text-sm inline-flex items-center gap-1.5 cursor-pointer transition shadow-sm ${
                authRole === 'admin'
                  ? 'bg-blue-600 hover:bg-blue-700 text-white'
                  : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
              }`}
              title={
                authRole === 'admin'
                  ? 'Cambiar a mi vista de Conductor'
                  : 'Abrir el Panel de Administrador'
              }
            >
              {authRole === 'admin' ? (
                <>
                  <User className="w-4 h-4" />
                  <span>Mi Vista Conductor</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Panel Admin</span>
                </>
              )}
            </button>
          )}

          <button
            onClick={() => {
              const activeId =
                loggedConductor?.id || (authRole === 'admin' ? 'admin' : '');
              if (activeId) {
                void clearConductorLiveLocation(activeId, { keepalive: true });
              }
              clearAuthSession();
              setAuthRole(null);
              setLoggedConductor(null);
              setMapOpenForTerritoryId(null);
              setActiveSlotForMap(null);
              setIsGeneralMapOpen(false);
            }}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs sm:text-sm flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Cerrar Sesión</span>
          </button>
        </div>
      </header>

      <main className="flex-1 min-h-0">
        {isGeneralMapOpen ? (
          <GeneralMapView
            territories={db.territories}
            blocks={db.blocks}
            s13History={db.s13History}
            congregationName={db.congregationName}
            showLiveConductors={authRole === 'admin'}
            onBack={() => setIsGeneralMapOpen(false)}
          />
        ) : mapOpenForTerritoryId ? (
          <FieldMapView
            territories={db.territories}
            blocks={db.blocks}
            housePoints={db.housePoints}
            activeTerritoryId={mapOpenForTerritoryId}
            activeSlot={activeSlotForMap}
            currentConductor={
              loggedConductor
                ? { id: loggedConductor.id, name: loggedConductor.name }
                : authRole === 'admin'
                ? { id: 'admin', name: 'Siervo de Territorios' }
                : null
            }
            canSwitchAllTerritories={authRole === 'admin'}
            allowedTerritoryIds={
              authRole === 'admin'
                ? undefined
                : activeSlotForMap
                ? activeSlotForMap.territoryIds
                : loggedConductor
                ? db.territories
                    .filter(
                      (t) =>
                        isTerritoryAssignedTo(t, loggedConductor) ||
                        t.id === mapOpenForTerritoryId
                    )
                    .map((t) => t.id)
                : [mapOpenForTerritoryId]
            }
            onSelectTerritory={(id) => setMapOpenForTerritoryId(id)}
            onBack={() => {
              setMapOpenForTerritoryId(null);
              setActiveSlotForMap(null);
            }}
            onAddHousePoint={(pt) =>
              handleAddHousePoint(
                pt,
                authRole === 'admin' ? 'admin' : 'conductor'
              )
            }
            onUpdateHouseStatus={handleUpdateHouseStatus}
            onEditHousePoint={handleEditHousePoint}
            onDeleteHousePoint={handleDeleteHousePoint}
            onUpdateBlockStatus={handleUpdateBlockStatus}
            onCompleteWholeTerritory={handleCompleteWholeTerritory}
            onResetTerritory={handleResetTerritory}
            onCompleteAndReturnTerritory={handleCompleteAndReturnTerritory}
            pendingOfflineActions={db.offlineQueue.length}
            onForceSync={async () => {
              const merged = await forceSyncNow();
              if (merged) setDb(merged);
            }}
          />
        ) : authRole === 'conductor' && loggedConductor ? (
          <ConductorPortal
            conductor={loggedConductor}
            schedule={db.schedule}
            territories={db.territories}
            blocks={db.blocks}
            housePoints={db.housePoints}
            pushNotifications={db.pushNotifications}
            onOpenSlotMap={(slot) => {
              if (!slot.territoryIds || slot.territoryIds.length === 0) return;
              setIsGeneralMapOpen(false);
              setActiveSlotForMap(slot);
              setMapOpenForTerritoryId(slot.territoryIds[0]);
            }}
            onOpenTerritoryMap={(territoryId) => {
              setIsGeneralMapOpen(false);
              setActiveSlotForMap(null);
              setMapOpenForTerritoryId(territoryId);
            }}
            onOpenGeneralMap={() => setIsGeneralMapOpen(true)}
            onOpenWeeklySchedule={() => setIsWeeklyScheduleOpen(true)}
            onCompleteWholeTerritory={(territoryId, condName) =>
              handleCompleteWholeTerritory(territoryId, condName)
            }
            onMarkNotificationRead={(notifId) => {
              const nowIso = new Date().toISOString();
              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  pushNotifications: prev.pushNotifications.map((n) =>
                    n.id === notifId
                      ? { ...n, readByConductor: true, updatedAt: nowIso }
                      : n
                  ),
                })
              );
            }}
          />
        ) : authRole === 'admin' ? (
          <AdminDashboard
            db={db}
            onOpenTerritoryInMap={(territoryId) => {
              setIsGeneralMapOpen(false);
              setActiveSlotForMap(null);
              setMapOpenForTerritoryId(territoryId);
            }}
            onOpenGeneralMap={() => setIsGeneralMapOpen(true)}
            onImportMapsData={(
              newTerritories: Territory[],
              newBlocks: Block[],
              newPoints: HousePoint[],
              replaceAll: boolean,
              hasFile2Data?: boolean
            ) => {
              const file2Present =
                hasFile2Data ??
                (newBlocks.length > 0 || newPoints.length > 0);
              setDb((prev) => {
                if (replaceAll) {
                  const existingNoVisitar = prev.housePoints.filter(
                    (p) => p.category === 'no_visitar'
                  );
                  const dedupedNewPoints = newPoints.filter((np) => {
                    if (np.category !== 'no_visitar') return true;
                    return !existingNoVisitar.some(
                      (ep) =>
                        ep.territoryId === np.territoryId &&
                        Math.abs(ep.lat - np.lat) < 1e-5 &&
                        Math.abs(ep.lng - np.lng) < 1e-5
                    );
                  });
                  return saveDatabase({
                    ...prev,
                    territories:
                      newTerritories.length > 0
                        ? newTerritories
                        : prev.territories,
                    blocks: file2Present ? newBlocks : prev.blocks,
                    housePoints: file2Present
                      ? [...existingNoVisitar, ...dedupedNewPoints]
                      : prev.housePoints,
                  });
                }

                const newTerrMap = new Map(newTerritories.map((t) => [t.id, t]));
                const mergedTerritories = prev.territories.map((t) => {
                  const incoming = newTerrMap.get(t.id);
                  if (!incoming) return t;
                  newTerrMap.delete(t.id);
                  return {
                    ...t,
                    name: incoming.name,
                    description: incoming.description ?? t.description,
                    type: incoming.type,
                    polygon: incoming.polygon,
                  };
                });
                mergedTerritories.push(...newTerrMap.values());

                const newBlockMap = new Map(newBlocks.map((b) => [b.id, b]));
                const mergedBlocks = prev.blocks.map((b) => {
                  const incoming = newBlockMap.get(b.id);
                  if (!incoming) return b;
                  newBlockMap.delete(b.id);
                  return {
                    ...b,
                    territoryId: incoming.territoryId,
                    code: incoming.code,
                    name: incoming.name,
                    description: incoming.description ?? b.description,
                    polygon: incoming.polygon,
                  };
                });
                mergedBlocks.push(...newBlockMap.values());

                const existingPointIds = new Set(
                  prev.housePoints.map((p) => p.id)
                );
                const newUniquePoints = newPoints.filter((np) => {
                  if (existingPointIds.has(np.id)) return false;
                  if (np.category === 'no_visitar') {
                    return !prev.housePoints.some(
                      (ep) =>
                        ep.category === 'no_visitar' &&
                        ep.territoryId === np.territoryId &&
                        Math.abs(ep.lat - np.lat) < 1e-5 &&
                        Math.abs(ep.lng - np.lng) < 1e-5
                    );
                  }
                  return true;
                });

                return saveDatabase({
                  ...prev,
                  territories: mergedTerritories,
                  blocks: mergedBlocks,
                  housePoints: [...prev.housePoints, ...newUniquePoints],
                });
              });
            }}
            onAddConductor={(name, pin, isAdmin) => {
              const id = `cond-${Date.now()}`;
              const nowIso = new Date().toISOString();
              void hashPin(pin).then((hashedPin) => {
                const newCond: ConductorUser = {
                  id,
                  name,
                  pin: hashedPin,
                  isAdmin: Boolean(isAdmin),
                  updatedAt: nowIso,
                };
                setDb((prev) =>
                  saveDatabase({
                    ...prev,
                    conductors: [...prev.conductors, newCond],
                  })
                );
              });
            }}
            onResetConductorPin={(conductorId, newPin) => {
              const nowIso = new Date().toISOString();
              void hashPin(newPin).then((hashedPin) => {
                setDb((prev) =>
                  saveDatabase({
                    ...prev,
                    conductors: prev.conductors.map((c) =>
                      c.id === conductorId
                        ? { ...c, pin: hashedPin, updatedAt: nowIso }
                        : c
                    ),
                  })
                );
              });
            }}
            onToggleConductorAdmin={(conductorId) => {
              const nowIso = new Date().toISOString();
              setDb((prev) => {
                const target = prev.conductors.find(
                  (c) => c.id === conductorId
                );
                if (!target) return prev;
                const adminCount = prev.conductors.filter(
                  (c) => c.isAdmin
                ).length;
                if (target.isAdmin && adminCount <= 1) {
                  return prev;
                }
                return saveDatabase({
                  ...prev,
                  conductors: prev.conductors.map((c) =>
                    c.id === conductorId
                      ? { ...c, isAdmin: !c.isAdmin, updatedAt: nowIso }
                      : c
                  ),
                });
              });
            }}
            onDeleteConductor={(conductorId) => {
              setDb((prev) => {
                const target = prev.conductors.find(
                  (c) => c.id === conductorId
                );
                const adminCount = prev.conductors.filter(
                  (c) => c.isAdmin
                ).length;
                if (target?.isAdmin && adminCount <= 1) {
                  return prev;
                }
                const withDeletion = recordDeletion(prev, 'cond', conductorId);
                return saveDatabase({
                  ...withDeletion,
                  conductors: withDeletion.conductors.filter(
                    (c) => c.id !== conductorId
                  ),
                });
              });
            }}
            onAddScheduleSlot={(slotData, assignmentModes) => {
              const nowIso = new Date().toISOString();
              const newSlot: ScheduleSlot = {
                ...slotData,
                id: `sched-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                updatedAt: nowIso,
              };
              const assignDate = slotData.date || getLocalTodayIso();
              const slotTerritorySet = new Set(slotData.territoryIds);
              const slotConds = getSlotConductors(newSlot);
              const slotAssignees: TerritoryAssignee[] = slotConds.map((c) => ({
                id: c.id,
                name: c.name,
                assignedAt: assignDate,
              }));

              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  schedule: [...prev.schedule, newSlot],
                  territories: prev.territories.map((t) => {
                    if (!slotTerritorySet.has(t.id) || slotAssignees.length === 0)
                      return t;
                    const mode = assignmentModes?.[t.id] || 'add';
                    const existing = getTerritoryAssignees(t);
                    const nextAssignees =
                      mode === 'replace'
                        ? slotAssignees
                        : [...existing, ...slotAssignees];
                    return {
                      ...syncTerritoryAssigneeFields(t, nextAssignees),
                      updatedAt: nowIso,
                    };
                  }),
                })
              );
            }}
            onDeleteScheduleSlot={(slotId) => {
              setDb((prev) => {
                const withDeletion = recordDeletion(prev, 'slot', slotId);
                return saveDatabase({
                  ...withDeletion,
                  schedule: withDeletion.schedule.filter((s) => s.id !== slotId),
                });
              });
            }}
            onUpdateScheduleSlot={(updatedSlot, assignmentModes) => {
              const nowIso = new Date().toISOString();
              const assignDate = updatedSlot.date || getLocalTodayIso();
              const slotTerritorySet = new Set(updatedSlot.territoryIds);
              const slotConds = getSlotConductors(updatedSlot);
              const slotAssignees: TerritoryAssignee[] = slotConds.map((c) => ({
                id: c.id,
                name: c.name,
                assignedAt: assignDate,
              }));

              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  schedule: prev.schedule.map((s) =>
                    s.id === updatedSlot.id
                      ? { ...updatedSlot, updatedAt: nowIso }
                      : s
                  ),
                  territories: prev.territories.map((t) => {
                    if (!slotTerritorySet.has(t.id) || slotAssignees.length === 0)
                      return t;
                    const mode = assignmentModes?.[t.id] || 'add';
                    const existing = getTerritoryAssignees(t);
                    const nextAssignees =
                      mode === 'replace'
                        ? slotAssignees
                        : [...existing, ...slotAssignees];
                    return {
                      ...syncTerritoryAssigneeFields(t, nextAssignees),
                      updatedAt: nowIso,
                    };
                  }),
                })
              );
            }}
            onUpdateCustomLocations={(locations: MeetingLocation[]) => {
              const nowIso = new Date().toISOString();
              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  customLocations: locations.map((loc) => ({
                    ...loc,
                    updatedAt: loc.updatedAt || nowIso,
                  })),
                })
              );
            }}
            onSaveTerritory={(updatedTerr) => {
              const nowIso = new Date().toISOString();
              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  territories: prev.territories.map((t) =>
                    t.id === updatedTerr.id
                      ? { ...updatedTerr, updatedAt: nowIso }
                      : t
                  ),
                })
              );
            }}
            onCreateTerritory={(newTerr) => {
              const nowIso = new Date().toISOString();
              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  territories: [
                    ...prev.territories,
                    { ...newTerr, updatedAt: nowIso },
                  ],
                })
              );
            }}
            onDeleteTerritory={(territoryId) => {
              const nowIso = new Date().toISOString();
              setDb((prev) => {
                const nextDeleted = { ...(prev.deletedIds || {}) };
                nextDeleted[`terr:${territoryId}`] = nowIso;
                prev.blocks
                  .filter((b) => b.territoryId === territoryId)
                  .forEach((b) => {
                    nextDeleted[`blk:${b.id}`] = nowIso;
                  });
                prev.housePoints
                  .filter((hp) => hp.territoryId === territoryId)
                  .forEach((hp) => {
                    nextDeleted[`hp:${hp.id}`] = nowIso;
                  });

                return saveDatabase({
                  ...prev,
                  deletedIds: nextDeleted,
                  territories: prev.territories.filter(
                    (t) => t.id !== territoryId
                  ),
                  blocks: prev.blocks.filter(
                    (b) => b.territoryId !== territoryId
                  ),
                  housePoints: prev.housePoints.filter(
                    (hp) => hp.territoryId !== territoryId
                  ),
                  schedule: (prev.schedule || []).map((s) => ({
                    ...s,
                    territoryIds: (s.territoryIds || []).filter(
                      (id) => id !== territoryId
                    ),
                    updatedAt: nowIso,
                  })),
                });
              });
            }}
            onSaveBlock={(updatedBlock) => {
              const nowIso = new Date().toISOString();
              setDb((prev) => {
                const oldBlock = prev.blocks.find(
                  (b) => b.id === updatedBlock.id
                );
                const oldPrefix = oldBlock
                  ? `${oldBlock.code.toUpperCase()}-`
                  : '';
                const nextPrefix = `${updatedBlock.code.toUpperCase()}-`;
                const codeChanged = Boolean(
                  oldBlock && oldBlock.code !== updatedBlock.code
                );

                return saveDatabase({
                  ...prev,
                  blocks: prev.blocks.map((b) =>
                    b.id === updatedBlock.id
                      ? { ...updatedBlock, updatedAt: nowIso }
                      : b
                  ),
                  housePoints: prev.housePoints.map((hp) => {
                    if (hp.blockId !== updatedBlock.id) return hp;
                    let nextShortCode = hp.shortCode;
                    if (
                      codeChanged &&
                      hp.shortCode &&
                      oldPrefix &&
                      hp.shortCode.toUpperCase().startsWith(oldPrefix)
                    ) {
                      nextShortCode = `${nextPrefix}${hp.shortCode.slice(
                        oldPrefix.length
                      )}`;
                    }
                    return {
                      ...hp,
                      territoryId: updatedBlock.territoryId,
                      blockCode: updatedBlock.code,
                      shortCode: nextShortCode,
                      updatedAt: nowIso,
                    };
                  }),
                });
              });
            }}
            onCreateBlock={(newBlock) => {
              const nowIso = new Date().toISOString();
              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  blocks: [...prev.blocks, { ...newBlock, updatedAt: nowIso }],
                  housePoints: prev.housePoints.map((hp) => {
                    if (
                      hp.territoryId === newBlock.territoryId &&
                      !hp.blockId &&
                      isPointInPolygon([hp.lat, hp.lng], newBlock.polygon)
                    ) {
                      return {
                        ...hp,
                        blockId: newBlock.id,
                        blockCode: newBlock.code,
                        updatedAt: nowIso,
                      };
                    }
                    return hp;
                  }),
                })
              );
            }}
            onDeleteBlock={(blockId) => {
              const nowIso = new Date().toISOString();
              setDb((prev) => {
                const withDeletion = recordDeletion(prev, 'blk', blockId);
                const remainingBlocks = withDeletion.blocks.filter(
                  (b) => b.id !== blockId
                );
                return saveDatabase({
                  ...withDeletion,
                  blocks: remainingBlocks,
                  housePoints: withDeletion.housePoints.map((hp) => {
                    if (hp.blockId !== blockId) return hp;
                    const fallback = findBlockForCoordinates(
                      remainingBlocks,
                      hp.territoryId,
                      [hp.lat, hp.lng]
                    );
                    if (fallback) {
                      return {
                        ...hp,
                        blockId: fallback.id,
                        blockCode: fallback.code,
                        updatedAt: nowIso,
                      };
                    }
                    return {
                      ...hp,
                      blockId: undefined,
                      blockCode: undefined,
                      updatedAt: nowIso,
                    };
                  }),
                });
              });
            }}
            onUpdateNotificationTemplate={(updated: PushNotificationTemplate) => {
              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  notificationTemplates: prev.notificationTemplates.map((t) =>
                    t.id === updated.id ? updated : t
                  ),
                })
              );
            }}
            onSendPushNotificationToConductor={(params) => {
              const targets =
                params.recipients && params.recipients.length > 0
                  ? params.recipients
                  : [
                      {
                        conductorId: params.conductorId,
                        conductorName: params.conductorName,
                      },
                    ];
              const nowIso = new Date().toISOString();
              const newItems: PushNotificationItem[] = targets.map(
                (target, idx) => ({
                  id: `push-${Date.now()}-${idx}`,
                  conductorId: target.conductorId,
                  conductorName: target.conductorName,
                  slotId: params.slotId,
                  title: params.title,
                  body: params.body,
                  createdAt: nowIso,
                  readByConductor: false,
                  updatedAt: nowIso,
                })
              );
              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  pushNotifications: [...newItems, ...prev.pushNotifications],
                })
              );
            }}
            onCompleteWholeTerritory={(territoryId) =>
              handleCompleteWholeTerritory(territoryId, 'Administrador')
            }
            onResetTerritory={(territoryId) =>
              handleResetTerritory(territoryId, 'Administrador')
            }
            onAddHousePoint={(pt) => handleAddHousePoint(pt, 'admin')}
            onEditHousePoint={handleEditHousePoint}
            onDeleteHousePoint={handleDeleteHousePoint}
            onUpdateTerritoryAssignees={handleUpdateTerritoryAssignees}
            onUpdateCongregationSettings={(name, pin) => {
              const trimmedPin = pin.trim();
              if (trimmedPin && !isHashedPin(trimmedPin)) {
                void hashPin(trimmedPin).then((hashed) => {
                  setDb((prev) =>
                    saveDatabase({
                      ...prev,
                      congregationName: name.trim() || prev.congregationName,
                      adminPin: hashed,
                    })
                  );
                });
                return;
              }
              setDb((prev) =>
                saveDatabase({
                  ...prev,
                  congregationName: name.trim() || prev.congregationName,
                  adminPin: trimmedPin || prev.adminPin,
                })
              );
            }}
            onRestoreFullBackup={(backupDb) =>
              setDb(saveDatabase(sanitizeDatabase(backupDb)))
            }
            onLaunchStartupWizard={() => {
              const confirmed = window.confirm(
                '¿Desea abrir el Asistente de Configuración Inicial para empezar desde cero o configurar otra congregación? Sus datos actuales no se perderán hasta que complete el asistente.'
              );
              if (confirmed) {
                setIsWizardOpen(true);
              }
            }}
          />
        ) : null}
      </main>

      <WeeklyScheduleModal
        isOpen={isWeeklyScheduleOpen}
        onClose={() => setIsWeeklyScheduleOpen(false)}
        congregationName={db.congregationName}
        schedule={db.schedule}
        territories={db.territories}
        highlightConductorId={loggedConductor?.id}
      />

      <HelpCenterModal
        isOpen={helpModalCategory !== null}
        initialCategory={
          helpModalCategory || (authRole === 'admin' ? 'admin' : 'conductor')
        }
        congregationName={db.congregationName}
        onClose={() => setHelpModalCategory(null)}
      />
    </div>
  </ErrorBoundary>
);
};
export default App;
