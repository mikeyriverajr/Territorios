import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Download, Loader2, X } from 'lucide-react';
import { Territory } from '../types/territory';
import {
  downloadTerritoriesOffline,
  getOfflineTerritoryMeta,
  MapTileStyle,
  OFFLINE_TILES_UPDATED_EVENT,
  OfflineTerritoryMeta,
} from '../services/offlineTileCache';

interface OfflineDownloadButtonProps {
  territories: Territory[];
  variant?: 'card' | 'compact';
  styles?: MapTileStyle[];
}

export const OfflineDownloadButton: React.FC<OfflineDownloadButtonProps> = ({
  territories,
  variant = 'card',
  styles = ['satelite'],
}) => {
  const [metaVersion, setMetaVersion] = useState<number>(0);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);
  const [progress, setProgress] = useState<{
    completed: number;
    total: number;
    failed: number;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const onUpdated = () => setMetaVersion((v) => v + 1);
    window.addEventListener(OFFLINE_TILES_UPDATED_EVENT, onUpdated);
    return () => {
      window.removeEventListener(OFFLINE_TILES_UPDATED_EVENT, onUpdated);
    };
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const validTerritories = useMemo(
    () => territories.filter((t) => t.polygon && t.polygon.length >= 3),
    [territories]
  );

  const cachedMeta: OfflineTerritoryMeta | null = useMemo(() => {
    void metaVersion;
    if (validTerritories.length === 0) return null;
    const metas = validTerritories
      .map((t) => getOfflineTerritoryMeta(t.id))
      .filter((m): m is OfflineTerritoryMeta => Boolean(m));
    if (metas.length !== validTerritories.length) return null;
    return metas[0];
  }, [validTerritories, metaVersion]);

  if (validTerritories.length === 0) return null;

  const handleDownload = async () => {
    if (isDownloading) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setStatusMessage('Conéctate a Wi-Fi o datos para descargar el mapa.');
      setTimeout(() => setStatusMessage(null), 4000);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsDownloading(true);
    setStatusMessage(null);
    setProgress({ completed: 0, total: 1, failed: 0 });

    try {
      const result = await downloadTerritoriesOffline(validTerritories, {
        styles,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      if (result.cached > 0) {
        setStatusMessage(
          `✅ ${result.cached} mosaicos guardados (zoom hasta ${result.maxZoomUsed})`
        );
      } else {
        setStatusMessage('No se pudieron descargar los mosaicos del mapa.');
      }
      setTimeout(() => setStatusMessage(null), 4000);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setStatusMessage('Error al descargar mapa offline.');
        setTimeout(() => setStatusMessage(null), 4000);
      }
    } finally {
      abortRef.current = null;
      setIsDownloading(false);
      setProgress(null);
    }
  };

  const handleCancel = (e: React.MouseEvent) => {
    e.stopPropagation();
    abortRef.current?.abort();
  };

  const pct =
    progress && progress.total > 0
      ? Math.round((progress.completed / progress.total) * 100)
      : 0;

  if (variant === 'compact') {
    if (isDownloading) {
      return (
        <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-blue-700 text-white font-bold text-xs shadow-xs shrink-0">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>
            {progress ? `${progress.completed}/${progress.total}` : '...'}
          </span>
          <button
            type="button"
            onClick={handleCancel}
            title="Cancelar descarga"
            className="p-0.5 rounded hover:bg-blue-800 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      );
    }

    return (
      <div className="inline-flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={handleDownload}
          title={
            cachedMeta
              ? `Mapa offline guardado (${cachedMeta.tileCount} mosaicos). Pulsa para actualizar.`
              : 'Guardar mosaicos del mapa para trabajar sin señal'
          }
          className={`px-2.5 py-1.5 rounded-xl font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer border transition shrink-0 ${
            cachedMeta
              ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border-emerald-300'
              : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-300'
          }`}
        >
          {cachedMeta ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span className="hidden sm:inline">Offline listo</span>
            </>
          ) : (
            <>
              <Download className="w-3.5 h-3.5 text-blue-700 shrink-0" />
              <span className="hidden sm:inline">Offline</span>
            </>
          )}
        </button>
        {statusMessage && (
          <span className="text-[11px] font-bold text-slate-600 hidden md:inline">
            {statusMessage}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {isDownloading ? (
        <div className="bg-blue-50 border border-blue-300 rounded-2xl px-4 py-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs font-extrabold text-blue-950">
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
              Descargando mapa sin señal...{' '}
              {progress ? `${progress.completed}/${progress.total} (${pct}%)` : ''}
            </span>
            <button
              type="button"
              onClick={handleCancel}
              className="px-2 py-1 rounded-lg bg-white border border-blue-300 text-blue-900 text-[11px] font-bold hover:bg-blue-100 cursor-pointer"
            >
              Cancelar
            </button>
          </div>
          <div className="w-full h-2 bg-blue-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-700 transition-all duration-200"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-2xl px-4 py-2.5">
          <div className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
            {cachedMeta ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="text-emerald-900 font-extrabold">
                  Mapa offline listo ({cachedMeta.tileCount} mosaicos)
                </span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4 text-blue-700 shrink-0" />
                <span>¿Sin señal en el campo? Descarga el mapa antes de salir</span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={handleDownload}
            className={`px-3 py-1.5 rounded-xl font-extrabold text-xs inline-flex items-center gap-1.5 cursor-pointer transition ${
              cachedMeta
                ? 'bg-white hover:bg-emerald-50 text-emerald-800 border border-emerald-300'
                : 'bg-slate-900 hover:bg-slate-800 text-white'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>{cachedMeta ? 'Actualizar mapa' : 'Descargar mapa offline'}</span>
          </button>
        </div>
      )}
      {statusMessage && (
        <div className="text-xs font-bold text-slate-700 px-1">
          {statusMessage}
        </div>
      )}
    </div>
  );
};
