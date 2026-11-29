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
  EpubBook,
  LibraryBookSummaryItem,
  LocalLibraryAccessConfig,
  ScanLocalLibraryResult,
  SearchCatalogSourcesResult,
  SearchSourceConfig,
  SelectedCoverDraft,
} from '../../src/types/epub.ts';
import {
  autoOptimizeBooksBatch,
  scoreCoverCandidate,
  selectBestCoverForBook,
} from '../normalizer/autoOptimizer.ts';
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

export { crossReferenceCatalogWithLocal, scanLocalLibrary, searchCatalogSources };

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
    name: 'discard_duplicates',
    description:
      'Detecta copias duplicadas en la sesión, elige conservar la de mayor calidad (portada HD + peso) y genera una tarjeta de confirmación en 1 clic antes de quitar los duplicados.',
    parameters: {
      type: 'object',
      properties: {
        strategy: {
          type: 'string',
          enum: ['keep_best_quality'],
          description: 'Estrategia de conservación de mejor calidad.',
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
      'Revisa en modo estrictamente de solo lectura la carpeta de biblioteca o índice SQLite (.db) vinculado localmente para detectar qué libros de una saga o autor ya posee el usuario. Respeta siempre la compuerta de permisos en el proceso principal; nunca modifica, mueve ni borra archivos. Funciona incluso con 0 libros en la mesa.',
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
  userValidatedOneTimeApproval?: boolean;
  providerTimeoutMs?: number;
  onToolProgress?: (message: string) => void;
}

export interface ToolExecutionOutput {
  actions: AiAppliedToolAction[];
  pendingConfirmation?: AiPendingConfirmation;
  summaries: string[];
  catalogResult?: SearchCatalogSourcesResult;
  localScanResult?: ScanLocalLibraryResult;
  crossReferencedCatalog?: CatalogSourceItem[];
  readOnlyToolReports: Array<{ toolName: string; payload: unknown }>;
}

function rankBookQuality(book: EpubBook, draft?: BookDraft): number {
  const coverEval = draft?.selectedCover
    ? scoreCoverCandidate({
        source: draft.selectedCover.source,
        width: draft.selectedCover.width,
        height: draft.selectedCover.height,
        sizeBytes: draft.selectedCover.sizeBytes ?? null,
      })
    : book.cover
      ? scoreCoverCandidate({
          source: 'original',
          width: book.cover.width,
          height: book.cover.height,
          sizeBytes: book.cover.sizeBytes,
        })
      : { score: -50 };

  const sizeScore = Math.min(30, Math.round(book.fileSizeBytes / (100 * 1024)));
  const metadataBonus =
    ((draft?.description || book.description).trim().length > 40 ? 8 : 0) +
    ((draft?.isbn || book.isbn).trim().length >= 10 ? 5 : 0) +
    (book.epubVersion === '3.0' ? 4 : 0);

  return coverEval.score + sizeScore + metadataBonus;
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
  let catalogResult: SearchCatalogSourcesResult | undefined;
  let localScanResult: ScanLocalLibraryResult | undefined;
  const readOnlyToolReports: Array<{ toolName: string; payload: unknown }> = [];

  const bookMap = new Map(context.books.map((b) => [b.id, b]));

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
        const bookId = typeof rec.bookId === 'string' ? rec.bookId.trim() : '';
        if (!bookId || !bookMap.has(bookId)) continue;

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
            call.arguments.bookIds.filter((id): id is string => typeof id === 'string')
          )
        : null;

      const targets = requestedIds
        ? context.books.filter((b) => requestedIds.has(b.id))
        : context.books;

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

    if (call.name === 'discard_duplicates') {
      const duplicates = detectDuplicateBooks(
        context.books,
        context.draftsById,
        context.proposalsById
      );
      const groups = new Map<string, EpubBook[]>();
      for (const book of context.books) {
        const dup = duplicates[book.id];
        if (!dup) continue;
        const list = groups.get(dup.groupKey) ?? [];
        list.push(book);
        groups.set(dup.groupKey, list);
      }

      const discardBookIds: string[] = [];
      const keptBookIds: string[] = [];
      const details: string[] = [];

      for (const groupBooks of groups.values()) {
        if (groupBooks.length < 2) continue;
        const ranked = [...groupBooks].sort(
          (a, b) =>
            rankBookQuality(b, context.draftsById[b.id]) -
            rankBookQuality(a, context.draftsById[a.id])
        );
        const keep = ranked[0];
        keptBookIds.push(keep.id);
        for (const drop of ranked.slice(1)) {
          discardBookIds.push(drop.id);
          const keepTitle = context.draftsById[keep.id]?.title || keep.title;
          details.push(
            `Descartar «${drop.fileName}» (${Math.round(drop.fileSizeBytes / 1024)} KB) y conservar «${keepTitle}» (${Math.round(keep.fileSizeBytes / 1024)} KB).`
          );
        }
      }

      if (discardBookIds.length === 0) {
        summaries.push('No se detectaron libros duplicados para descartar en la mesa actual.');
      } else {
        pendingConfirmation = {
          id: `confirm_dup_${Date.now()}`,
          toolName: 'discard_duplicates',
          title: 'Confirmar descarte de duplicados',
          summary: `Se quitarán de la mesa ${discardBookIds.length} ${discardBookIds.length === 1 ? 'copia duplicada de menor calidad' : 'copias duplicadas de menor calidad'} (no borra archivos del disco).`,
          details,
          payload: {
            strategy: 'keep_best_quality',
            discardBookIds,
            keptBookIds,
          },
          status: 'pending',
        };
        summaries.push(
          `Preparé la tarjeta de confirmación para descartar ${discardBookIds.length} duplicado(s) y conservar las copias de mayor calidad.`
        );
      }
      continue;
    }

    if (call.name === 'prepare_nas_export') {
      const requestedIds = Array.isArray(call.arguments.bookIds)
        ? call.arguments.bookIds.filter((id): id is string => typeof id === 'string' && bookMap.has(id))
        : [];
      const approvedIds = context.books
        .filter((b) => context.draftsById[b.id]?.approved)
        .map((b) => b.id);

      const targetIds =
        requestedIds.length > 0
          ? requestedIds
          : approvedIds.length > 0
            ? approvedIds
            : context.books.map((b) => b.id);

      const destinationPath =
        typeof call.arguments.destinationPath === 'string' &&
        call.arguments.destinationPath.trim().length > 0
          ? call.arguments.destinationPath.trim()
          : context.defaultDestinationPath || '(ruta NAS configurada en Ajustes)';

      if (targetIds.length === 0) {
        summaries.push('No hay libros cargados para preparar el envío al NAS.');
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
          summary: `Listo para preparar y abrir la exportación de ${targetIds.length} ${targetIds.length === 1 ? 'libro' : 'libros'} hacia ${destinationPath}.`,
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
      const tableSummaries = context.books.map((b) => ({
        title: context.draftsById[b.id]?.title || b.title,
        series: context.draftsById[b.id]?.series ?? b.series,
        seriesIndex: context.draftsById[b.id]?.seriesIndex ?? b.seriesIndex,
      }));
      crossReferencedCatalog = crossReferenceCatalogWithLocal(
        catalogResult.items,
        [],
        tableSummaries
      );
    } else {
      crossReferencedCatalog = catalogResult.items;
    }
  }

  return {
    actions,
    pendingConfirmation,
    summaries,
    catalogResult,
    localScanResult,
    crossReferencedCatalog,
    readOnlyToolReports,
  };
}
