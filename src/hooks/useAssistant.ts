import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_MASCOT_PREFERENCES,
  resolveMascotState,
} from '../lib/mascotState.ts';
import {
  extractBookPublishYear,
  groupAndOrderBooks,
  type BlockSortMode,
  type DuplicateBookInfo,
} from '../lib/seriesGrouping.ts';
import type {
  AiAppliedToolAction,
  AiChatMessage,
  AiConnectionTestResult,
  AiLibraryAccessPrompt,
  AiPendingConfirmation,
  AiPersonaMode,
  AiSettingsUpdateInput,
  AiSettingsView,
  BookDraft,
  BookNormalizationProposal,
  EpubBook,
  LibraryBookSummaryItem,
  LocalLibraryAccessConfig,
  LocalLibraryPermission,
  MascotPreferences,
  MascotPreferencesUpdateInput,
  MascotState,
  ProactiveSuggestion,
} from '../types/epub.ts';

const BROWSER_MASCOT_PREFS_KEY = 'epubprep-mascot-prefs';

function loadBrowserMascotPrefs(): MascotPreferences {
  try {
    const raw = window.localStorage.getItem(BROWSER_MASCOT_PREFS_KEY);
    if (!raw) return DEFAULT_MASCOT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<MascotPreferences>;
    return {
      visible: typeof parsed.visible === 'boolean' ? parsed.visible : true,
      backgroundMode:
        parsed.backgroundMode === 'transparent' ||
        parsed.backgroundMode === 'medallion' ||
        parsed.backgroundMode === 'auto'
          ? parsed.backgroundMode
          : 'transparent',
      size:
        parsed.size === 'small' || parsed.size === 'medium' || parsed.size === 'large'
          ? parsed.size
          : 'medium',
      customOverrides: {},
    };
  } catch {
    return DEFAULT_MASCOT_PREFERENCES;
  }
}

const DEFAULT_AI_SETTINGS_VIEW: AiSettingsView = {
  provider: 'openai_compatible',
  baseUrl: 'https://opencode.ai/inference/go/openai/v1',
  model: 'kimi-k3',
  hasApiKey: false,
  assistantName: 'Nova',
  hasWakeAssistantPhrase: false,
  returnLibraryPhrase: 'vuelve a la biblioteca',
  proactiveSuggestionsEnabled: true,
  encryptionBackend: 'local_aes',
  updatedAt: '',
};

const DEFAULT_LOCAL_LIBRARY_ACCESS: LocalLibraryAccessConfig = {
  libraryPath: '',
  pathKind: null,
  permission: 'unset',
  updatedAt: '',
};

interface UseAssistantParams {
  books: EpubBook[];
  draftsById: Record<string, BookDraft>;
  proposalsById: Record<string, BookNormalizationProposal>;
  blockSortModes: Record<string, BlockSortMode>;
  duplicatesById: Record<string, DuplicateBookInfo>;
  missingCountsByBlockId: Record<string, number>;
  defaultDestinationPath: string;
  onApplyToolActions: (actions: AiAppliedToolAction[]) => void;
  onConfirmDiscardDuplicates: (discardBookIds: string[]) => void;
  onConfirmPrepareNasExport: (bookIds: string[], destinationPath?: string) => void;
}

function buildRendererLibraryContext(
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal>,
  duplicatesById: Record<string, DuplicateBookInfo>
): LibraryBookSummaryItem[] {
  return books.map((book) => {
    const draft = draftsById[book.id];
    const proposal = proposalsById[book.id];
    const selectedCover = draft?.selectedCover;
    const coverWidth = selectedCover?.width ?? book.cover?.width ?? null;
    const coverHeight = selectedCover?.height ?? book.cover?.height ?? null;
    const coverSizeBytes = selectedCover?.sizeBytes ?? book.cover?.sizeBytes ?? null;

    let bestCandidateWidth: number | null = null;
    let bestCandidateHeight: number | null = null;
    for (const cand of proposal?.coverCandidates ?? []) {
      const candArea = (cand.width ?? 0) * (cand.height ?? 0);
      const bestArea = (bestCandidateWidth ?? 0) * (bestCandidateHeight ?? 0);
      if (candArea > bestArea) {
        bestCandidateWidth = cand.width;
        bestCandidateHeight = cand.height;
      }
    }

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
      bestCandidateCoverWidth: bestCandidateWidth,
      bestCandidateCoverHeight: bestCandidateHeight,
      coverCandidatesCount: proposal?.coverCandidates.length ?? 0,
      approved: Boolean(draft?.approved),
      duplicateGroupKey: duplicatesById[book.id]?.groupKey ?? null,
    };
  });
}

