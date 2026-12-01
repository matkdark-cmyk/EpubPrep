import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import {
  analyzeDuplicateBooks,
  normalizeCanonicalText,
  resolveCanonicalWorkIdentity,
} from '../../src/lib/duplicateDetector.ts';
import {
  inferSeriesFromBook,
  normalizeSeriesCapitalization,
  parseNumericIndex,
} from '../../src/lib/seriesGrouping.ts';
import type {
  BookDraft,
  BookNormalizationProposal,
  DuplicateQuarantineConfig,
  EpubBook,
  SeriesCleanupDiscardItem,
  SeriesCleanupExecuteRequest,
  SeriesCleanupExecuteResult,
  SeriesCleanupFailedFile,
  SeriesCleanupKeepItem,
  SeriesCleanupMovedFile,
  SeriesCleanupPlan,
} from '../../src/types/epub.ts';
import {
  autoOptimizeBooksBatch,
  cleanSpanishBookTitle,
  selectBestCoverForBook,
} from '../normalizer/autoOptimizer.ts';
import {
  buildSagaDuplicatesDirName,
  safeMoveFile,
  safeTrashFile,
  type SafeMoveFileOptions,
} from '../utils/safeFileOps.ts';

const SERIES_QUERY_SYNONYMS: ReadonlyArray<{ terms: string[]; canonicalSeries: string }> = [
  {
    terms: ['juego de tronos', 'game of thrones', 'cancion de hielo y fuego', 'cdhyf', 'asoiaf'],
    canonicalSeries: 'Canción de hielo y fuego',
  },
  {
    terms: ['senor de los anillos', 'lord of the rings', 'esdla'],
    canonicalSeries: 'El señor de los anillos',
  },
  {
    terms: ['harry potter', 'piedra filosofal'],
    canonicalSeries: 'Harry Potter',
  },
  {
    terms: ['juegos del hambre', 'hunger games'],
    canonicalSeries: 'Los juegos del hambre',
  },
  {
    terms: ['nacidos de la bruma', 'mistborn', 'imperio final'],
    canonicalSeries: 'Nacidos de la bruma',
  },
  {
    terms: ['archivo de las tormentas', 'stormlight archive', 'camino de los reyes'],
    canonicalSeries: 'El archivo de las tormentas',
  },
  {
    terms: ['cronica del asesino de reyes', 'nombre del viento'],
    canonicalSeries: 'Crónica del asesino de reyes',
  },
];

function resolveSeriesSynonym(rawQuery?: string): string {
  const norm = normalizeCanonicalText(rawQuery ?? '');
  if (!norm) return '';
  for (const entry of SERIES_QUERY_SYNONYMS) {
    if (entry.terms.some((t) => norm.includes(t) || t.includes(norm))) {
      return entry.canonicalSeries;
    }
  }
  return '';
}

function matchesSeriesScope(
  book: EpubBook,
  draft: BookDraft | undefined,
  proposal: BookNormalizationProposal | undefined,
  requestedSeries: string
): boolean {
  const normQuery = normalizeCanonicalText(requestedSeries);
  if (!normQuery || normQuery === 'all' || normQuery === 'todas' || normQuery === 'todos') {
    return true;
  }

  const synonymSeries = resolveSeriesSynonym(requestedSeries);
  const normSynonym = normalizeCanonicalText(synonymSeries);
  const identity = resolveCanonicalWorkIdentity(book, draft, proposal);
  const inferred = inferSeriesFromBook(book, draft, proposal);

  const haystack = [
    draft?.series,
    book.series,
    proposal?.detectedSeries,
    inferred.series,
    identity.canonicalSeries,
    draft?.title,
    book.title,
    book.fileName,
    identity.canonicalLabel,
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => normalizeCanonicalText(v));

  for (const item of haystack) {
    if (item === normQuery || item.includes(normQuery) || normQuery.includes(item)) {
      return true;
    }
    if (normSynonym && (item === normSynonym || item.includes(normSynonym))) {
      return true;
    }
  }

  return false;
}

