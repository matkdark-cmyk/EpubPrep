import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookMarked,
  BookOpen,
  Calendar,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  GripVertical,
  Hash,
  ImageOff,
  ListOrdered,
  Loader2,
  Pencil,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  countModifiedFields,
  getActiveSuggestionForField,
  isFieldModified,
  type SequenceSortMode,
} from '../lib/reviewHelpers.ts';
import {
  extractBookPublishYear,
  groupAndOrderBooks,
  parseNumericIndex,
  type BlockSortMode,
  type BookBlock,
  type DuplicateBookInfo,
} from '../lib/seriesGrouping.ts';
import type {
  BookDraft,
  BookNormalizationProposal,
  CanonicalAlias,
  EpubBook,
  FieldSuggestion,
  ProposalFieldName,
  SuggestionSource,
} from '../types/epub.ts';

interface BookTableProps {
  books: EpubBook[];
  draftsById: Record<string, BookDraft>;
  proposalsById: Record<string, BookNormalizationProposal>;
  selectedIds: Set<string>;
  canonicalAuthors: CanonicalAlias[];
  canonicalSeries: CanonicalAlias[];
  isLoading: boolean;
  isNormalizing: boolean;
  isOptimizing: boolean;
  viewMode: 'grouped' | 'flat';
  blockSortModes: Record<string, BlockSortMode>;
  duplicatesById: Record<string, DuplicateBookInfo>;
  missingCountsByBlockId: Record<string, number>;
  onToggleSelect: (id: string) => void;
  onToggleSelectAllVisible: (visibleIds: string[]) => void;
  onSelectBlock: (blockIds: string[]) => void;
  onApproveBlock: (blockIds: string[], approve: boolean) => void;
  onChangeBlockSortMode: (blockId: string, mode: BlockSortMode) => void;
  onRenumberBlock: (
    blockId: string,
    orderedIds: string[],
    options: { startAt?: number; customIndices?: string[] }
  ) => void;
  onUnifyBlockSeries: (
    blockIds: string[],
    unifiedSeriesName: string,
    options?: { preserveExactCasing?: boolean }
  ) => void;
  onOpenMissingBooks: (block: BookBlock) => void;
  onAutoOptimizeBlock: (seriesName: string) => void;
  onClearSelection: () => void;
  onUpdateField: (bookId: string, field: ProposalFieldName, value: string) => void;
  onAcceptSuggestion: (bookId: string, suggestion: FieldSuggestion) => void;
  onAcceptAllSuggestionsForBook: (bookId: string) => void;
  onAcceptAllSuggestionsForSelected: () => void;
  onRevertField: (bookId: string, field: ProposalFieldName) => void;
  onRevertBook: (bookId: string) => void;
  onToggleApproved: (bookId: string) => void;
  onApplyBulk: (payload: {
    author: string;
    series: string;
    saveCanonical: boolean;
  }) => Promise<void>;
  onAssignSequence: (sortBy: SequenceSortMode, startAt: number) => void;
  onReorderBooks: (
    sourceId: string,
    targetId: string,
    blockId?: string,
    currentBlockOrderIds?: string[]
  ) => void;
  onOpenCoverPicker: (bookId: string) => void;
  onRemoveBook: (id: string) => void;
}

const FIELD_LABELS: Record<ProposalFieldName, string> = {
  title: 'Título',
  author: 'Autor',
  series: 'Serie',
  seriesIndex: 'Índice de serie',
  description: 'Sinopsis',
  publisher: 'Editorial',
  date: 'Fecha',
  isbn: 'ISBN',
  language: 'Idioma',
};

