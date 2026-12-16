import { randomUUID } from 'node:crypto';
import { sanitizeAssistantReply } from '../../src/lib/assistantSanitizer.ts';
import type {
  AiChatRequest,
  AiChatResponse,
  AiLibraryAccessPrompt,
  AiPersonaMode,
  CatalogSourceItem,
  DuplicateQuarantineConfig,
  LocalLibraryAccessConfig,
  SearchSourceConfig,
  SeriesCleanupExecuteRequest,
  SeriesCleanupExecuteResult,
  SeriesCleanupPlan,
  WorkbenchCleanupPlan,
} from '../../src/types/epub.ts';
import type { DuplicateQuarantineStore } from './duplicatesStore.ts';
import {
  buildLightweightLibraryContext,
  clearCompletedFromWorkbench,
  executeLibraryToolCalls,
  LIBRARY_TOOL_DEFINITIONS,
  type PendingEpubInspectRequest,
  type PersistentCollectionStore,
} from './libraryTools.ts';
import type { LocalLibraryAccessStore } from './localLibraryStore.ts';
import { PersonaManager } from './personaManager.ts';
import {
  completeWithAiProvider,
  getUnconfiguredMessage,
  isAiProviderConfigured,
  parseStructuredToolFallback,
  type ProviderAdapterOptions,
  type UnifiedChatMessage,
  type UnifiedToolCall,
} from './providerAdapter.ts';
import type { AiSecretStore } from './secretStore.ts';
import { executeSeriesCleanupOnDisk } from './seriesCleanupEngine.ts';

const MAX_HISTORY_MESSAGES = 16;

function normalizeShortReply(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isAffirmativeCleanupConfirmation(rawMessage: string): boolean {
  const norm = normalizeShortReply(rawMessage);
  if (!norm || norm.length > 90) return false;
  return /^(?:si|sip|dale|claro|ok|okay|vale|perfecto|confirmo|confirmado|hazlo|adelante|procede|de acuerdo|por favor|si hazlo|si dale|si ordena|si mueve|si confirma|si por favor|ordena y aparta|ordenalos y aparta|si ordena y aparta duplicados|si mueve los duplicados|si adelante|si claro|si procede|si limpia|si limpiala|si limpia la mesa|limpia la mesa|si limpiar y dejar pendientes|limpiar y dejar pendientes)(?:\b|$)/.test(
    norm
  );
}

export function isNegativeCleanupReply(rawMessage: string): boolean {
  const norm = normalizeShortReply(rawMessage);
  if (!norm || norm.length > 70) return false;
  return /^(?:no|cancelar|cancela|ahora no|mejor no|dejalo|no gracias|detente|para|mantener todo|mantener todo en la mesa|dejar todo en la mesa|no limpiar)(?:\b|$)/.test(
    norm
  );
}

export function isDirectWorkbenchCleanupRequest(rawMessage: string): boolean {
  const norm = normalizeShortReply(rawMessage);
  if (!norm) return false;
  return (
    /(?:limpia|limpiar|despeja|despejar|retira|retirar|quita|quitar)\b.*\b(?:mesa|exportados|completados|pendientes)\b/.test(
      norm
    ) ||
    /\bdeja(?:r)?\s+sol(?:o|amente)\s+(?:lo|las|los)\s+pendiente(?:s)?\b/.test(norm)
  );
}

export function isAffirmativeInternalReadApproval(rawMessage: string): boolean {
  if (isAffirmativeCleanupConfirmation(rawMessage)) return true;
  const norm = normalizeShortReply(rawMessage);
  if (!norm || norm.length > 100) return false;
  return /^(?:solo esta vez|permitir|permitir siempre|si permitir|si autorizo|autorizo|autorizado|leelo|si leelo|si leer|abrelo|si abrelo|si inspecciona|inspecciona|si revisa|revisalo|si revisalo)(?:\b|$)/.test(
    norm
  );
}

export function isAlwaysGrantInternalReadApproval(rawMessage: string): boolean {
  const norm = normalizeShortReply(rawMessage);
  return /\b(?:permitir\s+siempre|siempre\s+permitir|autorizar\s+siempre|permitelo\s+siempre)\b/.test(
    norm
  );
}

/**
 * Fallback JSON parser for models without native tool_calls support.
 * Supports {"reply":"...","tool_calls":[{"name":"inspect_epub_content","arguments":{...}}]}
 * as well as single-tool JSON objects {"tool"|"name":"inspect_epub_content","arguments":{...}}
 * and stringified arguments payloads.
 */
export function parseChatToolFallback(rawText: string): {
  text: string;
  toolCalls: UnifiedToolCall[];
} | null {
  const standard = parseStructuredToolFallback(rawText);
  if (standard && standard.toolCalls.length > 0) {
    return {
      text: sanitizeAssistantReply(standard.text),
      toolCalls: standard.toolCalls,
    };
  }

  const trimmed = rawText.trim();
  const candidates: string[] = [];

  // Extract <tool_call>...</tool_call> or <function_call>...</function_call> blocks
  const xmlMatches = trimmed.matchAll(/<(?:tool_call|function_call)\b[^>]*>([\s\S]*?)<\/(?:tool_call|function_call)>/gi);
  for (const m of xmlMatches) {
    const inner = m[1]?.trim();
    if (inner) candidates.push(inner);
  }

  // Extract fenced ```json ... ``` blocks even when mixed with prose
  const fencedMatches = trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
  for (const m of fencedMatches) {
    const inner = m[1]?.trim();
    if (inner && inner.startsWith('{') && inner.endsWith('}')) {
      candidates.push(inner);
    }
  }

  // Direct JSON payload
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    candidates.push(trimmed);
  }

  const parseArgs = (rawArgs: unknown): Record<string, unknown> => {
    if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
      return rawArgs as Record<string, unknown>;
    }
    if (typeof rawArgs === 'string' && rawArgs.trim().startsWith('{')) {
      try {
        const obj = JSON.parse(rawArgs);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          return obj as Record<string, unknown>;
        }
      } catch {
        return {};
      }
    }
    return {};
  };

  const collectedCalls: UnifiedToolCall[] = [];
  let extractedReply = '';

  for (const candidate of candidates) {
    if (!candidate.startsWith('{') || !candidate.endsWith('}')) continue;
    try {
      const parsed = JSON.parse(candidate) as {
        reply?: unknown;
        tool_calls?: Array<{ name?: unknown; arguments?: unknown }>;
        tool?: unknown;
        name?: unknown;
        arguments?: unknown;
      };

      if (typeof parsed.reply === 'string' && parsed.reply.trim() && !extractedReply) {
        extractedReply = parsed.reply.trim();
      }

      if (Array.isArray(parsed.tool_calls)) {
        for (const tc of parsed.tool_calls) {
          if (typeof tc?.name === 'string' && tc.name.trim().length > 0) {
            collectedCalls.push({
              id: `fallback_call_${collectedCalls.length + 1}`,
              name: String(tc.name).trim(),
              arguments: parseArgs(tc.arguments),
            });
          }
        }
        continue;
      }

      const singleName =
        typeof parsed.tool === 'string' && parsed.tool.trim()
          ? parsed.tool.trim()
          : typeof parsed.name === 'string' && parsed.name.trim()
            ? parsed.name.trim()
            : '';
      if (singleName) {
        collectedCalls.push({
          id: `fallback_call_${collectedCalls.length + 1}`,
          name: singleName,
          arguments: parseArgs(parsed.arguments),
        });
      }
    } catch {
      // Skip malformed JSON candidate
    }
  }

  if (collectedCalls.length === 0) {
    return null;
  }

  const cleanedText = sanitizeAssistantReply(extractedReply || trimmed);
  return {
    text: cleanedText,
    toolCalls: collectedCalls,
  };
}

