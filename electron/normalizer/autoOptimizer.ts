import {
  extractBookPublishYear,
  groupAndOrderBooks,
  normalizeGroupKey,
  normalizeSeriesCapitalization,
  parseNumericIndex,
} from '../../src/lib/seriesGrouping.ts';
import type {
  AutoOptimizeBookChange,
  AutoOptimizeRequest,
  AutoOptimizeResult,
  BookDraft,
  BookNormalizationProposal,
  CoverQualityScore,
  EpubBook,
  ProviderCoverCandidate,
  ProviderName,
  SelectedCoverDraft,
} from '../../src/types/epub.ts';
import {
  completeWithAiProvider,
  isAiProviderConfigured,
  type ProviderAdapterOptions,
} from '../ai/providerAdapter.ts';
import type { DecryptedAiConfig } from '../ai/secretStore.ts';

export interface CoverScoreInput {
  source: ProviderName | 'original' | 'local';
  width: number | null;
  height: number | null;
  sizeBytes?: number | null;
}

const SOURCE_PRIORITY_BONUS: Record<CoverScoreInput['source'], number> = {
  appleBooks: 18,
  googleBooks: 12,
  openLibrary: 7,
  wikidata: 4,
  original: 3,
  local: 14,
};

const SPANISH_LOWERCASE_CONNECTORS = new Set([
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
  'lo',
  'los',
  'o',
  'para',
  'por',
  'sin',
  'sobre',
  'su',
  'sus',
  'u',
  'un',
  'una',
  'unas',
  'unos',
  'y',
]);

// Common literary nouns that are often over-capitalized in Spanish English-style Title Case
// ("Los Juegos Del Hambre" -> "Los juegos del hambre", "El Imperio Final" -> "El imperio final")
// while leaving proper names (Harry, Potter, Katniss, Narnia, Tolkien, Dune, Hogwarts, etc.) intact.
const SPANISH_COMMON_TITLE_NOUNS = new Set([
  'amanecer',
  'anillo',
  'anillos',
  'arena',
  'armas',
  'balada',
  'batalla',
  'bestia',
  'bosque',
  'bruma',
  'caballero',
  'cáliz',
  'caliz',
  'cámara',
  'camara',
  'camino',
  'canción',
  'cancion',
  'cantores',
  'casa',
  'castillo',
  'cenizas',
  'cielo',
  'ciudad',
  'comunidad',
  'corona',
  'cosecha',
  'crímenes',
  'crimenes',
  'crónica',
  'cronica',
  'crónicas',
  'cronicas',
  'cura',
  'dama',
  'desierto',
  'destino',
  'día',
  'dia',
  'dioses',
  'dragón',
  'dragon',
  'dragones',
  'ejército',
  'ejercito',
  'enemigo',
  'era',
  'espada',
  'espejo',
  'estrellas',
  'fénix',
  'fenix',
  'filosofal',
  'final',
  'fuego',
  'guerra',
  'hambre',
  'héroe',
  'heroe',
  'hielo',
  'hija',
  'hijo',
  'hijos',
  'historia',
  'hombre',
  'imperio',
  'invierno',
  'invisible',
  'isla',
  'juego',
  'juegos',
  'laberinto',
  'leyenda',
  'libro',
  'llamas',
  'luz',
  'magia',
  'mago',
  'mar',
  'misterio',
  'molino',
  'monstruo',
  'muerte',
  'mundo',
  'nacidos',
  'niebla',
  'noche',
  'nombre',
  'orden',
  'oro',
  'oscuridad',
  'pájaros',
  'pajaros',
  'palabras',
  'piedra',
  'pozo',
  'príncipe',
  'principe',
  'prisionero',
  'profecía',
  'profecia',
  'reina',
  'reino',
  'reliquias',
  'retorno',
  'rey',
  'reyes',
  'rosa',
  'sangre',
  'secreta',
  'secreto',
  'secretos',
  'señor',
  'senor',
  'serpientes',
  'silencio',
  'sombra',
  'sombras',
  'sueño',
  'sueños',
  'temor',
  'tiempo',
  'tierra',
  'tormenta',
  'torre',
  'torres',
  'trono',
  'tronos',
  'último',
  'ultimo',
  'viento',
  'voz',
]);