const SOURCE_LABELS: Record<SuggestionSource, string> = {
  normalizer: 'Normalizador',
  sqlite: 'Diccionario SQLite',
  appleBooks: 'Apple Books',
  googleBooks: 'Google Books',
  openLibrary: 'Open Library',
  wikidata: 'Wikidata',
};

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function CoverCell({
  book,
  draft,
  candidateCount,
  onOpenCoverPicker,
}: {
  book: EpubBook;
  draft: BookDraft;
  candidateCount: number;
  onOpenCoverPicker: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  const selected = draft.selectedCover;
  const activeUrl = selected?.previewUrl ?? book.cover?.dataUrl ?? null;
  const width = selected ? selected.width : book.cover?.width ?? null;
  const height = selected ? selected.height : book.cover?.height ?? null;
  const sizeKb = selected ? selected.sizeKb : book.cover?.sizeKb;

  useEffect(() => {
    setImgFailed(false);
  }, [activeUrl]);

  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={onOpenCoverPicker}
        title="Comparar o cambiar portada"
        className={`book-cover-frame group/cover relative h-16 w-11 shrink-0 overflow-hidden rounded-r-sm rounded-l-[2px] border text-left transition-transform hover:scale-[1.03] focus-visible:outline-2 focus-visible:outline-[#1F4E43] ${
          selected
            ? 'border-[#1F4E43] dark:border-[#5AB39C]'
            : 'border-[#D4CBB9] bg-[#EFE9DC] dark:border-[#3D3730] dark:bg-[#27231E]'
        }`}
      >
        {activeUrl && !imgFailed ? (
          <img
            src={activeUrl}
            alt={`Portada de ${draft.title || book.fileName}`}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center bg-[#EFE9DC] text-[#8B7E6C] dark:bg-[#27231E] dark:text-[#8E8477]">
            <ImageOff className="h-4 w-4" />
          </span>
        )}
      </button>

      <div className="min-w-0 leading-snug">
        {activeUrl && !imgFailed ? (
          <p className="font-mono text-xs font-medium tabular-nums text-[#2E2924] dark:text-[#E5DFD3] whitespace-nowrap">
            {width && height ? `${width} × ${height}` : 'Portada lista'}
          </p>
        ) : (
          <p className="text-xs font-medium text-[#756A5C] dark:text-[#9E9588]">Sin portada</p>
        )}

        <p className="font-mono text-[11px] tabular-nums text-[#756A5C] dark:text-[#9E9588] whitespace-nowrap">
          {selected ? selected.label : sizeKb ? `${sizeKb} KB` : 'Original'}
        </p>

        <button
          type="button"
          onClick={onOpenCoverPicker}
          className="mt-0.5 text-[11px] font-medium text-[#1F4E43] underline-offset-2 hover:underline dark:text-[#5AB39C] whitespace-nowrap"
        >
          {candidateCount > 0 ? `Comparar (${candidateCount})` : 'Cambiar portada'}
        </button>
      </div>
    </div>
  );
}

function InlineDiffHint({
  book,
  draft,
  proposal,
  field,
  onAccept,
  onApplyCustom,
  onRevert,
}: {
  book: EpubBook;
  draft: BookDraft;
  proposal?: BookNormalizationProposal;
  field: ProposalFieldName;
  onAccept: (suggestion: FieldSuggestion) => void;
  onApplyCustom: (value: string) => void;
  onRevert: () => void;
}) {
  const suggestion = getActiveSuggestionForField(draft, proposal, field);
  const modified = isFieldModified(book, draft, field);
  const [isEditingSuggestion, setIsEditingSuggestion] = useState(false);
  const [editedValue, setEditedValue] = useState('');

  useEffect(() => {
    setIsEditingSuggestion(false);
    setEditedValue('');
  }, [suggestion?.proposedValue]);

  if (!suggestion && !modified) return null;

  const listId =
    field === 'series'
      ? 'epubprep-canonical-series'
      : field === 'author'
        ? 'epubprep-canonical-authors'
        : undefined;

  const handleStartEdit = () => {
    if (!suggestion) return;
    setEditedValue(suggestion.proposedValue);
    setIsEditingSuggestion(true);
  };

  const handleCommitEdit = () => {
    const trimmed = editedValue.trim();
    if (!trimmed) {
      setIsEditingSuggestion(false);
      return;
    }
    onApplyCustom(trimmed);
    setIsEditingSuggestion(false);
  };

  return (
    <div className="mt-1 flex items-center justify-between gap-2 text-[11px] leading-tight">
      {suggestion ? (
        isEditingSuggestion ? (
          <div className="flex w-full items-center gap-1">
            <input
              type="text"
              list={listId}
              value={editedValue}
              onChange={(e) => setEditedValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleCommitEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setIsEditingSuggestion(false);
                }
              }}
              aria-label={`Editar nombre sugerido de ${FIELD_LABELS[field]}`}
              autoFocus
              className="book-paper min-w-0 flex-1 rounded border border-[#1F4E43] px-1.5 py-0.5 text-[11px] text-[#1E1B18] focus:outline-none dark:border-[#5AB39C] dark:text-[#F0EBE1]"
            />
            <button
              type="button"
              onClick={handleCommitEdit}
              title="Aplicar nombre editado"
              aria-label={`Aplicar ${FIELD_LABELS[field]} editado`}
              className="inline-flex shrink-0 items-center justify-center rounded bg-[#1F4E43] p-1 text-[#FAF7F0] hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
            >
              <Check className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => setIsEditingSuggestion(false)}
              title="Cancelar edición"
              aria-label="Cancelar edición de sugerencia"
              className="inline-flex shrink-0 items-center justify-center rounded border border-[#CFC5B4] p-1 text-[#6B6155] hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:text-[#A09688] dark:hover:bg-[#322D27]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : (
          <>
            <span
              className="truncate text-[#1F4E43] dark:text-[#6EC5AD]"
              title={`${SOURCE_LABELS[suggestion.source]}: ${suggestion.proposedValue}`}
            >
              → {suggestion.proposedValue}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={handleStartEdit}
                title={`Editar nombre sugerido (${SOURCE_LABELS[suggestion.source]})`}
                aria-label={`Editar sugerencia de ${FIELD_LABELS[field]}`}
                className="inline-flex items-center gap-0.5 text-[#5C5347] hover:text-[#1E1B18] hover:underline dark:text-[#B5ACA0] dark:hover:text-[#F0EBE1]"
              >
                <Pencil className="h-2.5 w-2.5" />
                Editar
              </button>
              <button
                type="button"
                onClick={() => onAccept(suggestion)}
                title={`Aceptar propuesta (${SOURCE_LABELS[suggestion.source]})`}
                className="inline-flex items-center gap-0.5 font-medium text-[#1F4E43] hover:underline dark:text-[#6EC5AD]"
              >
                <Check className="h-3 w-3" />
                Aceptar
              </button>
            </div>
          </>
        )
      ) : (
        <>
          <span className="text-[#8F6526] dark:text-[#DFB26B]">Editado</span>
          <button
            type="button"
            onClick={onRevert}
            title="Revertir al valor original del EPUB"
            className="inline-flex shrink-0 items-center gap-0.5 text-[#756A5C] hover:text-[#1E1B18] dark:text-[#9E9588] dark:hover:text-[#F0EBE1]"
          >
            <RotateCcw className="h-3 w-3" />
            Revertir
          </button>
        </>
      )}
    </div>
  );
}

function SeriesCellInput({
  value,
  grouped,
  className,
  onCommit,
}: {
  value: string;
  grouped: boolean;
  className: string;
  onCommit: (nextValue: string) => void;
}) {
  const [localValue, setLocalValue] = useState(value);

  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const commitIfChanged = (candidate: string) => {
    if (candidate !== value) {
      onCommit(candidate);
    }
  };

  return (
    <input
      type="text"
      list="epubprep-canonical-series"
      value={grouped ? localValue : value}
      onChange={(e) => {
        const nextVal = e.target.value;
        setLocalValue(nextVal);
        if (!grouped) {
          onCommit(nextVal);
        }
      }}
      onBlur={() => {
        if (grouped) {
          commitIfChanged(localValue);
        }
      }}
      onKeyDown={(e) => {
        if (!grouped) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          commitIfChanged(localValue);
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setLocalValue(value);
          e.currentTarget.blur();
        }
      }}
      placeholder="—"
      aria-label="Serie"
      title={
        grouped
          ? 'Escribe o elige una serie sugerida (pulsa Enter o sal del campo para aplicar)'
          : 'Escribe o elige una serie sugerida'
      }
      className={className}
    />
  );
}

