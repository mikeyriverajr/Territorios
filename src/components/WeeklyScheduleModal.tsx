import React, { useEffect, useMemo } from 'react';
import {
  Calendar,
  Clock,
  ExternalLink,
  MapPin,
  Navigation,
  Users,
  X,
} from 'lucide-react';
import { ScheduleSlot, Territory } from '../types/territory';
import {
  getSlotConductorLabel,
  getSlotConductors,
} from '../services/storageAndSync';

interface WeeklyScheduleModalProps {
  isOpen: boolean;
  onClose: () => void;
  congregationName: string;
  schedule: ScheduleSlot[];
  territories: Territory[];
  highlightConductorId?: string;
}

export const WeeklyScheduleModal: React.FC<WeeklyScheduleModalProps> = ({
  isOpen,
  onClose,
  congregationName,
  schedule,
  territories,
  highlightConductorId,
}) => {
  const sortedSchedule = useMemo(() => {
    return [...(schedule || [])]
      .filter(Boolean)
      .sort((a, b) =>
        `${a.date || ''} ${a.time || ''}`.localeCompare(
          `${b.date || ''} ${b.time || ''}`
        )
      );
  }, [schedule]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[2100] bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-3xl max-w-2xl w-full max-h-[88vh] flex flex-col shadow-2xl border-2 border-slate-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Encabezado */}
        <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-blue-700/90 text-amber-300 flex items-center justify-center shrink-0">
              <Calendar className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-black leading-tight truncate">
                Programa Semanal
              </h2>
              {congregationName && (
                <div className="text-xs font-semibold text-slate-300 truncate">
                  {congregationName}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer transition shrink-0"
            aria-label="Cerrar Programa Semanal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Lista de salidas */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-3 flex-1 bg-slate-50">
          {sortedSchedule.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-1.5">
              <div className="text-base font-black text-slate-800">
                Aún no hay salidas programadas
              </div>
              <p className="text-xs text-slate-500">
                Cuando el administrador publique el programa semanal, aparecerá
                aquí.
              </p>
            </div>
          ) : (
            sortedSchedule.map((slot) => {
              const safeTerritoryIds = Array.isArray(slot.territoryIds)
                ? slot.territoryIds
                : [];
              const terrNames = territories
                .filter((t) => safeTerritoryIds.includes(t.id))
                .map((t) => t.name)
                .join(', ');
              const conductorsList = getSlotConductors(slot);
              const isMine = Boolean(
                highlightConductorId &&
                  conductorsList.some((c) => c.id === highlightConductorId)
              );

              return (
                <div
                  key={slot.id}
                  className={`rounded-2xl border-2 p-4 space-y-2.5 shadow-2xs transition ${
                    isMine
                      ? 'bg-blue-50/70 border-blue-400'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 bg-slate-900 text-white font-black px-3 py-1 rounded-xl text-xs sm:text-sm">
                        <Clock className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                        {slot.dayOfWeek || slot.dayName} — {slot.time} hs
                      </span>
                      {slot.date && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs">
                          <Calendar className="w-3 h-3 text-slate-500 shrink-0" />
                          {slot.date}
                        </span>
                      )}
                    </div>

                    {isMine && (
                      <span className="px-2.5 py-0.5 rounded-full bg-blue-700 text-white font-extrabold text-[11px] uppercase tracking-wide">
                        Tu salida
                      </span>
                    )}
                  </div>

                  <div className="text-xs sm:text-sm text-slate-700 space-y-1.5">
                    <div className="flex items-start gap-2">
                      <Users className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold text-slate-500">
                          Encargado(s):{' '}
                        </span>
                        <span className="font-extrabold text-slate-900">
                          {conductorsList.length > 0 ? (
                            getSlotConductorLabel(slot)
                          ) : (
                            <span className="text-amber-700 italic font-bold">
                              Por asignar
                            </span>
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-start gap-2 min-w-0">
                        <MapPin className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <span className="font-bold text-slate-500">
                            Localidad:{' '}
                          </span>
                          <span className="font-extrabold text-slate-900">
                            {slot.meetingPointName?.trim() || (
                              <span className="text-amber-700 italic font-bold">
                                Por asignar
                              </span>
                            )}
                          </span>
                        </div>
                      </div>

                      {slot.meetingPointUrl && (
                        <a
                          href={slot.meetingPointUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 font-bold text-xs transition"
                        >
                          <Navigation className="w-3.5 h-3.5 text-blue-600" />
                          <span>Maps</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>

                    {terrNames && (
                      <div className="text-xs text-slate-600 pt-0.5">
                        <span className="font-bold text-slate-500">
                          Territorio(s):{' '}
                        </span>
                        <span className="font-bold text-slate-800">
                          {terrNames}
                        </span>
                      </div>
                    )}

                    {slot.notes && (
                      <div className="bg-slate-100/90 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-700 mt-1">
                        {slot.notes}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Pie */}
        <div className="px-5 py-3 bg-white border-t border-slate-200 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs sm:text-sm cursor-pointer transition"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
};