/**
 * Decoupled session orchestrator combining PersonaManager, Multi-Provider AI Adapter,
 * Library Tools (including read-only catalog search, permission-gated local library scan,
 * 1-step confirmed series cleanup + duplicate quarantine, and safe workbench cleanup).
 * Lives exclusively in Electron's main process.
 */
export class AiChatService {
  private readonly secretStore: AiSecretStore;
  private readonly persona: PersonaManager;
  private readonly adapterOptions: ProviderAdapterOptions;
  private readonly getSearchSources?: () => SearchSourceConfig[];
  private readonly localLibraryStore?: LocalLibraryAccessStore;
  private readonly duplicateQuarantineStore?: DuplicateQuarantineStore;
  private readonly collectionStore?: PersistentCollectionStore;
  private readonly executeCleanupOnDisk?: (
    request: SeriesCleanupExecuteRequest
  ) => Promise<SeriesCleanupExecuteResult>;
  private readonly onDiscardedRecorded?: (bookIds: string[], filePaths: string[]) => void;
  private readonly providerTimeoutMs?: number;
  private history: UnifiedChatMessage[] = [];
  private sessionId: string = randomUUID();
  private pendingCleanupPlan: SeriesCleanupPlan | null = null;
  private pendingWorkbenchCleanupPlan: WorkbenchCleanupPlan | null = null;
  private pendingEpubInspectRequest:
    | (PendingEpubInspectRequest & { originalUserMessage: string })
    | null = null;
  private sessionDiscardedBookIds = new Set<string>();
  private sessionDiscardedFilePaths = new Set<string>();

