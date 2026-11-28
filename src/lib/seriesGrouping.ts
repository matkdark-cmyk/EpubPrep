import type {
  BookDraft,
  BookNormalizationProposal,
  EpubBook,
} from '../types/epub.ts';

export interface InferredSeriesInfo {
  series: string | null;
  seriesIndex: string | null;
  source: 'draft' | 'proposal' | 'pattern' | 'none';
}

export interface BookBlock {
  id: string;
  kind: 'saga' | 'standalone';
  title: string;
  authors: string[];
  books: EpubBook[];
  autoOrderedLabel: string;
  isAutoOrdered: boolean;
  approvedCount: number;
  allApproved: boolean;
}

const ROMAN_MAP: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
  xi: 11,
  xii: 12,
};

export function normalizeGroupKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseNumericIndex(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(',', '.').replace(/^#/, '');
  if (!cleaned) return null;
  const direct = Number.parseFloat(cleaned);
  if (Number.isFinite(direct)) return direct;

  const roman = ROMAN_MAP[cleaned.toLowerCase()];
  if (typeof roman === 'number') return roman;

  const numMatch = cleaned.match(/\d+(?:\.\d+)?/);
  if (numMatch) {
    const parsed = Number.parseFloat(numMatch[0]);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function cleanInferredSeriesName(raw: string): string {
  return raw
    .replace(/[_\s]+/g, ' ')
    .replace(/^[-–—·:,.\s]+|[-–—·:,.\s]+$/g, '')
    .replace(/\s+(?:libro|tomo|vol\.?|volumen|parte|book|saga|serie)$/i, '')
    .trim();
}

function cleanIndexString(raw: string): string {
  const normalized = raw.trim().replace(',', '.').replace(/^#/, '');
  const numeric = Number.parseFloat(normalized);
  if (Number.isFinite(numeric)) {
    return Number.isInteger(numeric) ? String(numeric) : String(numeric);
  }
  const roman = ROMAN_MAP[normalized.toLowerCase()];
  if (typeof roman === 'number') return String(roman);
  return normalized;
}

/**
 * Extracts saga name & volume index from common Spanish/English EPUB titles and filenames, e.g.:
 * - "El Señor de los Anillos 01 - La Comunidad del Anillo"
 * - "Harry Potter 2 - La cámara secreta"
 * - "La piedra filosofal [Harry Potter 1]"
 * - "El retorno del rey (El Señor de los Anillos #3)"
 * - "Nacidos de la Bruma, Libro 2 - El pozo de la ascensión"
 */
export function extractSeriesFromText(rawText: string): {
  series: string | null;
  seriesIndex: string | null;
} {
  const text = rawText
    .replace(/\.epub$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return { series: null, seriesIndex: null };

  // Pattern 1: Bracketed or parenthesized saga + number: "Título [Harry Potter #1]" or "(El Señor de los Anillos 2)"
  const bracketed = text.match(
    /[[(]\s*([^[\]()]{3,70}?)\s*(?:,\s*)?(?:#|n[°º.]?\s*|libro\s+|tomo\s+|vol\.?\s*|volumen\s+|parte\s+|book\s+)?(\d{1,3}(?:[.,]\d)?|[ivx]{1,4})\s*[\])]/i
  );
  if (bracketed) {
    const candidateSeries = cleanInferredSeriesName(bracketed[1]);
    const idx = cleanIndexString(bracketed[2]);
    if (candidateSeries.length >= 3 && !/^(?:epub|v|ver|ed|edicion|esp|es|spa)$/i.test(candidateSeries)) {
      return { series: candidateSeries, seriesIndex: idx };
    }
  }

  // Pattern 2: "Saga, Libro 2 - Título" or "Saga - Tomo 3 - Título" or "Saga 01 - Título"
  const prefixNumbered = text.match(
    /^([^-\u2013\u2014:|]{3,70}?)\s*(?:,|\s+)?(?:libro|tomo|vol\.?|volumen|parte|book|#)?\s*(\d{1,2}(?:[.,]\d)?)\s*(?:[-–—:|]\s+.+)$/i
  );
  if (prefixNumbered) {
    const candidateSeries = cleanInferredSeriesName(prefixNumbered[1]);
    const idx = cleanIndexString(prefixNumbered[2]);
    const numVal = parseNumericIndex(idx);
    // Avoid matching years like "1984 - George Orwell" or "2001 - Odisea"
    if (candidateSeries.length >= 3 && numVal !== null && numVal <= 50) {
      return { series: candidateSeries, seriesIndex: idx };
    }
  }

  // Pattern 3: "Saga - 01 - Título" or "Saga - #2 - Título"
  const middleNumbered = text.match(
    /^([^-\u2013\u2014]{3,70}?)\s*[-–—]\s*(?:#|libro\s+|tomo\s+|vol\.?\s*)?(\d{1,2}(?:[.,]\d)?)\s*[-–—]\s+.+$/i
  );
  if (middleNumbered) {
    const candidateSeries = cleanInferredSeriesName(middleNumbered[1]);
    const idx = cleanIndexString(middleNumbered[2]);
    const numVal = parseNumericIndex(idx);
    if (candidateSeries.length >= 3 && numVal !== null && numVal <= 50) {
      return { series: candidateSeries, seriesIndex: idx };
    }
  }

  // Pattern 4: Trailing "Saga 1" / "Saga #2" / "Saga, Libro 3"
  const trailingNumbered = text.match(
    /^([^-\u2013\u2014]{3,70}?)\s*(?:,?\s*(?:libro|tomo|vol\.?|volumen|parte|#)\s*|\s+)(\d{1,2}(?:[.,]\d)?)$/i
  );
  if (trailingNumbered) {
    const candidateSeries = cleanInferredSeriesName(trailingNumbered[1]);
    const idx = cleanIndexString(trailingNumbered[2]);
    const numVal = parseNumericIndex(idx);
    if (candidateSeries.length >= 3 && numVal !== null && numVal <= 50) {
      return { series: candidateSeries, seriesIndex: idx };
    }
  }

  return { series: null, seriesIndex: null };
}

export function inferSeriesFromBook(
  book: EpubBook,
  draft?: BookDraft,
  proposal?: BookNormalizationProposal
): InferredSeriesInfo {
  const draftSeries = draft?.series?.trim() || '';
  const draftIndex = draft?.seriesIndex?.trim() || '';

  if (draftSeries) {
    const fromTitleOrFile =
      draftIndex
        ? { series: draftSeries, seriesIndex: draftIndex }
        : extractSeriesFromText(draft?.title || book.title) ||
          extractSeriesFromText(book.fileName);

    return {
      series: draftSeries,
      seriesIndex: draftIndex || fromTitleOrFile.seriesIndex || proposal?.detectedSeriesIndex || null,
      source: 'draft',
    };
  }

  if (proposal?.detectedSeries?.trim()) {
    return {
      series: proposal.detectedSeries.trim(),
      seriesIndex: draftIndex || proposal.detectedSeriesIndex?.trim() || null,
      source: 'proposal',
    };
  }

  const fromTitle = extractSeriesFromText(draft?.title || book.title);
  if (fromTitle.series) {
    return {
      series: fromTitle.series,
      seriesIndex: draftIndex || fromTitle.seriesIndex,
      source: 'pattern',
    };
  }

  // Strip author prefix from filename if formatted as "Author - Series 1 - Title.epub"
  const baseName = book.fileName.replace(/\.epub$/i, '');
  const parts = baseName.split(/\s+-\s+/);
  const candidateFileText =
    parts.length >= 3 && book.authorDisplay && normalizeGroupKey(parts[0]) === normalizeGroupKey(book.authorDisplay)
      ? parts.slice(1).join(' - ')
      : baseName;

  const fromFile = extractSeriesFromText(candidateFileText);
  if (fromFile.series) {
    return {
      series: fromFile.series,
      seriesIndex: draftIndex || fromFile.seriesIndex,
      source: 'pattern',
    };
  }

  return { series: null, seriesIndex: draftIndex || null, source: 'none' };
}

function compareBooksInsideSaga(
  a: EpubBook,
  b: EpubBook,
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal>
): number {
  const infoA = inferSeriesFromBook(a, draftsById[a.id], proposalsById[a.id]);
  const infoB = inferSeriesFromBook(b, draftsById[b.id], proposalsById[b.id]);

  const numA = parseNumericIndex(infoA.seriesIndex);
  const numB = parseNumericIndex(infoB.seriesIndex);

  if (numA !== null && numB !== null && numA !== numB) {
    return numA - numB;
  }
  if (numA !== null && numB === null) return -1;
  if (numA === null && numB !== null) return 1;

  const titleA = draftsById[a.id]?.title || a.title || a.fileName;
  const titleB = draftsById[b.id]?.title || b.title || b.fileName;
  return titleA.localeCompare(titleB, 'es', { numeric: true, sensitivity: 'base' });
}

/**
 * Separates mixed books into distinct saga blocks (e.g. "El Señor de los Anillos" in one block,
 * "Harry Potter" in another block below, and standalone books at the bottom) and automatically
 * sorts every saga block in ascending volume order (1, 2, 3...).
 */
export function groupAndOrderBooks(
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal> = {}
): BookBlock[] {
  const sagaMap = new Map<
    string,
    { displayTitle: string; books: EpubBook[] }
  >();
  const standalone: EpubBook[] = [];

  for (const book of books) {
    const inferred = inferSeriesFromBook(book, draftsById[book.id], proposalsById[book.id]);
    const seriesName = inferred.series?.trim() || '';
    const key = normalizeGroupKey(seriesName);

    if (seriesName && key) {
      const existing = sagaMap.get(key);
      if (existing) {
        existing.books.push(book);
        // Prefer canonical/longer accented casing for block display title
        if (seriesName.length > existing.displayTitle.length) {
          existing.displayTitle = seriesName;
        }
      } else {
        sagaMap.set(key, { displayTitle: seriesName, books: [book] });
      }
    } else {
      standalone.push(book);
    }
  }

  const sagaBlocks: BookBlock[] = Array.from(sagaMap.entries())
    .sort(([, a], [, b]) =>
      a.displayTitle.localeCompare(b.displayTitle, 'es', { sensitivity: 'base' })
    )
    .map(([key, group]) => {
      const ordered = [...group.books].sort((a, b) =>
        compareBooksInsideSaga(a, b, draftsById, proposalsById)
      );

      const authorSet = new Set<string>();
      let indexedCount = 0;
      let approvedCount = 0;
      for (const b of ordered) {
        const draft = draftsById[b.id];
        const author = (draft?.author || b.authorDisplay || '').trim();
        if (author) authorSet.add(author);
        const info = inferSeriesFromBook(b, draft, proposalsById[b.id]);
        if (parseNumericIndex(info.seriesIndex) !== null) indexedCount += 1;
        if (draft?.approved) approvedCount += 1;
      }

      const isAutoOrdered = ordered.length > 1 || indexedCount > 0;

      return {
        id: `saga:${key}`,
        kind: 'saga',
        title: group.displayTitle,
        authors: Array.from(authorSet),
        books: ordered,
        autoOrderedLabel:
          indexedCount > 0
            ? 'Ordenado automáticamente · Listo para revisión final'
            : 'Agrupado automáticamente · Revisa el orden final',
        isAutoOrdered,
        approvedCount,
        allApproved: ordered.length > 0 && approvedCount === ordered.length,
      };
    });

  if (standalone.length > 0) {
    const orderedStandalone = [...standalone].sort((a, b) => {
      const authorA = draftsById[a.id]?.author || a.authorDisplay || '';
      const authorB = draftsById[b.id]?.author || b.authorDisplay || '';
      const byAuthor = authorA.localeCompare(authorB, 'es', { sensitivity: 'base' });
      if (byAuthor !== 0) return byAuthor;
      const titleA = draftsById[a.id]?.title || a.title || a.fileName;
      const titleB = draftsById[b.id]?.title || b.title || b.fileName;
      return titleA.localeCompare(titleB, 'es', { numeric: true, sensitivity: 'base' });
    });

    const authorSet = new Set<string>();
    let approvedCount = 0;
    for (const b of orderedStandalone) {
      const draft = draftsById[b.id];
      const author = (draft?.author || b.authorDisplay || '').trim();
      if (author) authorSet.add(author);
      if (draft?.approved) approvedCount += 1;
    }

    sagaBlocks.push({
      id: 'standalone',
      kind: 'standalone',
      title: 'Libros independientes',
      authors: Array.from(authorSet),
      books: orderedStandalone,
      autoOrderedLabel: 'Ordenado automáticamente por autor y título',
      isAutoOrdered: true,
      approvedCount,
      allApproved: orderedStandalone.length > 0 && approvedCount === orderedStandalone.length,
    });
  }

  return sagaBlocks;
}

/**
 * Enriches drafts that lack explicit series/seriesIndex when detected clearly from patterns
 * or proposals, and returns the books ordered by saga blocks + ascending volume index.
 */
export function autoOrganizeBooksAndDrafts(
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal> = {}
): {
  orderedBooks: EpubBook[];
  draftsById: Record<string, BookDraft>;
  sagaCount: number;
} {
  const nextDrafts: Record<string, BookDraft> = { ...draftsById };

  for (const book of books) {
    const draft = nextDrafts[book.id];
    if (!draft) continue;
    const inferred = inferSeriesFromBook(book, draft, proposalsById[book.id]);
    const needsSeries = !draft.series.trim() && Boolean(inferred.series);
    const needsIndex = !draft.seriesIndex.trim() && Boolean(inferred.seriesIndex);
    if (needsSeries || needsIndex) {
      nextDrafts[book.id] = {
        ...draft,
        series: needsSeries && inferred.series ? inferred.series : draft.series,
        seriesIndex: needsIndex && inferred.seriesIndex ? inferred.seriesIndex : draft.seriesIndex,
      };
    }
  }

  const blocks = groupAndOrderBooks(books, nextDrafts, proposalsById);
  const orderedBooks = blocks.flatMap((block) => block.books);
  const sagaCount = blocks.filter((b) => b.kind === 'saga').length;

  return { orderedBooks, draftsById: nextDrafts, sagaCount };
}
