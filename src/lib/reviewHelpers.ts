import type {
  BookDraft,
  BookNormalizationProposal,
  EpubBook,
  FieldSuggestion,
  ProposalFieldName,
  SelectedCoverDraft,
} from '../types/epub.ts';

export function getOriginalFieldValue(book: EpubBook, field: ProposalFieldName): string {
  switch (field) {
    case 'title':
      return book.title;
    case 'author':
      return book.authorDisplay;
    case 'series':
      return book.series ?? '';
    case 'seriesIndex':
      return book.seriesIndex ?? '';
    case 'description':
      return book.description;
    case 'publisher':
      return book.publisher;
    case 'date':
      return book.date;
    case 'isbn':
      return book.isbn;
    case 'language':
      return book.language;
  }
}

export function createInitialDraft(book: EpubBook): BookDraft {
  return {
    bookId: book.id,
    title: book.title,
    author: book.authorDisplay,
    series: book.series ?? '',
    seriesIndex: book.seriesIndex ?? '',
    description: book.description,
    publisher: book.publisher,
    date: book.date,
    isbn: book.isbn,
    language: book.language,
    selectedCover: null,
    approved: false,
    isEdited: false,
    exportedToNas: false,
  };
}

export function isFieldModified(book: EpubBook, draft: BookDraft, field: ProposalFieldName): boolean {
  return draft[field].trim() !== getOriginalFieldValue(book, field).trim();
}

export function countModifiedFields(book: EpubBook, draft: BookDraft): number {
  const fields: ProposalFieldName[] = [
    'title',
    'author',
    'series',
    'seriesIndex',
    'description',
    'publisher',
    'date',
    'isbn',
    'language',
  ];
  let count = 0;
  for (const field of fields) {
    if (isFieldModified(book, draft, field)) count += 1;
  }
  if (draft.selectedCover && draft.selectedCover.source !== 'original') {
    count += 1;
  }
  return count;
}

/**
 * Determines whether a book has been edited/prepared in the workbench.
 * Returns true if explicitly marked `isEdited: true` or if metadata/cover fields were modified.
 */
export function isBookEditedInWorkbench(book: EpubBook, draft: BookDraft | undefined): boolean {
  if (!draft) return false;
  if (draft.isEdited === true) {
    return true;
  }
  if (countModifiedFields(book, draft) > 0) {
    return true;
  }
  if (typeof draft.isEdited === 'boolean') {
    return draft.isEdited;
  }
  return draft.approved === true;
}

/**
 * Marks a draft as successfully edited and exported to the NAS only after real export succeeds.
 */
export function markDraftExportedToNas(draft: BookDraft, exportedAt = new Date().toISOString()): BookDraft {
  return {
    ...draft,
    isEdited: true,
    exportedToNas: true,
    exportedAt,
  };
}

export function getActiveSuggestionForField(
  draft: BookDraft,
  proposal: BookNormalizationProposal | undefined,
  field: ProposalFieldName
): FieldSuggestion | undefined {
  if (!proposal) return undefined;
  const suggestion = proposal.suggestions.find((s) => s.field === field);
  if (!suggestion) return undefined;
  if (draft[field].trim() === suggestion.proposedValue.trim()) {
    return undefined;
  }
  return suggestion;
}

export function acceptProposalField(draft: BookDraft, suggestion: FieldSuggestion): BookDraft {
  return {
    ...draft,
    [suggestion.field]: suggestion.proposedValue,
    isEdited: true,
  };
}

export function acceptAllProposalsForBook(
  draft: BookDraft,
  proposal: BookNormalizationProposal
): BookDraft {
  let next: BookDraft = { ...draft, isEdited: true };
  for (const suggestion of proposal.suggestions) {
    next = {
      ...next,
      [suggestion.field]: suggestion.proposedValue,
    };
  }
  return next;
}

export function revertFieldToOriginal(
  book: EpubBook,
  draft: BookDraft,
  field: ProposalFieldName
): BookDraft {
  const next: BookDraft = {
    ...draft,
    [field]: getOriginalFieldValue(book, field),
  };
  return {
    ...next,
    isEdited: countModifiedFields(book, next) > 0,
  };
}

