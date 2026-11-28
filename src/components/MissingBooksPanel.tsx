import { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Info,
  Library,
  Loader2,
  RefreshCw,
  Search,
  Settings,
  ShoppingBag,
  X,
} from 'lucide-react';
import type {
  AvailabilityMatch,
  BookAvailabilityResult,
  MissingBookItem,
  OpenSourceUrlRequest,
  SeriesCompletenessResult,
} from '../types/epub.ts';

interface MissingBooksPanelProps {
  seriesName: string;
  completeness: SeriesCompletenessResult | null;
  isCheckingSeries: boolean;
  seriesError: string | null;
  availabilityByBookId: Record<string, BookAvailabilityResult>;
  loadingAvailabilityIds: Set<string>;
  onRecheckSeries: () => void;
  onFindAvailability: (book: MissingBookItem, forceRefresh?: boolean) => void;
  onOpenSourceUrl: (payload: OpenSourceUrlRequest) => void;
  onOpenSourceSettings: () => void;
  onClose: () => void;
}

function MatchActionButton({
  match,
  primary,
  onOpenSourceUrl,
}: {
  match: AvailabilityMatch;
  primary?: boolean;
  onOpenSourceUrl: (payload: OpenSourceUrlRequest) => void;
}) {
  const className = primary
    ? 'inline-flex items-center gap-1.5 rounded-md bg-[#1F4E43] px-3 py-1.5 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A] whitespace-nowrap shrink-0'
    : 'inline-flex items-center gap-1.5 rounded-md border border-[#CFC5B4] bg-[#F6F1E7] px-2.5 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap shrink-0';

  if (typeof window !== 'undefined' && window.epubPrep) {
    return (
      <button
        type="button"
        onClick={() =>
          onOpenSourceUrl({
            url: match.url,
            openMode: match.openMode,
            title: `${match.sourceName} — ${match.matchedTitle}`,
          })
        }
        className={className}
      >
        {match.ctaLabel}
        <ExternalLink className="h-3.5 w-3.5" />
      </button>
    );
  }

  return (
    <a
      href={match.url}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      {match.ctaLabel}
      <ExternalLink className="h-3.5 w-3.5" />
    </a>
  );
}