function determineDisplaySeriesName(
  requestedSeries: string | undefined,
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal>
): string {
  const canonicalFromQuery = resolveSeriesSynonym(requestedSeries);
  if (canonicalFromQuery) return canonicalFromQuery;

  const counts = new Map<string, { label: string; count: number }>();
  for (const book of books) {
    const idn = resolveCanonicalWorkIdentity(book, draftsById[book.id], proposalsById[book.id]);
    const inferred = inferSeriesFromBook(book, draftsById[book.id], proposalsById[book.id]);
    const candidate =
      idn.canonicalSeries ||
      draftsById[book.id]?.series?.trim() ||
      proposalsById[book.id]?.detectedSeries?.trim() ||
      inferred.series?.trim() ||
      '';
    if (!candidate) continue;
    const key = normalizeCanonicalText(candidate);
    const prev = counts.get(key);
    if (prev) {
      prev.count += 1;
    } else {
      counts.set(key, { label: normalizeSeriesCapitalization(candidate), count: 1 });
    }
  }

  const top = Array.from(counts.values()).sort((a, b) => b.count - a.count)[0];
  if (top) return top.label;

  if (requestedSeries?.trim() && !/^(all|todas|todos)$/i.test(requestedSeries.trim())) {
    return normalizeSeriesCapitalization(requestedSeries.trim());
  }

  return 'Saga';
}

export interface AnalyzeSeriesCleanupInput {
  seriesName?: string;
  orderMode?: 'publication' | 'chronological';
  books: EpubBook[];
  draftsById: Record<string, BookDraft>;
  proposalsById: Record<string, BookNormalizationProposal>;
  quarantineConfig?: DuplicateQuarantineConfig;
}

/**
 * Pure read-only analyzer: builds a structured SeriesCleanupPlan without touching disk.
 * - Identifies duplicates (same canonical work across editions, covers, wrong tomo numbers, ES/EN titles)
 * - Identifies damaged/malformed copies
 * - Distinguishes legitimate split volumes (Part I vs Part II)
 * - Runs auto-optimization on kept copies so clean titles, canonical indices (1, 2, 3...), and best covers are ready
 */
