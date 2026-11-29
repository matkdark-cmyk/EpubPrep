import { randomUUID } from 'node:crypto';
import type {
  AiChatRequest,
  AiChatResponse,
  AiPersonaMode,
} from '../../src/types/epub.ts';
import {
  buildLightweightLibraryContext,
  executeLibraryToolCalls,
  LIBRARY_TOOL_DEFINITIONS,
} from './libraryTools.ts';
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
 * and Library Tools. Designed to live exclusively in Electron's main process and be
 * easily reusable or connectable to an external home assistant in the future.
 */
export class AiChatService {
  private readonly secretStore: AiSecretStore;
  private readonly persona: PersonaManager;
  private readonly adapterOptions: ProviderAdapterOptions;
  private history: UnifiedChatMessage[] = [];
  private sessionId: string = randomUUID();

  constructor(options: {
    secretStore: AiSecretStore;
    persona?: PersonaManager;
    adapterOptions?: ProviderAdapterOptions;
  }) {
    this.secretStore = options.secretStore;
    this.persona = options.persona ?? new PersonaManager();
    this.adapterOptions = options.adapterOptions ?? {};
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

  public async handleChatMessage(request: AiChatRequest): Promise<AiChatResponse> {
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
      // Clear previous persona thread so the new mode starts cleanly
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
      let finalReply = completion.text;

      if (activeMode === 'librarian' && completion.toolCalls.length > 0) {
        const execResult = await executeLibraryToolCalls(completion.toolCalls, {
          books: request.books,
          draftsById: request.draftsById,
          proposalsById: request.proposalsById,
          defaultDestinationPath: request.defaultDestinationPath,
          aiConfig: config,
          adapterOptions: this.adapterOptions,
        });

        actions = execResult.actions;
        pendingConfirmation = execResult.pendingConfirmation;

        if (!finalReply) {
          finalReply =
            execResult.summaries.join('\n') ||
            'Listo, he procesado tu solicitud en la mesa de edición.';
        } else if (execResult.summaries.length > 0) {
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