  constructor(options: {
    secretStore: AiSecretStore;
    persona?: PersonaManager;
    adapterOptions?: ProviderAdapterOptions;
    getSearchSources?: () => SearchSourceConfig[];
    localLibraryStore?: LocalLibraryAccessStore;
    duplicateQuarantineStore?: DuplicateQuarantineStore;
    collectionStore?: PersistentCollectionStore;
    executeCleanupOnDisk?: (
      request: SeriesCleanupExecuteRequest
    ) => Promise<SeriesCleanupExecuteResult>;
    onDiscardedRecorded?: (bookIds: string[], filePaths: string[]) => void;
    providerTimeoutMs?: number;
  }) {
    this.secretStore = options.secretStore;
    this.persona = options.persona ?? new PersonaManager();
    this.adapterOptions = options.adapterOptions ?? {};
    this.getSearchSources = options.getSearchSources;
    this.localLibraryStore = options.localLibraryStore;
    this.duplicateQuarantineStore = options.duplicateQuarantineStore;
    this.collectionStore = options.collectionStore;
    this.executeCleanupOnDisk = options.executeCleanupOnDisk;
    this.onDiscardedRecorded = options.onDiscardedRecorded;
    this.providerTimeoutMs = options.providerTimeoutMs;
  }

  public getPersonaState(): { mode: AiPersonaMode; assistantName: string } {
    const cfg = this.secretStore.getDecryptedConfig();
    return {
      mode: this.persona.getMode(),
      assistantName: cfg.assistantName,
    };
  }

  public getPendingCleanupPlan(): SeriesCleanupPlan | null {
    return this.pendingCleanupPlan;
  }

  public clearPendingCleanupPlan(): void {
    this.pendingCleanupPlan = null;
  }

  public getPendingWorkbenchCleanupPlan(): WorkbenchCleanupPlan | null {
    return this.pendingWorkbenchCleanupPlan;
  }

  public clearPendingWorkbenchCleanupPlan(): void {
    this.pendingWorkbenchCleanupPlan = null;
  }

  public getPendingEpubInspectRequest():
    | (PendingEpubInspectRequest & { originalUserMessage: string })
    | null {
    return this.pendingEpubInspectRequest;
  }

  public clearPendingEpubInspectRequest(): void {
    this.pendingEpubInspectRequest = null;
  }

  public recordCompletedWorkbenchClear(clearedBookIds: string[]): void {
    this.pendingWorkbenchCleanupPlan = null;
    for (const id of clearedBookIds) {
      this.sessionDiscardedBookIds.add(id);
    }
  }

  public recordExternalDiscard(bookIds: string[], filePaths: string[]): void {
    for (const id of bookIds) this.sessionDiscardedBookIds.add(id);
    for (const p of filePaths) this.sessionDiscardedFilePaths.add(p);
    this.onDiscardedRecorded?.(bookIds, filePaths);
  }

  public resetSession(): { mode: AiPersonaMode } {
    this.history = [];
    this.sessionId = randomUUID();
    this.pendingCleanupPlan = null;
    this.pendingWorkbenchCleanupPlan = null;
    this.pendingEpubInspectRequest = null;
    this.sessionDiscardedBookIds.clear();
    this.sessionDiscardedFilePaths.clear();
    const mode = this.persona.resetToLibrarian();
    return { mode };
  }

  private getEffectiveQuarantineConfig(): DuplicateQuarantineConfig {
    return (
      this.duplicateQuarantineStore?.getConfig() ?? {
        mode: 'folder',
        baseDir: '',
        updatedAt: '',
      }
    );
  }

