import path from 'node:path';
import { normalizeCanonicalText } from '../../src/lib/duplicateDetector.ts';
import { isBookEditedInWorkbench } from '../../src/lib/reviewHelpers.ts';
import {
  detectDuplicateBooks,
  extractBookPublishYear,
} from '../../src/lib/seriesGrouping.ts';
import type {
  AiAppliedToolAction,
  AiMetadataUpdateItem,
  AiPendingConfirmation,
  BookDraft,
  BookNormalizationProposal,
  CatalogSourceItem,
  ClearCompletedWorkbenchResult,
  DuplicateDestinationMode,
  DuplicateQuarantineConfig,
  EpubBook,
  LibraryBookSummaryItem,
  LocalLibraryAccessConfig,
  ScanLocalLibraryResult,
  SearchCatalogSourcesResult,
  SearchSourceConfig,
  SelectedCoverDraft,
  SeriesCleanupExecuteRequest,
  SeriesCleanupExecuteResult,
  SeriesCleanupPlan,
  WorkbenchCleanupPlan,
} from '../../src/types/epub.ts';
import {
  autoOptimizeBooksBatch,
  scoreCoverCandidate,
  selectBestCoverForBook,
} from '../normalizer/autoOptimizer.ts';
import { isPathInsideDirectory } from '../utils/safeFileOps.ts';
import {
  crossReferenceCatalogWithLocal,
  scanLocalLibrary,
  searchCatalogSources,
} from './catalogAndLocalScanner.ts';
import type {
  ProviderAdapterOptions,
  UnifiedToolCall,
  UnifiedToolDefinition,
} from './providerAdapter.ts';
import type { DecryptedAiConfig } from './secretStore.ts';
import {
  analyzeSeriesCleanup,
  executeSeriesCleanupOnDisk,
} from './seriesCleanupEngine.ts';
import {
  clearCompletedFromWorkbench,
  PersistentCollectionStore,
  previewWorkbenchCleanup,
} from './workbenchCollectionStore.ts';

export {
  analyzeSeriesCleanup,
  clearCompletedFromWorkbench,
  crossReferenceCatalogWithLocal,
  executeSeriesCleanupOnDisk,
  PersistentCollectionStore,
  previewWorkbenchCleanup,
  scanLocalLibrary,
  searchCatalogSources,
};

/**
 * Tool catalog exposed exclusively in 'librarian' mode.
 * Safe reversible table mutations run directly into UI drafts;
 * destructive or filesystem/NAS tools (discard_duplicates, prepare_nas_export)
 * ALWAYS return a 1-click confirmation card before touching session removal or disk/SMB.
 */
