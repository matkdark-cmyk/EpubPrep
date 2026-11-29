import { randomUUID } from 'node:crypto';
import type {
  AiChatRequest,
  AiChatResponse,
  AiLibraryAccessPrompt,
  AiPersonaMode,
  CatalogSourceItem,
  LocalLibraryAccessConfig,
  SearchSourceConfig,
} from '../../src/types/epub.ts';
import {
  buildLightweightLibraryContext,
  executeLibraryToolCalls,
  LIBRARY_TOOL_DEFINITIONS,
} from './libraryTools.ts';
import type { LocalLibraryAccessStore } from './localLibraryStore.ts';
import { PersonaManager } from './personaManager.ts';
import {
  completeWithAiProvider,
  getUnconfiguredMessage,
  isAiProviderConfigured,
  type ProviderAdapterOptions,
  type UnifiedChatMessage,
} from './providerAdapter.ts';
import type { AiSecretStore } from './secretStore.ts';

const MAX_HISTORY_MESSAGES = 16;

/**
 * Decoupled session orchestrator combining PersonaManager, Multi-Provider AI Adapter,
 * and Library Tools (including read-only catalog search & permission-gated local library scan).
 * Lives exclusively in Electron's main process.
 */
export class AiChatService {
  private readonly secretStore: AiSecretStore;
  private readonly persona: PersonaManager;
  private readonly adapterOptions: ProviderAdapterOptions;
  private readonly getSearchSources?: () => SearchSourceConfig[];
  private readonly localLibraryStore?: LocalLibraryAccessStore;
  private readonly providerTimeoutMs?: number;
  private history: UnifiedChatMessage[] = [];
  private sessionId: string = randomUUID();

  constructor(options: {
    secretStore: AiSecretStore;
    persona?: PersonaManager;
    adapterOptions?: ProviderAdapterOptions;
    getSearchSources?: () => SearchSourceConfig[];
    localLibraryStore?: LocalLibraryAccessStore;
    providerTimeoutMs?: number;
  }) {
    this.secretStore = options.secretStore;
    this.persona = options.persona ?? new PersonaManager();
    this.adapterOptions = options.adapterOptions ?? {};
    this.getSearchSources = options.getSearchSources;
    this.localLibraryStore = options.localLibraryStore;
    this.providerTimeoutMs = options.providerTimeoutMs;
  }

  public getPersonaState(): { mode: AiPersonaMode; assistantName: string } {
    const cfg = this.secretStore.getDecryptedConfig();
    return {
      mode: this.persona.getMode(),
      assistantName: cfg.assistantName,
    };
  }

  public resetSession(): { mode: AiPersonaMode } {
    this.history = [];
    this.sessionId = randomUUID();
    const mode = this.persona.resetToLibrarian();
    return { mode };
  }

  public async handleChatMessage(
    request: AiChatRequest,
    callbacks?: { onToolProgress?: (message: string) => void }
  ): Promise<AiChatResponse> {
    const trimmed = request.message.trim();
    const config = this.secretStore.getDecryptedConfig();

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
      return {
        reply: evaluation.transitionReply ?? '',
        mode: evaluation.mode,
        assistantName: config.assistantName,
        modeChanged: true,
        actions: [],
      };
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
    const libraryContext =
      activeMode === 'librarian'
        ? request.libraryContext.length > 0
          ? request.libraryContext
          : buildLightweightLibraryContext(
              request.books,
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

      let actions: AiChatResponse['actions'] = [];
      let pendingConfirmation: AiChatResponse['pendingConfirmation'];
      let catalogResults: CatalogSourceItem[] | undefined;
      let libraryAccessPrompt: AiLibraryAccessPrompt | undefined;
      let finalReply = completion.text;

      if (activeMode === 'librarian' && completion.toolCalls.length > 0) {
        const localLibraryConfig: LocalLibraryAccessConfig =
          this.localLibraryStore?.getConfig() ?? {
            libraryPath: '',
            pathKind: null,
            permission: 'unset',
            updatedAt: '',
          };

        const execResult = await executeLibraryToolCalls(completion.toolCalls, {
          books: request.books,
          draftsById: request.draftsById,
          proposalsById: request.proposalsById,
          defaultDestinationPath: request.defaultDestinationPath,
          aiConfig: config,
          adapterOptions: this.adapterOptions,
          searchSources: this.getSearchSources?.(),
          localLibraryConfig,
          userValidatedOneTimeApproval: request.oneTimeLibraryApproval === true,
          providerTimeoutMs: this.providerTimeoutMs,
          onToolProgress: callbacks?.onToolProgress,
        });

        actions = execResult.actions;
        pendingConfirmation = execResult.pendingConfirmation;
        catalogResults = execResult.crossReferencedCatalog;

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
              finalReply = synthesis.text.trim();
            }
          } catch {
            // Fall back cleanly to deterministic Spanish summary below
          }
        }

        if (!finalReply) {
          if (libraryAccessPrompt?.kind === 'needs_directory') {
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
        } else if (execResult.summaries.length > 0 && execResult.readOnlyToolReports.length === 0) {
          const summaryBlock = execResult.summaries.join(' ');
          if (!finalReply.toLowerCase().includes(summaryBlock.toLowerCase().slice(0, 24))) {
            finalReply = `${finalReply}\n\n${summaryBlock}`;
          }
        }
      }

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