function makeMessageId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function createChatSessionUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Shared assistant state hook designed for Prompt 4 (AssistantDrawer) and Prompt 5
 * (Mascot + Floating Cloud) without duplicating state, IPC, persona mode, or proactive logic.
 */
export function useAssistant({
  books,
  draftsById,
  proposalsById,
  blockSortModes,
  duplicatesById,
  missingCountsByBlockId,
  defaultDestinationPath,
  onApplyToolActions,
  onConfirmDiscardDuplicates,
  onConfirmPrepareNasExport,
}: UseAssistantParams) {
  const [aiSettings, setAiSettings] = useState<AiSettingsView>(DEFAULT_AI_SETTINGS_VIEW);
  const [mode, setMode] = useState<AiPersonaMode>('librarian');
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [toolProgressMessage, setToolProgressMessage] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [mascotPrefs, setMascotPrefs] = useState<MascotPreferences>(loadBrowserMascotPrefs);
  const [localLibraryAccess, setLocalLibraryAccess] = useState<LocalLibraryAccessConfig>(
    DEFAULT_LOCAL_LIBRARY_ACCESS
  );
  const [isExportSuccessActive, setIsExportSuccessActive] = useState(false);
  const [seenProactiveSignature, setSeenProactiveSignature] = useState('');
  const exportSuccessTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionIdRef = useRef<string>(createChatSessionUuid());

  // Hydrate sanitized AI settings view, active persona mode, mascot prefs & local library access from Electron main
  useEffect(() => {
    if (!window.epubPrep) return;
    let active = true;
    void Promise.all([
      window.epubPrep.getAiSettings(),
      window.epubPrep.getAiPersonaState(),
      window.epubPrep.getMascotPreferences(),
      window.epubPrep.getLocalLibraryAccess(),
    ])
      .then(([loadedSettings, personaState, loadedMascotPrefs, loadedLibraryAccess]) => {
        if (!active) return;
        setAiSettings(loadedSettings);
        setMode(personaState.mode);
        setMascotPrefs(loadedMascotPrefs);
        setLocalLibraryAccess(loadedLibraryAccess);
      })
      .catch(() => {
        // Ignore boot hydration failures gracefully
      });

    const unsubscribeProgress = window.epubPrep.onAiToolProgress((event) => {
      if (!active) return;
      setToolProgressMessage(event.active && event.message ? event.message : null);
    });

    return () => {
      active = false;
      unsubscribeProgress();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (exportSuccessTimerRef.current) {
        clearTimeout(exportSuccessTimerRef.current);
      }
    };
  }, []);

  const isConfigured = useMemo(() => {
    if (aiSettings.hasApiKey) return true;
    if (aiSettings.provider === 'openai_compatible') {
      try {
        const host = new URL(aiSettings.baseUrl).hostname.toLowerCase();
        return (
          host === 'localhost' ||
          host === '127.0.0.1' ||
          host === '::1' ||
          host.endsWith('.local') ||
          /^192\.168\.\d+\.\d+$/.test(host)
        );
      } catch {
        return false;
      }
    }
    return false;
  }, [aiSettings]);

  // Proactive library diagnostics (runs locally at zero token cost!)
  const proactiveSuggestions = useMemo<ProactiveSuggestion[]>(() => {
    if (!aiSettings.proactiveSuggestionsEnabled || books.length === 0) {
      return [];
    }

    const suggestions: ProactiveSuggestion[] = [];

    // 1. Low-res covers (< 700px height) that already have HD candidates available
    let lowResWithHdCount = 0;
    for (const book of books) {
      const draft = draftsById[book.id];
      const currentHeight = draft?.selectedCover?.height ?? book.cover?.height ?? 0;
      const candidates = proposalsById[book.id]?.coverCandidates ?? [];
      const hasHdCandidate = candidates.some((c) => (c.height ?? 0) >= 900);
      if ((currentHeight === 0 || currentHeight < 700) && hasHdCandidate) {
        lowResWithHdCount += 1;
      }
    }
    if (lowResWithHdCount > 0) {
      suggestions.push({
        id: 'proactive-low-res-covers',
        kind: 'low_res_cover',
        count: lowResWithHdCount,
        title:
          lowResWithHdCount === 1
            ? '1 portada baja con alternativa HD lista'
            : `${lowResWithHdCount} portadas bajas con alternativas HD`,
        description:
          'Hay portadas por debajo de 700 px con mejores candidatas listas para aplicar automáticamente.',
        actionLabel: 'Mejorar portadas',
        actionKind: 'optimize',
        actionPrompt: 'Selecciona las mejores portadas HD para los libros con resolución baja.',
      });
    }

    // 2. Duplicate books across blocks
    const dupGroups = new Set(Object.values(duplicatesById).map((d) => d.groupKey));
    if (dupGroups.size > 0) {
      suggestions.push({
        id: 'proactive-duplicates',
        kind: 'duplicates',
        count: dupGroups.size,
        title:
          dupGroups.size === 1
            ? '1 título posiblemente duplicado'
            : `${dupGroups.size} títulos posiblemente duplicados`,
        description:
          'Puedo conservar la copia con mejor portada y peso y pedirte confirmación antes de descartar las demás.',
        actionLabel: 'Revisar duplicados',
        actionKind: 'discard_duplicates',
        actionPrompt:
          'Analiza los libros duplicados y prepara la confirmación para conservar la copia de mayor calidad.',
      });
    }

    // 3. Sagas with unconfirmed order
    const blocks = groupAndOrderBooks(books, draftsById, proposalsById, blockSortModes);
    const unconfirmedSagas = blocks.filter(
      (b) => b.kind === 'saga' && b.orderStatus === 'unconfirmed'
    );
    if (unconfirmedSagas.length > 0) {
      const firstSaga = unconfirmedSagas[0];
      suggestions.push({
        id: 'proactive-unconfirmed-order',
        kind: 'unconfirmed_order',
        count: unconfirmedSagas.length,
        seriesName: firstSaga.title,
        title:
          unconfirmedSagas.length === 1
            ? `Saga «${firstSaga.title}» con orden sin confirmar`
            : `${unconfirmedSagas.length} sagas con orden sin confirmar`,
        description:
          'Faltan índices reales verificados. Puedes auto-optimizar o pedir ayuda al bibliotecario.',
        actionLabel: 'Resolver orden',
        actionKind: 'chat',
        actionPrompt: `Ayúdame a ordenar correctamente los tomos de la saga "${firstSaga.title}" según su orden oficial de publicación y actualiza los índices.`,
      });
    }

    // 4. Detected missing books in sagas
    const totalMissing = Object.values(missingCountsByBlockId).reduce((acc, n) => acc + n, 0);
    if (totalMissing > 0) {
      suggestions.push({
        id: 'proactive-missing-books',
        kind: 'missing_books',
        count: totalMissing,
        title:
          totalMissing === 1
            ? '1 tomo faltante detectado en tus sagas'
            : `${totalMissing} tomos faltantes detectados en tus sagas`,
        description: 'Revisa «Ver faltantes» en el bloque de la saga para consultar Kobo Store y catálogos.',
        actionLabel: 'Consultar bibliotecario',
        actionKind: 'chat',
        actionPrompt: 'Resume qué libros tengo cargados por saga y qué me recomiendas completar primero.',
      });
    }

    return suggestions;
  }, [
    aiSettings.proactiveSuggestionsEnabled,
    blockSortModes,
    books,
    draftsById,
    duplicatesById,
    missingCountsByBlockId,
    proposalsById,
  ]);

  const saveAiSettings = useCallback(async (input: AiSettingsUpdateInput): Promise<AiSettingsView> => {
    if (window.epubPrep) {
      const updated = await window.epubPrep.saveAiSettings(input);
      setAiSettings(updated);
      return updated;
    }
    let nextView = DEFAULT_AI_SETTINGS_VIEW;
    setAiSettings((prev) => {
      nextView = {
        ...prev,
        provider: input.provider ?? prev.provider,
        baseUrl: input.baseUrl?.trim() || prev.baseUrl,
        model: input.model?.trim() || prev.model,
        hasApiKey: input.clearApiKey
          ? false
          : input.apiKey?.trim()
            ? true
            : prev.hasApiKey,
        assistantName: input.assistantName?.trim() || prev.assistantName,
        hasWakeAssistantPhrase: input.clearWakeAssistantPhrase
          ? false
          : input.wakeAssistantPhrase?.trim()
            ? true
            : prev.hasWakeAssistantPhrase,
        returnLibraryPhrase: input.returnLibraryPhrase?.trim() || prev.returnLibraryPhrase,
        proactiveSuggestionsEnabled:
          typeof input.proactiveSuggestionsEnabled === 'boolean'
            ? input.proactiveSuggestionsEnabled
            : prev.proactiveSuggestionsEnabled,
        updatedAt: new Date().toISOString(),
      };
      return nextView;
    });
    return nextView;
  }, []);

  const testConnection = useCallback(
    async (override?: AiSettingsUpdateInput): Promise<AiConnectionTestResult> => {
      if (window.epubPrep) {
        return window.epubPrep.testAiConnection(override);
      }
      return {
        ok: false,
        provider: override?.provider ?? aiSettings.provider,
        model: override?.model ?? aiSettings.model,
        latencyMs: 0,
        message:
          'Las pruebas de conexión a proveedores de IA y el cifrado con safeStorage se ejecutan en la aplicación de escritorio Electron.',
      };
    },
    [aiSettings.model, aiSettings.provider]
  );

  const sendMessage = useCallback(
    async (
      rawText: string,
      options?: { oneTimeLibraryApproval?: boolean; silentUserBubble?: boolean }
    ) => {
      const text = rawText.trim();
      if (!text || isThinking) return;

      if (!options?.silentUserBubble) {
        const userMsg: AiChatMessage = {
          id: makeMessageId('user'),
          role: 'user',
          content: text,
          mode,
          timestamp: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, userMsg]);
      }

      setIsThinking(true);
      setToolProgressMessage(null);
      setLastError(null);

      try {
        if (!window.epubPrep) {
          const previewMsg: AiChatMessage = {
            id: makeMessageId('assistant'),
            role: 'assistant',
            content:
              'El asistente IA multiproveedor, la consulta a fuentes externas y el escaneo local con permiso se ejecutan desde el proceso principal de Electron en escritorio. En modo vista previa web puedes seguir usando el Auto-Optimizador local.',
            mode,
            timestamp: new Date().toISOString(),
          };
          setMessages((prev) => [...prev, previewMsg]);
          return;
        }

        const libraryContext =
          mode === 'librarian'
            ? buildRendererLibraryContext(books, draftsById, proposalsById, duplicatesById)
            : [];

        const response = await window.epubPrep.sendAiChatMessage({
          message: text,
          sessionId: sessionIdRef.current,
          oneTimeLibraryApproval: options?.oneTimeLibraryApproval === true,
          books,
          draftsById,
          proposalsById,
          libraryContext,
          defaultDestinationPath,
        });

        setMode(response.mode);
        if (response.isError) {
          setLastError(response.reply);
        }

        if (response.actions.length > 0) {
          onApplyToolActions(response.actions);
        }

        const assistantMsg: AiChatMessage = {
          id: makeMessageId('assistant'),
          role: 'assistant',
          content: response.reply,
          mode: response.mode,
          timestamp: new Date().toISOString(),
          actions: response.actions.length > 0 ? response.actions : undefined,
          pendingConfirmation: response.pendingConfirmation,
          catalogResults:
            response.catalogResults && response.catalogResults.length > 0
              ? response.catalogResults
              : undefined,
          libraryAccessPrompt: response.libraryAccessPrompt,
          isModeTransition: response.modeChanged,
          isError: response.isError,
        };

        setMessages((prev) => [...prev, assistantMsg]);
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : 'No se pudo completar la consulta al asistente de IA.';
        setLastError(msg);
        setMessages((prev) => [
          ...prev,
          {
            id: makeMessageId('err'),
            role: 'assistant',
            content: msg,
            mode,
            timestamp: new Date().toISOString(),
            isError: true,
          },
        ]);
      } finally {
        setIsThinking(false);
        setToolProgressMessage(null);
      }
    },
    [
      books,
      defaultDestinationPath,
      draftsById,
      duplicatesById,
      isThinking,
      mode,
      onApplyToolActions,
      proposalsById,
    ]
  );

  const confirmPendingAction = useCallback(
    (messageId: string, confirmation: AiPendingConfirmation) => {
      if (confirmation.status !== 'pending') return;

      if (
        confirmation.toolName === 'discard_duplicates' &&
        confirmation.payload.discardBookIds &&
        confirmation.payload.discardBookIds.length > 0
      ) {
        onConfirmDiscardDuplicates(confirmation.payload.discardBookIds);
      } else if (
        confirmation.toolName === 'prepare_nas_export' &&
        confirmation.payload.bookIds &&
        confirmation.payload.bookIds.length > 0
      ) {
        onConfirmPrepareNasExport(
          confirmation.payload.bookIds,
          confirmation.payload.destinationPath
        );
      }

      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId && m.pendingConfirmation
            ? {
                ...m,
                pendingConfirmation: { ...m.pendingConfirmation, status: 'confirmed' },
              }
            : m
        )
      );
    },
    [onConfirmDiscardDuplicates, onConfirmPrepareNasExport]
  );

  const cancelPendingAction = useCallback((messageId: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.pendingConfirmation
          ? {
              ...m,
              pendingConfirmation: { ...m.pendingConfirmation, status: 'cancelled' },
            }
          : m
      )
    );
  }, []);

  const proactiveSignature = useMemo(
    () => proactiveSuggestions.map((s) => `${s.id}:${s.count}`).join('|'),
    [proactiveSuggestions]
  );

  // Mark proactive suggestions as seen once the user opens the cloud
  useEffect(() => {
    if (isOpen && proactiveSignature) {
      setSeenProactiveSignature(proactiveSignature);
    }
  }, [isOpen, proactiveSignature]);

  const hasUnreadProactiveSuggestions = useMemo(
    () =>
      mode === 'librarian' &&
      proactiveSuggestions.length > 0 &&
      proactiveSignature !== seenProactiveSignature,
    [mode, proactiveSignature, proactiveSuggestions.length, seenProactiveSignature]
  );

  const mascotState = useMemo<MascotState>(
    () =>
      resolveMascotState({
        isExportingSuccess: isExportSuccessActive,
        isThinking,
        hasError: Boolean(lastError),
        isAiConnected: isConfigured,
        personaMode: mode,
        hasUnreadProactiveSuggestions,
      }),
    [
      hasUnreadProactiveSuggestions,
      isConfigured,
      isExportSuccessActive,
      isThinking,
      lastError,
      mode,
    ]
  );

  const triggerExportSuccess = useCallback((durationMs = 3000) => {
    if (exportSuccessTimerRef.current) {
      clearTimeout(exportSuccessTimerRef.current);
    }
    setIsExportSuccessActive(true);
    exportSuccessTimerRef.current = setTimeout(() => {
      setIsExportSuccessActive(false);
      exportSuccessTimerRef.current = null;
    }, durationMs);
  }, []);

  const dismissError = useCallback(() => {
    setLastError(null);
  }, []);

  const saveMascotPrefs = useCallback(
    async (partial: MascotPreferencesUpdateInput): Promise<MascotPreferences> => {
      if (window.epubPrep) {
        const updated = await window.epubPrep.saveMascotPreferences(partial);
        setMascotPrefs(updated);
        return updated;
      }
      let nextPrefs = mascotPrefs;
      setMascotPrefs((prev) => {
        nextPrefs = {
          ...prev,
          visible: typeof partial.visible === 'boolean' ? partial.visible : prev.visible,
          backgroundMode: partial.backgroundMode ?? prev.backgroundMode,
          size: partial.size ?? prev.size,
        };
        try {
          window.localStorage.setItem(
            BROWSER_MASCOT_PREFS_KEY,
            JSON.stringify({
              visible: nextPrefs.visible,
              backgroundMode: nextPrefs.backgroundMode,
              size: nextPrefs.size,
            })
          );
        } catch {
          // Ignore storage errors
        }
        return nextPrefs;
      });
      return nextPrefs;
    },
    [mascotPrefs]
  );

  const pickMascotOverride = useCallback(
    async (state: MascotState): Promise<MascotPreferences | null> => {
      if (!window.epubPrep) return null;
      const updated = await window.epubPrep.pickMascotOverrideAsset(state);
      if (updated) {
        setMascotPrefs(updated);
      }
      return updated;
    },
    []
  );

  const resetMascotOverrides = useCallback(
    async (state?: MascotState): Promise<MascotPreferences> => {
      if (window.epubPrep) {
        const updated = await window.epubPrep.resetMascotOverrides(state);
        setMascotPrefs(updated);
        return updated;
      }
      let nextPrefs = mascotPrefs;
      setMascotPrefs((prev) => {
        if (!state) {
          nextPrefs = { ...prev, customOverrides: {} };
        } else {
          const nextOverrides = { ...prev.customOverrides };
          delete nextOverrides[state];
          nextPrefs = { ...prev, customOverrides: nextOverrides };
        }
        return nextPrefs;
      });
      return nextPrefs;
    },
    [mascotPrefs]
  );

  const saveLocalLibraryAccess = useCallback(
    async (partial: {
      libraryPath?: string;
      permission?: LocalLibraryPermission;
    }): Promise<LocalLibraryAccessConfig> => {
      if (window.epubPrep) {
        const updated = await window.epubPrep.saveLocalLibraryAccess(partial);
        setLocalLibraryAccess(updated);
        return updated;
      }
      let next = localLibraryAccess;
      setLocalLibraryAccess((prev) => {
        const libraryPath =
          typeof partial.libraryPath === 'string' ? partial.libraryPath.trim() : prev.libraryPath;
        next = {
          libraryPath,
          pathKind: libraryPath
            ? /\.(db|sqlite|sqlite3)$/i.test(libraryPath)
              ? 'sqlite'
              : 'directory'
            : null,
          permission: partial.permission ?? prev.permission,
          updatedAt: new Date().toISOString(),
        };
        return next;
      });
      return next;
    },
    [localLibraryAccess]
  );

  const pickLocalLibraryTarget = useCallback(
    async (pickerMode: 'directory' | 'sqlite' = 'directory'): Promise<LocalLibraryAccessConfig | null> => {
      if (!window.epubPrep) return null;
      const updated = await window.epubPrep.pickLocalLibraryTarget(pickerMode);
      if (updated) {
        setLocalLibraryAccess(updated);
        // Reflect newly selected path immediately inside any pending conversational permission card
        setMessages((prev) =>
          prev.map((m) =>
            m.libraryAccessPrompt && m.libraryAccessPrompt.status === 'pending'
              ? {
                  ...m,
                  libraryAccessPrompt: {
                    ...m.libraryAccessPrompt,
                    kind: 'needs_permission',
                    currentPath: updated.libraryPath,
                    pathKind: updated.pathKind,
                    permission: updated.permission,
                  },
                }
              : m
          )
        );
      }
      return updated;
    },
    []
  );

  const revokeLocalLibraryAccess = useCallback(async (): Promise<LocalLibraryAccessConfig> => {
    if (window.epubPrep) {
      const cleared = await window.epubPrep.revokeLocalLibraryAccess();
      setLocalLibraryAccess(cleared);
      return cleared;
    }
    setLocalLibraryAccess(DEFAULT_LOCAL_LIBRARY_ACCESS);
    return DEFAULT_LOCAL_LIBRARY_ACCESS;
  }, []);

  const resolveLibraryAccessPrompt = useCallback(
    async (
      messageId: string,
      prompt: AiLibraryAccessPrompt,
      decision: 'granted_always' | 'granted_once' | 'declined'
    ) => {
      if (prompt.status !== 'pending') return;

      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId && m.libraryAccessPrompt
            ? {
                ...m,
                libraryAccessPrompt: {
                  ...m.libraryAccessPrompt,
                  status: decision,
                },
              }
            : m
        )
      );

      if (decision === 'declined') {
        setMessages((prev) => [
          ...prev,
          {
            id: makeMessageId('assistant'),
            role: 'assistant',
            content:
              'Entendido, no leeré tu biblioteca local. Arriba tienes el listado completo consultado desde las fuentes online activas.',
            mode: 'librarian',
            timestamp: new Date().toISOString(),
          },
        ]);
        return;
      }

      if (decision === 'granted_always') {
        await saveLocalLibraryAccess({ permission: 'granted_always' });
        await sendMessage(prompt.originalUserMessage, { silentUserBubble: true });
        return;
      }

      // 'granted_once': keep stored policy as 'ask_every_time' and run a single validated scan
      await saveLocalLibraryAccess({ permission: 'ask_every_time' });
      await sendMessage(prompt.originalUserMessage, {
        oneTimeLibraryApproval: true,
        silentUserBubble: true,
      });
    },
    [saveLocalLibraryAccess, sendMessage]
  );

  const openExternalHttpsUrl = useCallback(async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed.toLowerCase().startsWith('https://')) {
      setLastError('Solo se permiten enlaces externos seguros con protocolo https://.');
      return;
    }
    if (window.epubPrep) {
      const res = await window.epubPrep.openExternalHttpsUrl(trimmed);
      if (!res.ok && res.error) {
        setLastError(res.error);
      }
    }
  }, []);

  const resetChat = useCallback(async () => {
    sessionIdRef.current = createChatSessionUuid();
    setMessages([]);
    setLastError(null);
    setToolProgressMessage(null);
    if (window.epubPrep) {
      const res = await window.epubPrep.resetAiChatSession();
      setMode(res.mode);
    } else {
      setMode('librarian');
    }
  }, []);

  return {
    aiSettings,
    isConfigured,
    mode,
    messages,
    isThinking,
    toolProgressMessage,
    lastError,
    dismissError,
    isOpen,
    setIsOpen,
    proactiveSuggestions,
    hasUnreadProactiveSuggestions,
    mascotPrefs,
    mascotState,
    localLibraryAccess,
    triggerExportSuccess,
    saveMascotPrefs,
    pickMascotOverride,
    resetMascotOverrides,
    saveLocalLibraryAccess,
    pickLocalLibraryTarget,
    revokeLocalLibraryAccess,
    resolveLibraryAccessPrompt,
    openExternalHttpsUrl,
    saveAiSettings,
    testConnection,
    sendMessage,
    confirmPendingAction,
    cancelPendingAction,
    resetChat,
  };
}