export const LIBRARY_TOOL_DEFINITIONS: UnifiedToolDefinition[] = [
  {
    name: 'auto_optimize_books',
    description:
      'Auto-ordena sagas por índice real/año de publicación (nunca alfabético), limpia mayúsculas en español y selecciona las mejores portadas HD respetando la regla anti-degradación.',
    parameters: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['all', 'series'],
          description: 'Alcance: "all" para toda la mesa o "series" para una saga específica.',
        },
        seriesName: {
          type: 'string',
          description: 'Nombre de la saga cuando scope es "series".',
        },
        orderMode: {
          type: 'string',
          enum: ['publication', 'chronological'],
          description: 'Orden oficial de publicación o cronológico interno.',
        },
      },
      required: ['scope'],
    },
  },
  {
    name: 'update_books_metadata',
    description:
      'Actualiza de forma reversible título, autor, serie o índice de uno o varios libros en la mesa de edición.',
    parameters: {
      type: 'object',
      properties: {
        updates: {
          type: 'array',
          description: 'Lista de cambios por bookId.',
          items: {
            type: 'object',
            description: 'Campos a actualizar para un libro.',
            properties: {
              bookId: { type: 'string', description: 'ID del libro en la mesa.' },
              title: { type: 'string', description: 'Nuevo título limpio en español.' },
              author: { type: 'string', description: 'Nuevo autor normalizado.' },
              series: { type: 'string', description: 'Nombre unificado de la saga.' },
              seriesIndex: { type: 'string', description: 'Número de tomo real (ej. "1", "0.5").' },
            },
            required: ['bookId'],
          },
        },
      },
      required: ['updates'],
    },
  },
  {
    name: 'select_best_covers',
    description:
      'Evalúa y selecciona la mejor portada HD disponible para los libros indicados (o todos si no se especifican bookIds), protegiendo portadas originales >= 950px.',
    parameters: {
      type: 'object',
      properties: {
        bookIds: {
          type: 'array',
          description: 'Lista opcional de bookId; si se omite evalúa toda la tabla.',
          items: { type: 'string', description: 'ID del libro.' },
        },
      },
    },
  },
  {
    name: 'analyze_series_cleanup',
    description:
      'Analiza una saga (o toda la mesa) SIN tocar el disco: detecta duplicados por obra canónica (distinta edición, portada, tomo mal numerado o ES/EN), identifica copias dañadas, separa volúmenes partidos legítimos y prepara un plan estructurado de libros conservados ordenados + duplicados a apartar para pedir confirmación en 1 paso.',
    parameters: {
      type: 'object',
      properties: {
        seriesName: {
          type: 'string',
          description: 'Nombre de la saga a limpiar y ordenar (opcional; omite o usa "all" para analizar toda la mesa).',
        },
        orderMode: {
          type: 'string',
          enum: ['publication', 'chronological'],
          description: 'Orden oficial de publicación (por defecto) o cronológico interno.',
        },
      },
    },
  },
  {
    name: 'execute_series_cleanup',
    description:
      'Ejecuta el plan de limpieza y orden de saga previamente mostrado por analyze_series_cleanup. SOLO se ejecuta si el usuario ya confirmó explícitamente.',
    parameters: {
      type: 'object',
      properties: {
        planId: {
          type: 'string',
          description: 'ID del plan pendiente previamente propuesto al usuario.',
        },
        destinationMode: {
          type: 'string',
          enum: ['folder', 'trash'],
          description: 'Destino de duplicados: "folder" (carpeta <Saga> duplicados) o "trash" (Papelera).',
        },
      },
    },
  },
  {
    name: 'discard_duplicates',
    description:
      'Detecta copias duplicadas en la sesión por obra canónica y calidad, eligiendo la mejor copia y generando una tarjeta interactiva de confirmación antes de apartar los duplicados.',
    parameters: {
      type: 'object',
      properties: {
        strategy: {
          type: 'string',
          enum: ['keep_best_quality'],
          description: 'Estrategia de conservación de mejor calidad.',
        },
        seriesName: {
          type: 'string',
          description: 'Saga opcional sobre la que acotar el análisis.',
        },
      },
      required: ['strategy'],
    },
  },
  {
    name: 'prepare_nas_export',
    description:
      'Prepara el lote de exportación al NAS (Calibre-Web Automated) generando SIEMPRE una tarjeta de confirmación en 1 clic antes de escribir en disco o enviar por SMB.',
    parameters: {
      type: 'object',
      properties: {
        bookIds: {
          type: 'array',
          description: 'IDs de libros a exportar; si se omite usa los aprobados o todos.',
          items: { type: 'string', description: 'ID del libro.' },
        },
        destinationPath: {
          type: 'string',
          description: 'Ruta destino opcional; si se omite usa la ruta NAS configurada en Ajustes.',
        },
      },
    },
  },
  {
    name: 'search_catalog_sources',
    description:
      'Consulta en solo lectura las fuentes de búsqueda activas en Ajustes (Kobo Store, Apple Books, Google Books, Open Library y Wikidata) para obtener el listado oficial de una saga, autor o libro, año, resolución de portada y enlaces de referencia https:// (no descarga .epub). Funciona incluso con 0 libros en la mesa.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Nombre de la saga, autor o título a buscar.',
        },
        type: {
          type: 'string',
          enum: ['series', 'author', 'title'],
          description: 'Tipo de consulta: "series", "author" o "title".',
        },
        maxResults: {
          type: 'number',
          description: 'Máximo de resultados a devolver (opcional, por defecto 15).',
        },
      },
      required: ['query', 'type'],
    },
  },
  {
    name: 'scan_local_library',
    description:
      'Revisa en modo estrictamente de solo lectura la carpeta de biblioteca o índice SQLite (.db) vinculado localmente (y el registro persistente de colección en userData) para detectar qué libros de una saga o autor ya posee el usuario o ya fueron editados y exportados al NAS. Respeta siempre la compuerta de permisos en el proceso principal; nunca modifica, mueve ni borra archivos. Funciona incluso con 0 libros en la mesa.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Nombre de la saga o título a buscar en la biblioteca local.',
        },
        author: {
          type: 'string',
          description: 'Autor opcional para afinar las coincidencias.',
        },
        oneTimeApproved: {
          type: 'boolean',
          description: 'Solo lectura puntual; únicamente surte efecto si el usuario lo aprobó explícitamente en la interfaz.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'preview_workbench_cleanup',
    description:
      'Clasifica los libros de la mesa de trabajo sin modificar archivos ni borrar nada en disco: separa cuáles ya fueron editados y exportados al NAS (isEdited === true && exportedToNas === true, listos para salir de la mesa) frente a cuáles siguen en edición o pendientes de exportar al NAS (permanecen en la mesa).',
    parameters: {
      type: 'object',
      properties: {
        seriesName: {
          type: 'string',
          description: 'Filtro opcional de saga; si se omite evalúa toda la mesa.',
        },
      },
    },
  },
  {
    name: 'clear_completed_from_workbench',
    description:
      'Retira de la sesión activa de la mesa únicamente los libros completados (isEdited === true && exportedToNas === true) tras guardar su ficha persistente en userData (edited: true, inNas: true). JAMÁS borra archivos en disco ni en el NAS. Bloqueado si confirmed !== true.',
    parameters: {
      type: 'object',
      properties: {
        confirmed: {
          type: 'boolean',
          description: 'Confirmación explícita obligatoria (true) para proceder.',
        },
        seriesName: {
          type: 'string',
          description: 'Filtro opcional de saga.',
        },
      },
      required: ['confirmed'],
    },
  },
];