  public async handleChatMessage(
    request: AiChatRequest,
    callbacks?: { onToolProgress?: (message: string) => void }
  ): Promise<AiChatResponse> {
    const trimmed = request.message.trim();
    const config = this.secretStore.getDecryptedConfig();

    if (Array.isArray(request.discardedBookIds)) {
      for (const id of request.discardedBookIds) {
        this.sessionDiscardedBookIds.add(id);
      }
    }

    if (!trimmed) {
      return {
        reply: 'Escribe un mensaje o elige una sugerencia para continuar.',
        mode: this.persona.getMode(),
        assistantName: config.assistantName,
        modeChanged: false,
        actions: [],
      };
    }

    // 1. Deterministic persona state transition BEFORE any LLM call (works even without API key!)
    const evaluation = this.persona.evaluateMessage(trimmed, {
      assistantName: config.assistantName,
      wakeAssistantPhrase: config.wakeAssistantPhrase,
      returnLibraryPhrase: config.returnLibraryPhrase,
    });

    if (evaluation.modeChanged) {
      this.history = [];
      this.pendingCleanupPlan = null;
      this.pendingWorkbenchCleanupPlan = null;
      this.pendingEpubInspectRequest = null;
      return {
        reply: evaluation.transitionReply ?? '',
        mode: evaluation.mode,
        assistantName: config.assistantName,
        modeChanged: true,
        actions: [],
      };
    }

    // 1b. Deterministic confirmation / cancellation of an already-shown series cleanup plan in librarian mode
    if (evaluation.mode === 'librarian' && this.pendingCleanupPlan) {
      if (isNegativeCleanupReply(trimmed)) {
        const cancelledSaga = this.pendingCleanupPlan.seriesName;
        this.pendingCleanupPlan = null;
        const cancelReply = `Entendido, cancelé la limpieza de «${cancelledSaga}». No se movió ningún archivo ni se modificó tu mesa.`;
        this.history = [
          ...this.history.slice(-MAX_HISTORY_MESSAGES),
          { role: 'user' as const, content: trimmed },
          { role: 'assistant' as const, content: cancelReply },
        ].slice(-MAX_HISTORY_MESSAGES);
        return {
          reply: cancelReply,
          mode: 'librarian',
          assistantName: config.assistantName,
          modeChanged: false,
          actions: [],
        };
      }

      if (isAffirmativeCleanupConfirmation(trimmed)) {
        const plan = this.pendingCleanupPlan;
        const qCfg = this.getEffectiveQuarantineConfig();
        const destinationMode = qCfg.mode || plan.suggestedDestinationMode;
        const baseDir = qCfg.baseDir || plan.suggestedBaseDir;

        callbacks?.onToolProgress?.('Ordenando saga y apartando duplicados…');
        const execRunner =
          this.executeCleanupOnDisk ??
          ((req: SeriesCleanupExecuteRequest) =>
            executeSeriesCleanupOnDisk(req, { defaultBaseDir: baseDir }));

        const execResult = await execRunner({
          planId: plan.planId,
          confirmedByUser: true,
          seriesName: plan.seriesName,
          destinationMode,
          baseDir,
          discardBooks: plan.discardItems.map((d) => ({
            bookId: d.bookId,
            filePath: d.filePath,
            fileName: d.fileName,
          })),
          keepBookIds: plan.keepItems.map((k) => k.bookId),
        });

        if (execResult.error === 'MISSING_BASE_DIR') {
          // Keep plan pending so user can select the base folder in the card or switch to Trash
          const missingDirReply =
            'Para mover los duplicados a una carpeta necesito que primero elijas tu carpeta base de duplicados usando el botón **«Elegir carpeta base»** en la tarjeta de arriba (o cambia el destino a **Enviar a la Papelera**).';
          return {
            reply: missingDirReply,
            mode: 'librarian',
            assistantName: config.assistantName,
            modeChanged: false,
            actions: [],
          };
        }

        this.pendingCleanupPlan = null;
        this.recordExternalDiscard(execResult.discardedBookIds, execResult.discardedFilePaths);

        const appliedAction = {
          toolName: 'execute_series_cleanup' as const,
          summary: execResult.summary,
          orderedBookIds: plan.orderedBookIds,
          updatedDraftsById: plan.updatedDraftsById,
          discardedBookIds: execResult.discardedBookIds,
          cleanupResult: execResult,
        };

        this.history = [
          ...this.history.slice(-MAX_HISTORY_MESSAGES),
          { role: 'user' as const, content: trimmed },
          { role: 'assistant' as const, content: execResult.summary },
        ].slice(-MAX_HISTORY_MESSAGES);

        return {
          reply: execResult.summary,
          mode: 'librarian',
          assistantName: config.assistantName,
          modeChanged: false,
          actions: [appliedAction],
        };
      }
    }

    // 1c. Deterministic confirmation / cancellation of a pending workbench cleanup plan
    if (
      evaluation.mode === 'librarian' &&
      (this.pendingWorkbenchCleanupPlan || request.hasPendingWorkbenchCleanup === true)
    ) {
      if (isNegativeCleanupReply(trimmed)) {
        this.pendingWorkbenchCleanupPlan = null;
        const cancelReply =
          'Entendido, mantendremos todos los libros en la mesa de trabajo. No se retiró ningún elemento de la sesión.';
        this.history = [
          ...this.history.slice(-MAX_HISTORY_MESSAGES),
          { role: 'user' as const, content: trimmed },
          { role: 'assistant' as const, content: cancelReply },
        ].slice(-MAX_HISTORY_MESSAGES);
        return {
          reply: cancelReply,
          mode: 'librarian',
          assistantName: config.assistantName,
          modeChanged: false,
          actions: [],
        };
      }

      if (isAffirmativeCleanupConfirmation(trimmed)) {
        const wbPlan = this.pendingWorkbenchCleanupPlan;
        const filteredBooksForClear = request.books.filter(
          (b) => !this.sessionDiscardedBookIds.has(b.id)
        );
        const clearResult = clearCompletedFromWorkbench({
          confirmed: true,
          planId: wbPlan?.planId,
          books: filteredBooksForClear,
          draftsById: request.draftsById,
          seriesName: wbPlan?.seriesFilter,
          collectionStore: this.collectionStore,
        });
        this.recordCompletedWorkbenchClear(clearResult.clearedBookIds);

        const appliedAction = {
          toolName: 'clear_completed_from_workbench' as const,
          summary: clearResult.summary,
          clearedCompletedBookIds: clearResult.clearedBookIds,
          workbenchCleanupResult: clearResult,
        };

        this.history = [
          ...this.history.slice(-MAX_HISTORY_MESSAGES),
          { role: 'user' as const, content: trimmed },
          { role: 'assistant' as const, content: clearResult.summary },
        ].slice(-MAX_HISTORY_MESSAGES);

        return {
          reply: clearResult.summary,
          mode: 'librarian',
          assistantName: config.assistantName,
          modeChanged: false,
          actions: [appliedAction],
        };
      }
    }

    // 1d. Deterministic confirmation / cancellation of a pending internal EPUB read (inspect_epub_content)
    if (evaluation.mode === 'librarian' && this.pendingEpubInspectRequest) {
      if (isNegativeCleanupReply(trimmed)) {
        this.pendingEpubInspectRequest = null;
        const cancelReply =
          'Entendido, no abriré el contenido interno de los archivos .epub. Seguiremos trabajando únicamente con los metadatos visibles en la mesa.';
        this.history = [
          ...this.history.slice(-MAX_HISTORY_MESSAGES),
          { role: 'user' as const, content: trimmed },
          { role: 'assistant' as const, content: cancelReply },
        ].slice(-MAX_HISTORY_MESSAGES);
        return {
          reply: cancelReply,
          mode: 'librarian',
          assistantName: config.assistantName,
          modeChanged: false,
          actions: [],
        };
      }

      const approvedByUiOrChat =
        request.oneTimeEpubInternalReadApproval === true ||
        isAffirmativeInternalReadApproval(trimmed);

      if (approvedByUiOrChat) {
        const pendingInspect = this.pendingEpubInspectRequest;
        this.pendingEpubInspectRequest = null;

        if (isAlwaysGrantInternalReadApproval(trimmed)) {
          this.localLibraryStore?.saveEpubInternalReadPermission('granted_always');
        }

        const filteredBooksForInspect = request.books.filter(
          (b) => !this.sessionDiscardedBookIds.has(b.id)
        );
        const localLibraryConfig: LocalLibraryAccessConfig =
          this.localLibraryStore?.getConfig() ?? {
            libraryPath: '',
            pathKind: null,
            permission: 'unset',
            epubInternalReadPermission: 'unset',
            updatedAt: '',
          };

        const execResult = await executeLibraryToolCalls(
          [
            {
              id: `approved_inspect_${Date.now()}`,
              name: 'inspect_epub_content',
              arguments: {
                bookIds: pendingInspect.bookIds,
                mode: pendingInspect.mode,
                reason: pendingInspect.reason,
              },
            },
          ],
          {
            books: filteredBooksForInspect,
            draftsById: request.draftsById,
            proposalsById: request.proposalsById,
            defaultDestinationPath: request.defaultDestinationPath,
            aiConfig: config,
            adapterOptions: this.adapterOptions,
            searchSources: this.getSearchSources?.(),
            localLibraryConfig,
            duplicateQuarantineConfig: this.getEffectiveQuarantineConfig(),
            collectionStore: this.collectionStore,
            userValidatedOneTimeInternalReadApproval: true,
            discardedBookIds: this.sessionDiscardedBookIds,
            discardedFilePaths: this.sessionDiscardedFilePaths,
            providerTimeoutMs: this.providerTimeoutMs,
            onToolProgress: callbacks?.onToolProgress,
          }
        );

        let continuedReply = '';
        if (isAiProviderConfigured(config) && execResult.readOnlyToolReports.length > 0) {
          callbacks?.onToolProgress?.('Analizando contenido interno del EPUB…');
          try {
            const libraryContext =
              request.libraryContext.length > 0
                ? request.libraryContext.filter(
                    (item) => !this.sessionDiscardedBookIds.has(item.bookId)
                  )
                : buildLightweightLibraryContext(
                    filteredBooksForInspect,
                    request.draftsById,
                    request.proposalsById
                  );
            const systemPrompt = this.persona.buildSystemPrompt(
              {
                assistantName: config.assistantName,
                returnLibraryPhrase: config.returnLibraryPhrase,
              },
              libraryContext
            );
            const effectiveSessionId = request.sessionId?.trim() || this.sessionId;
            const toolPayloadSummary = JSON.stringify({
              originalUserRequest: pendingInspect.originalUserMessage,
              readOnlyToolReports: execResult.readOnlyToolReports,
            });
            const synthesis = await completeWithAiProvider(
              config,
              {
                systemPrompt,
                messages: [
                  ...this.history.slice(-MAX_HISTORY_MESSAGES),
                  { role: 'user', content: pendingInspect.originalUserMessage },
                  {
                    role: 'assistant',
                    content:
                      'El usuario autorizó la lectura interna en solo lectura y acabo de inspeccionar los archivos .epub solicitados.',
                  },
                  {
                    role: 'user',
                    content: `Resultados JSON de inspect_epub_content tras aprobación del usuario (continúa tu respuesta de forma clara, útil y en español sin pegar JSON crudo):\n${toolPayloadSummary}`,
                  },
                ],
                sessionId: effectiveSessionId,
              },
              this.adapterOptions
            );
            if (synthesis.text.trim()) {
              continuedReply = synthesis.text.trim();
            }
          } catch {
            // Fall back cleanly to deterministic Spanish summary below
          }
        }

        if (!continuedReply) {
          const okItems = (execResult.epubInspectResult?.results ?? []).filter((r) => r.ok && r.data);
          if (okItems.length > 0) {
            const lines = okItems.map((item) => {
              const data = item.data!;
              if (data.mode === 'structural') {
                const capPreview =
                  data.chapterTitles.length > 0
                    ? `Capítulos detectados (${data.chapterTitles.length}): ${data.chapterTitles.slice(0, 5).join(', ')}`
                    : 'Sin títulos de capítulos detectados.';
                const synPreview = data.sinopsis
                  ? `Sinopsis: ${data.sinopsis.slice(0, 220)}${data.sinopsis.length > 220 ? '…' : ''}`
                  : 'Sin sinopsis interna.';
                return `• **${item.title}** (${item.fileName}): ${synPreview} | ${capPreview}`;
              }
              return `• **${item.title}** (${item.fileName}): extracto leído (${data.charCount} caracteres${data.truncated ? ', truncado al límite de 4500' : ''}).`;
            });
            continuedReply = `Listo, ya inspeccioné el contenido interno en modo solo lectura:\n\n${lines.join('\n')}`;
          } else {
            continuedReply =
              execResult.summaries.join('\n') ||
              'No se pudo extraer contenido interno de los archivos solicitados.';
          }
        }

        this.history = [
          ...this.history.slice(-MAX_HISTORY_MESSAGES),
          { role: 'user' as const, content: trimmed },
          { role: 'assistant' as const, content: continuedReply },
        ].slice(-MAX_HISTORY_MESSAGES);

        return {
          reply: continuedReply,
          mode: 'librarian',
          assistantName: config.assistantName,
          modeChanged: false,
          actions: execResult.actions,
        };
      }
    }

    // 2. Clean graceful handling when no AI API key / local endpoint is configured
    if (!isAiProviderConfigured(config)) {
      return {
        reply: getUnconfiguredMessage(config),
        mode: evaluation.mode,
        assistantName: config.assistantName,
        modeChanged: false,
        actions: [],
        isError: false,
      };
    }

    // 3. Build lightweight privacy-safe library context ONLY in 'librarian' mode (never .epub binaries)
    const activeMode = evaluation.mode;
    const filteredBooks = request.books.filter(
      (b) => !this.sessionDiscardedBookIds.has(b.id)
    );
    const libraryContext =
      activeMode === 'librarian'
        ? request.libraryContext.length > 0
          ? request.libraryContext.filter(
              (item) => !this.sessionDiscardedBookIds.has(item.bookId)
            )
          : buildLightweightLibraryContext(
              filteredBooks,
              request.draftsById,
              request.proposalsById
            )
        : [];

    const systemPrompt = this.persona.buildSystemPrompt(
      {
        assistantName: config.assistantName,
        returnLibraryPhrase: config.returnLibraryPhrase,
      },
      libraryContext
    );

    const nextMessages: UnifiedChatMessage[] = [
      ...this.history.slice(-MAX_HISTORY_MESSAGES),
      { role: 'user', content: trimmed },
    ];

    try {
      const effectiveSessionId = request.sessionId?.trim() || this.sessionId;
      const completion = await completeWithAiProvider(
        config,
        {
          systemPrompt,
          messages: nextMessages,
          tools: activeMode === 'librarian' ? LIBRARY_TOOL_DEFINITIONS : undefined,
          sessionId: effectiveSessionId,
        },
        this.adapterOptions
      );

      let effectiveToolCalls = completion.toolCalls;
      let finalReply = sanitizeAssistantReply(completion.text);

      if (activeMode === 'librarian' && effectiveToolCalls.length === 0 && completion.text) {
        const fallbackParsed = parseChatToolFallback(completion.text);
        if (fallbackParsed && fallbackParsed.toolCalls.length > 0) {
          effectiveToolCalls = fallbackParsed.toolCalls;
          finalReply = sanitizeAssistantReply(fallbackParsed.text);
        }
      }

      if (
        activeMode === 'librarian' &&
        effectiveToolCalls.length === 0 &&
        isDirectWorkbenchCleanupRequest(trimmed)
      ) {
        effectiveToolCalls = [
          {
            id: `direct_wb_cleanup_${Date.now()}`,
            name: 'preview_workbench_cleanup',
            arguments: {},
          },
        ];
      }

      let actions: AiChatResponse['actions'] = [];
      let pendingConfirmation: AiChatResponse['pendingConfirmation'];
      let catalogResults: CatalogSourceItem[] | undefined;
      let libraryAccessPrompt: AiLibraryAccessPrompt | undefined;

      if (activeMode === 'librarian' && effectiveToolCalls.length > 0) {
        const localLibraryConfig: LocalLibraryAccessConfig =
          this.localLibraryStore?.getConfig() ?? {
            libraryPath: '',
            pathKind: null,
            permission: 'unset',
            epubInternalReadPermission: 'unset',
            updatedAt: '',
          };
        const quarantineConfig = this.getEffectiveQuarantineConfig();

        const execResult = await executeLibraryToolCalls(effectiveToolCalls, {
          books: filteredBooks,
          draftsById: request.draftsById,
          proposalsById: request.proposalsById,
          defaultDestinationPath: request.defaultDestinationPath,
          aiConfig: config,
          adapterOptions: this.adapterOptions,
          searchSources: this.getSearchSources?.(),
          localLibraryConfig,
          duplicateQuarantineConfig: quarantineConfig,
          collectionStore: this.collectionStore,
          userValidatedOneTimeApproval: request.oneTimeLibraryApproval === true,
          userValidatedOneTimeInternalReadApproval:
            request.oneTimeEpubInternalReadApproval === true,
          // Never allow LLM tool calls to bypass explicit confirmation; affirmative turns are validated above
          userConfirmedCleanup: false,
          confirmedPendingCleanupPlan: null,
          userConfirmedWorkbenchCleanup: false,
          executeCleanupOnDisk: this.executeCleanupOnDisk,
          discardedBookIds: this.sessionDiscardedBookIds,
          discardedFilePaths: this.sessionDiscardedFilePaths,
          providerTimeoutMs: this.providerTimeoutMs,
          onToolProgress: callbacks?.onToolProgress,
        });

        actions = execResult.actions;
        pendingConfirmation = execResult.pendingConfirmation;
        catalogResults = execResult.crossReferencedCatalog;

        if (execResult.pendingInspectRequest) {
          this.pendingEpubInspectRequest = {
            ...execResult.pendingInspectRequest,
            originalUserMessage: trimmed,
          };
        } else if (execResult.epubInspectResult?.status === 'ok') {
          this.pendingEpubInspectRequest = null;
        }

        if (execResult.cleanupPlan) {
          this.pendingCleanupPlan = execResult.cleanupPlan;
        }
        if (execResult.cleanupExecutedResult) {
          this.pendingCleanupPlan = null;
          this.recordExternalDiscard(
            execResult.cleanupExecutedResult.discardedBookIds,
            execResult.cleanupExecutedResult.discardedFilePaths
          );
        }
        if (execResult.workbenchCleanupPlan) {
          this.pendingWorkbenchCleanupPlan = execResult.workbenchCleanupPlan;
        }
        if (execResult.workbenchCleanupExecutedResult?.ok) {
          this.pendingWorkbenchCleanupPlan = null;
          for (const id of execResult.workbenchCleanupExecutedResult.clearedBookIds) {
            this.sessionDiscardedBookIds.add(id);
          }
        }

        if (
          execResult.localScanResult &&
          (execResult.localScanResult.status === 'needs_directory' ||
            execResult.localScanResult.status === 'needs_permission')
        ) {
          libraryAccessPrompt = {
            id: `lib_perm_${Date.now()}`,
            kind: execResult.localScanResult.status,
            query: execResult.localScanResult.query || trimmed,
            author: execResult.localScanResult.author,
            originalUserMessage: trimmed,
            currentPath: localLibraryConfig.libraryPath,
            pathKind: localLibraryConfig.pathKind,
            permission: localLibraryConfig.permission,
            status: 'pending',
          };
        }

        // If read-only research tools ran, feed lightweight JSON back to the LLM for natural synthesis
        if (execResult.readOnlyToolReports.length > 0) {
          callbacks?.onToolProgress?.('Preparando resumen de resultados…');
          try {
            const toolPayloadSummary = JSON.stringify({
              readOnlyToolReports: execResult.readOnlyToolReports,
              crossReferencedCatalog: catalogResults ?? [],
            });
            const synthesis = await completeWithAiProvider(
              config,
              {
                systemPrompt,
                messages: [
                  ...nextMessages,
                  {
                    role: 'assistant',
                    content:
                      completion.text ||
                      'He consultado las herramientas de catálogo y biblioteca en solo lectura.',
                  },
                  {
                    role: 'user',
                    content: `Resultados JSON de las herramientas ejecutadas (redacta una respuesta breve, clara y útil en español para el usuario sin pegar JSON crudo; si falta directorio o permiso, invítalo amablemente a usar los botones de la tarjeta):\n${toolPayloadSummary}`,
                  },
                ],
                sessionId: effectiveSessionId,
              },
              this.adapterOptions
            );
            if (synthesis.text.trim()) {
              const cleanedSynthesis = sanitizeAssistantReply(synthesis.text.trim());
              if (cleanedSynthesis) {
                finalReply = cleanedSynthesis;
              }
            }
          } catch {
            // Fall back cleanly to deterministic Spanish summary below
          }
        }

        if (!finalReply) {
          if (execResult.pendingInspectRequest) {
            const reqInspect = execResult.pendingInspectRequest;
            const fileNames = reqInspect.files.map((f) => `«${f.fileName}»`).join(', ');
            finalReply = `Antes de leer por dentro ${fileNames} (modo solo lectura) para ${reqInspect.reason.toLowerCase()}, necesito tu permiso. ¿Autorizas esta lectura interna?`;
          } else if (execResult.cleanupPlan) {
            const p = execResult.cleanupPlan;
            finalReply =
              p.discardItems.length > 0
                ? `Analicé **${p.seriesName}**: propongo conservar y ordenar **${p.keepItems.length}** ${p.keepItems.length === 1 ? 'libro' : 'libros'} y apartar **${p.discardItems.length}** ${p.discardItems.length === 1 ? 'copia duplicada o dañada' : 'copias duplicadas o dañadas'}.\n\n${p.confirmationQuestion}`
                : `Analicé **${p.seriesName}** (${p.keepItems.length} ${p.keepItems.length === 1 ? 'libro' : 'libros'}) y no encontré duplicados.\n\n${p.confirmationQuestion}`;
          } else if (execResult.workbenchCleanupPlan) {
            const wb = execResult.workbenchCleanupPlan;
            finalReply =
              wb.completedToClear.length > 0
                ? `Revisé la mesa de trabajo: **${wb.completedToClear.length}** ${wb.completedToClear.length === 1 ? 'libro ya está editado y exportado al NAS' : 'libros ya están editados y exportados al NAS'} y **${wb.remainingOnWorkbench.length}** ${wb.remainingOnWorkbench.length === 1 ? 'permanecerá' : 'permanecerán'} en la mesa.\n\n${wb.confirmationQuestion}`
                : wb.confirmationQuestion;
          } else if (libraryAccessPrompt?.kind === 'needs_directory') {
            finalReply =
              'Consulté las fuentes activas de la app. Para cruzar automáticamente qué libros ya tienes, indícame dónde está tu carpeta de biblioteca o índice SQLite (.db) y si deseas concederme permiso de solo lectura.';
          } else if (libraryAccessPrompt?.kind === 'needs_permission') {
            finalReply =
              'Consulté las fuentes activas de la app. Antes de revisar tu biblioteca local en modo solo lectura, necesito tu autorización desde la tarjeta de abajo.';
          } else {
            finalReply =
              execResult.summaries.join('\n') ||
              'Listo, he procesado tu solicitud en la mesa de edición.';
          }
        } else if (execResult.pendingInspectRequest) {
          if (!finalReply.includes('¿')) {
            const reqInspect = execResult.pendingInspectRequest;
            const fileNames = reqInspect.files.map((f) => `«${f.fileName}»`).join(', ');
            finalReply = `${finalReply}\n\nAntes de abrir ${fileNames} en modo solo lectura (${reqInspect.reason}), necesito tu confirmación. ¿Me autorizas a leer su contenido interno?`;
          }
        } else if (execResult.cleanupPlan) {
          if (
            !finalReply
              .toLowerCase()
              .includes('quieres mover los duplicados') &&
            !finalReply.includes('¿')
          ) {
            finalReply = `${finalReply}\n\n${execResult.cleanupPlan.confirmationQuestion}`;
          }
        } else if (execResult.workbenchCleanupPlan) {
          if (!finalReply.includes('¿')) {
            finalReply = `${finalReply}\n\n${execResult.workbenchCleanupPlan.confirmationQuestion}`;
          }
        } else if (execResult.summaries.length > 0 && execResult.readOnlyToolReports.length === 0) {
          const summaryBlock = execResult.summaries.join(' ');
          if (!finalReply.toLowerCase().includes(summaryBlock.toLowerCase().slice(0, 24))) {
            finalReply = `${finalReply}\n\n${summaryBlock}`;
          }
        }
      }

      finalReply = sanitizeAssistantReply(finalReply);
      if (!finalReply) {
        finalReply = 'Recibido. ¿Hay algo más en lo que pueda ayudarte?';
      }

      this.history = [
        ...nextMessages,
        { role: 'assistant' as const, content: finalReply },
      ].slice(-MAX_HISTORY_MESSAGES);

      return {
        reply: finalReply,
        mode: activeMode,
        assistantName: config.assistantName,
        modeChanged: false,
        actions,
        pendingConfirmation,
        catalogResults,
        libraryAccessPrompt,
      };
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : 'Ocurrió un error al consultar el proveedor de IA.';
      return {
        reply: msg,
        mode: activeMode,
        assistantName: config.assistantName,
        modeChanged: false,
        actions: [],
        isError: true,
      };
    }
  }
}