export function BookTable({
  books,
  draftsById,
  proposalsById,
  selectedIds,
  canonicalAuthors,
  canonicalSeries,
  isLoading,
  isNormalizing,
  isOptimizing,
  viewMode,
  blockSortModes,
  duplicatesById,
  missingCountsByBlockId,
  onToggleSelect,
  onToggleSelectAllVisible,
  onSelectBlock,
  onApproveBlock,
  onChangeBlockSortMode,
  onRenumberBlock,
  onUnifyBlockSeries,
  onOpenMissingBooks,
  onAutoOptimizeBlock,
  onClearSelection,
  onUpdateField,
  onAcceptSuggestion,
  onAcceptAllSuggestionsForBook,
  onAcceptAllSuggestionsForSelected,
  onRevertField,
  onRevertBook,
  onToggleApproved,
  onApplyBulk,
  onAssignSequence,
  onReorderBooks,
  onOpenCoverPicker,
  onRemoveBook,
}: BookTableProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [bulkAuthor, setBulkAuthor] = useState('');
  const [bulkSeries, setBulkSeries] = useState('');
  const [saveCanonical, setSaveCanonical] = useState(true);
  const [sequenceSort, setSequenceSort] = useState<SequenceSortMode>('current');
  const [sequenceStart, setSequenceStart] = useState('1');
  const [draggedBookId, setDraggedBookId] = useState<string | null>(null);
  const [dragOverBookId, setDragOverBookId] = useState<string | null>(null);
  const [renumberOpenBlockId, setRenumberOpenBlockId] = useState<string | null>(null);
  const [customSequenceByBlock, setCustomSequenceByBlock] = useState<Record<string, string>>({});
  const [editingBlockSeriesId, setEditingBlockSeriesId] = useState<string | null>(null);
  const [editingBlockSeriesValue, setEditingBlockSeriesValue] = useState('');

  const selectAllRef = useRef<HTMLInputElement | null>(null);

  const visibleIds = useMemo(() => books.map((b) => b.id), [books]);
  const selectedVisibleCount = useMemo(
    () => visibleIds.filter((id) => selectedIds.has(id)).length,
    [selectedIds, visibleIds]
  );

  const allVisibleSelected = visibleIds.length > 0 && selectedVisibleCount === visibleIds.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const authorAutocompleteOptions = useMemo(() => {
    const values = new Set<string>();
    for (const a of canonicalAuthors) values.add(a.canonical);
    for (const b of books) {
      const val = draftsById[b.id]?.author || b.authorDisplay;
      if (val.trim()) values.add(val.trim());
    }
    return Array.from(values).sort((a, b) => a.localeCompare(b, 'es'));
  }, [books, canonicalAuthors, draftsById]);

  const seriesAutocompleteOptions = useMemo(() => {
    const values = new Set<string>();
    for (const s of canonicalSeries) values.add(s.canonical);
    for (const b of books) {
      const val = draftsById[b.id]?.series || b.series || '';
      if (val.trim()) values.add(val.trim());
    }
    return Array.from(values).sort((a, b) => a.localeCompare(b, 'es'));
  }, [books, canonicalSeries, draftsById]);

  const selectedHasPendingProposals = useMemo(() => {
    for (const id of selectedIds) {
      const prop = proposalsById[id];
      const draft = draftsById[id];
      if (!prop || !draft) continue;
      if (prop.suggestions.some((s) => draft[s.field].trim() !== s.proposedValue.trim())) {
        return true;
      }
    }
    return false;
  }, [draftsById, proposalsById, selectedIds]);

  const groupedBlocks: BookBlock[] = useMemo(() => {
    if (viewMode !== 'grouped') return [];
    return groupAndOrderBooks(books, draftsById, proposalsById, blockSortModes);
  }, [blockSortModes, books, draftsById, proposalsById, viewMode]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkSubmit = async () => {
    if (!bulkAuthor.trim() && !bulkSeries.trim()) return;
    await onApplyBulk({
      author: bulkAuthor.trim(),
      series: bulkSeries.trim(),
      saveCanonical,
    });
    setBulkAuthor('');
    setBulkSeries('');
  };

  if (isLoading && books.length === 0) {
    return (
      <div className="book-paper overflow-hidden rounded-lg border border-[#DDD4C5] dark:border-[#332D27]">
        <div className="border-b border-[#DDD4C5] px-4 py-3 text-sm text-[#5C5347] dark:border-[#332D27] dark:text-[#C0B7AA]">
          Leyendo metadatos y portadas de archivos EPUB…
        </div>
        <div className="divide-y divide-[#E7DFD2] dark:divide-[#2C2722]">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="flex items-center gap-6 px-4 py-3.5 animate-pulse">
              <div className="h-16 w-11 shrink-0 rounded-sm bg-[#E8E0D1] dark:bg-[#2B2621]" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-1/3 rounded bg-[#E8E0D1] dark:bg-[#2B2621]" />
                <div className="h-3 w-1/5 rounded bg-[#EFE8DC] dark:bg-[#25211D]" />
              </div>
              <div className="h-4 w-32 rounded bg-[#E8E0D1] dark:bg-[#2B2621]" />
              <div className="h-4 w-28 rounded bg-[#E8E0D1] dark:bg-[#2B2621]" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Shared datalists for canonical autocomplete */}
      <datalist id="epubprep-canonical-authors">
        {authorAutocompleteOptions.map((item) => (
          <option key={item} value={item} />
        ))}
      </datalist>
      <datalist id="epubprep-canonical-series">
        {seriesAutocompleteOptions.map((item) => (
          <option key={item} value={item} />
        ))}
      </datalist>

      {/* Bulk Editing & Sequential Numbering Bar */}
      {selectedIds.size > 0 && (
        <div className="book-paper rounded-lg border border-[#1F4E43]/45 px-4 py-3.5 dark:border-[#4E9A84]/50">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DDD0] pb-3 dark:border-[#2E2923]">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-semibold text-[#1F4E43] dark:text-[#5AB39C] tabular-nums">
                {selectedIds.size}{' '}
                {selectedIds.size === 1 ? 'libro seleccionado' : 'libros seleccionados'}
              </span>
              <span aria-hidden="true" className="text-[#B5AA9A] dark:text-[#574F46]">
                ·
              </span>
              <button
                type="button"
                onClick={onClearSelection}
                className="text-[#6B6155] hover:text-[#1E1B18] dark:text-[#A09688] dark:hover:text-[#F0EBE1]"
              >
                Limpiar selección
              </button>
            </div>

            {selectedHasPendingProposals && (
              <button
                type="button"
                onClick={onAcceptAllSuggestionsForSelected}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#1F4E43] bg-[#EAF2EF] px-3 py-1.5 text-xs font-medium text-[#1F4E43] transition-colors hover:bg-[#DCEAE4] dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD] whitespace-nowrap"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Aceptar propuestas en seleccionados
              </button>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-end gap-4">
            {/* Bulk Author + Series assignment */}
            <div className="flex flex-wrap items-end gap-2.5">
              <div>
                <label
                  htmlFor="bulk-author-input"
                  className="mb-1 block text-[11px] font-medium text-[#6B6155] dark:text-[#A09688]"
                >
                  Asignar Autor en bloque
                </label>
                <input
                  id="bulk-author-input"
                  type="text"
                  list="epubprep-canonical-authors"
                  value={bulkAuthor}
                  onChange={(e) => setBulkAuthor(e.target.value)}
                  placeholder="Ej. Brandon Sanderson"
                  className="book-paper w-48 rounded-md border border-[#D4CBB9] px-2.5 py-1.5 text-xs text-[#1E1B18] placeholder:text-[#8E8375] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF]"
                />
              </div>

              <div>
                <label
                  htmlFor="bulk-series-input"
                  className="mb-1 block text-[11px] font-medium text-[#6B6155] dark:text-[#A09688]"
                >
                  Asignar Serie en bloque
                </label>
                <input
                  id="bulk-series-input"
                  type="text"
                  list="epubprep-canonical-series"
                  value={bulkSeries}
                  onChange={(e) => setBulkSeries(e.target.value)}
                  placeholder="Ej. Nacidos de la Bruma"
                  className="book-paper w-48 rounded-md border border-[#D4CBB9] px-2.5 py-1.5 text-xs text-[#1E1B18] placeholder:text-[#8E8375] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF]"
                />
              </div>

              <label className="inline-flex cursor-pointer items-center gap-1.5 pb-1.5 text-xs text-[#5C5347] dark:text-[#C0B7AA]">
                <input
                  type="checkbox"
                  checked={saveCanonical}
                  onChange={(e) => setSaveCanonical(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#1F4E43]"
                />
                <span>Guardar como canónico</span>
              </label>

              <button
                type="button"
                onClick={() => void handleBulkSubmit()}
                disabled={!bulkAuthor.trim() && !bulkSeries.trim()}
                className="rounded-md bg-[#1F4E43] px-3.5 py-1.5 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] disabled:opacity-45 dark:bg-[#2A6859] dark:hover:bg-[#337B6A] whitespace-nowrap"
              >
                Aplicar en bloque
              </button>
            </div>

            <div className="hidden h-8 w-px bg-[#DDD4C5] xl:block dark:bg-[#332D27]" />

            {/* Sequential series numbering */}
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label
                  htmlFor="seq-sort-select"
                  className="mb-1 block text-[11px] font-medium text-[#6B6155] dark:text-[#A09688]"
                >
                  Orden para numerar
                </label>
                <select
                  id="seq-sort-select"
                  value={sequenceSort}
                  onChange={(e) => setSequenceSort(e.target.value as SequenceSortMode)}
                  className="book-paper rounded-md border border-[#D4CBB9] px-2.5 py-1.5 text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF]"
                >
                  <option value="current">Orden actual (arrastrado)</option>
                  <option value="title">Alfabético por título</option>
                  <option value="fileName">Por nombre de archivo</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="seq-start-input"
                  className="mb-1 block text-[11px] font-medium text-[#6B6155] dark:text-[#A09688]"
                >
                  Inicio
                </label>
                <input
                  id="seq-start-input"
                  type="number"
                  min={0}
                  step={1}
                  value={sequenceStart}
                  onChange={(e) => setSequenceStart(e.target.value)}
                  className="book-paper w-16 rounded-md border border-[#D4CBB9] px-2 py-1.5 font-mono text-xs tabular-nums text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF]"
                />
              </div>

              <button
                type="button"
                onClick={() => {
                  const parsed = Number.parseInt(sequenceStart, 10);
                  onAssignSequence(sequenceSort, Number.isFinite(parsed) && parsed >= 0 ? parsed : 1);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#CFC5B4] bg-[#F6F1E7] px-3 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
              >
                <ListOrdered className="h-3.5 w-3.5" />
                Numerar 1, 2, 3…
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Helper to render a table block (either a saga block or the flat list) */}
      {(() => {
        const renderTableForList = (
          list: EpubBook[],
          block?: BookBlock
        ) => {
          const blockIds = list.map((b) => b.id);
          const allBlockSelected =
            blockIds.length > 0 && blockIds.every((id) => selectedIds.has(id));

          return (
            <div
              key={block ? block.id : 'flat-table'}
              className="book-paper overflow-hidden rounded-lg border border-[#DDD4C5] dark:border-[#332D27]"
            >
              {block && (
                <div className="border-b border-[#DDD4C5] bg-[#EFE8DA]/90 px-4 py-3 dark:border-[#332D27] dark:bg-[#231F1B]/90">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        {block.kind === 'saga' && editingBlockSeriesId === block.id ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <input
                              type="text"
                              list="epubprep-canonical-series"
                              value={editingBlockSeriesValue}
                              onChange={(e) => setEditingBlockSeriesValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  const trimmed = editingBlockSeriesValue.trim();
                                  if (trimmed) {
                                    onUnifyBlockSeries(blockIds, trimmed, {
                                      preserveExactCasing: true,
                                    });
                                  }
                                  setEditingBlockSeriesId(null);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingBlockSeriesId(null);
                                }
                              }}
                              aria-label={`Editar nombre de la serie ${block.title}`}
                              placeholder="Nombre manual de la serie"
                              autoFocus
                              className="book-paper w-64 rounded-md border border-[#1F4E43] px-2.5 py-1 text-sm font-medium text-[#1E1B18] focus:outline-none dark:border-[#5AB39C] dark:text-[#F2EDE4]"
                            />
                            <button
                              type="button"
                              disabled={!editingBlockSeriesValue.trim()}
                              onClick={() => {
                                const trimmed = editingBlockSeriesValue.trim();
                                if (!trimmed) return;
                                onUnifyBlockSeries(blockIds, trimmed, {
                                  preserveExactCasing: true,
                                });
                                setEditingBlockSeriesId(null);
                              }}
                              className="inline-flex items-center gap-1 rounded-md bg-[#1F4E43] px-2.5 py-1 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] disabled:opacity-45 dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
                            >
                              <Check className="h-3.5 w-3.5" />
                              Aplicar
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingBlockSeriesId(null)}
                              aria-label="Cancelar edición de nombre de serie"
                              className="inline-flex items-center gap-1 rounded-md border border-[#CFC5B4] bg-[#F6F1E7] px-2 py-1 text-xs font-medium text-[#5C5347] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#C4BBB0] dark:hover:bg-[#322D27]"
                            >
                              <X className="h-3.5 w-3.5" />
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <>
                            <h2 className="font-display text-base font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                              {block.title}
                            </h2>
                            {block.kind === 'saga' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingBlockSeriesId(block.id);
                                  setEditingBlockSeriesValue(block.title);
                                }}
                                title="Editar nombre de la serie manualmente para todos los tomos de este bloque"
                                aria-label={`Editar nombre de la serie ${block.title}`}
                                className="inline-flex items-center gap-1 rounded-md border border-[#CFC5B4] bg-[#F6F1E7] px-2 py-0.5 text-[11px] font-medium text-[#544B41] transition-colors hover:border-[#1F4E43] hover:text-[#1F4E43] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#B8AEA0] dark:hover:border-[#5AB39C] dark:hover:text-[#6EC5AD]"
                              >
                                <Pencil className="h-3 w-3" />
                                Editar nombre
                              </button>
                            )}
                          </>
                        )}
                        <span className="text-xs text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
                          {block.books.length}{' '}
                          {block.books.length === 1
                            ? block.kind === 'saga'
                              ? 'tomo'
                              : 'libro'
                            : block.kind === 'saga'
                              ? 'tomos'
                              : 'libros'}
                        </span>
                        {block.authors.length > 0 && (
                          <>
                            <span aria-hidden="true" className="text-[#B5AA9A] dark:text-[#574F46]">
                              ·
                            </span>
                            <span className="truncate text-xs text-[#5C5347] dark:text-[#BEB5A7]">
                              {block.authors.slice(0, 2).join(', ')}
                              {block.authors.length > 2 ? ` y ${block.authors.length - 2} más` : ''}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                        {block.kind === 'standalone' ? (
                          <span className="inline-flex items-center gap-1.5 text-[#5C5347] dark:text-[#BEB5A7]">
                            <BookOpen className="h-3.5 w-3.5 shrink-0" />
                            {block.autoOrderedLabel}
                          </span>
                        ) : block.orderStatus === 'confirmed' ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-[#1F4E43] dark:text-[#6EC5AD]">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                            {block.autoOrderedLabel}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 font-medium text-[#9A5B13] dark:text-[#E8B464]">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                            {block.autoOrderedLabel}
                          </span>
                        )}

                        {block.hasInconsistentSeriesCasing && block.kind === 'saga' && (
                          <>
                            <span aria-hidden="true" className="text-[#B5AA9A] dark:text-[#574F46]">
                              ·
                            </span>
                            <button
                              type="button"
                              onClick={() => onUnifyBlockSeries(blockIds, block.title)}
                              title={`Unificar mayúsculas de la serie como «${block.title}»`}
                              className="inline-flex items-center gap-1 font-medium text-[#1F4E43] underline-offset-2 hover:underline dark:text-[#6EC5AD]"
                            >
                              <Sparkles className="h-3 w-3 shrink-0" />
                              Unificar nombre de serie («{block.title}»)
                            </button>
                          </>
                        )}

                        {block.approvedCount > 0 && (
                          <>
                            <span aria-hidden="true" className="text-[#B5AA9A] dark:text-[#574F46]">
                              ·
                            </span>
                            <span className="tabular-nums text-[#5C5347] dark:text-[#BEB5A7]">
                              {block.approvedCount} de {block.books.length} aprobados
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {block.kind === 'saga' && (
                        <>
                          <div
                            role="group"
                            aria-label={`Ordenar bloque ${block.title}`}
                            className="inline-flex items-center rounded-md border border-[#CFC5B4] bg-[#F6F1E7] p-0.5 dark:border-[#3E372F] dark:bg-[#1D1A16]"
                          >
                            <button
                              type="button"
                              onClick={() => onChangeBlockSortMode(block.id, 'index')}
                              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                                block.sortMode === 'index'
                                  ? 'bg-[#1F4E43] text-[#FAF7F0] dark:bg-[#2A6859]'
                                  : 'text-[#544B41] hover:text-[#1E1B18] dark:text-[#B8AEA0] dark:hover:text-[#F0EBE1]'
                              }`}
                            >
                              <Hash className="h-3 w-3" />
                              Por índice
                            </button>
                            <button
                              type="button"
                              onClick={() => onChangeBlockSortMode(block.id, 'publishYear')}
                              title="Ordenar de forma sugerida por año de primera publicación (editable)"
                              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                                block.sortMode === 'publishYear'
                                  ? 'bg-[#9A5B13] text-[#FAF7F0] dark:bg-[#A6651A]'
                                  : 'text-[#544B41] hover:text-[#1E1B18] dark:text-[#B8AEA0] dark:hover:text-[#F0EBE1]'
                              }`}
                            >
                              <Calendar className="h-3 w-3" />
                              Por fecha de publicación
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setRenumberOpenBlockId((prev) =>
                                prev === block.id ? null : block.id
                              )
                            }
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                              renumberOpenBlockId === block.id
                                ? 'border-[#1F4E43] bg-[#EAF2EF] text-[#1F4E43] dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD]'
                                : 'border-[#CFC5B4] bg-[#F6F1E7] text-[#2E2924] hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]'
                            }`}
                          >
                            <ListOrdered className="h-3.5 w-3.5" />
                            Renumerar según orden actual
                          </button>

                          {(() => {
                            const checkedMissing = missingCountsByBlockId[block.id];
                            let localGapCount = 0;
                            if (typeof checkedMissing !== 'number') {
                              const ints = new Set<number>();
                              for (const b of block.books) {
                                const num = parseNumericIndex(
                                  draftsById[b.id]?.seriesIndex ?? b.seriesIndex
                                );
                                if (num !== null && Number.isInteger(num) && num >= 1 && num <= 40) {
                                  ints.add(num);
                                }
                              }
                              if (ints.size > 0) {
                                const maxInt = Math.max(...Array.from(ints));
                                for (let i = 1; i <= maxInt; i += 1) {
                                  if (!ints.has(i)) localGapCount += 1;
                                }
                              }
                            }
                            const hasMissing =
                              (typeof checkedMissing === 'number' && checkedMissing > 0) ||
                              localGapCount > 0;
                            const label =
                              typeof checkedMissing === 'number'
                                ? checkedMissing > 0
                                  ? `Ver faltantes (${checkedMissing})`
                                  : 'Ver faltantes (0)'
                                : localGapCount > 0
                                  ? `Ver faltantes (${localGapCount}+)`
                                  : 'Ver faltantes';

                            return (
                              <button
                                type="button"
                                onClick={() => onOpenMissingBooks(block)}
                                title="Detectar tomos faltantes de esta saga y buscarlos en Kobo Store, tiendas y repositorios"
                                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap tabular-nums ${
                                  hasMissing
                                    ? 'border-[#C98A3A] bg-[#FDF5E7] text-[#8A4B0F] hover:bg-[#F7E7CA] dark:border-[#7B5220] dark:bg-[#2C2012] dark:text-[#F0C178] dark:hover:bg-[#3A2A16]'
                                    : 'border-[#CFC5B4] bg-[#F6F1E7] text-[#2E2924] hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]'
                                }`}
                              >
                                <BookMarked className="h-3.5 w-3.5" />
                                {label}
                              </button>
                            );
                          })()}

                          <button
                            type="button"
                            onClick={() => onAutoOptimizeBlock(block.title)}
                            disabled={isOptimizing || isNormalizing}
                            title="Ordenar esta saga, limpiar mayúsculas en español y elegir las mejores portadas HD sin degradar"
                            className="inline-flex items-center gap-1.5 rounded-md border border-[#1F4E43] bg-[#EAF2EF] px-2.5 py-1.5 text-xs font-medium text-[#1F4E43] transition-colors hover:bg-[#DCEAE4] disabled:opacity-60 dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD] dark:hover:bg-[#223B34] whitespace-nowrap"
                          >
                            {isOptimizing ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Wand2 className="h-3.5 w-3.5" />
                            )}
                            Auto-optimizar bloque
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => onSelectBlock(blockIds)}
                        className="rounded-md border border-[#CFC5B4] bg-[#F6F1E7] px-2.5 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
                      >
                        {allBlockSelected ? 'Deseleccionar bloque' : 'Seleccionar bloque'}
                      </button>

                      <button
                        type="button"
                        onClick={() => onApproveBlock(blockIds, !block.allApproved)}
                        className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                          block.allApproved
                            ? 'border-[#1F4E43] bg-[#1F4E43] text-[#FAF7F0] dark:border-[#2A6859] dark:bg-[#2A6859]'
                            : 'border-[#1F4E43] bg-[#EAF2EF] text-[#1F4E43] hover:bg-[#DCEAE4] dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD] dark:hover:bg-[#223B34]'
                        }`}
                      >
                        <CheckCheck className="h-3.5 w-3.5" />
                        {block.allApproved ? 'Bloque aprobado' : 'Aprobar bloque'}
                      </button>
                    </div>
                  </div>

                  {/* Inline quick renumbering bar for this block (respects drag/manual order & supports decimals like 0.1, 0.5, 1, 2, 3) */}
                  {block.kind === 'saga' && renumberOpenBlockId === block.id && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[#DDD4C5] pt-3 dark:border-[#332D27]">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-[#5C5347] dark:text-[#BEB5A7]">
                          Arrastra o usa ↑ ↓ para ordenar los tomos y luego aplica la numeración:
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            onRenumberBlock(block.id, blockIds, { startAt: 1 });
                            setRenumberOpenBlockId(null);
                          }}
                          className="rounded-md bg-[#1F4E43] px-2.5 py-1 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A] whitespace-nowrap"
                        >
                          Aplicar 1, 2, 3…
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <label
                          htmlFor={`custom-seq-${block.id}`}
                          className="text-[11px] font-medium text-[#6B6155] dark:text-[#A39A8C] whitespace-nowrap"
                        >
                          Secuencia personalizada (precuelas):
                        </label>
                        <input
                          id={`custom-seq-${block.id}`}
                          type="text"
                          value={customSequenceByBlock[block.id] ?? ''}
                          onChange={(e) =>
                            setCustomSequenceByBlock((prev) => ({
                              ...prev,
                              [block.id]: e.target.value,
                            }))
                          }
                          placeholder="0.1, 0.5, 1, 2, 3"
                          className="book-paper w-44 rounded-md border border-[#D4CBB9] px-2.5 py-1 font-mono text-xs text-[#1E1B18] placeholder:text-[#8E8375] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF]"
                        />
                        <button
                          type="button"
                          disabled={!(customSequenceByBlock[block.id] ?? '').trim()}
                          onClick={() => {
                            const raw = (customSequenceByBlock[block.id] ?? '').trim();
                            const tokens = raw
                              .split(/[,\s;]+/)
                              .map((s) => s.trim())
                              .filter(Boolean);
                            if (tokens.length === 0) return;
                            onRenumberBlock(block.id, blockIds, { customIndices: tokens });
                            setRenumberOpenBlockId(null);
                          }}
                          className="rounded-md border border-[#1F4E43] bg-[#EAF2EF] px-2.5 py-1 text-xs font-medium text-[#1F4E43] transition-colors hover:bg-[#DCEAE4] disabled:opacity-45 dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD] whitespace-nowrap"
                        >
                          Aplicar secuencia
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#DDD4C5] bg-[#F2ECE0]/80 text-xs font-medium text-[#6B6155] dark:border-[#332D27] dark:bg-[#25211D]/80 dark:text-[#A59C8E]">
                      <th scope="col" className="w-14 py-2.5 pl-3 pr-1">
                        <div className="flex items-center gap-2">
                          <input
                            ref={block ? undefined : selectAllRef}
                            type="checkbox"
                            checked={block ? allBlockSelected : allVisibleSelected}
                            onChange={() =>
                              block
                                ? onSelectBlock(blockIds)
                                : onToggleSelectAllVisible(visibleIds)
                            }
                            aria-label={
                              block
                                ? `Seleccionar todos los libros del bloque ${block.title}`
                                : 'Seleccionar todos los libros visibles'
                            }
                            className="h-4 w-4 cursor-pointer accent-[#1F4E43]"
                          />
                        </div>
                      </th>
                      <th scope="col" className="w-44 px-2 py-2.5 whitespace-nowrap">
                        Portada
                      </th>
                      <th scope="col" className="min-w-[180px] px-2 py-2.5 whitespace-nowrap">
                        Título
                      </th>
                      <th scope="col" className="min-w-[140px] px-2 py-2.5 whitespace-nowrap">
                        Autor
                      </th>
                      <th scope="col" className="min-w-[140px] px-2 py-2.5 whitespace-nowrap">
                        Serie
                      </th>
                      <th scope="col" className="w-16 px-2 py-2.5 text-right whitespace-nowrap">
                        Índice
                      </th>
                      <th scope="col" className="w-16 px-2 py-2.5 whitespace-nowrap">
                        Idioma
                      </th>
                      <th scope="col" className="min-w-[145px] px-2 py-2.5 whitespace-nowrap">
                        Archivo origen
                      </th>
                      <th scope="col" className="w-28 py-2.5 pl-2 pr-3 text-right whitespace-nowrap">
                        Revisión
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E7DFD2] dark:divide-[#2C2722]">
                    {list.map((book, rowIndex) => {
                      const draft = draftsById[book.id];
                      if (!draft) return null;

                const isExpanded = expandedIds.has(book.id);
                const isSelected = selectedIds.has(book.id);
                const proposal = proposalsById[book.id];
                const duplicateInfo = duplicatesById[book.id];
                const publishYear = extractBookPublishYear(book, draft, proposal);
                const modifiedCount = countModifiedFields(book, draft);
                const pendingSuggestions = proposal
                  ? proposal.suggestions.filter(
                      (s) => draft[s.field].trim() !== s.proposedValue.trim()
                    )
                  : [];

                const inputBase =
                  'w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-sm transition-colors hover:border-[#D4CBB9] focus:border-[#1F4E43] focus:bg-[#FBF8F1] focus:outline-none dark:hover:border-[#3E372F] dark:focus:border-[#5AB39C] dark:focus:bg-[#1B1815]';

                return (
                  <Fragment key={book.id}>
                    <tr
                      draggable
                      onDragStart={(e) => {
                        setDraggedBookId(book.id);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', book.id);
                      }}
                      onDragOver={(e) => {
                        if (!draggedBookId || draggedBookId === book.id) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        setDragOverBookId(book.id);
                      }}
                      onDragLeave={() => {
                        if (dragOverBookId === book.id) setDragOverBookId(null);
                      }}
                      onDrop={(e) => {
                        if (!draggedBookId) return;
                        e.preventDefault();
                        e.stopPropagation();
                        onReorderBooks(draggedBookId, book.id, block?.id, block ? blockIds : undefined);
                        setDraggedBookId(null);
                        setDragOverBookId(null);
                      }}
                      onDragEnd={() => {
                        setDraggedBookId(null);
                        setDragOverBookId(null);
                      }}
                      className={`group transition-colors ${
                        duplicateInfo
                          ? 'border-l-2 border-l-[#B45309] dark:border-l-[#E2A858] '
                          : ''
                      }${
                        dragOverBookId === book.id
                          ? 'bg-[#E5EFEA] dark:bg-[#1D302A]'
                          : isSelected
                            ? 'bg-[#EEF4F1]/90 dark:bg-[#192823]/75'
                            : 'hover:bg-[#F3EDE1]/80 dark:hover:bg-[#27231E]/75'
                      }`}
                    >
                      {/* Checkbox + Drag handle + Expand */}
                      <td className="py-3 pl-3 pr-1 align-top">
                        <div className="flex items-center gap-1 pt-1">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => onToggleSelect(book.id)}
                            aria-label={`Seleccionar ${draft.title || book.fileName}`}
                            className="h-4 w-4 cursor-pointer accent-[#1F4E43]"
                          />
                          <span
                            title="Arrastra para reordenar los tomos"
                            className="cursor-grab text-[#A49888] hover:text-[#5C5347] active:cursor-grabbing dark:text-[#665D53] dark:hover:text-[#A09688]"
                          >
                            <GripVertical className="h-4 w-4" />
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleExpand(book.id)}
                            aria-expanded={isExpanded}
                            aria-label={isExpanded ? 'Ocultar ficha' : 'Ver ficha completa'}
                            className="flex h-6 w-6 items-center justify-center rounded text-[#857A6C] transition-colors hover:bg-[#E7DFD0] hover:text-[#241F1A] dark:text-[#8E8477] dark:hover:bg-[#332D27] dark:hover:text-[#EDE8DF]"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-4 w-4" />
                            ) : (
                              <ChevronRight className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      </td>

                      {/* Cover + Picker trigger */}
                      <td className="px-2 py-3 align-top">
                        <CoverCell
                          book={book}
                          draft={draft}
                          candidateCount={proposal?.coverCandidates.length ?? 0}
                          onOpenCoverPicker={() => onOpenCoverPicker(book.id)}
                        />
                      </td>

                      {/* Title inline input + diff */}
                      <td className="px-2 py-3 align-top">
                        <input
                          type="text"
                          value={draft.title}
                          onChange={(e) => onUpdateField(book.id, 'title', e.target.value)}
                          placeholder="Sin título"
                          aria-label="Título"
                          className={`${inputBase} font-medium text-[#1E1B18] dark:text-[#F0EBE1]`}
                        />
                        <InlineDiffHint
                          book={book}
                          draft={draft}
                          proposal={proposal}
                          field="title"
                          onAccept={(s) => onAcceptSuggestion(book.id, s)}
                          onApplyCustom={(val) => onUpdateField(book.id, 'title', val)}
                          onRevert={() => onRevertField(book.id, 'title')}
                        />
                        {isNormalizing && !proposal && (
                          <p className="mt-1 px-1.5 text-[11px] text-[#756A5C] dark:text-[#9E9588]">
                            Consultando proveedores…
                          </p>
                        )}
                        {proposal && proposal.blockedNotes.length > 0 && (
                          <p className="mt-1 px-1.5 text-[11px] text-[#9A6019] dark:text-[#E2A858]">
                            Anti-inglés protegió texto en español
                          </p>
                        )}
                        {duplicateInfo && (
                          <div className="mt-1.5 flex items-start gap-1.5 rounded border border-[#E2BE88] bg-[#FDF5E7] px-2 py-1 text-[11px] leading-snug text-[#8A4B0F] dark:border-[#63431B] dark:bg-[#2C2012] dark:text-[#F0C178]">
                            <Copy className="mt-0.5 h-3 w-3 shrink-0" />
                            <div className="min-w-0">
                              <span className="font-semibold">Posible duplicado</span>
                              <span className="font-mono tabular-nums">
                                {' '}
                                · Portada: {duplicateInfo.coverSummary} · Peso:{' '}
                                {duplicateInfo.fileSizeLabel}
                              </span>
                              {duplicateInfo.otherBlocks.length > 0 && (
                                <span className="block text-[10px] opacity-90">
                                  También en: {duplicateInfo.otherBlocks.join(', ')}
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* Author inline input + autocomplete + diff */}
                      <td className="px-2 py-3 align-top">
                        <input
                          type="text"
                          list="epubprep-canonical-authors"
                          value={draft.author}
                          onChange={(e) => onUpdateField(book.id, 'author', e.target.value)}
                          placeholder="Sin autor"
                          aria-label="Autor"
                          className={`${inputBase} text-[#38312A] dark:text-[#DDD6C9]`}
                        />
                        <InlineDiffHint
                          book={book}
                          draft={draft}
                          proposal={proposal}
                          field="author"
                          onAccept={(s) => onAcceptSuggestion(book.id, s)}
                          onApplyCustom={(val) => onUpdateField(book.id, 'author', val)}
                          onRevert={() => onRevertField(book.id, 'author')}
                        />
                      </td>

                      {/* Series inline input + autocomplete + diff */}
                      <td className="px-2 py-3 align-top">
                        <SeriesCellInput
                          value={draft.series}
                          grouped={Boolean(block)}
                          className={`${inputBase} text-[#2B2620] dark:text-[#E6E0D4]`}
                          onCommit={(nextVal) => onUpdateField(book.id, 'series', nextVal)}
                        />
                        <InlineDiffHint
                          book={book}
                          draft={draft}
                          proposal={proposal}
                          field="series"
                          onAccept={(s) => onAcceptSuggestion(book.id, s)}
                          onApplyCustom={(val) => onUpdateField(book.id, 'series', val)}
                          onRevert={() => onRevertField(book.id, 'series')}
                        />
                      </td>

                      {/* Series Index inline input */}
                      <td className="px-2 py-3 align-top">
                        <input
                          type="text"
                          value={draft.seriesIndex}
                          onChange={(e) => onUpdateField(book.id, 'seriesIndex', e.target.value)}
                          placeholder="—"
                          aria-label="Índice de serie"
                          className={`${inputBase} text-right font-mono text-xs tabular-nums text-[#38312A] dark:text-[#DDD6C9]`}
                        />
                        <InlineDiffHint
                          book={book}
                          draft={draft}
                          proposal={proposal}
                          field="seriesIndex"
                          onAccept={(s) => onAcceptSuggestion(book.id, s)}
                          onApplyCustom={(val) => onUpdateField(book.id, 'seriesIndex', val)}
                          onRevert={() => onRevertField(book.id, 'seriesIndex')}
                        />
                      </td>

                      {/* Language inline input */}
                      <td className="px-2 py-3 align-top">
                        <input
                          type="text"
                          value={draft.language}
                          onChange={(e) => onUpdateField(book.id, 'language', e.target.value)}
                          placeholder="es"
                          aria-label="Idioma"
                          className={`${inputBase} font-mono text-xs text-[#544B41] dark:text-[#C4BBB0]`}
                        />
                        <InlineDiffHint
                          book={book}
                          draft={draft}
                          proposal={proposal}
                          field="language"
                          onAccept={(s) => onAcceptSuggestion(book.id, s)}
                          onApplyCustom={(val) => onUpdateField(book.id, 'language', val)}
                          onRevert={() => onRevertField(book.id, 'language')}
                        />
                      </td>

                      {/* Source File */}
                      <td className="px-2 py-3 align-top">
                        <p
                          className="max-w-[165px] truncate pt-1 text-xs font-medium text-[#38312A] dark:text-[#D5CEC2]"
                          title={book.filePath}
                        >
                          {book.fileName}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#756A5C] dark:text-[#9E9588] whitespace-nowrap">
                          {formatFileSize(book.fileSizeBytes)} · EPUB {book.epubVersion}
                          {publishYear ? ` · ${publishYear}` : ''}
                        </p>
                        {modifiedCount > 0 && (
                          <p className="mt-0.5 text-[11px] tabular-nums text-[#1F4E43] dark:text-[#6EC5AD]">
                            {modifiedCount} {modifiedCount === 1 ? 'cambio listo' : 'cambios listos'}
                          </p>
                        )}
                      </td>

                      {/* Review actions */}
                      <td className="py-3 pl-2 pr-3 align-top text-right">
                        <div className="flex flex-col items-end gap-1.5">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onToggleApproved(book.id)}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                                draft.approved
                                  ? 'border-[#1F4E43] bg-[#1F4E43] text-[#FAF7F0] dark:border-[#2A6859] dark:bg-[#2A6859]'
                                  : 'border-[#CFC5B4] bg-[#F6F1E7] text-[#5C5347] hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#C4BBB0] dark:hover:bg-[#322D27]'
                              }`}
                            >
                              <Check className="h-3 w-3" />
                              {draft.approved ? 'Aprobado' : 'Aprobar'}
                            </button>

                            <button
                              type="button"
                              onClick={() => onRemoveBook(book.id)}
                              title="Quitar de la lista"
                              aria-label={`Quitar ${draft.title || book.fileName} de la lista`}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#8E8375] transition-colors hover:bg-red-900/10 hover:text-[#8E2A2A] dark:text-[#857B6E] dark:hover:bg-red-950/50 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={rowIndex === 0}
                              onClick={() => {
                                if (rowIndex > 0) {
                                  onReorderBooks(
                                    book.id,
                                    list[rowIndex - 1].id,
                                    block?.id,
                                    block ? blockIds : undefined
                                  );
                                }
                              }}
                              title="Subir una posición"
                              aria-label="Subir libro"
                              className="inline-flex h-6 w-6 items-center justify-center rounded text-[#8E8375] transition-colors hover:bg-[#E7DFD0] hover:text-[#1E1B18] disabled:opacity-30 dark:text-[#857B6E] dark:hover:bg-[#322D27]"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={rowIndex === list.length - 1}
                              onClick={() => {
                                if (rowIndex < list.length - 1) {
                                  onReorderBooks(
                                    book.id,
                                    list[rowIndex + 1].id,
                                    block?.id,
                                    block ? blockIds : undefined
                                  );
                                }
                              }}
                              title="Bajar una posición"
                              aria-label="Bajar libro"
                              className="inline-flex h-6 w-6 items-center justify-center rounded text-[#8E8375] transition-colors hover:bg-[#E7DFD0] hover:text-[#1E1B18] disabled:opacity-30 dark:text-[#857B6E] dark:hover:bg-[#322D27]"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>

                    {/* Expanded Detail & Diff Review Panel */}
                    {isExpanded && (
                      <tr className="bg-[#F2ECE0]/65 dark:bg-[#191613]/85">
                        <td colSpan={9} className="space-y-5 px-6 py-5">
                          {/* Quick actions for this book */}
                          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DDD4C5] pb-3 dark:border-[#332D27]">
                            <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B6155] dark:text-[#A09688]">
                              <span className="font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                                Ficha detallada y control de cambios
                              </span>
                              {proposal && proposal.providerStatuses.length > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="tabular-nums">
                                    {proposal.providerStatuses
                                      .map((st) =>
                                        st.ok
                                          ? `${SOURCE_LABELS[st.provider]} (${st.count})`
                                          : `${SOURCE_LABELS[st.provider]}: ${st.error ?? 'error'}`
                                      )
                                      .join(' · ')}
                                  </span>
                                </>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              {pendingSuggestions.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => onAcceptAllSuggestionsForBook(book.id)}
                                  className="inline-flex items-center gap-1.5 rounded-md bg-[#1F4E43] px-3 py-1.5 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
                                >
                                  <CheckCheck className="h-3.5 w-3.5" />
                                  Aceptar todas ({pendingSuggestions.length})
                                </button>
                              )}
                              {modifiedCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => onRevertBook(book.id)}
                                  className="inline-flex items-center gap-1.5 rounded-md border border-[#CFC5B4] bg-[#F6F1E7] px-3 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  Revertir libro completo
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Editable Description + Technical Metadata */}
                          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
                            <div className="space-y-2 md:col-span-2">
                              <div className="flex items-center justify-between gap-2">
                                <label
                                  htmlFor={`desc-${book.id}`}
                                  className="text-xs font-medium text-[#6B6155] dark:text-[#A09688]"
                                >
                                  Sinopsis
                                </label>
                                {isFieldModified(book, draft, 'description') && (
                                  <button
                                    type="button"
                                    onClick={() => onRevertField(book.id, 'description')}
                                    className="inline-flex items-center gap-1 text-[11px] text-[#756A5C] hover:text-[#1E1B18] dark:text-[#9E9588] dark:hover:text-[#F0EBE1]"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    Revertir sinopsis
                                  </button>
                                )}
                              </div>
                              <textarea
                                id={`desc-${book.id}`}
                                rows={5}
                                value={draft.description}
                                onChange={(e) => onUpdateField(book.id, 'description', e.target.value)}
                                placeholder="Sin sinopsis en el OPF…"
                                className="book-paper w-full rounded-lg border border-[#D4CBB9] p-3 text-sm leading-relaxed text-[#2E2924] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#E5DFD3] dark:focus:border-[#5AB39C]"
                              />

                              {(() => {
                                const descProp = getActiveSuggestionForField(
                                  draft,
                                  proposal,
                                  'description'
                                );
                                if (!descProp) return null;
                                return (
                                  <div className="rounded-md border border-[#C6D8D2] bg-[#F2F7F5] p-3 text-xs dark:border-[#2C4F45] dark:bg-[#192824]">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-medium text-[#1F4E43] dark:text-[#6EC5AD]">
                                        Sinopsis propuesta ({SOURCE_LABELS[descProp.source]})
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => onAcceptSuggestion(book.id, descProp)}
                                        className="inline-flex items-center gap-1 font-semibold text-[#1F4E43] hover:underline dark:text-[#6EC5AD]"
                                      >
                                        <Check className="h-3.5 w-3.5" />
                                        Aceptar sinopsis
                                      </button>
                                    </div>
                                    <p className="mt-1.5 line-clamp-4 leading-relaxed text-[#38312A] dark:text-[#D5CEC2]">
                                      {descProp.proposedValue}
                                    </p>
                                  </div>
                                );
                              })()}
                            </div>

                            <div className="space-y-3 text-xs">
                              <p className="font-medium text-[#6B6155] dark:text-[#A09688]">
                                Editorial, fecha e ISBN
                              </p>

                              {(['publisher', 'date', 'isbn'] as const).map((field) => (
                                <div key={field}>
                                  <label
                                    htmlFor={`${field}-${book.id}`}
                                    className="mb-1 block text-[11px] text-[#756A5C] dark:text-[#9E9588]"
                                  >
                                    {FIELD_LABELS[field]}
                                  </label>
                                  <input
                                    id={`${field}-${book.id}`}
                                    type="text"
                                    value={draft[field]}
                                    onChange={(e) => onUpdateField(book.id, field, e.target.value)}
                                    className="book-paper w-full rounded-md border border-[#D4CBB9] px-2.5 py-1.5 font-mono text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF]"
                                  />
                                  <InlineDiffHint
                                    book={book}
                                    draft={draft}
                                    proposal={proposal}
                                    field={field}
                                    onAccept={(s) => onAcceptSuggestion(book.id, s)}
                                    onApplyCustom={(val) => onUpdateField(book.id, field, val)}
                                    onRevert={() => onRevertField(book.id, field)}
                                  />
                                </div>
                              ))}

                              <div className="pt-1">
                                <p className="text-[11px] text-[#756A5C] dark:text-[#9E9588]">
                                  Ruta original
                                </p>
                                <p className="mt-0.5 break-all font-mono text-[11px] text-[#5C5347] dark:text-[#ABA295]">
                                  {book.filePath}
                                </p>
                              </div>
                            </div>
                          </div>

                          {/* Anti-English Guard Notes */}
                          {proposal && proposal.blockedNotes.length > 0 && (
                            <div className="flex items-start gap-2.5 rounded-md border border-[#E2CDA6] bg-[#FAF4E6] px-3.5 py-2.5 text-xs text-[#7D4F12] dark:border-[#5C441E] dark:bg-[#292114] dark:text-[#E7C07D]">
                              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                              <div className="space-y-1">
                                <p className="font-medium">Protección anti-inglés aplicada</p>
                                <ul className="space-y-0.5">
                                  {proposal.blockedNotes.map((note, idx) => (
                                    <li key={idx}>{note}</li>
                                  ))}
                                </ul>
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        };

        if (books.length === 0 && !isLoading) {
          return (
            <div className="book-paper flex flex-col items-center justify-center rounded-lg border border-[#DDD4C5] py-12 text-center dark:border-[#332D27]">
              <BookOpen className="h-8 w-8 text-[#9E9281] dark:text-[#665D53]" />
              <p className="mt-3 text-sm font-medium text-[#38312A] dark:text-[#D5CEC2]">
                Ningún libro coincide con el filtro actual
              </p>
              <p className="mt-1 text-xs text-[#756A5C] dark:text-[#9E9588]">
                Prueba con otro término de título, autor, serie o nombre de archivo.
              </p>
            </div>
          );
        }

        if (viewMode === 'grouped') {
          return (
            <div className="space-y-4">
              {groupedBlocks.map((block) => renderTableForList(block.books, block))}
            </div>
          );
        }

        return renderTableForList(books);
      })()}
    </div>
  );
}
