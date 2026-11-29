import type { AiPersonaMode, LibraryBookSummaryItem } from '../../src/types/epub.ts';
import { DEFAULT_ASSISTANT_NAME, DEFAULT_RETURN_LIBRARY_PHRASE } from './secretStore.ts';

export interface PersonaTriggerConfig {
  assistantName: string;
  wakeAssistantPhrase: string;
  returnLibraryPhrase: string;
}

export interface PersonaEvaluationResult {
  mode: AiPersonaMode;
  modeChanged: boolean;
  transitionReply?: string;
}

/**
 * Normalizes phrases for deterministic trigger detection:
 * ignores uppercase/lowercase, Spanish accents/diacritics, and punctuation.
 */
export function normalizeTriggerPhrase(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether normalized user input matches or contains the configured trigger phrase
 * at whole-word boundaries (preventing accidental substring triggers).
 */
export function matchesTriggerPhrase(userMessage: string, configuredPhrase: string): boolean {
  const normPhrase = normalizeTriggerPhrase(configuredPhrase);
  if (!normPhrase || normPhrase.length < 2) return false;

  const normMessage = normalizeTriggerPhrase(userMessage);
  if (!normMessage) return false;

  if (normMessage === normPhrase) return true;

  const boundaryRegex = new RegExp(`(?:^|\\s)${escapeRegExp(normPhrase)}(?:\\s|$)`);
  return boundaryRegex.test(normMessage);
}

/**
 * Session-persistent dual-mode persona state machine:
 * - Starts in 'librarian' mode (Bibliotecario y Catalogador Profesional with EpubPrep tools).
 * - Switches deterministically to 'assistant' mode when user's configured wakeAssistantPhrase is detected.
 * - Stays in 'assistant' mode across follow-up messages until returnLibraryPhrase is detected.
 */
export class PersonaManager {
  private mode: AiPersonaMode = 'librarian';

  public getMode(): AiPersonaMode {
    return this.mode;
  }

  public resetToLibrarian(): AiPersonaMode {
    this.mode = 'librarian';
    return this.mode;
  }

  /**
   * Evaluates incoming user message BEFORE invoking the LLM.
   * Transitions deterministically in code and returns a brief confirmation message
   * matching the newly activated mode.
   */
  public evaluateMessage(
    userMessage: string,
    config: PersonaTriggerConfig
  ): PersonaEvaluationResult {
    const assistantName = config.assistantName.trim() || DEFAULT_ASSISTANT_NAME;
    const returnPhrase = config.returnLibraryPhrase.trim() || DEFAULT_RETURN_LIBRARY_PHRASE;
    const wakePhrase = config.wakeAssistantPhrase.trim();

    if (this.mode === 'librarian' && wakePhrase && matchesTriggerPhrase(userMessage, wakePhrase)) {
      this.mode = 'assistant';
      return {
        mode: 'assistant',
        modeChanged: true,
        transitionReply: `¡Listo! Ya volví en mí. Soy ${assistantName}, en modo asistente personal. Puedes hablarme de lo que necesites y, cuando quieras retomar tus libros, solo dime «${returnPhrase}».`,
      };
    }

    if (this.mode === 'assistant' && matchesTriggerPhrase(userMessage, returnPhrase)) {
      this.mode = 'librarian';
      return {
        mode: 'librarian',
        modeChanged: true,
        transitionReply:
          'De vuelta en la biblioteca. He reactivado el modo Bibliotecario y las herramientas de EpubPrep para ordenar sagas, mejorar portadas y preparar envíos al NAS.',
      };
    }

    return {
      mode: this.mode,
      modeChanged: false,
    };
  }

  public buildSystemPrompt(
    config: { assistantName: string; returnLibraryPhrase: string },
    libraryContext: LibraryBookSummaryItem[]
  ): string {
    const assistantName = config.assistantName.trim() || DEFAULT_ASSISTANT_NAME;

    if (this.mode === 'assistant') {
      return [
        `Eres ${assistantName}, un asistente personal conversacional, cercano, claro y útil en español.`,
        'En este modo NO actúas como bibliotecario ni catalogador y NO tienes herramientas de EpubPrep activas.',
        'Responde consultas generales, ayuda con ideas, organización cotidiana o cualquier tema que el usuario te plantee con naturalidad y precisión.',
        'Mantén respuestas concisas, honestas y bien estructuradas en español.',
      ].join('\n');
    }

    const compactContext =
      libraryContext.length > 0
        ? JSON.stringify(libraryContext.slice(0, 80))
        : '[]';

    return [
      'Eres el Bibliotecario y Catalogador Profesional de EpubPrep, respondiendo siempre en español claro y amable.',
      'Tu especialidad son sagas literarias, ediciones en español, orden oficial de publicación frente a orden cronológico interno, selección de portadas HD para eReaders Kobo Clara Colour y organización limpia para Calibre-Web Automated.',
      'REGLAS ESTRICTAS:',
      '1. Nunca inventes índices de saga por orden alfabético; usa orden real de publicación o cronológico verificado.',
      '2. Cuando el usuario pida ordenar, limpiar títulos, mejorar portadas, editar metadatos, descartar duplicados o preparar el envío al NAS, invoca la herramienta adecuada.',
      '3. Para acciones irreversibles o de disco (discard_duplicates y prepare_nas_export), la app siempre mostrará una tarjeta de confirmación en 1 clic antes de ejecutar.',
      '4. Nunca asumas que tienes acceso al contenido interno de los archivos .epub; solo trabajas con el resumen ligero de metadatos actual.',
      `CONTEXTO ACTUAL DE LA MESA DE EDICIÓN (${libraryContext.length} libros en sesión):`,
      compactContext,
    ].join('\n');
  }
}