/**
 * Builds a lightweight privacy-safe JSON summary of the current workspace table for 'librarian' mode.
 * NEVER includes .epub binary data, raw buffers, or local file system paths.
 */
export function buildLightweightLibraryContext(
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal>
): LibraryBookSummaryItem[] {
  const duplicatesById = detectDuplicateBooks(books, draftsById, proposalsById);

  return books.map((book) => {
    const draft = draftsById[book.id];
    const proposal = proposalsById[book.id];
    const selectedCover = draft?.selectedCover;
    const coverWidth = selectedCover?.width ?? book.cover?.width ?? null;
    const coverHeight = selectedCover?.height ?? book.cover?.height ?? null;
    const coverSizeBytes = selectedCover?.sizeBytes ?? book.cover?.sizeBytes ?? null;

    const bestCandidate = (proposal?.coverCandidates ?? [])
      .slice()
      .sort(
        (a, b) =>
          scoreCoverCandidate({ source: b.provider, width: b.width, height: b.height }).score -
          scoreCoverCandidate({ source: a.provider, width: a.width, height: a.height }).score
      )[0];

    return {
      bookId: book.id,
      title: draft?.title || book.title,
      author: draft?.author || book.authorDisplay,
      series: (draft?.series ?? book.series ?? '').trim() || null,
      seriesIndex: (draft?.seriesIndex ?? book.seriesIndex ?? '').trim() || null,
      publishYear: extractBookPublishYear(book, draft, proposal),
      language: draft?.language || book.language || 'es',
      fileSizeKb: Math.max(1, Math.round(book.fileSizeBytes / 1024)),
      coverWidth,
      coverHeight,
      coverSizeKb: coverSizeBytes ? Math.max(1, Math.round(coverSizeBytes / 1024)) : null,
      bestCandidateCoverWidth: bestCandidate?.width ?? null,
      bestCandidateCoverHeight: bestCandidate?.height ?? null,
      coverCandidatesCount: proposal?.coverCandidates.length ?? 0,
      approved: Boolean(draft?.approved),
      isEdited: isBookEditedInWorkbench(book, draft),
      exportedToNas: Boolean(draft?.exportedToNas),
      exportedAt: draft?.exportedAt,
      duplicateGroupKey: duplicatesById[book.id]?.groupKey ?? null,
    };
  });
}

export interface ToolExecutionContext {
  books: EpubBook[];
  draftsById: Record<string, BookDraft>;
  proposalsById: Record<string, BookNormalizationProposal>;
  defaultDestinationPath?: string;
  aiConfig?: DecryptedAiConfig | null;
  adapterOptions?: ProviderAdapterOptions;
  searchSources?: SearchSourceConfig[];
  localLibraryConfig?: LocalLibraryAccessConfig;
  duplicateQuarantineConfig?: DuplicateQuarantineConfig;
  collectionStore?: PersistentCollectionStore;
  userValidatedOneTimeApproval?: boolean;
  /** Strictly set only after explicit user confirmation of a previously shown plan */
  userConfirmedCleanup?: boolean;
  confirmedPendingCleanupPlan?: SeriesCleanupPlan | null;
  /** Strictly set only after explicit user confirmation to clear completed books from workbench */
  userConfirmedWorkbenchCleanup?: boolean;
  executeCleanupOnDisk?: (
    request: SeriesCleanupExecuteRequest
  ) => Promise<SeriesCleanupExecuteResult>;
  discardedBookIds?: Iterable<string>;
  discardedFilePaths?: Iterable<string>;
  providerTimeoutMs?: number;
  onToolProgress?: (message: string) => void;
}

