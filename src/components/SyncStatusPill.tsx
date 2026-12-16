import React, { useEffect, useState } from 'react';
import { Cloud, CloudOff, RefreshCw, WifiOff } from 'lucide-react';
import {
  getSyncStatusSnapshot,
  subscribeSyncStatus,
  SyncStatusSnapshot,
} from '../services/storageAndSync';

interface SyncStatusPillProps {
  pendingOfflineActions?: number;
  onForceSync?: () => Promise<void> | void;
  compact?: boolean;
  hideWhenSynced?: boolean;
  tone?: 'dark' | 'light';
}

function formatSyncTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export const SyncStatusPill: React.FC<SyncStatusPillProps> = ({
  pendingOfflineActions = 0,
  onForceSync,
  compact = false,
  hideWhenSynced = false,
  tone = 'dark',
}) => {
  const [status, setStatus] = useState<SyncStatusSnapshot>(() =>
    getSyncStatusSnapshot()
  );
  const [isManualSyncing, setIsManualSyncing] = useState<boolean>(false);

  useEffect(() => {
    return subscribeSyncStatus(setStatus);
  }, []);

  const effectivePending = Math.max(status.pendingCount, pendingOfflineActions);
  const effectiveState = !status.isOnline
    ? 'offline'
    : isManualSyncing || status.state === 'syncing'
    ? 'syncing'
    : status.state === 'error'
    ? 'error'
    : 'synced';

  const handleClick = async () => {
    if (!onForceSync || isManualSyncing) return;
    setIsManualSyncing(true);
    try {
      await onForceSync();
    } finally {
      setIsManualSyncing(false);
    }
  };

  if (effectiveState === 'offline') {
    const cls =
      tone === 'light'
        ? 'px-2 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 font-extrabold text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0 transition'
        : 'px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/50 font-extrabold text-[11px] inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition';
    const iconCls =
      tone === 'light'
        ? 'w-3.5 h-3.5 shrink-0 text-amber-700'
        : 'w-3.5 h-3.5 shrink-0 text-amber-300';
    return (
      <button
        type="button"
        onClick={handleClick}
        title={
          effectivePending > 0
            ? `Sin conexión (${effectivePending} cambio(s) guardado(s) localmente)`
            : 'Sin conexión a Internet — los cambios se guardan localmente'
        }
        className={cls}
      >
        <WifiOff className={iconCls} />
        <span className={compact ? 'hidden sm:inline' : ''}>Sin conexión</span>
        {effectivePending > 0 && (
          <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 font-black text-[10px]">
            {effectivePending}
          </span>
        )}
      </button>
    );
  }

  if (effectiveState === 'syncing') {
    const cls =
      tone === 'light'
        ? 'px-2 py-1 rounded-lg bg-blue-100 text-blue-900 border border-blue-300 font-extrabold text-[11px] inline-flex items-center gap-1 shrink-0'
        : 'px-2.5 py-1.5 rounded-lg bg-blue-500/20 text-blue-200 border border-blue-400/40 font-extrabold text-[11px] inline-flex items-center gap-1.5 shrink-0';
    const iconCls =
      tone === 'light'
        ? 'w-3.5 h-3.5 animate-spin shrink-0 text-blue-700'
        : 'w-3.5 h-3.5 animate-spin shrink-0 text-blue-300';
    return (
      <div
        title="Sincronizando cambios con la nube..."
        className={cls}
      >
        <RefreshCw className={iconCls} />
        <span className={compact ? 'hidden sm:inline' : ''}>Sincronizando</span>
      </div>
    );
  }

  if (effectiveState === 'error') {
    const cls =
      tone === 'light'
        ? 'px-2 py-1 rounded-lg bg-red-100 hover:bg-red-200 text-red-900 border border-red-300 font-extrabold text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0 transition'
        : 'px-2.5 py-1.5 rounded-lg bg-red-500/25 hover:bg-red-500/35 text-red-200 border border-red-400/60 font-extrabold text-[11px] inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition';
    const iconCls =
      tone === 'light'
        ? 'w-3.5 h-3.5 shrink-0 text-red-700'
        : 'w-3.5 h-3.5 shrink-0 text-red-300';
    return (
      <button
        type="button"
        onClick={handleClick}
        title={
          status.lastError
            ? `Error al sincronizar: ${status.lastError}. Pulsa para reintentar.`
            : 'Error de sincronización. Pulsa para reintentar.'
        }
        className={cls}
      >
        <CloudOff className={iconCls} />
        <span className={compact ? 'hidden sm:inline' : ''}>Reintentar sync</span>
        {effectivePending > 0 && (
          <span className="px-1.5 py-0.2 rounded-full bg-red-400 text-slate-950 font-black text-[10px]">
            {effectivePending}
          </span>
        )}
      </button>
    );
  }

  if (hideWhenSynced) {
    return null;
  }

  const timeLabel = formatSyncTime(status.lastSyncedAt);
  return (
    <button
      type="button"
      onClick={handleClick}
      title={
        timeLabel
          ? `Sincronizado con la nube (${timeLabel}). Pulsa para actualizar.`
          : 'Sincronizado con la nube. Pulsa para actualizar.'
      }
      className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-400/40 font-bold text-[11px] inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition"
    >
      <Cloud className="w-3.5 h-3.5 shrink-0 text-emerald-300" />
      <span className="hidden sm:inline">Sincronizado</span>
    </button>
  );
};