function KoboStoreCard({
  match,
  onOpenSourceUrl,
}: {
  match: AvailabilityMatch;
  onOpenSourceUrl: (payload: OpenSourceUrlRequest) => void;
}) {
  const [showNasNote, setShowNasNote] = useState(true);

  return (
    <div className="rounded-lg border border-[#1F4E43]/45 bg-[#F2F7F5] p-3.5 dark:border-[#4E9A84]/50 dark:bg-[#182622]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-xs font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
              {match.sourceName}
            </span>
            <span aria-hidden="true" className="text-[#9AB5AC] dark:text-[#4E7A6D]">
              ·
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1F4E43] dark:text-[#6EC5AD]">
              <BookMarked className="h-3.5 w-3.5 shrink-0" />
              {match.badgeLabel || 'Tienda oficial Kobo'}
            </span>
            {match.status === 'found' && (
              <>
                <span aria-hidden="true" className="text-[#9AB5AC] dark:text-[#4E7A6D]">
                  ·
                </span>
                <span className="text-[11px] text-[#1F4E43] dark:text-[#7ACBB6]">
                  Ficha directa encontrada
                </span>
              </>
            )}
          </div>

          <p className="text-xs text-[#2E2924] dark:text-[#E5DFD3]">
            <span className="font-medium">{match.matchedTitle}</span>
            {match.matchedAuthor ? (
              <span className="text-[#5C5347] dark:text-[#B5ACA0]"> — {match.matchedAuthor}</span>
            ) : null}
          </p>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#5C5347] dark:text-[#B5ACA0]">
            {match.price && (
              <span className="font-mono text-xs font-semibold tabular-nums text-[#1F4E43] dark:text-[#6EC5AD]">
                {match.price}
              </span>
            )}
            <span>
              {match.openMode === 'embedded'
                ? 'Abre en ventana integrada (sesión persistente)'
                : 'Abre en navegador externo'}
            </span>
          </div>

          {match.note && (
            <p className="text-[11px] text-[#5C5347] dark:text-[#A5B8B1]">{match.note}</p>
          )}
        </div>

        <MatchActionButton match={match} primary onOpenSourceUrl={onOpenSourceUrl} />
      </div>

      {/* Collapsible informative note about Kobo Store DRM + Calibre-Web Automated coexistence */}
      <div className="mt-2.5 border-t border-[#CBE0D9] pt-2 dark:border-[#2A493F]">
        <button
          type="button"
          onClick={() => setShowNasNote((prev) => !prev)}
          aria-expanded={showNasNote}
          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#1F4E43] hover:underline dark:text-[#7ACBB6]"
        >
          <Info className="h-3.5 w-3.5 shrink-0" />
          <span>Convivencia con tu Kobo Clara Colour y NAS</span>
          {showNasNote ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>

        {showNasNote && (
          <p className="mt-1.5 text-[11px] leading-relaxed text-[#39554C] dark:text-[#B6CFC6]">
            Los libros comprados en la tienda oficial de Kobo llevan DRM y se sincronizan directo a
            tu Kobo Clara Colour cuando en Calibre-Web Automated está activa la opción{' '}
            <span className="font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
              «Proxy unknown requests to Kobo Store»
            </span>
            .
          </p>
        )}
      </div>
    </div>
  );
}

function GenericMatchRow({
  match,
  onOpenSourceUrl,
}: {
  match: AvailabilityMatch;
  onOpenSourceUrl: (payload: OpenSourceUrlRequest) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#E2D9CA] bg-[#FAF6EE] px-3 py-2.5 dark:border-[#322C26] dark:bg-[#1E1B17]">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-xs font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
            {match.sourceName}
          </span>
          <span aria-hidden="true" className="text-[#B5AA9A] dark:text-[#574F46]">
            ·
          </span>
          <span
            className={`text-[11px] ${
              match.status === 'found'
                ? 'font-medium text-[#1F4E43] dark:text-[#6EC5AD]'
                : 'text-[#756A5C] dark:text-[#9E9588]'
            }`}
          >
            {match.status === 'found' ? 'Libro encontrado' : 'Búsqueda directa prellenada'}
          </span>
          {match.format && (
            <>
              <span aria-hidden="true" className="text-[#B5AA9A] dark:text-[#574F46]">
                ·
              </span>
              <span className="text-[11px] text-[#5C5347] dark:text-[#B5ACA0]">{match.format}</span>
            </>
          )}
        </div>

        <p className="truncate text-xs text-[#38312A] dark:text-[#D5CEC2]" title={match.matchedTitle}>
          {match.matchedTitle}
          {match.price ? (
            <span className="ml-2 font-mono font-semibold tabular-nums text-[#1F4E43] dark:text-[#6EC5AD]">
              {match.price}
            </span>
          ) : null}
        </p>
      </div>

      <MatchActionButton match={match} onOpenSourceUrl={onOpenSourceUrl} />
    </div>
  );
}

export function MissingBooksPanel({
  seriesName,
  completeness,
  isCheckingSeries,
  seriesError,
  availabilityByBookId,
  loadingAvailabilityIds,
  onRecheckSeries,
  onFindAvailability,
  onOpenSourceUrl,
  onOpenSourceSettings,
  onClose,
}: MissingBooksPanelProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const missingBooks = completeness?.missingBooks ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#14110E]/70 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="missing-books-title"
      onClick={onClose}
    >
      <div
        className="book-paper flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#D4CBB9] dark:border-[#3A342C]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#DDD4C5] px-6 py-4 dark:border-[#332D27]">
          <div className="min-w-0 space-y-1">
            <h2
              id="missing-books-title"
              className="font-display text-lg font-semibold text-[#1E1B18] dark:text-[#F2EDE4]"
            >
              Tomos faltantes — {seriesName}
            </h2>
            <p className="text-xs text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
              {isCheckingSeries
                ? 'Consultando Wikidata, Open Library, Google Books y huecos numéricos locales…'
                : completeness
                  ? `${completeness.ownedCount} en tu lista · ${completeness.missingBooks.length} ${
                      completeness.missingBooks.length === 1 ? 'tomo faltante' : 'tomos faltantes'
                    }${
                      completeness.sourcesConsulted.length > 0
                        ? ` · Fuentes: ${completeness.sourcesConsulted.join(', ')}`
                        : ''
                    }`
                  : 'Revisa los libros que faltan para completar la saga.'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenSourceSettings}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#CFC5B4] bg-[#F6F1E7] px-2.5 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
            >
              <Settings className="h-3.5 w-3.5" />
              Fuentes
            </button>
            <button
              type="button"
              onClick={onRecheckSeries}
              disabled={isCheckingSeries}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#CFC5B4] bg-[#F6F1E7] px-2.5 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] disabled:opacity-50 dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isCheckingSeries ? 'animate-spin' : ''}`} />
              Volver a comprobar
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar panel de tomos faltantes"
              className="rounded-lg p-1.5 text-[#6B6155] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1]"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {seriesError && (
            <div className="flex items-start gap-2.5 rounded-lg border border-[#D9B6B1] bg-[#FBF2F0] px-4 py-3 text-xs text-[#7A2722] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{seriesError}</p>
            </div>
          )}

          {isCheckingSeries ? (
            <div className="flex flex-col items-center justify-center py-14 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-[#1F4E43] dark:text-[#6EC5AD]" />
              <p className="mt-3 text-sm font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                Analizando el catálogo completo de «{seriesName}»…
              </p>
              <p className="mt-1 text-xs text-[#6B6155] dark:text-[#A39A8C]">
                Cruzando tomos en español y verificando huecos numéricos sin falsos positivos.
              </p>
            </div>
          ) : missingBooks.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-[#DDD4C5] bg-[#FAF6EE] px-6 py-12 text-center dark:border-[#332D27] dark:bg-[#1E1B17]">
              <CheckCircle2 className="h-8 w-8 text-[#1F4E43] dark:text-[#6EC5AD]" />
              <p className="mt-3 text-sm font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                No se detectaron tomos faltantes
              </p>
              <p className="mt-1 max-w-md text-xs leading-relaxed text-[#6B6155] dark:text-[#A39A8C]">
                {completeness?.note ||
                  'Todos los volúmenes conocidos de esta saga ya están cargados en tu mesa de edición.'}
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {missingBooks.map((book) => {
                const availability = availabilityByBookId[book.id];
                const isSearchingBook = loadingAvailabilityIds.has(book.id);

                return (
                  <article
                    key={book.id}
                    className="rounded-lg border border-[#DDD4C5] bg-[#FBF8F1] p-4 dark:border-[#332D27] dark:bg-[#221E1A]"
                  >
                    <div className="flex flex-col gap-4 sm:flex-row">
                      {/* Cover */}
                      <div className="book-cover-frame h-28 w-[76px] shrink-0 overflow-hidden rounded-r-sm rounded-l-[2px] border border-[#D4CBB9] bg-[#EFE9DC] dark:border-[#3D3730] dark:bg-[#27231E]">
                        {book.coverUrl ? (
                          <img
                            src={book.coverUrl}
                            alt={`Portada de ${book.title}`}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[#8B7E6C] dark:text-[#8E8477]">
                            <BookOpen className="h-6 w-6" />
                          </div>
                        )}
                      </div>

                      {/* Metadata & Search Action */}
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              {book.seriesIndex && (
                                <span className="font-mono text-xs font-semibold tabular-nums text-[#9A5B13] dark:text-[#E8B464]">
                                  Tomo {book.seriesIndex}
                                </span>
                              )}
                              <h3 className="font-display text-base font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                                {book.title}
                              </h3>
                              {book.publishYear && (
                                <span className="font-mono text-xs tabular-nums text-[#756A5C] dark:text-[#9E9588]">
                                  ({book.publishYear})
                                </span>
                              )}
                            </div>

                            <p className="text-xs text-[#5C5347] dark:text-[#BEB5A7]">
                              {book.author || 'Autor de la saga'}
                              {book.originalTitle ? ` · Original: ${book.originalTitle}` : ''}
                            </p>
                          </div>

                          <button
                            type="button"
                            disabled={isSearchingBook}
                            onClick={() => onFindAvailability(book, Boolean(availability))}
                            className="inline-flex items-center gap-1.5 rounded-md bg-[#1F4E43] px-3 py-1.5 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] disabled:opacity-55 dark:bg-[#2A6859] dark:hover:bg-[#337B6A] whitespace-nowrap shrink-0"
                          >
                            {isSearchingBook ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Search className="h-3.5 w-3.5" />
                            )}
                            {isSearchingBook
                              ? 'Buscando en tiendas y fuentes…'
                              : availability
                                ? 'Actualizar búsqueda'
                                : 'Buscar libro faltante'}
                          </button>
                        </div>

                        {book.description && (
                          <p className="text-xs leading-relaxed text-[#4E463D] dark:text-[#C5BCB0]">
                            {book.description}
                          </p>
                        )}

                        <p className="text-[11px] text-[#756A5C] dark:text-[#9E9588]">
                          {book.reason}
                        </p>
                      </div>
                    </div>

                    {/* Availability results */}
                    {isSearchingBook && !availability && (
                      <div className="mt-4 flex items-center gap-2 border-t border-[#E7DFD2] pt-3 text-xs text-[#6B6155] dark:border-[#2E2923] dark:text-[#A39A8C]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1F4E43] dark:text-[#6EC5AD]" />
                        Consultando Kobo Store, Apple Books, Google Play y repositorios configurados…
                      </div>
                    )}

                    {availability && (
                      <div className="mt-4 space-y-4 border-t border-[#E7DFD2] pt-4 dark:border-[#2E2923]">
                        {/* Section A: Dónde comprar (Kobo Store ALWAYS first) */}
                        {availability.stores.length > 0 && (
                          <div className="space-y-2">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                              <ShoppingBag className="h-3.5 w-3.5 text-[#1F4E43] dark:text-[#6EC5AD]" />
                              <span>Dónde comprar</span>
                            </div>

                            <div className="space-y-2">
                              {availability.stores.map((store) =>
                                store.isOfficialKobo ? (
                                  <KoboStoreCard
                                    key={store.sourceId}
                                    match={store}
                                    onOpenSourceUrl={onOpenSourceUrl}
                                  />
                                ) : (
                                  <GenericMatchRow
                                    key={store.sourceId}
                                    match={store}
                                    onOpenSourceUrl={onOpenSourceUrl}
                                  />
                                )
                              )}
                            </div>
                          </div>
                        )}

                        {/* Section B: Repositorios configurables */}
                        {availability.repositories.length > 0 && (
                          <div className="space-y-2">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                              <Library className="h-3.5 w-3.5 text-[#1F4E43] dark:text-[#6EC5AD]" />
                              <span>Repositorios y bibliotecas configurables</span>
                            </div>

                            <div className="space-y-2">
                              {availability.repositories.map((repo) => (
                                <GenericMatchRow
                                  key={repo.sourceId}
                                  match={repo}
                                  onOpenSourceUrl={onOpenSourceUrl}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