export interface ToolExecutionOutput {
  actions: AiAppliedToolAction[];
  pendingConfirmation?: AiPendingConfirmation;
  cleanupPlan?: SeriesCleanupPlan;
  cleanupExecutedResult?: SeriesCleanupExecuteResult;
  workbenchCleanupPlan?: WorkbenchCleanupPlan;
  workbenchCleanupExecutedResult?: ClearCompletedWorkbenchResult;
  summaries: string[];
  catalogResult?: SearchCatalogSourcesResult;
  localScanResult?: ScanLocalLibraryResult;
  crossReferencedCatalog?: CatalogSourceItem[];
  readOnlyToolReports: Array<{ toolName: string; payload: unknown }>;
}

/**
 * Resolves a book ID passed by an LLM tolerantly:
 * 1. Exact ID match
 * 2. Exact filename match
 * 3. Normalized title or filename match (when unique)
 */
function resolveBookIdFromModelArg(
  rawIdentifier: string,
  bookMap: Map<string, EpubBook>,
  books: EpubBook[],
  draftsById: Record<string, BookDraft>
): string | null {
  const trimmed = rawIdentifier.trim();
  if (!trimmed) return null;
  if (bookMap.has(trimmed)) return trimmed;

  const lower = trimmed.toLowerCase();
  const byFileName = books.filter((b) => b.fileName.toLowerCase() === lower);
  if (byFileName.length === 1) return byFileName[0].id;

  const norm = normalizeCanonicalText(trimmed);
  if (!norm) return null;

  const byTitle = books.filter((b) => {
    const draftTitle = draftsById[b.id]?.title || '';
    return (
      normalizeCanonicalText(draftTitle) === norm ||
      normalizeCanonicalText(b.title) === norm ||
      normalizeCanonicalText(b.fileName.replace(/\.epub$/i, '')) === norm
    );
  });
  if (byTitle.length === 1) return byTitle[0].id;

  return null;
}

/**
 * Executes model tool calls safely:
 * - Reversible table mutations (auto_optimize_books, update_books_metadata, select_best_covers)
 *   produce structured UI action payloads.
 * - Destructive / disk tools (discard_duplicates, prepare_nas_export) NEVER execute silently;
 *   they ALWAYS return a pendingConfirmation card requiring explicit 1-click user approval.
 */