export async function analyzeSeriesCleanup(
  input: AnalyzeSeriesCleanupInput
): Promise<SeriesCleanupPlan> {
  const orderMode = input.orderMode === 'chronological' ? 'chronological' : 'publication';
  const requested = input.seriesName?.trim() ?? '';

  let targetBooks = requested
    ? input.books.filter((b) =>
        matchesSeriesScope(b, input.draftsById[b.id], input.proposalsById[b.id], requested)
      )
    : [...input.books];

  // If a requested series filter matched nothing but the table has books, fall back to all loaded books
  if (targetBooks.length === 0 && input.books.length > 0) {
    targetBooks = [...input.books];
  }

  const resolvedSeriesName = determineDisplaySeriesName(
    requested,
    targetBooks,
    input.draftsById,
    input.proposalsById
  );

  const dupReport = analyzeDuplicateBooks(targetBooks, input.draftsById, input.proposalsById);

  const discardById = new Map<string, SeriesCleanupDiscardItem>();
  const keepMetaById = new Map<
    string,
    { groupKey: string | null; keepReason?: string }
  >();

  for (const group of dupReport.groups) {
    const keepBook = group.recommendedKeep;
    const keepDraft = input.draftsById[keepBook.id];
    const keepIdn = dupReport.identitiesById[keepBook.id];
    const keepTitle =
      cleanSpanishBookTitle(keepDraft?.title || keepBook.title || keepIdn.canonicalLabel) ||
      keepIdn.canonicalLabel;

    keepMetaById.set(keepBook.id, {
      groupKey: group.groupKey,
      keepReason: group.keepQuality.strengths.slice(0, 2).join(' · ') || 'Mejor copia del grupo',
    });

    for (const drop of group.recommendedDiscards) {
      const dropDraft = input.draftsById[drop.book.id];
      const dropIdn = dupReport.identitiesById[drop.book.id];
      discardById.set(drop.book.id, {
        bookId: drop.book.id,
        fileName: drop.book.fileName,
        filePath: drop.book.filePath,
        title: dropDraft?.title || drop.book.title || drop.book.fileName,
        author: dropDraft?.author || drop.book.authorDisplay || '',
        series: dropDraft?.series ?? drop.book.series ?? null,
        seriesIndex: dropDraft?.seriesIndex ?? drop.book.seriesIndex ?? null,
        canonicalKey: dropIdn.baseWorkKey,
        groupKey: group.groupKey,
        duplicateOfBookId: keepBook.id,
        duplicateOfTitle: keepTitle,
        reason: drop.reason,
        isDamaged: drop.isDamaged,
        coverSummary: drop.quality.coverSummary,
        fileSizeKb: drop.quality.fileSizeKb,
        qualityScore: drop.quality.score,
      });
    }
  }

  // Standalone damaged copies (not paired with a healthy copy) are also proposed as discard candidates
  for (const damaged of dupReport.damagedSingles) {
    if (discardById.has(damaged.book.id)) continue;
    const dropDraft = input.draftsById[damaged.book.id];
    const dropIdn = dupReport.identitiesById[damaged.book.id];
    discardById.set(damaged.book.id, {
      bookId: damaged.book.id,
      fileName: damaged.book.fileName,
      filePath: damaged.book.filePath,
      title: dropDraft?.title || damaged.book.title || damaged.book.fileName,
      author: dropDraft?.author || damaged.book.authorDisplay || '',
      series: dropDraft?.series ?? damaged.book.series ?? null,
      seriesIndex: dropDraft?.seriesIndex ?? damaged.book.seriesIndex ?? null,
      canonicalKey: dropIdn.baseWorkKey,
      groupKey: null,
      duplicateOfBookId: null,
      duplicateOfTitle: null,
      reason: damaged.reason,
      isDamaged: true,
      coverSummary: damaged.quality.coverSummary,
      fileSizeKb: damaged.quality.fileSizeKb,
      qualityScore: damaged.quality.score,
    });
  }

  const keptBooks = targetBooks.filter((b) => !discardById.has(b.id));

  // Pre-seed drafts for kept books with canonical ES series/title/index hints when known
  const seededDrafts: Record<string, BookDraft> = { ...input.draftsById };
  for (const book of keptBooks) {
    const existing = seededDrafts[book.id];
    const idn = dupReport.identitiesById[book.id];
    if (!existing) continue;

    const nextSeries =
      idn.canonicalSeries ||
      existing.series.trim() ||
      (targetBooks.length > 1 && resolvedSeriesName !== 'Saga' ? resolvedSeriesName : '');

    // Replace broken/English/noisy titles using canonical Spanish label when matched
    let nextTitle = existing.title.trim() || book.title;
    if (idn.canonicalSeries && idn.canonicalLabel) {
      nextTitle = idn.canonicalLabel;
    } else {
      nextTitle = cleanSpanishBookTitle(nextTitle);
    }

    const nextIndex = idn.canonicalIndex || existing.seriesIndex.trim() || book.seriesIndex || '';

    seededDrafts[book.id] = {
      ...existing,
      title: nextTitle,
      series: nextSeries,
      seriesIndex: nextIndex,
    };
  }

  // Run deterministic auto-optimizer on the kept copies (no recursive AI call)
  const optimized = await autoOptimizeBooksBatch({
    scope: 'all',
    orderMode,
    useAiIfConfigured: false,
    books: keptBooks,
    draftsById: seededDrafts,
    proposalsById: input.proposalsById,
  });

  // Sort kept items strictly by canonical seriesIndex (numeric), then optimized order
  const optOrderPos = new Map(optimized.orderedBookIds.map((id, idx) => [id, idx]));
  const sortedKeptBooks = [...keptBooks].sort((a, b) => {
    const idxA = parseNumericIndex(optimized.updatedDraftsById[a.id]?.seriesIndex ?? a.seriesIndex);
    const idxB = parseNumericIndex(optimized.updatedDraftsById[b.id]?.seriesIndex ?? b.seriesIndex);
    if (idxA !== null && idxB !== null && idxA !== idxB) {
      return idxA - idxB;
    }
    if (idxA !== null && idxB === null) return -1;
    if (idxA === null && idxB !== null) return 1;
    return (optOrderPos.get(a.id) ?? 999) - (optOrderPos.get(b.id) ?? 999);
  });

  const keepItems: SeriesCleanupKeepItem[] = sortedKeptBooks.map((book, position) => {
    const draft = optimized.updatedDraftsById[book.id] ?? seededDrafts[book.id];
    const idn = dupReport.identitiesById[book.id];
    const evalInfo = dupReport.evaluationsById[book.id];
    const coverDecision = selectBestCoverForBook(book, draft, input.proposalsById[book.id]);
    const finalCover =
      coverDecision.shouldReplace && coverDecision.selectedCover
        ? coverDecision.selectedCover
        : draft?.selectedCover ?? null;

    if (draft && finalCover && finalCover !== draft.selectedCover) {
      optimized.updatedDraftsById[book.id] = {
        ...draft,
        selectedCover: finalCover,
      };
    }

    const finalSeries =
      draft?.series?.trim() ||
      idn.canonicalSeries ||
      (resolvedSeriesName !== 'Saga' ? resolvedSeriesName : '');
    const finalIndex =
      draft?.seriesIndex?.trim() ||
      idn.canonicalIndex ||
      (finalSeries ? String(position + 1) : '');

    if (draft && finalSeries && !draft.seriesIndex.trim() && finalIndex) {
      optimized.updatedDraftsById[book.id] = {
        ...optimized.updatedDraftsById[book.id],
        series: finalSeries,
        seriesIndex: finalIndex,
      };
    }

    const coverSummary =
      finalCover?.width && finalCover?.height
        ? `${finalCover.width} × ${finalCover.height}`
        : evalInfo?.coverSummary ?? 'Sin portada';

    return {
      bookId: book.id,
      fileName: book.fileName,
      filePath: book.filePath,
      originalTitle: book.title || book.fileName,
      cleanTitle:
        optimized.updatedDraftsById[book.id]?.title?.trim() ||
        book.title ||
        idn.canonicalLabel,
      author:
        optimized.updatedDraftsById[book.id]?.author?.trim() ||
        book.authorDisplay ||
        'Autor desconocido',
      series: finalSeries,
      seriesIndex: finalIndex,
      canonicalKey: idn.baseWorkKey,
      groupKey: keepMetaById.get(book.id)?.groupKey ?? null,
      coverSummary,
      fileSizeKb: evalInfo?.fileSizeKb ?? Math.max(1, Math.round(book.fileSizeBytes / 1024)),
      qualityScore: evalInfo?.score ?? 0,
      selectedCover: finalCover,
      keepReason: keepMetaById.get(book.id)?.keepReason,
    };
  });

  const discardItems = Array.from(discardById.values());
  const orderedBookIds = keepItems.map((item) => item.bookId);

  // Build only the updated drafts for the kept books so we never overwrite unrelated books
  const scopedUpdatedDrafts: Record<string, BookDraft> = {};
  for (const item of keepItems) {
    const updatedDraft = optimized.updatedDraftsById[item.bookId];
    if (updatedDraft) {
      scopedUpdatedDrafts[item.bookId] = updatedDraft;
    }
  }

  const suggestedDestinationMode = input.quarantineConfig?.mode ?? 'folder';
  const suggestedBaseDir = input.quarantineConfig?.baseDir?.trim() ?? '';

  return {
    planId: `cleanup_${crypto.randomUUID().slice(0, 12)}`,
    seriesName: resolvedSeriesName,
    sagaFolderName: buildSagaDuplicatesDirName(resolvedSeriesName),
    orderMode,
    keepItems,
    discardItems,
    splitVolumeWarnings: dupReport.splitVolumeWarnings,
    orderedBookIds,
    updatedDraftsById: scopedUpdatedDrafts,
    suggestedDestinationMode,
    suggestedBaseDir,
    confirmationQuestion:
      discardItems.length > 0
        ? '¿Quieres mover los duplicados y ordenar la saga en su orden correspondiente?'
        : 'No encontré copias duplicadas en esta saga. ¿Quieres aplicar el orden canónico y las mejores portadas?',
    createdAt: new Date().toISOString(),
  };
}

