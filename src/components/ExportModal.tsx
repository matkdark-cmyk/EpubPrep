import { useEffect, useMemo } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  HardDriveUpload,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { formatRenamePreview } from '../lib/reviewHelpers.ts';
import type {
  AppSettings,
  ExportBatchSummary,
  ExportBookRequest,
  ExportProgressEvent,
  ExportStage,
} from '../types/epub.ts';

interface ExportModalProps {
  items: ExportBookRequest[];
  settings: AppSettings;
  isExporting: boolean;
  progressByBookId: Record<string, ExportProgressEvent>;
  summary: ExportBatchSummary | null;
  onStartExport: () => void;
  onClose: () => void;
}

const STAGE_ORDER: ExportStage[] = ['backup', 'packaging', 'validating', 'transferring', 'done'];

const STAGE_LABELS: Record<ExportStage, string> = {
  queued: 'En cola',
  backup: 'Respaldando',
  packaging: 'Empaquetando',
  validating: 'Validando',
  transferring: 'Enviando a NAS',
  done: 'Completado',
  error: 'Error',
};

function formatKb(bytes?: number): string {
  if (!bytes) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function ExportModal({
  items,
  settings,
  isExporting,
  progressByBookId,
  summary,
  onStartExport,
  onClose,
}: ExportModalProps) {
  useEffect(() => {
    if (isExporting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isExporting, onClose]);

  const progressMetrics = useMemo(() => {
    const total = items.length;
    if (total === 0) return { completed: 0, percent: 0 };

    if (summary) {
      return { completed: total, percent: 100 };
    }

    let score = 0;
    let completed = 0;
    for (const item of items) {
      const ev = progressByBookId[item.book.id];
      if (!ev) continue;
      if (ev.stage === 'done' || ev.stage === 'error') {
        score += 1;
        completed += 1;
      } else {
        const idx = STAGE_ORDER.indexOf(ev.stage);
        score += idx >= 0 ? (idx + 0.5) / STAGE_ORDER.length : 0.1;
      }
    }
    return {
      completed,
      percent: Math.min(100, Math.round((score / total) * 100)),
    };
  }, [items, progressByBookId, summary]);

  const resultById = useMemo(() => {
    const map = new Map<string, ExportBatchSummary['results'][number]>();
    if (summary) {
      for (const r of summary.results) map.set(r.bookId, r);
    }
    return map;
  }, [summary]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#14110E]/70 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      onClick={() => {
        if (!isExporting) onClose();
      }}
    >
      <div
        className="book-paper flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#D4CBB9] dark:border-[#3A342C]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#DDD4C5] px-6 py-4 dark:border-[#332D27]">
          <div>
            <h2
              id="export-modal-title"
              className="text-lg font-semibold text-[#1E1B18] dark:text-[#F2EDE4]"
            >
              {summary
                ? 'Resumen de exportación y envío al NAS'
                : isExporting
                  ? 'Exportando y verificando EPUBs…'
                  : 'Confirmar escritura segura y envío al NAS'}
            </h2>
            <p className="mt-0.5 text-xs text-[#6B6155] dark:text-[#A39A8C]">
              Respaldo local previo → Inyección EPUB 2 + EPUB 3 → Validación ZIP/OPF → Envío verificado
            </p>
          </div>

          {!isExporting && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar ventana de exportación"
              className="rounded-lg p-1.5 text-[#6B6155] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1]"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {/* Destination & Backup Overview */}
          <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#DDD4C5] bg-[#F3EDE1]/70 p-4 text-xs sm:grid-cols-3 dark:border-[#332D27] dark:bg-[#191613]/70">
            <div>
              <p className="text-[#756A5C] dark:text-[#9E9588]">Carpeta ingest del NAS</p>
              <p
                className="mt-1 truncate font-mono font-medium text-[#1E1B18] dark:text-[#F0EBE1]"
                title={settings.nasIngestPath}
              >
                {settings.nasIngestPath || 'Sin configurar'}
              </p>
            </div>
            <div>
              <p className="text-[#756A5C] dark:text-[#9E9588]">Respaldo local previo</p>
              <p
                className="mt-1 truncate font-mono font-medium text-[#1E1B18] dark:text-[#F0EBE1]"
                title={settings.backupDir}
              >
                {settings.backupDir || 'Carpeta de respaldos por defecto'}
              </p>
            </div>
            <div>
              <p className="text-[#756A5C] dark:text-[#9E9588]">Modo de envío</p>
              <p className="mt-1 font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                {settings.transferMode === 'move'
                  ? 'Mover al NAS (tras verificar escritura)'
                  : 'Copiar al NAS (conservar originales)'}
              </p>
            </div>
          </div>

          {/* Batch Progress Bar */}
          {(isExporting || summary) && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs tabular-nums">
                <span className="font-medium text-[#2E2924] dark:text-[#E5DFD3]">
                  {summary
                    ? `Proceso finalizado: ${summary.succeeded} exitosos · ${summary.failed} con error`
                    : `Progreso del lote: ${progressMetrics.completed} de ${items.length} libros`}
                </span>
                <span className="font-mono font-medium text-[#1F4E43] dark:text-[#5AB39C]">
                  {progressMetrics.percent}%
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#E5DDD0] dark:bg-[#2C2722]">
                <div
                  className={`h-full transition-all duration-200 ${
                    summary && summary.failed > 0 && summary.succeeded === 0
                      ? 'bg-[#9B2C25]'
                      : 'bg-[#1F4E43] dark:bg-[#4E9A84]'
                  }`}
                  style={{ width: `${progressMetrics.percent}%` }}
                />
              </div>
            </div>
          )}

          {/* Per-Book List */}
          <div className="overflow-hidden rounded-lg border border-[#DDD4C5] dark:border-[#332D27]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#DDD4C5] bg-[#F2ECE0]/80 text-[#6B6155] dark:border-[#332D27] dark:bg-[#25211D]/80 dark:text-[#A59C8E]">
                  <th className="px-3.5 py-2.5 font-medium">Libro y archivo de salida</th>
                  <th className="w-36 px-3.5 py-2.5 font-medium">Estado</th>
                  <th className="w-56 px-3.5 py-2.5 font-medium">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E7DFD2] dark:divide-[#2C2722]">
                {items.map(({ book, draft }) => {
                  const ev = progressByBookId[book.id];
                  const result = resultById.get(book.id);
                  const stage: ExportStage = result
                    ? result.ok
                      ? 'done'
                      : 'error'
                    : ev?.stage ?? 'queued';
                  const previewName =
                    result?.outputFileName ??
                    formatRenamePreview(settings.renameTemplate, {
                      author: draft.author,
                      series: draft.series,
                      seriesIndex: draft.seriesIndex,
                      title: draft.title,
                    });

                  return (
                    <tr key={book.id}>
                      <td className="px-3.5 py-3 align-top">
                        <p className="font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                          {draft.title || book.fileName}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-[#5C5347] dark:text-[#B8AFA2]">
                          → {previewName}
                        </p>
                        {draft.series.trim() && (
                          <p className="mt-0.5 text-[11px] text-[#756A5C] dark:text-[#968D80]">
                            Serie EPUB 2 + EPUB 3: {draft.series} #{draft.seriesIndex || '1'}
                          </p>
                        )}
                      </td>

                      <td className="px-3.5 py-3 align-top whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 font-medium ${
                            stage === 'done'
                              ? 'text-[#1F4E43] dark:text-[#6EC5AD]'
                              : stage === 'error'
                                ? 'text-[#9B2C25] dark:text-[#E5847D]'
                                : stage === 'queued'
                                  ? 'text-[#756A5C] dark:text-[#968D80]'
                                  : 'text-[#8F6526] dark:text-[#DFB26B]'
                          }`}
                        >
                          {stage === 'done' ? (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          ) : stage === 'error' ? (
                            <AlertCircle className="h-3.5 w-3.5" />
                          ) : stage === 'queued' ? (
                            <ShieldCheck className="h-3.5 w-3.5" />
                          ) : (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          )}
                          {STAGE_LABELS[stage]}
                        </span>
                      </td>

                      <td className="px-3.5 py-3 align-top text-[#5C5347] dark:text-[#BEB5A7]">
                        {result ? (
                          result.ok ? (
                            <div className="space-y-0.5 font-mono text-[11px] tabular-nums">
                              <p>Verificado: {formatKb(result.sizeBytes)}</p>
                              {result.coverDimensions && (
                                <p>
                                  Portada: {result.coverDimensions.width} ×{' '}
                                  {result.coverDimensions.height} px
                                </p>
                              )}
                              {result.backupPath && (
                                <p className="truncate text-[#756A5C] dark:text-[#968D80]" title={result.backupPath}>
                                  Respaldo guardado
                                </p>
                              )}
                            </div>
                          ) : (
                            <p className="text-[#9B2C25] dark:text-[#E5847D]">
                              {result.error} (Original intacto)
                            </p>
                          )
                        ) : (
                          <span>{ev?.message ?? 'Listo para respaldar, empaquetar y validar.'}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-4 border-t border-[#DDD4C5] px-6 py-4 dark:border-[#332D27]">
          <p className="text-xs text-[#6B6155] dark:text-[#A39A8C]">
            {summary
              ? 'Los archivos que presentaron error conservaron su original sin modificar.'
              : 'Cada archivo se respalda localmente y se revalida antes de enviarse al NAS.'}
          </p>

          <div className="flex items-center gap-2.5 shrink-0">
            {!isExporting && (
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-4 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
              >
                {summary ? 'Cerrar resumen' : 'Cancelar'}
              </button>
            )}

            {!summary && (
              <button
                type="button"
                onClick={onStartExport}
                disabled={isExporting || items.length === 0}
                className="inline-flex items-center gap-2 rounded-lg bg-[#1F4E43] px-4 py-2 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] disabled:opacity-60 dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
              >
                {isExporting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <HardDriveUpload className="h-4 w-4" />
                )}
                {isExporting
                  ? 'Procesando lote…'
                  : `Escribir y enviar ${items.length} ${items.length === 1 ? 'libro' : 'libros'}`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
