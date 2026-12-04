import { useMemo, useState } from 'react';
import {
  AlignJustify,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  HardDriveUpload,
  ImageOff,
  LayoutGrid,
  Library,
  List,
  Search,
  Trash2,
} from 'lucide-react';
import { normalizeGroupKey, parseNumericIndex } from '../lib/seriesGrouping.ts';
import type { CollectionRecord, CollectionViewMode } from '../types/epub.ts';

interface CollectionViewProps {
  records: CollectionRecord[];
  viewMode: CollectionViewMode;
  onChangeViewMode: (mode: CollectionViewMode) => void;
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

const VIEW_MODE_OPTIONS: Array<{
  mode: CollectionViewMode;
  label: string;
  title: string;
  Icon: typeof List;
}> = [
  { mode: 'rows', label: 'Filas', title: 'Vista en filas detalladas', Icon: List },
  { mode: 'grid', label: 'Cuadrícula', title: 'Vista en cuadrícula de portadas', Icon: LayoutGrid },
  { mode: 'compact', label: 'Compacta', title: 'Vista compacta en lista', Icon: AlignJustify },
];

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
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'card';
}) {
  const [failed, setFailed] = useState(false);

  const dims =
    size === 'card'
      ? 'aspect-[2/3] w-full'
      : size === 'lg'
        ? 'h-28 w-20'
        : size === 'md'
          ? 'h-20 w-14'
          : size === 'sm'
            ? 'h-14 w-10'
            : 'h-10 w-7';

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
          <ImageOff className={size === 'lg' || size === 'card' ? 'h-5 w-5' : 'h-3.5 w-3.5'} />
        </div>
      )}
    </div>
  );
}