export interface ExecuteSeriesCleanupDeps {
  trashItemFn?: (targetPath: string) => Promise<void>;
  moveOptions?: SafeMoveFileOptions;
  defaultBaseDir?: string;
}

/**
 * Executes a user-confirmed series cleanup on disk:
 * - Strictly blocks execution if confirmedByUser !== true.
 * - Mode 'folder': moves duplicates into `<baseDir>/<Sanitized Saga> duplicados/` with collision-free suffixes and EXDEV fallback.
 * - Mode 'trash': sends duplicates to OS Recycle Bin via `shell.trashItem` (NEVER direct fs.unlink).
 */
export async function executeSeriesCleanupOnDisk(
  request: SeriesCleanupExecuteRequest,
  deps: ExecuteSeriesCleanupDeps = {}
): Promise<SeriesCleanupExecuteResult> {
  if (request.confirmedByUser !== true) {
    return {
      ok: false,
      planId: request.planId,
      seriesName: request.seriesName,
      destinationMode: request.destinationMode,
      orderedCount: 0,
      discardedCount: 0,
      discardedBookIds: [],
      discardedFilePaths: [],
      movedFiles: [],
      failedFiles: [],
      summary: 'Ejecución bloqueada: se requiere confirmación explícita del usuario antes de mover o apartar archivos.',
      error: 'CONFIRMATION_REQUIRED',
    };
  }

  const movedFiles: SeriesCleanupMovedFile[] = [];
  const failedFiles: SeriesCleanupFailedFile[] = [];
  const discardedBookIds: string[] = [];
  const discardedFilePaths: string[] = [];

  const mode = request.destinationMode === 'trash' ? 'trash' : 'folder';
  const sagaFolderName = buildSagaDuplicatesDirName(request.seriesName);
  let targetFolderPath: string | undefined;

  if (request.discardBooks.length > 0 && mode === 'folder') {
    const resolvedBase = (request.baseDir ?? deps.defaultBaseDir ?? '').trim();
    if (!resolvedBase) {
      return {
        ok: false,
        planId: request.planId,
        seriesName: request.seriesName,
        destinationMode: mode,
        orderedCount: request.keepBookIds.length,
        discardedCount: 0,
        discardedBookIds: [],
        discardedFilePaths: [],
        movedFiles: [],
        failedFiles: [],
        summary:
          'Antes de mover duplicados a carpeta debes seleccionar una carpeta base de duplicados (en la tarjeta o en Ajustes → Rutas).',
        error: 'MISSING_BASE_DIR',
      };
    }
    targetFolderPath = path.join(path.resolve(resolvedBase), sagaFolderName);
  }

  for (const item of request.discardBooks) {
    const rawPath = item.filePath?.trim();
    if (!rawPath) {
      discardedBookIds.push(item.bookId);
      continue;
    }

    if (!fsSync.existsSync(rawPath)) {
      // File already gone or virtual browser preview path: remove cleanly from session without crashing
      discardedBookIds.push(item.bookId);
      discardedFilePaths.push(rawPath);
      continue;
    }

    try {
      if (mode === 'trash') {
        if (!deps.trashItemFn) {
          throw new Error(
            'El envío seguro a la Papelera (shell.trashItem) no está disponible en este entorno.'
          );
        }
        await safeTrashFile(rawPath, deps.trashItemFn);
        movedFiles.push({
          bookId: item.bookId,
          fileName: item.fileName,
          sourcePath: rawPath,
          action: 'sent_to_trash',
        });
        discardedBookIds.push(item.bookId);
        discardedFilePaths.push(rawPath);
      } else {
        const moveRes = await safeMoveFile(rawPath, targetFolderPath!, deps.moveOptions);
        movedFiles.push({
          bookId: item.bookId,
          fileName: item.fileName,
          sourcePath: rawPath,
          destinationPath: moveRes.destinationPath,
          action: 'moved_to_folder',
          usedCrossDeviceFallback: moveRes.usedCrossDeviceFallback,
        });
        discardedBookIds.push(item.bookId);
        discardedFilePaths.push(rawPath);
        if (moveRes.destinationPath) {
          discardedFilePaths.push(moveRes.destinationPath);
        }
      }
    } catch (error) {
      failedFiles.push({
        bookId: item.bookId,
        fileName: item.fileName,
        sourcePath: rawPath,
        error: error instanceof Error ? error.message : 'No se pudo mover el archivo.',
      });
    }
  }

  const orderedCount = request.keepBookIds.length;
  const discardedCount = discardedBookIds.length;
  const ok = failedFiles.length === 0;

  let summary: string;
  if (discardedCount === 0 && failedFiles.length === 0) {
    summary = `Listo: se ordenaron ${orderedCount} ${orderedCount === 1 ? 'libro' : 'libros'} de «${request.seriesName}» sin archivos duplicados que mover.`;
  } else if (mode === 'trash') {
    summary = `Listo: ${orderedCount} ${orderedCount === 1 ? 'libro ordenado' : 'libros ordenados'} en «${request.seriesName}» y ${discardedCount} ${discardedCount === 1 ? 'duplicado enviado' : 'duplicados enviados'} de forma segura a la Papelera de reciclaje.${failedFiles.length > 0 ? ` (${failedFiles.length} archivo(s) no se pudieron mover.)` : ''}`;
  } else {
    summary = `Listo: ${orderedCount} ${orderedCount === 1 ? 'libro ordenado' : 'libros ordenados'} en «${request.seriesName}» y ${discardedCount} ${discardedCount === 1 ? 'duplicado apartado' : 'duplicados apartados'} en «${targetFolderPath}».${failedFiles.length > 0 ? ` (${failedFiles.length} archivo(s) no se pudieron mover.)` : ''}`;
  }

  return {
    ok,
    planId: request.planId,
    seriesName: request.seriesName,
    destinationMode: mode,
    targetFolderPath,
    orderedCount,
    discardedCount,
    discardedBookIds,
    discardedFilePaths,
    movedFiles,
    failedFiles,
    summary,
    error: failedFiles.length > 0 ? failedFiles[0].error : undefined,
  };
}
