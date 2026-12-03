import React, { useEffect, useState } from 'react';
import { AlertTriangle, Calendar, Eye, EyeOff, Lock, LogIn } from 'lucide-react';
import { ConductorUser } from '../types/territory';
import { TerriMapLogo } from './TerriMapLogo';
import {
  clearPinFailures,
  getPinLockoutState,
  recordPinFailure,
  verifyPin,
} from '../services/pinSecurity';

interface LoginViewProps {
  congregationName: string;
  adminPin: string;
  conductors: ConductorUser[];
  onLoginSuccess: (
    role: 'admin' | 'conductor',
    conductor?: ConductorUser,
    rawPinUsed?: string
  ) => void;
  onOpenWeeklySchedule?: () => void;
}

export const LoginView: React.FC<LoginViewProps> = ({
  congregationName,
  adminPin,
  conductors,
  onLoginSuccess,
  onOpenWeeklySchedule,
}) => {
  const [selectedUserId, setSelectedUserId] = useState<string>(
    conductors[0]?.id || 'admin'
  );
  const [pin, setPin] = useState<string>('');
  const [showPin, setShowPin] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [lockoutSeconds, setLockoutSeconds] = useState<number>(0);

  const effectiveSelectedId =
    conductors.length > 0
      ? conductors.some((c) => c.id === selectedUserId)
        ? selectedUserId
        : conductors[0].id
      : 'admin';

  useEffect(() => {
    const state = getPinLockoutState(effectiveSelectedId);
    setLockoutSeconds(state.locked ? state.remainingSeconds : 0);
  }, [effectiveSelectedId]);

  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const timer = setInterval(() => {
      const state = getPinLockoutState(effectiveSelectedId);
      setLockoutSeconds(state.locked ? state.remainingSeconds : 0);
    }, 1000);
    return () => clearInterval(timer);
  }, [lockoutSeconds, effectiveSelectedId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isVerifying) return;

    const lockState = getPinLockoutState(effectiveSelectedId);
    if (lockState.locked) {
      setLockoutSeconds(lockState.remainingSeconds);
      setErrorMsg(
        `Demasiados intentos fallidos. Espera ${lockState.remainingSeconds} s para volver a intentar.`
      );
      return;
    }

    const cleanPin = pin.trim();
    if (!cleanPin) {
      setErrorMsg('Ingrese su PIN de acceso.');
      return;
    }

    setIsVerifying(true);
    try {
      if (effectiveSelectedId === 'admin') {
        const ok = await verifyPin(cleanPin, adminPin);
        if (ok) {
          clearPinFailures(effectiveSelectedId);
          setErrorMsg('');
          onLoginSuccess('admin', undefined, cleanPin);
        } else {
          const nextLock = recordPinFailure(effectiveSelectedId);
          if (nextLock.locked) {
            setLockoutSeconds(nextLock.remainingSeconds);
            setErrorMsg(
              `PIN incorrecto. Acceso bloqueado temporalmente (${nextLock.remainingSeconds} s).`
            );
          } else {
            const remaining = Math.max(1, 5 - nextLock.failedCount);
            setErrorMsg(
              `PIN de Administrador incorrecto (${remaining} intento(s) antes de bloqueo temporal).`
            );
          }
        }
        return;
      }

      const conductor = conductors.find((c) => c.id === effectiveSelectedId);
      if (!conductor) {
        setErrorMsg('Seleccione un usuario válido.');
        return;
      }

      const ok = await verifyPin(cleanPin, conductor.pin);
      if (ok) {
        clearPinFailures(effectiveSelectedId);
        setErrorMsg('');
        onLoginSuccess('conductor', conductor, cleanPin);
      } else {
        const nextLock = recordPinFailure(effectiveSelectedId);
        if (nextLock.locked) {
          setLockoutSeconds(nextLock.remainingSeconds);
          setErrorMsg(
            `PIN incorrecto para ${conductor.name}. Espera ${nextLock.remainingSeconds} s para volver a intentar.`
          );
        } else {
          const remaining = Math.max(1, 5 - nextLock.failedCount);
          setErrorMsg(
            `PIN incorrecto para ${conductor.name} (${remaining} intento(s) antes de bloqueo temporal).`
          );
        }
      }
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-64px)] flex items-center justify-center px-4 py-8 bg-slate-100">
      <div className="max-w-md w-full space-y-4">
        <form
          onSubmit={handleSubmit}
          className="bg-white rounded-3xl border-2 border-slate-200 shadow-xl p-6 sm:p-8 space-y-5"
        >
          <div className="text-center space-y-2">
            <TerriMapLogo className="w-16 h-16 mx-auto drop-shadow-md" />
            <div>
              <h1 className="text-2xl font-black text-slate-900 tracking-tight">
                Terri<span className="text-blue-700">Map</span>
              </h1>
              {congregationName && (
                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 mt-0.5">
                  {congregationName}
                </div>
              )}
            </div>
            <p className="text-sm text-slate-600">
              Seleccione su nombre e ingrese su PIN de acceso para entrar.
            </p>
          </div>

          {/* Selector de Nombre (Conductores; si tienen permisos de Admin pueden alternar vistas luego) */}
          <div>
            <label className="block text-xs font-extrabold uppercase tracking-wider text-slate-600 mb-1.5">
              1. ¿Quién ingresa?
            </label>
            <select
              value={effectiveSelectedId}
              onChange={(e) => {
                setSelectedUserId(e.target.value);
                setPin('');
                setErrorMsg('');
              }}
              className="w-full px-4 py-3.5 rounded-xl border-2 border-slate-300 bg-slate-50 focus:bg-white focus:border-blue-700 focus:outline-none font-extrabold text-base text-slate-900 cursor-pointer"
            >
              {conductors.length > 0 ? (
                conductors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))
              ) : (
                <option value="admin">Administrador</option>
              )}
            </select>
          </div>

          {/* Campo de PIN enmascarado con botón para mostrar/ocultar */}
          <div>
            <label className="block text-xs font-extrabold uppercase tracking-wider text-slate-600 mb-1.5">
              2. PIN de Acceso:
            </label>
            <div className="relative">
              <Lock className="w-5 h-5 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
              <input
                type={showPin ? 'text' : 'password'}
                inputMode="numeric"
                autoComplete="current-password"
                spellCheck={false}
                maxLength={8}
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="••••"
                className="w-full pl-11 pr-12 py-3.5 text-center text-2xl font-black tracking-[0.4em] rounded-xl border-2 border-slate-300 focus:border-blue-700 focus:outline-none"
                required
              />
              <button
                type="button"
                onClick={() => setShowPin((v) => !v)}
                className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                title={showPin ? 'Ocultar PIN' : 'Mostrar PIN'}
                aria-label={showPin ? 'Ocultar PIN' : 'Mostrar PIN'}
              >
                {showPin ? (
                  <EyeOff className="w-5 h-5" />
                ) : (
                  <Eye className="w-5 h-5" />
                )}
              </button>
            </div>
          </div>

          {lockoutSeconds > 0 && (
            <div className="bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold p-3 rounded-xl flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                Acceso bloqueado temporalmente por seguridad. Espera{' '}
                <strong>{lockoutSeconds} s</strong>.
              </span>
            </div>
          )}

          {errorMsg && lockoutSeconds <= 0 && (
            <div className="bg-red-50 border border-red-300 text-red-800 text-xs font-bold p-3 rounded-xl text-center">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={isVerifying || lockoutSeconds > 0}
            className="w-full py-4 bg-blue-700 hover:bg-blue-800 active:bg-blue-900 disabled:bg-slate-400 disabled:cursor-not-allowed text-white font-black text-base rounded-xl shadow-lg flex items-center justify-center gap-2 cursor-pointer transition"
          >
            <LogIn className="w-5 h-5" />
            {isVerifying
              ? 'Verificando...'
              : lockoutSeconds > 0
              ? `Bloqueado (${lockoutSeconds} s)`
              : 'Entrar'}
          </button>
        </form>

        {onOpenWeeklySchedule && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={onOpenWeeklySchedule}
              className="px-3.5 py-2 rounded-xl text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer transition"
            >
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              <span>Ver programa semanal</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