function isRomanNumeral(word: string): boolean {
  return /^(?:I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)$/i.test(word);
}

/**
 * Cleans over-capitalized Spanish book titles (ALL CAPS or English-style Title Case like
 * "Los Juegos Del Hambre" -> "Los juegos del hambre") while preserving proper nouns,
 * roman numerals, and already cleanly cased Spanish titles.
 */
export function cleanSpanishBookTitle(rawTitle: string): string {
  const clean = rawTitle.replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  const lettersOnly = clean.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, '');
  const isAllCaps = lettersOnly.length > 3 && lettersOnly === lettersOnly.toUpperCase();

  const tokens = clean.split(' ');
  // Detect English-style Title Case (either capitalized Spanish connectors or almost every word capitalized)
  const capitalizedCount = tokens.filter((t) => /^[A-ZÁÉÍÓÚÜÑ]/.test(t)).length;
  const hasCapitalizedConnector = tokens.slice(1).some((token) => {
    const bare = token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
    return (
      bare.length > 0 &&
      /^[A-ZÁÉÍÓÚÜÑ]/.test(bare) &&
      SPANISH_LOWERCASE_CONNECTORS.has(bare.toLowerCase())
    );
  });
  const looksTitleCased =
    tokens.length >= 3 &&
    (hasCapitalizedConnector || capitalizedCount / tokens.length >= 0.75);

  if (!isAllCaps && !looksTitleCased) {
    return clean;
  }

  let afterColonOrDash = false;
  return tokens
    .map((token, idx) => {
      const match = token.match(/^([^\p{L}\d]*)([\p{L}\d'-]+)([^\p{L}\d]*)$/u);
      const endsBreak = /[:.?!—–-]$/.test(token);

      if (!match) {
        afterColonOrDash = endsBreak;
        return token;
      }

      const [, prefix, core, suffix] = match;
      const lower = core.toLowerCase();
      const shouldCapitalizeStart = idx === 0 || afterColonOrDash;
      afterColonOrDash = endsBreak;

      if (isRomanNumeral(core)) {
        return `${prefix}${core.toUpperCase()}${suffix}`;
      }

      if (shouldCapitalizeStart) {
        return `${prefix}${lower.charAt(0).toUpperCase() + lower.slice(1)}${suffix}`;
      }

      if (SPANISH_LOWERCASE_CONNECTORS.has(lower)) {
        return `${prefix}${lower}${suffix}`;
      }

      if (SPANISH_COMMON_TITLE_NOUNS.has(lower)) {
        return `${prefix}${lower}${suffix}`;
      }

      // If original was ALL CAPS and not a known minor/common word, convert to Title Case so
      // proper names ("HARRY POTTER") stay nicely capitalized ("Harry Potter") instead of lowercase.
      if (isAllCaps) {
        return `${prefix}${lower.charAt(0).toUpperCase() + lower.slice(1)}${suffix}`;
      }

      // Preserve proper nouns or domain-specific capitalized names ("Harry", "Potter", "Narnia", "Katniss")
      return token;
    })
    .join(' ');
}

/**
 * Evaluates a cover (original EPUB cover or external HD candidate) by resolution,
 * book aspect ratio (0.60–0.74), file size (>= 40 KB), and provider quality priority.
 */
export function scoreCoverCandidate(input: CoverScoreInput): CoverQualityScore {
  const width = typeof input.width === 'number' && input.width > 0 ? input.width : null;
  const height = typeof input.height === 'number' && input.height > 0 ? input.height : null;
  const sizeBytes =
    typeof input.sizeBytes === 'number' && input.sizeBytes > 0 ? input.sizeBytes : null;
  const reasons: string[] = [];

  let score = SOURCE_PRIORITY_BONUS[input.source] ?? 0;
  let aspectRatio: number | null = null;
  let isIdealProportion = false;

  if (width && height) {
    aspectRatio = Number((width / height).toFixed(3));

    // Resolution scoring (rewards HD 900x1350..1600x2400; penalizes < 600px)
    if (width >= 900 && width <= 1650 && height >= 1350 && height <= 2500) {
      score += 55;
      reasons.push(`Resolución HD ideal (${width}×${height})`);
    } else if (height >= 1000 && width >= 650) {
      score += 44;
      reasons.push(`Alta resolución (${width}×${height})`);
    } else if (height >= 750 && width >= 480) {
      score += 24;
      reasons.push(`Resolución media (${width}×${height})`);
    } else if (height < 600 || width < 400) {
      score -= 35;
      reasons.push(`Baja resolución (${width}×${height})`);
    } else {
      score += 10;
    }

    // Standard vertical book aspect ratio (0.60 .. 0.74)
    if (aspectRatio >= 0.6 && aspectRatio <= 0.74) {
      score += 25;
      isIdealProportion = true;
      reasons.push('Proporción vertical estándar de libro');
    } else if (aspectRatio >= 0.55 && aspectRatio <= 0.8) {
      score += 8;
    } else if (aspectRatio >= 0.95) {
      score -= 40;
      reasons.push('Proporción cuadrada u horizontal penalizada');
    } else {
      score -= 18;
      reasons.push('Proporción fuera de rango estándar');
    }
  } else {
    score -= 15;
    reasons.push('Dimensiones desconocidas');
  }

  // Minimum file size evaluation (when known, e.g. original EPUB cover or downloaded asset)
  if (sizeBytes !== null) {
    const kb = Math.round(sizeBytes / 1024);
    if (sizeBytes >= 40 * 1024 && sizeBytes <= 4 * 1024 * 1024) {
      score += 14;
      reasons.push(`Peso adecuado (${kb} KB)`);
    } else if (sizeBytes < 20 * 1024) {
      score -= 22;
      reasons.push(`Muy comprimida (${kb} KB)`);
    } else if (sizeBytes < 40 * 1024) {
      score -= 8;
      reasons.push(`Peso ligero (${kb} KB)`);
    }
  }

  // Anti-degradation protection for high-res well-proportioned original EPUB covers
  const isProtectedOriginal =
    input.source === 'original' &&
    height !== null &&
    height >= 950 &&
    isIdealProportion &&
    (sizeBytes === null || sizeBytes >= 40 * 1024);

  return {
    score,
    width,
    height,
    sizeBytes,
    aspectRatio,
    isIdealProportion,
    isProtectedOriginal,
    reasons,
  };
}

/**
 * Selects the best HD cover for a book while strictly enforcing the anti-degradation rule:
 * never replace an original cover >= 950px with good book proportion by a lower-quality candidate.
 */
export function selectBestCoverForBook(
  book: EpubBook,
  draft: BookDraft | undefined,
  proposal: BookNormalizationProposal | undefined
): { shouldReplace: boolean; candidate?: ProviderCoverCandidate; selectedCover?: SelectedCoverDraft; reason: string } {
  const candidates = proposal?.coverCandidates ?? [];
  if (candidates.length === 0) {
    return { shouldReplace: false, reason: 'Sin candidatas externas disponibles.' };
  }

  const currentCover = draft?.selectedCover;
  const currentScore = currentCover
    ? scoreCoverCandidate({
        source: currentCover.source === 'local' ? 'local' : currentCover.source,
        width: currentCover.width,
        height: currentCover.height,
        sizeBytes: currentCover.sizeBytes ?? null,
      })
    : book.cover
      ? scoreCoverCandidate({
          source: 'original',
          width: book.cover.width,
          height: book.cover.height,
          sizeBytes: book.cover.sizeBytes,
        })
      : {
          score: -100,
          width: null,
          height: null,
          sizeBytes: null,
          aspectRatio: null,
          isIdealProportion: false,
          isProtectedOriginal: false,
          reasons: ['Sin portada original'],
        };

  const scoredCandidates = candidates
    .map((candidate) => ({
      candidate,
      evalResult: scoreCoverCandidate({
        source: candidate.provider,
        width: candidate.width,
        height: candidate.height,
      }),
    }))
    .sort((a, b) => b.evalResult.score - a.evalResult.score);

  const best = scoredCandidates[0];
  if (!best) {
    return { shouldReplace: false, reason: 'Sin candidatas válidas.' };
  }

  // Anti-degradation rule: never downgrade a >= 950px original cover with valid book aspect ratio
  if (currentScore.isProtectedOriginal) {
    const origPixels = (currentScore.width ?? 0) * (currentScore.height ?? 0);
    const candPixels = (best.evalResult.width ?? 0) * (best.evalResult.height ?? 0);
    const strictlyHigherRes = candPixels > origPixels * 1.15 && (best.evalResult.height ?? 0) > (currentScore.height ?? 0);
    if (!strictlyHigherRes || !best.evalResult.isIdealProportion || best.evalResult.score <= currentScore.score + 10) {
      return {
        shouldReplace: false,
        reason: `Portada original protegida (${currentScore.width}×${currentScore.height}) por regla anti-degradación.`,
      };
    }
  }

  // Require meaningful quality improvement over existing cover
  if (best.evalResult.score <= currentScore.score + 8) {
    return {
      shouldReplace: false,
      reason: 'La portada actual ya tiene calidad equivalente o superior.',
    };
  }

  // Never replace with a low-res (< 600px) or bad-ratio candidate if book already has a cover
  if (book.cover && ((best.evalResult.height ?? 0) < 600 || (best.evalResult.aspectRatio ?? 0) >= 0.95)) {
    return {
      shouldReplace: false,
      reason: 'Candidata descartada por baja resolución o proporción inadecuada.',
    };
  }

  const selectedCover: SelectedCoverDraft = {
    source: best.candidate.provider,
    previewUrl: best.candidate.url,
    remoteUrl: best.candidate.url,
    width: best.candidate.width,
    height: best.candidate.height,
    label: best.candidate.label,
  };

  return {
    shouldReplace: true,
    candidate: best.candidate,
    selectedCover,
    reason: `Portada mejorada a ${best.candidate.label}${best.candidate.width && best.candidate.height ? ` (${best.candidate.width}×${best.candidate.height})` : ''}.`,
  };
}

interface AiDisambiguationResponse {
  books?: Array<{
    bookId?: string;
    canonicalTitleEs?: string;
    seriesIndex?: string | number | null;
    confidence?: number;
  }>;
}

async function resolveAmbiguousSagaWithAi(
  seriesName: string,
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  orderMode: 'publication' | 'chronological',
  aiConfig: DecryptedAiConfig,
  adapterOptions?: ProviderAdapterOptions
): Promise<Map<string, { canonicalTitleEs?: string; seriesIndex?: string }>> {
  const result = new Map<string, { canonicalTitleEs?: string; seriesIndex?: string }>();
  if (!isAiProviderConfigured(aiConfig) || books.length === 0) return result;

  const payload = books.map((b) => ({
    bookId: b.id,
    title: draftsById[b.id]?.title || b.title,
    author: draftsById[b.id]?.author || b.authorDisplay,
    currentSeriesIndex: draftsById[b.id]?.seriesIndex || b.seriesIndex || null,
    date: draftsById[b.id]?.date || b.date || null,
  }));

  const prompt = [
    `Saga: "${seriesName}". Modo de orden solicitado: ${orderMode === 'chronological' ? 'cronológico interno de la historia (precuelas como 0.5 o 0)' : 'orden oficial de publicación (1, 2, 3...)'}.`,
    'Devuelve EXCLUSIVAMENTE JSON válido con la forma:',
    '{"books":[{"bookId":"...","canonicalTitleEs":"Título canónico limpio en español","seriesIndex":"1","confidence":0.95}]}',
    'REGLAS: NO inventes índices alfabéticos. Si no estás seguro del orden real de un libro, pon seriesIndex: null y confidence: 0.2.',
    `Libros: ${JSON.stringify(payload)}`,
  ].join('\n');

  try {
    const completion = await completeWithAiProvider(
      aiConfig,
      {
        systemPrompt:
          'Eres un catalogador bibliográfico experto en sagas en español. Responde exclusivamente JSON válido.',
        messages: [{ role: 'user', content: prompt }],
        jsonMode: true,
        maxTokens: 900,
      },
      adapterOptions
    );

    const raw = completion.text.trim();
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const parsed = JSON.parse(fenced ? fenced[1].trim() : raw) as AiDisambiguationResponse;

    for (const item of parsed.books ?? []) {
      if (!item?.bookId || typeof item.bookId !== 'string') continue;
      if (typeof item.confidence === 'number' && item.confidence < 0.65) continue;

      const idxStr =
        item.seriesIndex !== null && item.seriesIndex !== undefined
          ? String(item.seriesIndex).trim()
          : '';
      const validIdx = parseNumericIndex(idxStr) !== null ? idxStr : undefined;
      const cleanTitle =
        typeof item.canonicalTitleEs === 'string' && item.canonicalTitleEs.trim().length > 0
          ? item.canonicalTitleEs.trim()
          : undefined;

      if (validIdx || cleanTitle) {
        result.set(item.bookId, { canonicalTitleEs: cleanTitle, seriesIndex: validIdx });
      }
    }
  } catch {
    // Graceful degradation: local deterministic optimizer remains authoritative if AI fails
  }

  return result;
}

/**
 * One-click batch or single-saga Auto-Optimizer (works 100% offline/without AI and
 * optionally consults configured AI in structured JSON only when a saga order is unconfirmed).
 */
export async function autoOptimizeBooksBatch(
  request: AutoOptimizeRequest,
  options: {
    aiConfig?: DecryptedAiConfig | null;
    adapterOptions?: ProviderAdapterOptions;
  } = {}
): Promise<AutoOptimizeResult> {
  const { books, proposalsById } = request;
  const orderMode = request.orderMode ?? 'publication';
  const targetSeriesKey =
    request.scope === 'series' && request.seriesName
      ? normalizeGroupKey(request.seriesName)
      : null;

  const updatedDraftsById: Record<string, BookDraft> = {};
  for (const book of books) {
    const existing = request.draftsById[book.id];
    updatedDraftsById[book.id] = existing
      ? { ...existing }
      : {
          bookId: book.id,
          title: book.title,
          author: book.authorDisplay,
          series: book.series ?? '',
          seriesIndex: book.seriesIndex ?? '',
          publisher: book.publisher,
          date: book.date,
          isbn: book.isbn,
          language: book.language,
          description: book.description,
          selectedCover: null,
          approved: false,
        };
  }

  // Group books first to understand saga blocks, unified casing, and unconfirmed order status
  const initialBlocks = groupAndOrderBooks(books, updatedDraftsById, proposalsById, {});

  const targetBlocks = initialBlocks.filter((block) => {
    if (!targetSeriesKey) return true;
    return block.kind === 'saga' && normalizeGroupKey(block.title) === targetSeriesKey;
  });

  const targetBookIds = new Set<string>();
  for (const block of targetBlocks) {
    for (const book of block.books) {
      targetBookIds.add(book.id);
    }
  }

  const changesByBookId = new Map<string, AutoOptimizeBookChange>();
  const ensureChangeRecord = (book: EpubBook): AutoOptimizeBookChange => {
    const existing = changesByBookId.get(book.id);
    if (existing) return existing;
    const d = updatedDraftsById[book.id];
    const rec: AutoOptimizeBookChange = {
      bookId: book.id,
      titleBefore: d.title,
      titleAfter: d.title,
      seriesBefore: d.series,
      seriesAfter: d.series,
      seriesIndexBefore: d.seriesIndex,
      seriesIndexAfter: d.seriesIndex,
      coverChanged: false,
      reasons: [],
    };
    changesByBookId.set(book.id, rec);
    return rec;
  };

  let titlesCleanedCount = 0;
  let seriesUnifiedCount = 0;
  let coversUpgradedCount = 0;
  let orderedCount = 0;
  let usedAi = false;

  // 1. Unify series casing & clean Spanish title capitalization + evaluate best HD covers
  for (const block of targetBlocks) {
    const cleanUnifiedSeries =
      block.kind === 'saga' ? normalizeSeriesCapitalization(block.title) : '';

    for (const book of block.books) {
      const draft = updatedDraftsById[book.id];
      const proposal = proposalsById[book.id];
      const change = ensureChangeRecord(book);

      // Clean Spanish title capitalization
      const cleanedTitle = cleanSpanishBookTitle(draft.title);
      if (cleanedTitle && cleanedTitle !== draft.title) {
        draft.title = cleanedTitle;
        change.titleAfter = cleanedTitle;
        change.reasons.push('Mayúsculas limpiadas en español');
        titlesCleanedCount += 1;
      }

      // Unify saga casing across the block
      if (block.kind === 'saga' && cleanUnifiedSeries && draft.series.trim() !== cleanUnifiedSeries) {
        draft.series = cleanUnifiedSeries;
        change.seriesAfter = cleanUnifiedSeries;
        change.reasons.push(`Serie unificada como «${cleanUnifiedSeries}»`);
        seriesUnifiedCount += 1;
      }

      // Apply verified external index suggestion (Wikidata/OpenLibrary/pattern) if draft has no index yet
      if (!draft.seriesIndex.trim()) {
        const verifiedIndexSugg = proposal?.suggestions.find(
          (s) => s.field === 'seriesIndex' && s.proposedValue.trim().length > 0
        );
        if (verifiedIndexSugg && parseNumericIndex(verifiedIndexSugg.proposedValue) !== null) {
          draft.seriesIndex = verifiedIndexSugg.proposedValue.trim();
          change.seriesIndexAfter = draft.seriesIndex;
          change.reasons.push(`Índice verificado aplicado (#${draft.seriesIndex})`);
        }
      }

      // Intelligent HD cover selection with anti-degradation guard
      const coverDecision = selectBestCoverForBook(book, draft, proposal);
      if (coverDecision.shouldReplace && coverDecision.selectedCover) {
        draft.selectedCover = coverDecision.selectedCover;
        change.coverChanged = true;
        change.coverLabel = coverDecision.selectedCover.label;
        change.selectedCover = coverDecision.selectedCover;
        change.reasons.push(coverDecision.reason);
        coversUpgradedCount += 1;
      }
    }

    // 2. Real saga ordering hierarchy (verified index -> first publication year; NEVER alphabetical)
    if (block.kind === 'saga' && block.books.length > 1) {
      const stillMissingIndex = block.books.some(
        (b) => parseNumericIndex(updatedDraftsById[b.id].seriesIndex) === null
      );

      // Optional AI structured JSON fallback ONLY if configured and saga order is still unconfirmed
      if (
        stillMissingIndex &&
        request.useAiIfConfigured !== false &&
        options.aiConfig &&
        isAiProviderConfigured(options.aiConfig)
      ) {
        const aiResolved = await resolveAmbiguousSagaWithAi(
          cleanUnifiedSeries || block.title,
          block.books,
          updatedDraftsById,
          orderMode,
          options.aiConfig,
          options.adapterOptions
        );
        if (aiResolved.size > 0) {
          usedAi = true;
          for (const book of block.books) {
            const match = aiResolved.get(book.id);
            if (!match) continue;
            const draft = updatedDraftsById[book.id];
            const change = ensureChangeRecord(book);
            if (match.seriesIndex && !draft.seriesIndex.trim()) {
              draft.seriesIndex = match.seriesIndex;
              change.seriesIndexAfter = match.seriesIndex;
              change.reasons.push(`Orden oficial resuelto por IA (#${match.seriesIndex})`);
            }
            if (match.canonicalTitleEs && match.canonicalTitleEs !== draft.title) {
              draft.title = match.canonicalTitleEs;
              change.titleAfter = match.canonicalTitleEs;
              change.reasons.push('Título canónico sugerido por IA');
              titlesCleanedCount += 1;
            }
          }
        }
      }

      // If all books in the saga now have verified indices OR all have real publication years, count as ordered
      const allHaveVerifiedIndex = block.books.every(
        (b) => parseNumericIndex(updatedDraftsById[b.id].seriesIndex) !== null
      );
      const allHaveRealPublishYear = block.books.every(
        (b) => extractBookPublishYear(b, updatedDraftsById[b.id], proposalsById[b.id]) !== null
      );

      if (allHaveVerifiedIndex) {
        orderedCount += block.books.length;
      } else if (allHaveRealPublishYear) {
        // Assign publication-year order cleanly ONLY because real years exist (never alphabetical!)
        const sortedByYear = [...block.books].sort((a, b) => {
          const yearA = extractBookPublishYear(a, updatedDraftsById[a.id], proposalsById[a.id]) ?? 9999;
          const yearB = extractBookPublishYear(b, updatedDraftsById[b.id], proposalsById[b.id]) ?? 9999;
          return yearA - yearB;
        });
        sortedByYear.forEach((book, idx) => {
          const draft = updatedDraftsById[book.id];
          if (!draft.seriesIndex.trim()) {
            draft.seriesIndex = String(idx + 1);
            const change = ensureChangeRecord(book);
            change.seriesIndexAfter = draft.seriesIndex;
            const yr = extractBookPublishYear(book, draft, proposalsById[book.id]);
            change.reasons.push(`Ordenado por año de publicación (${yr})`);
          }
        });
        orderedCount += block.books.length;
      }
      // NOTE: If neither verified indices nor real publication years exist, we STRICTLY DO NOT
      // invent alphabetical 1, 2, 3 indices! The block stays in "Orden sin confirmar".
    }
  }

  // Recompute final grouped visual order using the updated drafts
  const finalBlocks = groupAndOrderBooks(books, updatedDraftsById, proposalsById, {});
  const orderedBookIds = finalBlocks.flatMap((block) => block.books.map((b) => b.id));

  const changes = Array.from(changesByBookId.values()).filter(
    (c) =>
      c.reasons.length > 0 ||
      c.titleBefore !== c.titleAfter ||
      c.seriesBefore !== c.seriesAfter ||
      c.seriesIndexBefore !== c.seriesIndexAfter ||
      c.coverChanged
  );

  // Build concise human-readable Spanish summary
  const summaryParts: string[] = [];
  if (orderedCount > 0) {
    summaryParts.push(`${orderedCount} ${orderedCount === 1 ? 'libro ordenado' : 'libros ordenados'}`);
  }
  if (coversUpgradedCount > 0) {
    summaryParts.push(
      `${coversUpgradedCount} ${coversUpgradedCount === 1 ? 'portada mejorada a HD' : 'portadas mejoradas a HD'}`
    );
  }
  if (titlesCleanedCount > 0) {
    summaryParts.push(
      `${titlesCleanedCount} ${titlesCleanedCount === 1 ? 'título limpiado' : 'títulos limpiados'}`
    );
  }
  if (seriesUnifiedCount > 0) {
    summaryParts.push(
      `${seriesUnifiedCount} ${seriesUnifiedCount === 1 ? 'serie unificada' : 'series unificadas'}`
    );
  }

  const summary =
    summaryParts.length > 0
      ? `${summaryParts.join(', ')}${usedAi ? ' (con apoyo de IA)' : ''}.`
      : targetBookIds.size > 0
        ? 'No se requirieron cambios: las portadas y metadatos evaluados ya están en su mejor estado disponible.'
        : 'No se encontraron libros en el alcance seleccionado.';

  return {
    scope: request.scope,
    seriesName: request.seriesName,
    orderedBookIds,
    updatedDraftsById,
    changes,
    stats: {
      orderedCount,
      coversUpgradedCount,
      titlesCleanedCount,
      seriesUnifiedCount,
    },
    usedAi,
    summary,
  };
}
