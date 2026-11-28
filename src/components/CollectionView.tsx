import { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  HardDriveUpload,
  ImageOff,
  Library,
  Search,
  Trash2,
} from 'lucide-react';
import { normalizeGroupKey, parseNumericIndex } from '../lib/seriesGrouping.ts';
import type { CollectionRecord } from '../types/epub.ts';

interface CollectionViewProps {
  records: CollectionRecord[];
  onDeleteEntry: (id: number) => Promise<void>;
  onGoToEditor: () => void;
}

interface SagaCollectionGroup {
  key: string;
  title: string;
  authors: string[];
  coverDataUrl: string | null;
  latestModifiedAt: string;
  latestSentToNasAt: string;
  records: CollectionRecord[];
}

function formatDateTime(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function CoverFrame({
  src,
  alt,
  size = 'md',
}: {
  src: string | null;
  alt: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [failed, setFailed] = useState(false);

  const dims =
    size === 'lg'
      ? 'h-32 w-22'
      : size === 'md'
        ? 'h-20 w-14'
        : 'h-14 w-10';

  return (
    <div
      className={`book-cover-frame relative ${dims} shrink-0 overflow-hidden rounded-r-sm rounded-l-[2px] border border-[#D4CBB9] bg-[#EFE9DC] dark:border-[#3D3730] dark:bg-[#27231E]`}
    >
      {src && !failed ? (
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center p-1.5 text-center text-[#8B7E6C] dark:text-[#8E8477]">
          <ImageOff className={size === 'lg' ? 'h-5 w-5' : 'h-3.5 w-3.5'} />
        </div>
      )}
    </div>
  );
}

export function CollectionView({
  records,
  onDeleteEntry,
  onGoToEditor,
}: CollectionViewProps) {
  const [query, setQuery] = useState('');
  const [collapsedSagas, setCollapsedSagas] = useState<Set<string>>(new Set());
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const filteredRecords = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return records;
    return records.filter((rec) => {
      const modText = rec.modifications
        .map((m) => `${m.field} ${m.before} ${m.after}`)
        .join(' ')
        .toLowerCase();
      return (
        rec.title.toLowerCase().includes(q) ||
        rec.author.toLowerCase().includes(q) ||
        (rec.series ?? '').toLowerCase().includes(q) ||
        rec.outputFileName.toLowerCase().includes(q) ||
        modText.includes(q)
      );
    });
  }, [query, records]);

  const { sagaGroups, standaloneRecords } = useMemo(() => {
    const map = new Map<string, { title: string; items: CollectionRecord[] }>();
    const standalone: CollectionRecord[] = [];

    for (const rec of filteredRecords) {
      const series = rec.series?.trim() || '';
      const key = normalizeGroupKey(series);
      if (series && key) {
        const existing = map.get(key);
        if (existing) {
          existing.items.push(rec);
          if (series.length > existing.title.length) {
            existing.title = series;
          }
        } else {
          map.set(key, { title: series, items: [rec] });
        }
      } else {
        standalone.push(rec);
      }
    }

    const groups: SagaCollectionGroup[] = Array.from(map.entries())
      .map(([key, group]) => {
        const ordered = [...group.items].sort((a, b) => {
          const idxA = parseNumericIndex(a.seriesIndex);
          const idxB = parseNumericIndex(b.seriesIndex);
          if (idxA !== null && idxB !== null && idxA !== idxB) return idxA - idxB;
          if (idxA !== null && idxB === null) return -1;
          if (idxA === null && idxB !== null) return 1;
          return a.title.localeCompare(b.title, 'es', { numeric: true, sensitivity: 'base' });
        });

        const authors = Array.from(
          new Set(ordered.map((r) => r.author.trim()).filter(Boolean))
        );

        // Representative saga cover: volume #1 cover or first available cover in the saga
        const coverDataUrl =
          ordered.find((r) => r.coverDataUrl)?.coverDataUrl ?? null;

        const latestModifiedAt = ordered.reduce(
          (latest, r) => (r.modifiedAt > latest ? r.modifiedAt : latest),
          ordered[0]?.modifiedAt ?? ''
        );
        const latestSentToNasAt = ordered.reduce(
          (latest, r) => (r.sentToNasAt > latest ? r.sentToNasAt : latest),
          ordered[0]?.sentToNasAt ?? ''
        );

        return {
          key,
          title: group.title,
          authors,
          coverDataUrl,
          latestModifiedAt,
          latestSentToNasAt,
          records: ordered,
        };
      })
      .sort((a, b) => b.latestSentToNasAt.localeCompare(a.latestSentToNasAt));

    return {
      sagaGroups: groups,
      standaloneRecords: standalone,
    };
  }, [filteredRecords]);

  const metrics = useMemo(() => {
    const sagaKeys = new Set<string>();
    let totalModifications = 0;
    for (const rec of records) {
      if (rec.series?.trim()) sagaKeys.add(normalizeGroupKey(rec.series));
      totalModifications += rec.modifications.length;
    }
    const lastSent = records[0]?.sentToNasAt ?? '';
    return {
      totalBooks: records.length,
      totalSagas: sagaKeys.size,
      totalModifications,
      lastSent,
    };
  }, [records]);

  const toggleSagaCollapse = (key: string) => {
    setCollapsedSagas((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleDelete = async (id: number) => {
    setDeletingId(id);
    try {
      await onDeleteEntry(id);
    } finally {
      setDeletingId(null);
    }
  };

  if (records.length === 0) {
    return (
      <section
        aria-label="Mi colección vacía"
        className="book-paper flex min-h-[480px] flex-col items-center justify-center rounded-xl border border-dashed border-[#C7BCA9] px-8 py-16 text-center dark:border-[#433C34]"
      >
        <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-[#D5CCBC] bg-[#F2ECE0] text-[#1F4E43] dark:border-[#3A342C] dark:bg-[#27231E] dark:text-[#5AB39C]">
          <Library className="h-7 w-7" />
        </div>
        <h1 className="mt-6 max-w-lg text-balance font-display text-2xl font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
          Tu registro de colección está vacío
        </h1>
        <p className="mt-2.5 max-w-lg text-sm leading-relaxed text-[#635A4F] dark:text-[#A89E90]">
          Cada libro que modifiques y envíes al NAS quedará guardado automáticamente aquí con su
          portada, agrupación por saga, fecha de modificación, fecha de envío al NAS y el detalle
          exacto de los cambios aplicados.
        </p>
        <button
          type="button"
          onClick={onGoToEditor}
          className="mt-7 inline-flex items-center gap-2 rounded-lg bg-[#1F4E43] px-5 py-2.5 text-sm font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A] whitespace-nowrap"
        >
          <HardDriveUpload className="h-4 w-4" />
          Ir a Mesa de edición
        </button>
      </section>
    );
  }

  return (
    <section aria-label="Mi colección de libros procesados" className="space-y-6">
      {/* Header summary & search bar */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#DDD4C5] pb-4 dark:border-[#332D27]">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#1E1B18] dark:text-[#F2EDE4]">
            Mi colección
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
            <span>
              {metrics.totalBooks}{' '}
              {metrics.totalBooks === 1 ? 'libro enviado al NAS' : 'libros enviados al NAS'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {metrics.totalSagas} {metrics.totalSagas === 1 ? 'saga' : 'sagas'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {metrics.totalModifications}{' '}
              {metrics.totalModifications === 1
                ? 'modificación registrada'
                : 'modificaciones registradas'}
            </span>
            {metrics.lastSent && (
              <>
                <span aria-hidden="true">·</span>
                <span>Último envío: {formatDateTime(metrics.lastSent)}</span>
              </>
            )}
          </div>
        </div>

        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#857A6C] dark:text-[#8E8477]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por saga, título, autor o cambio…"
            className="book-paper w-full rounded-lg border border-[#D4CBB9] py-2 pl-9 pr-3 text-sm text-[#1E1B18] placeholder:text-[#8E8375] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:placeholder:text-[#7E7569] dark:focus:border-[#5AB39C]"
          />
        </div>
      </div>

      {filteredRecords.length === 0 ? (
        <div className="book-paper flex flex-col items-center justify-center rounded-xl border border-[#DDD4C5] py-14 text-center dark:border-[#332D27]">
          <BookOpen className="h-8 w-8 text-[#9E9281] dark:text-[#665D53]" />
          <p className="mt-3 text-sm font-medium text-[#38312A] dark:text-[#D5CEC2]">
            Ningún registro de tu colección coincide con «{query}»
          </p>
          <p className="mt-1 text-xs text-[#756A5C] dark:text-[#9E9588]">
            Prueba buscando por nombre de saga, autor, archivo de salida o campo modificado.
          </p>
        </div>
      ) : (
        <div className="space-y-8">
          {/* Sagas Section */}
          {sagaGroups.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-baseline justify-between gap-4">
                <h2 className="text-sm font-semibold text-[#2E2924] dark:text-[#E5DFD3]">
                  Sagas registradas ({sagaGroups.length})
                </h2>
                <span className="text-xs text-[#756A5C] dark:text-[#9E9588]">
                  Ordenadas por tomo dentro de cada saga
                </span>
              </div>

              <div className="space-y-4">
                {sagaGroups.map((saga) => {
                  const isCollapsed = collapsedSagas.has(saga.key);
                  return (
                    <article
                      key={saga.key}
                      className="book-paper overflow-hidden rounded-xl border border-[#DDD4C5] dark:border-[#332D27]"
                    >
                      {/* Saga Cover & Summary Header */}
                      <div className="flex flex-wrap items-start gap-5 bg-[#F2ECE0]/70 px-5 py-4 dark:bg-[#231F1B]/80">
                        <CoverFrame
                          src={saga.coverDataUrl}
                          alt={`Portada de la saga ${saga.title}`}
                          size="lg"
                        />

                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <p className="text-xs font-medium text-[#1F4E43] dark:text-[#6EC5AD]">
                                Saga · {saga.records.length}{' '}
                                {saga.records.length === 1 ? 'tomo registrado' : 'tomos registrados'}
                              </p>
                              <h3 className="mt-0.5 font-display text-xl font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                                {saga.title}
                              </h3>
                              {saga.authors.length > 0 && (
                                <p className="mt-0.5 text-sm text-[#5C5347] dark:text-[#BEB5A7]">
                                  {saga.authors.join(', ')}
                                </p>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() => toggleSagaCollapse(saga.key)}
                              aria-expanded={!isCollapsed}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
                            >
                              {isCollapsed ? (
                                <>
                                  <ChevronRight className="h-3.5 w-3.5" />
                                  Ver tomos ({saga.records.length})
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="h-3.5 w-3.5" />
                                  Ocultar tomos
                                </>
                              )}
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
                            <span>
                              Última modificación:{' '}
                              <strong className="font-medium text-[#2E2924] dark:text-[#E5DFD3]">
                                {formatDateTime(saga.latestModifiedAt)}
                              </strong>
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              Último envío al NAS:{' '}
                              <strong className="font-medium text-[#1F4E43] dark:text-[#6EC5AD]">
                                {formatDateTime(saga.latestSentToNasAt)}
                              </strong>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Saga Volumes List */}
                      {!isCollapsed && (
                        <div className="divide-y divide-[#E7DFD2] border-t border-[#DDD4C5] dark:divide-[#2C2722] dark:border-[#332D27]">
                          {saga.records.map((rec) => (
                            <div
                              key={rec.id}
                              className="flex flex-col gap-4 px-5 py-4 lg:flex-row lg:items-start lg:justify-between"
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-3.5">
                                <CoverFrame
                                  src={rec.coverDataUrl}
                                  alt={`Portada de ${rec.title}`}
                                  size="sm"
                                />

                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <div className="flex flex-wrap items-baseline gap-2">
                                    {rec.seriesIndex && (
                                      <span className="font-mono text-xs font-semibold tabular-nums text-[#1F4E43] dark:text-[#6EC5AD]">
                                        #{rec.seriesIndex}
                                      </span>
                                    )}
                                    <h4 className="text-sm font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                                      {rec.title}
                                    </h4>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
                                    <span>Modificado: {formatDateTime(rec.modifiedAt)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-medium text-[#1F4E43] dark:text-[#6EC5AD]">
                                      Enviado al NAS: {formatDateTime(rec.sentToNasAt)}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      {rec.transferMode === 'move' ? 'Movido' : 'Copiado'} (
                                      {formatFileSize(rec.sizeBytes)})
                                    </span>
                                  </div>

                                  <p
                                    className="truncate font-mono text-[11px] text-[#756A5C] dark:text-[#968D80]"
                                    title={rec.destinationPath}
                                  >
                                    {rec.outputFileName}
                                  </p>

                                  {/* Modifications log */}
                                  {rec.modifications.length > 0 && (
                                    <div className="pt-1.5">
                                      <p className="text-[11px] font-semibold text-[#5C5347] dark:text-[#B8AFA2]">
                                        Modificaciones realizadas ({rec.modifications.length}):
                                      </p>
                                      <ul className="mt-1 space-y-1 text-xs text-[#38312A] dark:text-[#D5CEC2]">
                                        {rec.modifications.map((mod, idx) => (
                                          <li
                                            key={`${rec.id}-mod-${idx}`}
                                            className="flex flex-wrap items-baseline gap-1.5"
                                          >
                                            <span className="font-medium text-[#6B6155] dark:text-[#A39A8C]">
                                              {mod.field}:
                                            </span>
                                            <span className="text-[#857A6C] line-through dark:text-[#8E8477]">
                                              {mod.before}
                                            </span>
                                            <ArrowRight className="inline h-3 w-3 shrink-0 text-[#1F4E43] dark:text-[#6EC5AD]" />
                                            <span className="font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                                              {mod.after}
                                            </span>
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center justify-end">
                                <button
                                  type="button"
                                  disabled={deletingId === rec.id}
                                  onClick={() => void handleDelete(rec.id)}
                                  title="Quitar registro del historial"
                                  aria-label={`Eliminar ${rec.title} del historial`}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#8E8375] transition-colors hover:bg-red-900/10 hover:text-[#8E2A2A] disabled:opacity-40 dark:text-[#857B6E] dark:hover:bg-red-950/50 dark:hover:text-red-400"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* Standalone Books Section */}
          {standaloneRecords.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-baseline justify-between gap-4">
                <h2 className="text-sm font-semibold text-[#2E2924] dark:text-[#E5DFD3]">
                  Libros independientes ({standaloneRecords.length})
                </h2>
                <span className="text-xs text-[#756A5C] dark:text-[#9E9588]">
                  Más recientes primero
                </span>
              </div>

              <div className="book-paper divide-y divide-[#E7DFD2] overflow-hidden rounded-xl border border-[#DDD4C5] dark:divide-[#2C2722] dark:border-[#332D27]">
                {standaloneRecords.map((rec) => (
                  <article
                    key={rec.id}
                    className="flex flex-col gap-4 px-5 py-4 lg:flex-row lg:items-start lg:justify-between"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-4">
                      <CoverFrame
                        src={rec.coverDataUrl}
                        alt={`Portada de ${rec.title}`}
                        size="md"
                      />

                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div>
                          <h3 className="text-base font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                            {rec.title}
                          </h3>
                          <p className="text-xs text-[#5C5347] dark:text-[#BEB5A7]">{rec.author}</p>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
                          <span>Modificado: {formatDateTime(rec.modifiedAt)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-[#1F4E43] dark:text-[#6EC5AD]">
                            Enviado al NAS: {formatDateTime(rec.sentToNasAt)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {rec.transferMode === 'move' ? 'Movido' : 'Copiado'} (
                            {formatFileSize(rec.sizeBytes)})
                          </span>
                        </div>

                        <p
                          className="truncate font-mono text-[11px] text-[#756A5C] dark:text-[#968D80]"
                          title={rec.destinationPath}
                        >
                          {rec.outputFileName}
                        </p>

                        {rec.modifications.length > 0 && (
                          <div className="pt-1.5">
                            <p className="text-[11px] font-semibold text-[#5C5347] dark:text-[#B8AFA2]">
                              Modificaciones realizadas ({rec.modifications.length}):
                            </p>
                            <ul className="mt-1 space-y-1 text-xs text-[#38312A] dark:text-[#D5CEC2]">
                              {rec.modifications.map((mod, idx) => (
                                <li
                                  key={`${rec.id}-mod-${idx}`}
                                  className="flex flex-wrap items-baseline gap-1.5"
                                >
                                  <span className="font-medium text-[#6B6155] dark:text-[#A39A8C]">
                                    {mod.field}:
                                  </span>
                                  <span className="text-[#857A6C] line-through dark:text-[#8E8477]">
                                    {mod.before}
                                  </span>
                                  <ArrowRight className="inline h-3 w-3 shrink-0 text-[#1F4E43] dark:text-[#6EC5AD]" />
                                  <span className="font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                                    {mod.after}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center justify-end">
                      <button
                        type="button"
                        disabled={deletingId === rec.id}
                        onClick={() => void handleDelete(rec.id)}
                        title="Quitar registro del historial"
                        aria-label={`Eliminar ${rec.title} del historial`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#8E8375] transition-colors hover:bg-red-900/10 hover:text-[#8E2A2A] disabled:opacity-40 dark:text-[#857B6E] dark:hover:bg-red-950/50 dark:hover:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