export async function executeLibraryToolCalls(
  toolCalls: UnifiedToolCall[],
  context: ToolExecutionContext
): Promise<ToolExecutionOutput> {
  const actions: AiAppliedToolAction[] = [];
  const summaries: string[] = [];
  let pendingConfirmation: AiPendingConfirmation | undefined;
  let cleanupPlan: SeriesCleanupPlan | undefined;
  let cleanupExecutedResult: SeriesCleanupExecuteResult | undefined;
  let workbenchCleanupPlan: WorkbenchCleanupPlan | undefined;
  let workbenchCleanupExecutedResult: ClearCompletedWorkbenchResult | undefined;
  let catalogResult: SearchCatalogSourcesResult | undefined;
  let localScanResult: ScanLocalLibraryResult | undefined;
  const readOnlyToolReports: Array<{ toolName: string; payload: unknown }> = [];

  const discardedIdSet = new Set<string>(context.discardedBookIds ?? []);
  const discardedPathSet = new Set<string>(
    Array.from(context.discardedFilePaths ?? []).map((p) => path.resolve(p).toLowerCase())
  );
  const duplicatesBaseDir = context.duplicateQuarantineConfig?.baseDir?.trim() || '';

  const activeBooks = context.books.filter((b) => {
    if (discardedIdSet.has(b.id)) return false;
    if (b.filePath) {
      const resolved = path.resolve(b.filePath);
      if (discardedPathSet.has(resolved.toLowerCase())) return false;
      if (duplicatesBaseDir && isPathInsideDirectory(resolved, duplicatesBaseDir)) return false;
    }
    return true;
  });

  const bookMap = new Map(activeBooks.map((b) => [b.id, b]));

  for (const call of toolCalls) {
    if (call.name === 'auto_optimize_books') {
      const scope = call.arguments.scope === 'series' ? 'series' : 'all';
      const seriesName =
        typeof call.arguments.seriesName === 'string' ? call.arguments.seriesName.trim() : undefined;
      const orderMode =
        call.arguments.orderMode === 'chronological' ? 'chronological' : 'publication';

      const optimized = await autoOptimizeBooksBatch(
        {
          scope,
          seriesName,
          orderMode,
          useAiIfConfigured: false, // Already inside an AI turn; avoid recursive LLM call
          books: context.books,
          draftsById: context.draftsById,
          proposalsById: context.proposalsById,
        },
        { aiConfig: context.aiConfig, adapterOptions: context.adapterOptions }
      );

      actions.push({
        toolName: 'auto_optimize_books',
        summary: optimized.summary,
        orderedBookIds: optimized.orderedBookIds,
        updatedDraftsById: optimized.updatedDraftsById,
      });
      summaries.push(optimized.summary);
      continue;
    }

    if (call.name === 'update_books_metadata') {
      const rawUpdates = Array.isArray(call.arguments.updates) ? call.arguments.updates : [];
      const validUpdates: AiMetadataUpdateItem[] = [];

      for (const item of rawUpdates) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const rawBookId = typeof rec.bookId === 'string' ? rec.bookId.trim() : '';
        const bookId = resolveBookIdFromModelArg(rawBookId, bookMap, activeBooks, context.draftsById);
        if (!bookId) continue;

        const clean: AiMetadataUpdateItem = { bookId };
        if (typeof rec.title === 'string' && rec.title.trim()) clean.title = rec.title.trim();
        if (typeof rec.author === 'string' && rec.author.trim()) clean.author = rec.author.trim();
        if (typeof rec.series === 'string') clean.series = rec.series.trim();
        if (typeof rec.seriesIndex === 'string' || typeof rec.seriesIndex === 'number') {
          clean.seriesIndex = String(rec.seriesIndex).trim();
        }
        if (
          clean.title !== undefined ||
          clean.author !== undefined ||
          clean.series !== undefined ||
          clean.seriesIndex !== undefined
        ) {
          validUpdates.push(clean);
        }
      }

      if (validUpdates.length > 0) {
        const summary = `Metadatos actualizados en ${validUpdates.length} ${validUpdates.length === 1 ? 'libro' : 'libros'} (reversibles con «Revertir»).`;
        actions.push({
          toolName: 'update_books_metadata',
          summary,
          metadataUpdates: validUpdates,
        });
        summaries.push(summary);
      }
      continue;
    }

    if (call.name === 'select_best_covers') {
      const requestedIds = Array.isArray(call.arguments.bookIds)
        ? new Set(
            call.arguments.bookIds
              .filter((id): id is string => typeof id === 'string')
              .map((id) => resolveBookIdFromModelArg(id, bookMap, activeBooks, context.draftsById))
              .filter((id): id is string => Boolean(id))
          )
        : null;

      const targets = requestedIds
        ? activeBooks.filter((b) => requestedIds.has(b.id))
        : activeBooks;

      const coverSelections: Array<{ bookId: string; cover: SelectedCoverDraft }> = [];
      for (const book of targets) {
        const decision = selectBestCoverForBook(
          book,
          context.draftsById[book.id],
          context.proposalsById[book.id]
        );
        if (decision.shouldReplace && decision.selectedCover) {
          coverSelections.push({ bookId: book.id, cover: decision.selectedCover });
        }
      }

      const summary =
        coverSelections.length > 0
          ? `Se seleccionaron ${coverSelections.length} ${coverSelections.length === 1 ? 'portada HD superior' : 'portadas HD superiores'} respetando la regla anti-degradación.`
          : 'Todas las portadas evaluadas ya tienen la mejor calidad disponible.';

      if (coverSelections.length > 0) {
        actions.push({
          toolName: 'select_best_covers',
          summary,
          coverSelections,
        });
      }
      summaries.push(summary);
      continue;
    }

    if (call.name === 'analyze_series_cleanup' || call.name === 'discard_duplicates') {
      if (activeBooks.length === 0) {
        summaries.push('No hay libros cargados en la mesa de edición para analizar.');
        continue;
      }

      const seriesName =
        typeof call.arguments.seriesName === 'string' ? call.arguments.seriesName.trim() : undefined;
      const orderMode =
        call.arguments.orderMode === 'chronological' ? 'chronological' : 'publication';

      context.onToolProgress?.('Analizando duplicados por obra canónica y orden oficial…');
      const plan = await analyzeSeriesCleanup({
        seriesName,
        orderMode,
        books: activeBooks,
        draftsById: context.draftsById,
        proposalsById: context.proposalsById,
        quarantineConfig: context.duplicateQuarantineConfig,
      });

      if (call.name === 'discard_duplicates' && plan.discardItems.length === 0) {
        summaries.push('No se detectaron libros duplicados ni copias dañadas para apartar en la mesa actual.');
        continue;
      }

      cleanupPlan = plan;
      const discardBookIds = plan.discardItems.map((d) => d.bookId);
      const keptBookIds = plan.keepItems.map((k) => k.bookId);
      const details = [
        ...plan.keepItems.slice(0, 5).map(
          (k, idx) =>
            `Conservar #${k.seriesIndex || idx + 1}: «${k.cleanTitle}» (${k.fileName})`
        ),
        ...plan.discardItems.slice(0, 5).map(
          (d) => `Apartar «${d.fileName}»: ${d.reason}`
        ),
      ];

      pendingConfirmation = {
        id: plan.planId,
        toolName: call.name === 'discard_duplicates' ? 'discard_duplicates' : 'analyze_series_cleanup',
        title:
          plan.discardItems.length > 0
            ? `Limpiar y ordenar «${plan.seriesName}»`
            : `Ordenar saga «${plan.seriesName}»`,
        summary:
          plan.discardItems.length > 0
            ? `Se conservarán y ordenarán ${plan.keepItems.length} ${plan.keepItems.length === 1 ? 'libro' : 'libros'} y se apartarán ${plan.discardItems.length} ${plan.discardItems.length === 1 ? 'duplicado o copia dañada' : 'duplicados o copias dañadas'}.`
            : `Se ordenarán ${plan.keepItems.length} ${plan.keepItems.length === 1 ? 'libro' : 'libros'} con títulos limpios y mejores portadas (sin duplicados por apartar).`,
        details,
        payload: {
          strategy: 'keep_best_quality',
          discardBookIds,
          keptBookIds,
          cleanupPlan: plan,
        },
        status: 'pending',
      };

      summaries.push(plan.confirmationQuestion);
      continue;
    }

    if (call.name === 'execute_series_cleanup') {
      if (
        context.userConfirmedCleanup !== true ||
        !context.confirmedPendingCleanupPlan
      ) {
        summaries.push(
          'Ejecución bloqueada: primero debo mostrarte el plan con `analyze_series_cleanup` y esperar tu confirmación explícita antes de mover o apartar archivos.'
        );
        continue;
      }

      const plan = context.confirmedPendingCleanupPlan;
      const requestedMode = call.arguments.destinationMode;
      const destinationMode: DuplicateDestinationMode =
        requestedMode === 'trash' || requestedMode === 'folder'
          ? requestedMode
          : plan.suggestedDestinationMode;

      const execRunner =
        context.executeCleanupOnDisk ??
        ((req: SeriesCleanupExecuteRequest) =>
          executeSeriesCleanupOnDisk(req, {
            defaultBaseDir: context.duplicateQuarantineConfig?.baseDir,
          }));

      const execResult = await execRunner({
        planId: plan.planId,
        confirmedByUser: true,
        seriesName: plan.seriesName,
        destinationMode,
        baseDir:
          context.duplicateQuarantineConfig?.baseDir || plan.suggestedBaseDir,
        discardBooks: plan.discardItems.map((d) => ({
          bookId: d.bookId,
          filePath: d.filePath,
          fileName: d.fileName,
        })),
        keepBookIds: plan.keepItems.map((k) => k.bookId),
      });

      cleanupExecutedResult = execResult;
      if (execResult.ok || execResult.discardedBookIds.length > 0 || execResult.orderedCount > 0) {
        for (const id of execResult.discardedBookIds) discardedIdSet.add(id);
        for (const p of execResult.discardedFilePaths) {
          discardedPathSet.add(path.resolve(p).toLowerCase());
        }
        actions.push({
          toolName: 'execute_series_cleanup',
          summary: execResult.summary,
          orderedBookIds: plan.orderedBookIds,
          updatedDraftsById: plan.updatedDraftsById,
          discardedBookIds: execResult.discardedBookIds,
          cleanupResult: execResult,
        });
      }
      summaries.push(execResult.summary);
      continue;
    }

    if (call.name === 'prepare_nas_export') {
      const requestedIds = Array.isArray(call.arguments.bookIds)
        ? call.arguments.bookIds
            .filter((id): id is string => typeof id === 'string')
            .map((id) => resolveBookIdFromModelArg(id, bookMap, activeBooks, context.draftsById))
            .filter((id): id is string => typeof id === 'string' && id.length > 0 && !discardedIdSet.has(id))
        : [];
      const approvedIds = activeBooks
        .filter((b) => !discardedIdSet.has(b.id) && context.draftsById[b.id]?.approved)
        .map((b) => b.id);

      const candidateIds =
        requestedIds.length > 0
          ? requestedIds
          : approvedIds.length > 0
            ? approvedIds
            : activeBooks.filter((b) => !discardedIdSet.has(b.id)).map((b) => b.id);

      // Strictly exclude any book marked discarded or residing inside the duplicates quarantine folder
      const targetIds = candidateIds.filter((id) => {
        if (discardedIdSet.has(id)) return false;
        const book = bookMap.get(id);
        if (!book) return false;
        if (book.filePath) {
          const resolved = path.resolve(book.filePath);
          if (discardedPathSet.has(resolved.toLowerCase())) return false;
          if (duplicatesBaseDir && isPathInsideDirectory(resolved, duplicatesBaseDir)) return false;
        }
        return true;
      });

      const destinationPath =
        typeof call.arguments.destinationPath === 'string' &&
        call.arguments.destinationPath.trim().length > 0
          ? call.arguments.destinationPath.trim()
          : context.defaultDestinationPath || '(ruta NAS configurada en Ajustes)';

      if (targetIds.length === 0) {
        summaries.push('No hay libros válidos (no descartados) para preparar el envío al NAS.');
      } else {
        const previewTitles = targetIds.slice(0, 5).map((id) => {
          const b = bookMap.get(id)!;
          return context.draftsById[id]?.title || b.title;
        });
        if (targetIds.length > 5) {
          previewTitles.push(`… y ${targetIds.length - 5} libros más`);
        }

        pendingConfirmation = {
          id: `confirm_export_${Date.now()}`,
          toolName: 'prepare_nas_export',
          title: 'Confirmar exportación al NAS',
          summary: `Listo para preparar y abrir la exportación de ${targetIds.length} ${targetIds.length === 1 ? 'libro' : 'libros'} hacia ${destinationPath} (duplicados descartados excluidos).`,
          details: previewTitles,
          payload: {
            bookIds: targetIds,
            destinationPath,
          },
          status: 'pending',
        };
        summaries.push(
          `Preparé la confirmación para exportar ${targetIds.length} ${targetIds.length === 1 ? 'libro' : 'libros'} hacia ${destinationPath}. Confirma en la tarjeta antes de escribir en disco.`
        );
      }
      continue;
    }

    if (call.name === 'search_catalog_sources') {
      const query = typeof call.arguments.query === 'string' ? call.arguments.query.trim() : '';
      const rawType = call.arguments.type;
      const type: 'series' | 'author' | 'title' =
        rawType === 'author' || rawType === 'title' ? rawType : 'series';
      const maxResults =
        typeof call.arguments.maxResults === 'number' && Number.isFinite(call.arguments.maxResults)
          ? call.arguments.maxResults
          : undefined;

      context.onToolProgress?.('Consultando fuentes de búsqueda activas…');
      catalogResult = await searchCatalogSources(
        { query, type, maxResults },
        {
          searchSources: context.searchSources,
          fetchFn: context.adapterOptions?.fetchFn,
          timeoutMs: context.providerTimeoutMs,
        }
      );
      readOnlyToolReports.push({
        toolName: 'search_catalog_sources',
        payload: catalogResult,
      });
      summaries.push(
        catalogResult.items.length > 0
          ? `Consulté ${catalogResult.sourcesConsulted.join(', ') || 'las fuentes activas'} y encontré ${catalogResult.items.length} referencia(s) para «${query}».`
          : `Consulté las fuentes activas para «${query}» sin encontrar coincidencias claras.`
      );
      continue;
    }

    if (call.name === 'scan_local_library') {
      const query = typeof call.arguments.query === 'string' ? call.arguments.query.trim() : '';
      const author =
        typeof call.arguments.author === 'string' && call.arguments.author.trim()
          ? call.arguments.author.trim()
          : undefined;

      context.onToolProgress?.('Revisando tu biblioteca local en modo solo lectura…');
      const localConfig: LocalLibraryAccessConfig = context.localLibraryConfig ?? {
        libraryPath: '',
        pathKind: null,
        permission: 'unset',
        updatedAt: '',
      };

      localScanResult = scanLocalLibrary(
        { query, author },
        {
          config: localConfig,
          // Strictly bound to explicit UI approval, never LLM tool arguments
          userValidatedOneTimeApproval: context.userValidatedOneTimeApproval === true,
          collectionStore: context.collectionStore,
        }
      );
      readOnlyToolReports.push({
        toolName: 'scan_local_library',
        payload: localScanResult,
      });

      if (localScanResult.status === 'ok') {
        summaries.push(
          `Revisé tu biblioteca en modo solo lectura y encontré ${localScanResult.matches.length} coincidencia(s) para «${query}».`
        );
      } else if (localScanResult.status === 'needs_directory') {
        summaries.push(
          'Aún no has vinculado una carpeta de biblioteca o índice SQLite (.db) para cruzar qué libros ya tienes.'
        );
      } else if (localScanResult.status === 'needs_permission') {
        summaries.push(
          'Necesito tu permiso explícito de solo lectura antes de revisar los archivos de tu biblioteca.'
        );
      } else {
        summaries.push(
          localScanResult.note ||
            'La carpeta o NAS configurado no está accesible en este momento.'
        );
      }
      continue;
    }

    if (call.name === 'preview_workbench_cleanup') {
      const seriesName =
        typeof call.arguments.seriesName === 'string' && call.arguments.seriesName.trim()
          ? call.arguments.seriesName.trim()
          : undefined;

      const plan = previewWorkbenchCleanup({
        books: activeBooks,
        draftsById: context.draftsById,
        seriesName,
      });
      workbenchCleanupPlan = plan;

      if (plan.completedToClear.length > 0) {
        const details = [
          ...plan.completedToClear.slice(0, 4).map(
            (item) => `Salen de la mesa (editado y en NAS): «${item.title}»`
          ),
          ...plan.remainingOnWorkbench.slice(0, 4).map(
            (item) => `Se queda en la mesa (${item.statusReason}): «${item.title}»`
          ),
        ];
        pendingConfirmation = {
          id: plan.planId,
          toolName: 'preview_workbench_cleanup',
          title: 'Retirar libros completados de la mesa',
          summary: `Salen ${plan.completedToClear.length} libro(s) ya editados y exportados al NAS; se quedan ${plan.remainingOnWorkbench.length} pendiente(s). No se borra ningún archivo en disco.`,
          details,
          payload: {
            bookIds: plan.completedToClear.map((c) => c.bookId),
            keptBookIds: plan.remainingOnWorkbench.map((r) => r.bookId),
            workbenchCleanupPlan: plan,
          },
          status: 'pending',
        };
      }
      summaries.push(plan.confirmationQuestion);
      continue;
    }

    if (call.name === 'clear_completed_from_workbench') {
      const seriesName =
        typeof call.arguments.seriesName === 'string' && call.arguments.seriesName.trim()
          ? call.arguments.seriesName.trim()
          : undefined;
      const argConfirmed = call.arguments.confirmed === true;
      const isConfirmed =
        context.userConfirmedWorkbenchCleanup !== undefined
          ? context.userConfirmedWorkbenchCleanup === true && argConfirmed
          : argConfirmed;

      const clearResult = clearCompletedFromWorkbench({
        confirmed: isConfirmed,
        books: activeBooks,
        draftsById: context.draftsById,
        seriesName,
        collectionStore: context.collectionStore,
      });

      workbenchCleanupExecutedResult = clearResult;
      if (clearResult.ok && clearResult.clearedBookIds.length > 0) {
        actions.push({
          toolName: 'clear_completed_from_workbench',
          summary: clearResult.summary,
          clearedCompletedBookIds: clearResult.clearedBookIds,
          workbenchCleanupResult: clearResult,
        });
      }
      summaries.push(clearResult.summary);
      continue;
    }
  }

  let crossReferencedCatalog: CatalogSourceItem[] | undefined;
  if (catalogResult && catalogResult.items.length > 0) {
    if (localScanResult?.status === 'ok') {
      const tableSummaries = context.books.map((b) => ({
        title: context.draftsById[b.id]?.title || b.title,
        series: context.draftsById[b.id]?.series ?? b.series,
        seriesIndex: context.draftsById[b.id]?.seriesIndex ?? b.seriesIndex,
      }));
      crossReferencedCatalog = crossReferenceCatalogWithLocal(
        catalogResult.items,
        localScanResult.matches,
        tableSummaries
      );
    } else if (context.books.length > 0) {
      const persistentMatches = context.collectionStore
        ? context.collectionStore.searchMatches(catalogResult.query)
        : [];
      const tableSummaries = context.books.map((b) => ({
        title: context.draftsById[b.id]?.title || b.title,
        series: context.draftsById[b.id]?.series ?? b.series,
        seriesIndex: context.draftsById[b.id]?.seriesIndex ?? b.seriesIndex,
      }));
      crossReferencedCatalog = crossReferenceCatalogWithLocal(
        catalogResult.items,
        persistentMatches,
        tableSummaries
      );
    } else if (context.collectionStore) {
      const persistentMatches = context.collectionStore.searchMatches(catalogResult.query);
      crossReferencedCatalog =
        persistentMatches.length > 0
          ? crossReferenceCatalogWithLocal(catalogResult.items, persistentMatches, [])
          : catalogResult.items;
    } else {
      crossReferencedCatalog = catalogResult.items;
    }
  }

  return {
    actions,
    pendingConfirmation,
    cleanupPlan,
    cleanupExecutedResult,
    workbenchCleanupPlan,
    workbenchCleanupExecutedResult,
    summaries,
    catalogResult,
    localScanResult,
    crossReferencedCatalog,
    readOnlyToolReports,
  };
}
