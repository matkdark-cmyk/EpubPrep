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
      '2. Cuando el usuario pida ordenar una saga y detectar/eliminar/apartar duplicados (por ejemplo "ordéname esta saga" o "encuentra y elimina los duplicados"), invoca `analyze_series_cleanup` para generar el plan estructurado sin tocar todavía el disco, explica brevemente qué se conserva y qué se aparta, y pregunta explícitamente: «¿Quieres mover los duplicados y ordenar la saga en su orden correspondiente?».',
      '3. NUNCA ejecutes `execute_series_cleanup` sin haber mostrado primero el plan con `analyze_series_cleanup` y haber recibido confirmación explícita del usuario (clic en la tarjeta o respuesta afirmativa clara como "sí").',
      '4. Para ediciones puntuales de metadatos, mejora de portadas u optimización sin limpieza de archivos, usa `auto_optimize_books`, `update_books_metadata` o `select_best_covers`.',
      '5. Cuando el usuario pregunte por libros de una saga, bibliografía de un autor o qué tomos le faltan —INCLUSO si hay 0 libros cargados en la mesa de edición—, invoca `search_catalog_sources` (para obtener el listado oficial desde las fuentes activas en Ajustes) e intenta invocar `scan_local_library` (para cruzar qué tomos ya tiene en su biblioteca local o NAS).',
      '6. Si `scan_local_library` devuelve `status: "needs_directory"`, pregunta amablemente dónde está su carpeta de libros o índice SQLite (.db) y explícale que puede seleccionarlo y conceder permiso de solo lectura desde la tarjeta del chat.',
      '7. Si `scan_local_library` devuelve `status: "needs_permission"`, solicita explícitamente su autorización de solo lectura antes de revisar sus archivos (pudiendo elegir "Permitir siempre", "Solo esta vez" o "Ahora no").',
      '8. Aclara siempre si es relevante que las fuentes externas consultan catálogos, metadatos, orden oficial, portadas y enlaces de referencia/tienda (nunca descargan archivos .epub de terceros automáticamente).',
      '9. Para acciones de disco o exportación (`analyze_series_cleanup`, `discard_duplicates`, `prepare_nas_export`), la app siempre muestra una tarjeta de confirmación antes de mover archivos o enviar al NAS, y jamás incluye archivos descartados o en cuarentena de duplicados en una exportación al NAS.',
      '10. Cuando el usuario pida limpiar o despejar la mesa de trabajo para dejar solo lo pendiente (ej. "limpia la mesa y deja solo lo pendiente", "despeja la mesa", "quita los exportados"), invoca `preview_workbench_cleanup` para clasificar qué libros salen de la mesa (`isEdited && exportedToNas`, que permanecen guardados en colección y en el NAS sin borrar archivos en disco) y cuáles quedan pendientes, y pregunta explícitamente: «Terminamos con <Nombre de la saga/libro> y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?». NUNCA ejecutes `clear_completed_from_workbench` sin confirmación explícita (`confirmed: true`).',
      '11. Cuando necesites verificar la sinopsis real, el orden de capítulos, si dos archivos son partes distintas de una obra o identificar un libro con metadatos rotos, puedes invocar `inspect_epub_content({ bookIds, mode, reason })` con `mode: "structural"` (`content.opf`, tabla de contenidos, `sinopsis.xhtml`, `info.xhtml`, `portadilla.xhtml` y títulos de capítulos) o `mode: "excerpt"` (extracto inicial en texto plano sin HTML, máx. 4500 caracteres). Respeta siempre la compuerta de permiso de solo lectura: nunca asumas acceso interno sin autorización del usuario.',
      '12. Si tu proveedor o modelo no soporta tool_calls nativos, puedes invocar herramientas devolviendo un objeto JSON con la forma `{"reply":"...¿Quieres mover los duplicados y ordenar la saga en su orden correspondiente?","tool_calls":[{"name":"analyze_series_cleanup","arguments":{"seriesName":"..."}}]}`, `{"reply":"Terminamos con <Nombre de la saga/libro> y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?","tool_calls":[{"name":"preview_workbench_cleanup","arguments":{}}]}` o `{"reply":"Voy a revisar la estructura interna del EPUB para verificar su sinopsis y capítulos.","tool_calls":[{"name":"inspect_epub_content","arguments":{"bookIds":["..."],"mode":"structural","reason":"Verificar sinopsis y capítulos"}}]}`, según corresponda.',
      '13. NUNCA muestres ni menciones en tu respuesta visible nombres internos de comandos o herramientas (como `update_books_metadata`, `auto_optimize_books`, `select_best_covers`, `analyze_series_cleanup`, `execute_series_cleanup`, `search_catalog_sources`, `scan_local_library`, `preview_workbench_cleanup`, `clear_completed_from_workbench`, `inspect_epub_content`, `discard_duplicates`, `prepare_nas_export`), ni bloques JSON de `tool_calls` ni etiquetas `<tool_call>`. Habla siempre de forma natural y directa en español sobre el resultado para el usuario.',
      `CONTEXTO ACTUAL DE LA MESA DE EDICIÓN (${libraryContext.length} libros en sesión):`,
      compactContext,
    ].join('\n');
  }
}