export function applyBulkAuthorAndSeries(
  draftsById: Record<string, BookDraft>,
  selectedIds: Set<string>,
  updates: { author?: string; series?: string; unifySeriesCasing?: boolean }
): Record<string, BookDraft> {
  const nextAuthor = updates.author?.trim();
  const rawSeries = updates.series?.trim();
  const nextSeries =
    rawSeries && updates.unifySeriesCasing !== false
      ? rawSeries
          .replace(/\s+/g, ' ')
          .split(' ')
          .map((word, idx) => {
            const lower = word.toLowerCase();
            if (idx === 0) return word;
            if (
              ['a', 'al', 'con', 'de', 'del', 'e', 'el', 'en', 'la', 'las', 'los', 'o', 'para', 'por', 'sin', 'y'].includes(
                lower
              ) &&
              word[0] === word[0].toUpperCase()
            ) {
              return lower;
            }
            return word;
          })
          .join(' ')
      : rawSeries;

  if (!nextAuthor && !nextSeries) return draftsById;

  const next: Record<string, BookDraft> = { ...draftsById };
  for (const id of selectedIds) {
    const current = next[id];
    if (!current) continue;
    next[id] = {
      ...current,
      ...(nextAuthor ? { author: nextAuthor } : {}),
      ...(nextSeries ? { series: nextSeries } : {}),
      isEdited: true,
    };
  }
  return next;
}

export type SequenceSortMode = 'current' | 'title' | 'fileName';

export function assignSequentialSeriesIndices(
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  selectedIds: Set<string>,
  options: { sortBy: SequenceSortMode; startAt?: number }
): { orderedBooks: EpubBook[]; draftsById: Record<string, BookDraft> } {
  const startAt = Number.isFinite(options.startAt) && (options.startAt ?? 1) >= 0
    ? Math.floor(options.startAt ?? 1)
    : 1;

  const selectedBooks = books.filter((b) => selectedIds.has(b.id));
  if (selectedBooks.length === 0) {
    return { orderedBooks: books, draftsById };
  }

  const sortedSelected = [...selectedBooks];
  if (options.sortBy === 'title') {
    sortedSelected.sort((a, b) => {
      const ta = (draftsById[a.id]?.title || a.title || a.fileName).toLocaleLowerCase('es');
      const tb = (draftsById[b.id]?.title || b.title || b.fileName).toLocaleLowerCase('es');
      return ta.localeCompare(tb, 'es', { numeric: true });
    });
  } else if (options.sortBy === 'fileName') {
    sortedSelected.sort((a, b) =>
      a.fileName.localeCompare(b.fileName, 'es', { numeric: true, sensitivity: 'base' })
    );
  }

  // Re-insert sorted selected books into the slots previously occupied by selected books
  let selectedCursor = 0;
  const orderedBooks = books.map((book) => {
    if (selectedIds.has(book.id)) {
      return sortedSelected[selectedCursor++];
    }
    return book;
  });

  const nextDrafts: Record<string, BookDraft> = { ...draftsById };
  sortedSelected.forEach((book, idx) => {
    const current = nextDrafts[book.id] ?? createInitialDraft(book);
    nextDrafts[book.id] = {
      ...current,
      seriesIndex: String(startAt + idx),
      isEdited: true,
    };
  });

  return { orderedBooks, draftsById: nextDrafts };
}

export function reorderBooksList(
  books: EpubBook[],
  sourceId: string,
  targetId: string
): EpubBook[] {
  if (sourceId === targetId) return books;
  const fromIndex = books.findIndex((b) => b.id === sourceId);
  const toIndex = books.findIndex((b) => b.id === targetId);
  if (fromIndex === -1 || toIndex === -1) return books;

  const next = [...books];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function applySelectedCover(
  draft: BookDraft,
  cover: SelectedCoverDraft | null
): BookDraft {
  return {
    ...draft,
    selectedCover: cover,
    isEdited: cover !== null ? true : draft.isEdited,
  };
}

export function sanitizeFilenameSegment(input: string): string {
  return input
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
}

export function formatRenamePreview(
  template: string,
  sample: { author: string; series: string; seriesIndex: string; title: string }
): string {
  const author = sanitizeFilenameSegment(sample.author || 'Autor desconocido');
  const series = sanitizeFilenameSegment(sample.series);
  const title = sanitizeFilenameSegment(sample.title || 'Sin título');

  let formattedIndex = '';
  if (sample.seriesIndex.trim()) {
    const numeric = Number(sample.seriesIndex.replace(',', '.'));
    if (Number.isInteger(numeric) && numeric >= 0 && numeric < 10) {
      formattedIndex = `0${numeric}`;
    } else {
      formattedIndex = sanitizeFilenameSegment(sample.seriesIndex);
    }
  }

  const seriesPart = series
    ? `${series}${formattedIndex ? ` ${formattedIndex}` : ''} - `
    : '';

  const rendered = template
    .replace(/\{author\}/gi, author)
    .replace(/\{series_part\}/gi, seriesPart)
    .replace(/\{series\}/gi, series)
    .replace(/\{series_index\}/gi, formattedIndex)
    .replace(/\{title\}/gi, title)
    .replace(/\s+-\s+-\s+/g, ' - ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const ensuredExt = rendered.toLowerCase().endsWith('.epub') ? rendered : `${rendered}.epub`;
  return ensuredExt;
}
