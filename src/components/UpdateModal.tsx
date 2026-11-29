import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import type { AppUpdateState } from '../types/epub.ts';

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatSpeed(bytesPerSecond?: number): string {
  if (!bytesPerSecond || bytesPerSecond <= 0) return '';
  const mbps = bytesPerSecond / (1024 * 1024);
  if (mbps >= 1) return `${mbps.toFixed(1)} MB/s`;
  return `${Math.round(bytesPerSecond / 1024)} KB/s`;
}

interface UpdateModalProps {
  updateState: AppUpdateState;
  dismissedAvailableVersion: string | null;
  justUpdatedInfo: {
    fromVersion: string;
    toVersion: string;
    restoredBooksCount: number;
    restoredDraftsCount: number;
  } | null;
  onAcceptUpdate: () => void;
  onDismissAvailable: () => void;
  onRetryCheck: () => void;
  onDismissStatus: () => void;
  onDismissJustUpdated: () => void;
}

export function UpdateModal({
  updateState,
  dismissedAvailableVersion,
  justUpdatedInfo,
  onAcceptUpdate,
  onDismissAvailable,
  onRetryCheck,
  onDismissStatus,
  onDismissJustUpdated,
}: UpdateModalProps) {
  const showAvailableModal =
    updateState.stage === 'available' &&
    Boolean(updateState.availableVersion) &&
    dismissedAvailableVersion !== updateState.availableVersion;

  const showProgressWindow =
    updateState.stage === 'downloading' || updateState.stage === 'installing';

  const showFeedbackToast =
    updateState.stage === 'not-available' ||
    updateState.stage === 'error' ||
    updateState.stage === 'unavailable';

  const percent = Math.max(0, Math.min(100, updateState.percent ?? 0));

  return (
    <>
      {/* 1. Ventana emergente cuando se detecta una actualización nueva en GitHub */}
      {showAvailableModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="update-available-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#14110E]/65 p-4 backdrop-blur-[2px]"
        >
          <div className="book-paper w-full max-w-md rounded-xl border border-[#CFC5B4] p-6 shadow-2xl dark:border-[#3E372F]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EAF2EF] text-[#1F4E43] dark:bg-[#1A2F29] dark:text-[#6EC5AD]">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div>
                  <h2
                    id="update-available-title"
                    className="font-display text-lg font-bold text-[#1E1B18] dark:text-[#F2EDE4]"
                  >
                    Nueva actualización disponible
                  </h2>
                  <p className="mt-0.5 text-xs text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
                    Versión actual <span className="font-mono">v{updateState.currentVersion}</span> → Nueva{' '}
                    <span className="font-mono font-semibold text-[#1F4E43] dark:text-[#6EC5AD]">
                      v{updateState.availableVersion}
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onDismissAvailable}
                aria-label="Cerrar aviso de actualización"
                className="rounded-md p-1 text-[#756A5C] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:bg-[#322D27] dark:hover:text-[#F2EDE4]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs leading-relaxed text-[#4F473E] dark:text-[#C4BBB0]">
              <p>
                Se detectaron nuevos cambios en el repositorio de <strong>EpubPrep</strong>. Si aceptas,
                la aplicación descargará e instalará la actualización automáticamente y volverá a abrirse sola.
              </p>

              <div className="rounded-lg border border-[#C6D8D2] bg-[#F2F7F5] px-3.5 py-2.5 text-[#1D433A] dark:border-[#2C4F45] dark:bg-[#182723] dark:text-[#CBE7DD]">
                <strong>Sin pérdida de datos:</strong> tus libros cargados, ediciones pendientes, portadas
                elegidas y configuración del NAS se guardan antes de reiniciar y se restauran exactamente donde los dejaste.
              </div>

              {updateState.releaseNotes && (
                <div className="max-h-28 overflow-y-auto rounded-lg border border-[#DDD4C5] bg-[#F4EFE4] p-3 text-[11px] text-[#5C5347] dark:border-[#352F29] dark:bg-[#1D1916] dark:text-[#B0A79A]">
                  <p className="mb-1 font-semibold text-[#2E2924] dark:text-[#E5DFD3]">Novedades:</p>
                  <p className="whitespace-pre-line">{updateState.releaseNotes}</p>
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={onDismissAvailable}
                className="rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3.5 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
              >
                Más tarde
              </button>
              <button
                type="button"
                onClick={onAcceptUpdate}
                className="inline-flex items-center gap-2 rounded-lg bg-[#1F4E43] px-4 py-2 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] dark:bg-[#2A6859] dark:text-[#F6F2EA] dark:hover:bg-[#337B6A]"
              >
                <Download className="h-4 w-4" />
                Descargar e instalar ahora
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Ventanita de progreso en tiempo real durante la descarga e instalación */}
      {showProgressWindow && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-5 z-50 w-full max-w-[min(24rem,calc(100vw-2.5rem))] rounded-xl border border-[#B8CBBF] bg-[#F8F4EC] p-4 shadow-2xl dark:border-[#34594E] dark:bg-[#1D1A17]"
        >
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#EAF2EF] text-[#1F4E43] dark:bg-[#1A2F29] dark:text-[#6EC5AD]">
              {updateState.stage === 'installing' ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                  {updateState.stage === 'installing'
                    ? 'Instalando y reiniciando…'
                    : `Descargando EpubPrep v${updateState.availableVersion ?? ''}`}
                </h3>
                <span className="font-mono text-xs font-semibold text-[#1F4E43] dark:text-[#6EC5AD] tabular-nums">
                  {Math.round(percent)}%
                </span>
              </div>

              <p className="mt-1 text-[11px] text-[#635A4F] dark:text-[#A89E90]">
                {updateState.stage === 'installing'
                  ? 'Sesión guardada. Aplicando nueva versión y volviendo a abrir automáticamente…'
                  : updateState.message || 'Descargando paquete desde GitHub…'}
              </p>

              <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[#DFD6C7] dark:bg-[#312C26]">
                <div
                  className="h-full rounded-full bg-[#1F4E43] transition-all duration-300 dark:bg-[#4FA68F]"
                  style={{ width: `${updateState.stage === 'installing' ? 100 : percent}%` }}
                />
              </div>

              <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#756A5C] dark:text-[#968D80] tabular-nums">
                <span>
                  {updateState.stage === 'downloading' && updateState.totalBytes
                    ? `${formatBytes(updateState.transferredBytes)} / ${formatBytes(updateState.totalBytes)}`
                    : updateState.stage === 'installing'
                      ? 'Verificado · Reinicio automático'
                      : 'Preparando descarga…'}
                </span>
                {updateState.stage === 'downloading' && updateState.bytesPerSecond ? (
                  <span className="font-mono">{formatSpeed(updateState.bytesPerSecond)}</span>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. Ventanita al iniciar nuevamente tras completar la actualización */}
      {justUpdatedInfo && !showProgressWindow && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-5 z-50 w-full max-w-[min(24rem,calc(100vw-2.5rem))] rounded-xl border border-[#B5CEC3] bg-[#F3F8F5] p-4 shadow-2xl dark:border-[#2F584D] dark:bg-[#172622]"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#1F4E43] text-[#FAF7F0] dark:bg-[#2A6859]">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-xs font-semibold text-[#173A32] dark:text-[#D5EFE6]">
                  ¡EpubPrep actualizado a v{justUpdatedInfo.toVersion}!
                </h3>
                <p className="mt-1 text-[11px] leading-relaxed text-[#2D584D] dark:text-[#A8D5C7]">
                  Se actualizó desde <span className="font-mono">v{justUpdatedInfo.fromVersion}</span> y
                  tu sesión se restauró exactamente donde la dejaste
                  {justUpdatedInfo.restoredBooksCount > 0
                    ? ` (${justUpdatedInfo.restoredBooksCount} ${
                        justUpdatedInfo.restoredBooksCount === 1 ? 'libro' : 'libros'
                      } y ${justUpdatedInfo.restoredDraftsCount} ${
                        justUpdatedInfo.restoredDraftsCount === 1 ? 'borrador conservado' : 'borradores conservados'
                      }).`
                    : ' sin pérdida de configuración ni diccionario SQLite.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissJustUpdated}
              aria-label="Cerrar confirmación de actualización"
              className="rounded p-1 text-[#2D584D] hover:bg-[#DFECE6] dark:text-[#94C9B8] dark:hover:bg-[#213831]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              onClick={onDismissJustUpdated}
              className="rounded-md bg-[#1F4E43] px-3 py-1.5 text-[11px] font-medium text-[#FAF7F0] hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
            >
              Continuar trabajando
            </button>
          </div>
        </div>
      )}

      {/* 4. Aviso discreto para comprobación manual sin cambios o error */}
      {showFeedbackToast && !showProgressWindow && !justUpdatedInfo && (
        <div
          role={updateState.stage === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-5 left-5 z-40 w-full max-w-[min(24rem,calc(100vw-2.5rem))] rounded-xl border p-3.5 shadow-xl ${
            updateState.stage === 'error'
              ? 'border-[#D9B6B1] bg-[#FBF2F0] text-[#7A2722] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]'
              : 'border-[#CFC5B4] bg-[#F8F4EC] text-[#2E2924] dark:border-[#3E372F] dark:bg-[#211D19] dark:text-[#E5DFD3]'
          }`}
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-start gap-2.5">
              {updateState.stage === 'error' ? (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              ) : updateState.stage === 'not-available' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#1F4E43] dark:text-[#6EC5AD]" />
              ) : (
                <Loader2 className="mt-0.5 h-4 w-4 shrink-0 text-[#756A5C]" />
              )}
              <div className="text-xs leading-relaxed">
                <p>{updateState.message || updateState.error}</p>
                {updateState.stage === 'error' && (
                  <button
                    type="button"
                    onClick={onRetryCheck}
                    className="mt-1.5 text-[11px] font-semibold underline underline-offset-2"
                  >
                    Reintentar
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissStatus}
              aria-label="Cerrar notificación"
              className="rounded p-1 opacity-75 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
