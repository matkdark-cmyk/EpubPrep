import type {
  BookDraft,
  BookNormalizationProposal,
  EpubBook,
} from '../types/epub.ts';

export type BlockSortMode = 'index' | 'publishYear' | 'manual';
export type BlockOrderStatus = 'confirmed' | 'unconfirmed' | 'publishYearSuggested';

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
  sortMode: BlockSortMode;
  orderStatus: BlockOrderStatus;
  autoOrderedLabel: string;
  isAutoOrdered: boolean;
  hasInconsistentSeriesCasing: boolean;
  hasPublishYears: boolean;
  approvedCount: number;
  allApproved: boolean;
}

export interface DuplicateBookInfo {
  groupKey: string;
  count: number;
  peerIds: string[];
  coverSummary: string;
  fileSizeLabel: string;
  otherBlocks: string[];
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

const SPANISH_MINOR_WORDS = new Set([
  'a',
  'al',
  'con',
  'de',
  'del',
  'e',
  'el',
  'en',
  'la',
  'las',
  'los',
  'o',
  'para',
  'por',
  'sin',
  'u',
  'un',
  'una',
  'unas',
  'unos',
  'y',
]);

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
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const direct = Number.parseFloat(cleaned);
    return Number.isFinite(direct) ? direct : null;
  }

  const roman = ROMAN_MAP[cleaned.toLowerCase()];
  if (typeof roman === 'number') return roman;

  const numMatch = cleaned.match(/\d+(?:\.\d+)?/);
  if (numMatch) {
    const parsed = Number.parseFloat(numMatch[0]);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function extractBookPublishYear(
  book: EpubBook,
  draft?: BookDraft,
  proposal?: BookNormalizationProposal
): number | null {
  if (typeof proposal?.firstPublishYear === 'number' && proposal.firstPublishYear >= 1400) {
    return proposal.firstPublishYear;
  }

  const rawDate = (draft?.date || book.date || '').trim();
  const match = rawDate.match(/\b(1[4-9]\d{2}|20\d{2})\b/);
  if (match) {
    const parsed = Number.parseInt(match[1], 10);
    if (Number.isFinite(parsed)) return parsed;
  }

  const dateSuggestion = proposal?.suggestions.find((s) => s.field === 'date')?.proposedValue;
  if (dateSuggestion) {
    const propMatch = dateSuggestion.match(/\b(1[4-9]\d{2}|20\d{2})\b/);
    if (propMatch) {
      const parsed = Number.parseInt(propMatch[1], 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }

  return null;
}

/**
 * Picks the cleanest Spanish display capitalization among equivalent series variants
 * (e.g. prefers "Los juegos del hambre" over "Los Juegos Del Hambre").
 */
export function pickUnifiedSeriesTitle(variants: string[]): string {
  const unique = Array.from(new Set(variants.map((v) => v.trim()).filter(Boolean)));
  if (unique.length === 0) return '';
  if (unique.length === 1) return unique[0];

  const scoreVariant = (value: string): number => {
    let score = 0;
    const words = value.split(/\s+/);
    // Prefer strings with Spanish accents when equivalent
    if (/[áéíóúüñ]/i.test(value)) score += 6;
    // Penalize ALL CAPS
    const letters = value.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '');
    if (letters.length > 3 && letters === letters.toUpperCase()) score -= 20;
    // Penalize capitalizing minor Spanish connectors ("Del", "De", "Los", "Las", "En") mid-title
    let capitalizedMinorCount = 0;
    for (let i = 1; i < words.length; i += 1) {
      const w = words[i];
      const lower = w.toLowerCase();
      if (SPANISH_MINOR_WORDS.has(lower)) {
        if (w[0] === w[0].toUpperCase()) {
          capitalizedMinorCount += 1;
        } else {
          score += 3;
        }
      }
    }
    score -= capitalizedMinorCount * 5;
    // Slight preference for Spanish sentence case over Title Case of common nouns
    const midLowercaseWords = words
      .slice(1)
      .filter((w) => w.length > 3 && w === w.toLowerCase()).length;
    score += midLowercaseWords;
    return score;
  };

  return [...unique].sort((a, b) => scoreVariant(b) - scoreVariant(a))[0];
}

/**
 * Applies clean unified Spanish capitalization to a series name when unifying or bulk-assigning
 * while preserving proper nouns/acronyms already typed carefully by the user if not over-capitalized.
 */
export function normalizeSeriesCapitalization(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  const words = clean.split(' ');
  const isAllCaps =
    clean.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '').length > 3 &&
    clean === clean.toUpperCase();

  // Check if user/EPUB used English-style Title Case on Spanish connectors ("Los Juegos Del Hambre")
  const hasCapitalizedSpanishConnectors = words.slice(1).some((w) => {
    const lower = w.toLowerCase();
    return SPANISH_MINOR_WORDS.has(lower) && w[0] === w[0].toUpperCase();
  });

  if (!isAllCaps && !hasCapitalizedSpanishConnectors) {
    return clean;
  }

  return words
    .map((word, idx) => {
      const lower = word.toLowerCase();
      if (idx === 0) {
        return lower.charAt(0).toUpperCase() + lower.slice(1);
      }
      if (SPANISH_MINOR_WORDS.has(lower)) {
        return lower;
      }
      if (isAllCaps) {
        return lower;
      }
      return word;
    })
    .join(' ');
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
 * Extracts explicit saga name & volume index from common Spanish/English EPUB titles & filenames:
 * - "El Señor de los Anillos 01 - La Comunidad del Anillo"
 * - "Harry Potter 2 - La cámara secreta"
 * - "La piedra filosofal [Harry Potter #1]"
 * - "Balada de pájaros cantores y serpientes (Precuela de Los juegos del hambre)" -> 0.5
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

  // Pattern 0: Explicit prequel marker ("Precuela de Los juegos del hambre" / "(Los juegos del hambre - Precuela)")
  const prequelOf = text.match(
    /(?:precuela|prequel)\s+(?:de|a|of|to)\s+(?:la\s+(?:trilog[íi]a|saga|serie)\s+)?([^[\]()\-–—:,]{3,70}?)(?:\s*[\])]|\s*$)/i
  );
  if (prequelOf) {
    const candidateSeries = cleanInferredSeriesName(prequelOf[1]);
    if (candidateSeries.length >= 3) {
      return { series: candidateSeries, seriesIndex: '0.5' };
    }
  }
  const bracketPrequel = text.match(
    /[[(]\s*([^[\]()\-–—:]{3,70}?)\s*[-–—:,]\s*(?:precuela|prequel)\s*[\])]/i
  );
  if (bracketPrequel) {
    const candidateSeries = cleanInferredSeriesName(bracketPrequel[1]);
    if (candidateSeries.length >= 3) {
      return { series: candidateSeries, seriesIndex: '0.5' };
    }
  }

  // Pattern 1: Bracketed or parenthesized saga + number: "Título [Harry Potter #1]" or "(Los juegos del hambre 1)"
  const bracketed = text.match(
    /[[(]\s*([^[\]()]{3,70}?)\s*(?:,\s*)?(?:#|n[°º.]?\s*|libro\s+|tomo\s+|vol\.?\s*|volumen\s+|parte\s+|book\s+)?(\d{1,3}(?:[.,]\d)?|[ivx]{1,4})\s*[\])]/i
  );
  if (bracketed) {
    const candidateSeries = cleanInferredSeriesName(bracketed[1]);
    const idx = cleanIndexString(bracketed[2]);
    if (
      candidateSeries.length >= 3 &&
      !/^(?:epub|v|ver|ed|edicion|esp|es|spa)$/i.test(candidateSeries)
    ) {
      return { series: candidateSeries, seriesIndex: idx };
    }
  }

  // Pattern 2: "Saga, Libro 2 - Título" or "Saga 01 - Título"
  const prefixNumbered = text.match(
    /^([^-\u2013\u2014:|]{3,70}?)\s*(?:,|\s+)?(?:libro|tomo|vol\.?|volumen|parte|book|#)?\s*(\d{1,2}(?:[.,]\d)?)\s*(?:[-–—:|]\s+.+)$/i
  );
  if (prefixNumbered) {
    const candidateSeries = cleanInferredSeriesName(prefixNumbered[1]);
    const idx = cleanIndexString(prefixNumbered[2]);
    const numVal = parseNumericIndex(idx);
    if (candidateSeries.length >= 3 && numVal !== null && numVal <= 50) {
      return { series: candidateSeries, seriesIndex: idx };
    }
  }

  // Pattern 3: "Saga - 01 - Título"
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
    const fromTitle = !draftIndex ? extractSeriesFromText(draft?.title || book.title) : null;
    const fromFile = !draftIndex && !fromTitle?.seriesIndex ? extractSeriesFromText(book.fileName) : null;
    const explicitIndex =
      draftIndex ||
      fromTitle?.seriesIndex ||
      fromFile?.seriesIndex ||
      proposal?.detectedSeriesIndex ||
      null;

    return {
      series: draftSeries,
      seriesIndex: explicitIndex,
      source: draftIndex ? 'draft' : explicitIndex ? (proposal?.detectedSeriesIndex === explicitIndex ? 'proposal' : 'pattern') : 'draft',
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

  const baseName = book.fileName.replace(/\.epub$/i, '');
  const parts = baseName.split(/\s+-\s+/);
  const candidateFileText =
    parts.length >= 3 &&
    book.authorDisplay &&
    normalizeGroupKey(parts[0]) === normalizeGroupKey(book.authorDisplay)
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

function getEffectiveNumericIndex(
  book: EpubBook,
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal>
): number | null {
  const draft = draftsById[book.id];
  const explicitDraftIndex = parseNumericIndex(draft?.seriesIndex);
  if (explicitDraftIndex !== null) return explicitDraftIndex;

  // Also check verified proposal index (from explicit subtitle or Wikidata P1545)
  const proposalIndex = parseNumericIndex(proposalsById[book.id]?.detectedSeriesIndex);
  if (proposalIndex !== null) return proposalIndex;

  return null;
}

/**
 * Separates mixed books into distinct saga blocks without EVER sorting unindexed saga books
 * alphabetically. Only marks a saga block as "Ordenado automáticamente · Listo para revisión final"
 * when EVERY book in the block has a verified numeric index without collisions.
 */
export function groupAndOrderBooks(
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal> = {},
  blockSortModes: Record<string, BlockSortMode> = {}
): BookBlock[] {
  const originalOrder = new Map<string, number>();
  books.forEach((b, idx) => originalOrder.set(b.id, idx));

  const sagaMap = new Map<
    string,
    { rawVariants: string[]; books: EpubBook[] }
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
        existing.rawVariants.push(seriesName);
      } else {
        sagaMap.set(key, { rawVariants: [seriesName], books: [book] });
      }
    } else {
      standalone.push(book);
    }
  }

  const sagaBlocks: BookBlock[] = Array.from(sagaMap.entries())
    .map(([key, group]) => {
      const blockId = `saga:${key}`;
      const displayTitle = pickUnifiedSeriesTitle(group.rawVariants);
      const uniqueRawVariants = new Set(group.rawVariants.map((v) => v.trim()));
      const hasInconsistentSeriesCasing = uniqueRawVariants.size > 1;
      const sortMode: BlockSortMode = blockSortModes[blockId] ?? 'index';

      // Inspect verified indices & publish years for all books in this block
      const numericIndices = group.books.map((b) =>
        getEffectiveNumericIndex(b, draftsById, proposalsById)
      );
      const publishYears = group.books.map((b) =>
        extractBookPublishYear(b, draftsById[b.id], proposalsById[b.id])
      );

      const allHaveValidIndex =
        group.books.length > 0 && numericIndices.every((idx) => idx !== null);
      const uniqueNumericIndices = new Set(numericIndices.filter((idx): idx is number => idx !== null));
      const hasDuplicateIndices =
        uniqueNumericIndices.size < numericIndices.filter((idx) => idx !== null).length;

      const hasPublishYears = publishYears.some((y) => y !== null);

      const ordered = [...group.books];
      if (sortMode === 'index') {
        ordered.sort((a, b) => {
          const numA = getEffectiveNumericIndex(a, draftsById, proposalsById);
          const numB = getEffectiveNumericIndex(b, draftsById, proposalsById);
          if (numA !== null && numB !== null && numA !== numB) {
            return numA - numB;
          }
          if (numA !== null && numB === null) return -1;
          if (numA === null && numB !== null) return 1;
          // STRICT RULE: NEVER fall back to alphabetical title sorting! Preserve manual/original order.
          return (originalOrder.get(a.id) ?? 0) - (originalOrder.get(b.id) ?? 0);
        });
      } else if (sortMode === 'publishYear') {
        ordered.sort((a, b) => {
          const yearA = extractBookPublishYear(a, draftsById[a.id], proposalsById[a.id]);
          const yearB = extractBookPublishYear(b, draftsById[b.id], proposalsById[b.id]);
          if (yearA !== null && yearB !== null && yearA !== yearB) {
            return yearA - yearB;
          }
          if (yearA !== null && yearB === null) return -1;
          if (yearA === null && yearB !== null) return 1;
          return (originalOrder.get(a.id) ?? 0) - (originalOrder.get(b.id) ?? 0);
        });
      } else {
        // 'manual': keep exact user order (drag & drop / up-down arrows)
        ordered.sort(
          (a, b) => (originalOrder.get(a.id) ?? 0) - (originalOrder.get(b.id) ?? 0)
        );
      }

      const authorSet = new Set<string>();
      let approvedCount = 0;
      for (const b of ordered) {
        const draft = draftsById[b.id];
        const author = (draft?.author || b.authorDisplay || '').trim();
        if (author) authorSet.add(author);
        if (draft?.approved) approvedCount += 1;
      }

      // Only confirmed if EVERY book has a real verified numeric index without collisions AND we are not on unconfirmed publish-year suggestion
      let orderStatus: BlockOrderStatus = 'unconfirmed';
      let autoOrderedLabel = 'Orden sin confirmar — revisar índices';

      if (allHaveValidIndex && !hasDuplicateIndices && sortMode !== 'publishYear') {
        orderStatus = 'confirmed';
        autoOrderedLabel = 'Ordenado automáticamente · Listo para revisión final';
      } else if (sortMode === 'publishYear' && hasPublishYears) {
        orderStatus = 'publishYearSuggested';
        autoOrderedLabel =
          'Orden sin confirmar — sugerido por año de publicación (revisar índices)';
      } else if (hasDuplicateIndices) {
        orderStatus = 'unconfirmed';
        autoOrderedLabel = 'Orden sin confirmar — índices repetidos, revisar numeración';
      }

      return {
        id: blockId,
        kind: 'saga' as const,
        title: displayTitle,
        authors: Array.from(authorSet),
        books: ordered,
        sortMode,
        orderStatus,
        autoOrderedLabel,
        isAutoOrdered: orderStatus === 'confirmed',
        hasInconsistentSeriesCasing,
        hasPublishYears,
        approvedCount,
        allApproved: ordered.length > 0 && approvedCount === ordered.length,
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title, 'es', { sensitivity: 'base' }));

  if (standalone.length > 0) {
    const authorSet = new Set<string>();
    let approvedCount = 0;
    const hasPublishYears = standalone.some(
      (b) => extractBookPublishYear(b, draftsById[b.id], proposalsById[b.id]) !== null
    );
    for (const b of standalone) {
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
      books: standalone,
      sortMode: blockSortModes.standalone ?? 'manual',
      orderStatus: 'confirmed',
      autoOrderedLabel: 'Libros sin saga asignada',
      isAutoOrdered: false,
      hasInconsistentSeriesCasing: false,
      hasPublishYears,
      approvedCount,
      allApproved: standalone.length > 0 && approvedCount === standalone.length,
    });
  }

  return sagaBlocks;
}

/**
 * Populates missing explicit series/seriesIndex ONLY from real explicit patterns or Wikidata/subtitle
 * proposals (NEVER inventing 1, 2, 3 alphabetically!) and groups books cleanly.
 */
export function autoOrganizeBooksAndDrafts(
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal> = {},
  blockSortModes: Record<string, BlockSortMode> = {}
): {
  orderedBooks: EpubBook[];
  draftsById: Record<string, BookDraft>;
  sagaCount: number;
  unconfirmedSagaCount: number;
} {
  const nextDrafts: Record<string, BookDraft> = { ...draftsById };

  for (const book of books) {
    const draft = nextDrafts[book.id];
    if (!draft) continue;
    const inferred = inferSeriesFromBook(book, draft, proposalsById[book.id]);
    const needsSeries = !draft.series.trim() && Boolean(inferred.series);
    // Only fill seriesIndex if explicitly detected from filename/title/Wikidata — NEVER invented
    const needsIndex = !draft.seriesIndex.trim() && Boolean(inferred.seriesIndex);
    if (needsSeries || needsIndex) {
      nextDrafts[book.id] = {
        ...draft,
        series: needsSeries && inferred.series ? inferred.series : draft.series,
        seriesIndex: needsIndex && inferred.seriesIndex ? inferred.seriesIndex : draft.seriesIndex,
      };
    }
  }

  const blocks = groupAndOrderBooks(books, nextDrafts, proposalsById, blockSortModes);
  const orderedBooks = blocks.flatMap((block) => block.books);
  const sagaBlocks = blocks.filter((b) => b.kind === 'saga');
  const sagaCount = sagaBlocks.length;
  const unconfirmedSagaCount = sagaBlocks.filter((b) => b.orderStatus !== 'confirmed').length;

  return { orderedBooks, draftsById: nextDrafts, sagaCount, unconfirmedSagaCount };
}

/**
 * Applies a unified exact series name to all books in a block so variants like
 * "Los Juegos Del Hambre" and "Los juegos del hambre" become identical.
 */
export function unifyBlockSeriesName(
  draftsById: Record<string, BookDraft>,
  blockIds: string[],
  unifiedSeriesName: string
): Record<string, BookDraft> {
  const cleanName = unifiedSeriesName.trim();
  if (!cleanName || blockIds.length === 0) return draftsById;

  const next: Record<string, BookDraft> = { ...draftsById };
  for (const id of blockIds) {
    const current = next[id];
    if (!current) continue;
    next[id] = {
      ...current,
      series: cleanName,
    };
  }
  return next;
}

/**
 * Re-numbers books in a block strictly following their current manual order (after drag or ↑/↓).
 * Supports either sequential integer numbering (startAt: 1 -> 1, 2, 3...) OR custom comma-separated
 * sequence (e.g. "0.1, 0.5, 1, 2, 3" for sagas with prequels).
 */
export function renumberBlockByCurrentOrder(
  orderedBlockIds: string[],
  draftsById: Record<string, BookDraft>,
  options: { startAt?: number; customIndices?: string[] } = {}
): Record<string, BookDraft> {
  if (orderedBlockIds.length === 0) return draftsById;
  const next: Record<string, BookDraft> = { ...draftsById };

  const custom = (options.customIndices ?? [])
    .map((val) => val.trim().replace(',', '.'))
    .filter(Boolean);

  if (custom.length > 0) {
    let lastNumeric = 0;
    orderedBlockIds.forEach((id, idx) => {
      const current = next[id];
      if (!current) return;
      let assigned = custom[idx];
      if (!assigned) {
        lastNumeric = Math.floor(lastNumeric) + 1;
        assigned = String(lastNumeric);
      } else {
        const parsed = parseNumericIndex(assigned);
        if (parsed !== null) lastNumeric = parsed;
      }
      next[id] = {
        ...current,
        seriesIndex: assigned,
      };
    });
    return next;
  }

  const startAt =
    typeof options.startAt === 'number' && Number.isFinite(options.startAt) && options.startAt >= 0
      ? Math.floor(options.startAt)
      : 1;

  orderedBlockIds.forEach((id, idx) => {
    const current = next[id];
    if (!current) return;
    next[id] = {
      ...current,
      seriesIndex: String(startAt + idx),
    };
  });

  return next;
}

function cleanTitleForDuplicateMatch(raw: string): string {
  return raw
    .replace(/\.epub$/i, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*(?:epub|lectulandia|epublibre|libro|tomo|vol\.?|#|precuela|prequel|\d)[^)]*\)/gi, ' ')
    .replace(/\s*[-–—:,]\s*(?:libro|tomo|vol\.?|volumen|parte|#)\s*\d+(?:[.,]\d+)?\s*$/i, '')
    .replace(/\s+#\d+(?:[.,]\d+)?\s*$/i, '')
    .trim();
}

function formatDuplicateFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Detects possible duplicates across the entire session (even when books fall into different
 * blocks, e.g. "Ditritos" vs. "Los juegos del hambre") by matching normalized title + author.
 */
export function detectDuplicateBooks(
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal> = {}
): Record<string, DuplicateBookInfo> {
  const groups = new Map<string, Array<{ book: EpubBook; blockName: string }>>();

  for (const book of books) {
    const draft = draftsById[book.id];
    const titleRaw = cleanTitleForDuplicateMatch(draft?.title || book.title || book.fileName);
    const authorRaw = draft?.author || book.authorDisplay || '';

    const titleKey = normalizeGroupKey(titleRaw);
    const authorKey = normalizeGroupKey(authorRaw);
    if (!titleKey) continue;

    const groupKey = `${titleKey}::${authorKey}`;
    const inferred = inferSeriesFromBook(book, draft, proposalsById[book.id]);
    const blockName = inferred.series?.trim() || 'Libros independientes';

    const list = groups.get(groupKey);
    if (list) {
      list.push({ book, blockName });
    } else {
      groups.set(groupKey, [{ book, blockName }]);
    }
  }

  const result: Record<string, DuplicateBookInfo> = {};

  for (const [groupKey, entries] of groups.entries()) {
    if (entries.length < 2) continue;

    for (const entry of entries) {
      const draft = draftsById[entry.book.id];
      const selectedCover = draft?.selectedCover;
      const width = selectedCover ? selectedCover.width : entry.book.cover?.width ?? null;
      const height = selectedCover ? selectedCover.height : entry.book.cover?.height ?? null;
      const coverSummary =
        width && height
          ? `${width} × ${height}`
          : selectedCover || entry.book.cover
            ? 'Portada presente'
            : 'Sin portada';

      const peers = entries.filter((e) => e.book.id !== entry.book.id);
      const otherBlocks = Array.from(
        new Set(
          peers
            .map((p) => p.blockName)
            .filter((name) => normalizeGroupKey(name) !== normalizeGroupKey(entry.blockName))
        )
      );

      result[entry.book.id] = {
        groupKey,
        count: entries.length,
        peerIds: peers.map((p) => p.book.id),
        coverSummary,
        fileSizeLabel: formatDuplicateFileSize(entry.book.fileSizeBytes),
        otherBlocks,
      };
    }
  }

  return result;
}