export function CollectionView({
  records,
  viewMode,
  onChangeViewMode,
  onDeleteEntry,
  onGoToEditor,
}: CollectionViewProps) {
  const [query, setQuery] = useState('');
  // Sagas start collapsed ("retraídas") by default; clicking the arrow expands the saga's books.
  const [expandedSagas, setExpandedSagas] = useState<Set<string>>(new Set());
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

  const toggleSagaExpand = (key: string) => {
    setExpandedSagas((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allSagasExpanded =
    sagaGroups.length > 0 && sagaGroups.every((saga) => expandedSagas.has(saga.key));

  const handleToggleAllSagas = () => {
    if (allSagasExpanded) {
      setExpandedSagas(new Set());
    } else {
      setExpandedSagas(new Set(sagaGroups.map((s) => s.key)));
    }
  };

  const handleDelete = async (id: number) => {
    setDeletingId(id);
    try {
      await onDeleteEntry(id);
    } finally {
      setDeletingId(null);
    }
  };

  const renderDeleteButton = (rec: CollectionRecord) => (
    <button
      type="button"
      disabled={deletingId === rec.id}
      onClick={() => void handleDelete(rec.id)}
      title="Quitar registro del historial"
      aria-label={`Eliminar ${rec.title} del historial`}
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#8E8375] transition-colors hover:bg-red-900/10 hover:text-[#8E2A2A] disabled:opacity-40 dark:text-[#857B6E] dark:hover:bg-red-950/50 dark:hover:text-red-400"
    >
      <Trash2 className="h-4 w-4" />
    </button>
  );

  const renderModificationsList = (rec: CollectionRecord) => {
    if (rec.modifications.length === 0) return null;
    return (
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
    );
  };

  const renderBookRowItem = (rec: CollectionRecord, isInSaga: boolean) => (
    <div
      key={rec.id}
      className="flex flex-col gap-4 px-5 py-4 lg:flex-row lg:items-start lg:justify-between"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3.5">
        <CoverFrame
          src={rec.coverDataUrl}
          alt={`Portada de ${rec.title}`}
          size={isInSaga ? 'sm' : 'md'}
        />

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-baseline gap-2">
            {rec.seriesIndex && (
              <span className="font-mono text-xs font-semibold tabular-nums text-[#1F4E43] dark:text-[#6EC5AD]">
                #{rec.seriesIndex}
              </span>
            )}
            <h4
              className={
                isInSaga
                  ? 'text-sm font-semibold text-[#1E1B18] dark:text-[#F0EBE1]'
                  : 'text-base font-semibold text-[#1E1B18] dark:text-[#F0EBE1]'
              }
            >
              {rec.title}
            </h4>
          </div>
          {!isInSaga && (
            <p className="text-xs text-[#5C5347] dark:text-[#BEB5A7]">{rec.author}</p>
          )}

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

          {renderModificationsList(rec)}
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-end">{renderDeleteButton(rec)}</div>
    </div>
  );

  const renderBookGridCard = (rec: CollectionRecord, showAuthor: boolean) => (
    <div
      key={rec.id}
      className="flex flex-col justify-between gap-3 rounded-lg border border-[#DDD4C5] bg-[#FAF6EE]/80 p-3.5 dark:border-[#332D27] dark:bg-[#1E1A17]"
    >
      <div className="flex items-start gap-3">
        <CoverFrame
          src={rec.coverDataUrl}
          alt={`Portada de ${rec.title}`}
          size="md"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-start justify-between gap-1.5">
            <div className="min-w-0">
              {rec.seriesIndex && (
                <span className="mr-1.5 font-mono text-xs font-semibold tabular-nums text-[#1F4E43] dark:text-[#6EC5AD]">
                  #{rec.seriesIndex}
                </span>
              )}
              <h4 className="inline text-sm font-semibold leading-snug text-[#1E1B18] dark:text-[#F0EBE1]">
                {rec.title}
              </h4>
            </div>
            {renderDeleteButton(rec)}
          </div>
          {showAuthor && (
            <p className="truncate text-xs text-[#5C5347] dark:text-[#BEB5A7]">{rec.author}</p>
          )}
          <p className="text-[11px] font-medium text-[#1F4E43] dark:text-[#6EC5AD] tabular-nums">
            NAS: {formatDateTime(rec.sentToNasAt)}
          </p>
          <p className="text-[11px] text-[#756A5C] dark:text-[#968D80] tabular-nums">
            {rec.transferMode === 'move' ? 'Movido' : 'Copiado'} · {formatFileSize(rec.sizeBytes)}
            {rec.modifications.length > 0 && ` · ${rec.modifications.length} camb.`}
          </p>
        </div>
      </div>

      <p
        className="truncate border-t border-[#E7DFD2] pt-2 font-mono text-[11px] text-[#756A5C] dark:border-[#2C2722] dark:text-[#968D80]"
        title={rec.destinationPath}
      >
        {rec.outputFileName}
      </p>
    </div>
  );

  const renderBookCompactRow = (rec: CollectionRecord, showAuthor: boolean) => (
    <div
      key={rec.id}
      className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs transition-colors hover:bg-[#F5EFE3]/70 dark:hover:bg-[#231F1B]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <CoverFrame
          src={rec.coverDataUrl}
          alt={`Portada de ${rec.title}`}
          size="xs"
        />
        {rec.seriesIndex && (
          <span className="w-8 shrink-0 font-mono font-semibold tabular-nums text-[#1F4E43] dark:text-[#6EC5AD]">
            #{rec.seriesIndex}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">{rec.title}</p>
          <p className="truncate text-[11px] text-[#756A5C] dark:text-[#968D80]">
            {showAuthor ? `${rec.author} · ` : ''}
            {rec.outputFileName}
          </p>
        </div>
      </div>

      <div className="hidden shrink-0 items-center gap-4 text-[11px] text-[#6B6155] dark:text-[#A39A8C] sm:flex tabular-nums">
        <span>{formatFileSize(rec.sizeBytes)}</span>
        <span>
          {rec.modifications.length}{' '}
          {rec.modifications.length === 1 ? 'cambio' : 'cambios'}
        </span>
        <span className="font-medium text-[#1F4E43] dark:text-[#6EC5AD]">
          {formatDateTime(rec.sentToNasAt)}
        </span>
      </div>

      {renderDeleteButton(rec)}
    </div>
  );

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
      {/* Header summary, view mode switcher & search bar */}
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

        <div className="flex w-full flex-wrap items-center justify-end gap-2.5 sm:w-auto">
          {/* Persistent View Mode Switcher */}
          <div
            role="group"
            aria-label="Cambiar vista de Mi colección"
            className="inline-flex items-center rounded-lg border border-[#D4CBB9] bg-[#F2ECE0] p-0.5 dark:border-[#3B342C] dark:bg-[#1F1C18]"
          >
            {VIEW_MODE_OPTIONS.map(({ mode, label, title, Icon }) => {
              const active = viewMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  title={title}
                  aria-pressed={active}
                  onClick={() => onChangeViewMode(mode)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#1F4E43] text-[#FAF7F0] shadow-xs dark:bg-[#2A6859]'
                      : 'text-[#5C5347] hover:bg-[#E7DFD0] dark:text-[#B8AFA2] dark:hover:bg-[#2B2621]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full min-w-[220px] flex-1 sm:w-64 sm:flex-initial">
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
          {/* Sagas Section (Collapsed by default; click chevron arrow to expand) */}
          {sagaGroups.length > 0 && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-baseline gap-2.5">
                  <h2 className="text-sm font-semibold text-[#2E2924] dark:text-[#E5DFD3]">
                    Sagas registradas ({sagaGroups.length})
                  </h2>
                  <span className="text-xs text-[#756A5C] dark:text-[#9E9588]">
                    Pulsa la flecha para desplegar los tomos
                  </span>
                </div>

                {sagaGroups.length > 1 && (
                  <button
                    type="button"
                    onClick={handleToggleAllSagas}
                    className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-[#1F4E43] transition-colors hover:bg-[#ECE4D5] dark:text-[#6EC5AD] dark:hover:bg-[#2B2621]"
                  >
                    {allSagasExpanded ? (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" />
                        Contraer todas
                      </>
                    ) : (
                      <>
                        <ChevronRight className="h-3.5 w-3.5" />
                        Desplegar todas
                      </>
                    )}
                  </button>
                )}
              </div>

              {viewMode === 'grid' ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {sagaGroups.map((saga) => {
                    const isExpanded = expandedSagas.has(saga.key);
                    return (
                      <article
                        key={saga.key}
                        className={`book-paper overflow-hidden rounded-xl border border-[#DDD4C5] transition-all dark:border-[#332D27] ${
                          isExpanded ? 'col-span-full' : ''
                        }`}
                      >
                        <div className="flex items-start gap-4 bg-[#F2ECE0]/70 p-4 dark:bg-[#231F1B]/80">
                          <CoverFrame
                            src={saga.coverDataUrl}
                            alt={`Portada de la saga ${saga.title}`}
                            size="md"
                          />

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-[11px] font-semibold text-[#1F4E43] dark:text-[#6EC5AD] tabular-nums">
                                  Saga · {saga.records.length}{' '}
                                  {saga.records.length === 1 ? 'tomo' : 'tomos'}
                                </p>
                                <h3 className="truncate font-display text-lg font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                                  {saga.title}
                                </h3>
                              </div>

                              <button
                                type="button"
                                onClick={() => toggleSagaExpand(saga.key)}
                                aria-expanded={isExpanded}
                                aria-label={
                                  isExpanded
                                    ? `Ocultar tomos de ${saga.title}`
                                    : `Desplegar tomos de ${saga.title}`
                                }
                                title={isExpanded ? 'Contraer saga' : 'Desplegar lista de esta saga'}
                                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-4 w-4" />
                                ) : (
                                  <ChevronRight className="h-4 w-4" />
                                )}
                              </button>
                            </div>

                            {saga.authors.length > 0 && (
                              <p className="truncate text-xs text-[#5C5347] dark:text-[#BEB5A7]">
                                {saga.authors.join(', ')}
                              </p>
                            )}
                            <p className="pt-1 text-[11px] text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
                              Último envío:{' '}
                              <span className="font-medium text-[#1F4E43] dark:text-[#6EC5AD]">
                                {formatDateTime(saga.latestSentToNasAt)}
                              </span>
                            </p>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="grid grid-cols-1 gap-3 border-t border-[#DDD4C5] p-4 sm:grid-cols-2 lg:grid-cols-3 dark:border-[#332D27]">
                            {saga.records.map((rec) => renderBookGridCard(rec, false))}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              ) : viewMode === 'compact' ? (
                <div className="book-paper divide-y divide-[#DDD4C5] overflow-hidden rounded-xl border border-[#DDD4C5] dark:divide-[#332D27] dark:border-[#332D27]">
                  {sagaGroups.map((saga) => {
                    const isExpanded = expandedSagas.has(saga.key);
                    return (
                      <article key={saga.key}>
                        <div className="flex items-center justify-between gap-3 bg-[#F2ECE0]/60 px-4 py-2.5 dark:bg-[#231F1B]/70">
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <button
                              type="button"
                              onClick={() => toggleSagaExpand(saga.key)}
                              aria-expanded={isExpanded}
                              aria-label={
                                isExpanded
                                  ? `Ocultar tomos de ${saga.title}`
                                  : `Desplegar tomos de ${saga.title}`
                              }
                              title={isExpanded ? 'Contraer saga' : 'Desplegar lista de esta saga'}
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#CFC5B4] bg-[#F6F1E7] text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </button>

                            <CoverFrame
                              src={saga.coverDataUrl}
                              alt={`Portada de la saga ${saga.title}`}
                              size="xs"
                            />

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-2">
                                <h3 className="truncate font-display text-sm font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                                  {saga.title}
                                </h3>
                                <span className="text-[11px] font-medium text-[#1F4E43] dark:text-[#6EC5AD] tabular-nums">
                                  ({saga.records.length}{' '}
                                  {saga.records.length === 1 ? 'tomo' : 'tomos'})
                                </span>
                              </div>
                              {saga.authors.length > 0 && (
                                <p className="truncate text-[11px] text-[#6B6155] dark:text-[#A39A8C]">
                                  {saga.authors.join(', ')}
                                </p>
                              )}
                            </div>
                          </div>

                          <span className="hidden shrink-0 text-[11px] text-[#6B6155] dark:text-[#A39A8C] sm:inline tabular-nums">
                            Último envío: {formatDateTime(saga.latestSentToNasAt)}
                          </span>
                        </div>

                        {isExpanded && (
                          <div className="divide-y divide-[#E7DFD2] border-t border-[#E0D7C8] bg-[#FAF7F0]/50 pl-4 dark:divide-[#2C2722] dark:border-[#332D27] dark:bg-[#191613]/60">
                            {saga.records.map((rec) => renderBookCompactRow(rec, false))}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              ) : (
                /* Default: Rows ("Filas") view */
                <div className="space-y-3.5">
                  {sagaGroups.map((saga) => {
                    const isExpanded = expandedSagas.has(saga.key);
                    return (
                      <article
                        key={saga.key}
                        className="book-paper overflow-hidden rounded-xl border border-[#DDD4C5] dark:border-[#332D27]"
                      >
                        <div className="flex flex-wrap items-center gap-4 bg-[#F2ECE0]/70 px-5 py-3.5 dark:bg-[#231F1B]/80">
                          <button
                            type="button"
                            onClick={() => toggleSagaExpand(saga.key)}
                            aria-expanded={isExpanded}
                            aria-label={
                              isExpanded
                                ? `Ocultar tomos de ${saga.title}`
                                : `Desplegar tomos de ${saga.title}`
                            }
                            title={isExpanded ? 'Contraer saga' : 'Desplegar lista de esta saga'}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-4 w-4" />
                            ) : (
                              <ChevronRight className="h-4 w-4" />
                            )}
                          </button>

                          <CoverFrame
                            src={saga.coverDataUrl}
                            alt={`Portada de la saga ${saga.title}`}
                            size="md"
                          />

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-[#1F4E43] dark:text-[#6EC5AD]">
                                  Saga · {saga.records.length}{' '}
                                  {saga.records.length === 1
                                    ? 'tomo registrado'
                                    : 'tomos registrados'}
                                </p>
                                <h3 className="mt-0.5 font-display text-lg font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                                  {saga.title}
                                </h3>
                                {saga.authors.length > 0 && (
                                  <p className="mt-0.5 text-xs text-[#5C5347] dark:text-[#BEB5A7]">
                                    {saga.authors.join(', ')}
                                  </p>
                                )}
                              </div>

                              <button
                                type="button"
                                onClick={() => toggleSagaExpand(saga.key)}
                                aria-expanded={isExpanded}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
                              >
                                {isExpanded ? (
                                  <>
                                    <ChevronDown className="h-3.5 w-3.5" />
                                    Ocultar tomos
                                  </>
                                ) : (
                                  <>
                                    <ChevronRight className="h-3.5 w-3.5" />
                                    Ver tomos ({saga.records.length})
                                  </>
                                )}
                              </button>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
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

                        {isExpanded && (
                          <div className="divide-y divide-[#E7DFD2] border-t border-[#DDD4C5] dark:divide-[#2C2722] dark:border-[#332D27]">
                            {saga.records.map((rec) => renderBookRowItem(rec, true))}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Standalone Books Section */}
          {standaloneRecords.length > 0 && (
            <div className="space-y-3.5">
              <div className="flex items-baseline justify-between gap-4">
                <h2 className="text-sm font-semibold text-[#2E2924] dark:text-[#E5DFD3]">
                  Libros independientes ({standaloneRecords.length})
                </h2>
                <span className="text-xs text-[#756A5C] dark:text-[#9E9588]">
                  Más recientes primero
                </span>
              </div>

              {viewMode === 'grid' ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {standaloneRecords.map((rec) => renderBookGridCard(rec, true))}
                </div>
              ) : viewMode === 'compact' ? (
                <div className="book-paper divide-y divide-[#E7DFD2] overflow-hidden rounded-xl border border-[#DDD4C5] dark:divide-[#2C2722] dark:border-[#332D27]">
                  {standaloneRecords.map((rec) => renderBookCompactRow(rec, true))}
                </div>
              ) : (
                <div className="book-paper divide-y divide-[#E7DFD2] overflow-hidden rounded-xl border border-[#DDD4C5] dark:divide-[#2C2722] dark:border-[#332D27]">
                  {standaloneRecords.map((rec) => renderBookRowItem(rec, false))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
