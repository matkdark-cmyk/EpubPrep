import type {
  AiPersonaMode,
  MascotCustomOverride,
  MascotPreferences,
  MascotSize,
  MascotState,
} from '../types/epub.ts';

/**
 * Static Vite/ESM asset URLs for all 7 animated transparent .webp mascot states.
 * Vite bundles these into dist/assets/ for both dev and packaged Electron builds,
 * and standard ESM URL resolution also works cleanly in Node unit tests.
 */
export const DEFAULT_MASCOT_ASSETS: Record<MascotState, string> = {
  sleeping: new URL('../assets/mascot/sleeping.webp', import.meta.url).href,
  sorting_books: new URL('../assets/mascot/sorting_books.webp', import.meta.url).href,
  thinking: new URL('../assets/mascot/thinking.webp', import.meta.url).href,
  personal_mode: new URL('../assets/mascot/personal_mode.webp', import.meta.url).href,
  proactive_idea: new URL('../assets/mascot/proactive_idea.webp', import.meta.url).href,
  exporting_success: new URL('../assets/mascot/exporting_success.webp', import.meta.url).href,
  error_confused: new URL('../assets/mascot/error_confused.webp', import.meta.url).href,
};

export const MASCOT_SIZE_PX: Record<MascotSize, number> = {
  small: 96,
  medium: 120,
  large: 148,
};

export const DEFAULT_MASCOT_PREFERENCES: MascotPreferences = {
  visible: true,
  backgroundMode: 'transparent',
  size: 'medium',
  customOverrides: {},
};

export interface MascotStateMetadata {
  state: MascotState;
  label: string;
  description: string;
}

export const MASCOT_STATE_CATALOG: MascotStateMetadata[] = [
  {
    state: 'sleeping',
    label: 'Durmiendo',
    description: 'Sin IA conectada o conexión inactiva',
  },
  {
    state: 'sorting_books',
    label: 'Modo Bibliotecario',
    description: 'IA conectada y activa ayudando con tus EPUB',
  },
  {
    state: 'thinking',
    label: 'Pensando',
    description: 'Procesando respuesta o ejecutando herramientas',
  },
  {
    state: 'personal_mode',
    label: 'Asistente Personal',
    description: 'Activado al escribir tu palabra secreta',
  },
  {
    state: 'proactive_idea',
    label: 'Sugerencia proactiva',
    description: 'Mejoras pendientes detectadas en la tabla',
  },
  {
    state: 'exporting_success',
    label: 'Envío exitoso al NAS',
    description: 'Confirmación temporal (3 s) tras exportar',
  },
  {
    state: 'error_confused',
    label: 'Error puntual',
    description: 'Fallo temporal de red o API del proveedor',
  },
];

export interface ResolveMascotStateInput {
  isExportingSuccess: boolean;
  isThinking: boolean;
  hasError: boolean;
  isAiConnected: boolean;
  personaMode: AiPersonaMode;
  hasUnreadProactiveSuggestions: boolean;
}

/**
 * Deterministic visual state machine with strict precedence:
 * 1. exporting_success (temporary 3s confirmation after NAS export)
 * 2. thinking (active LLM request or tool execution)
 * 3. error_confused (temporary API/network error until dismissed or next success)
 * 4. sleeping (no AI provider configured/active)
 * 5. personal_mode (personaManager switched to 'assistant' via secret phrase)
 * 6. proactive_idea (librarian mode with unread proactive suggestions)
 * 7. sorting_books (default active librarian state)
 */
export function resolveMascotState(input: ResolveMascotStateInput): MascotState {
  if (input.isExportingSuccess) return 'exporting_success';
  if (input.isThinking) return 'thinking';
  if (input.hasError) return 'error_confused';
  if (!input.isAiConnected) return 'sleeping';
  if (input.personaMode === 'assistant') return 'personal_mode';
  if (input.hasUnreadProactiveSuggestions) return 'proactive_idea';
  return 'sorting_books';
}

export interface ResolvedMascotAsset {
  src: string | null;
  isVideo: boolean;
  isCustom: boolean;
  isFallback: boolean;
}

/**
 * Resolves the asset URL for a given mascot state with priority:
 * 1. User's local override in app.getPath('userData')
 * 2. Bundled default animated .webp from src/assets/mascot/
 * 3. Safe fallback to sorting_books.webp
 * 4. null (renders minimal inline SVG fallback without broken image icon)
 */
export function resolveMascotAsset(
  state: MascotState,
  customOverrides?: Partial<Record<MascotState, MascotCustomOverride>>,
  failedSources?: ReadonlySet<string>
): ResolvedMascotAsset {
  const custom = customOverrides?.[state];
  if (custom?.dataUrl && !failedSources?.has(custom.dataUrl)) {
    return {
      src: custom.dataUrl,
      isVideo: Boolean(custom.isVideo),
      isCustom: true,
      isFallback: false,
    };
  }

  const primaryDefault = DEFAULT_MASCOT_ASSETS[state];
  if (primaryDefault && !failedSources?.has(primaryDefault)) {
    return {
      src: primaryDefault,
      isVideo: false,
      isCustom: false,
      isFallback: false,
    };
  }

  const fallbackDefault = DEFAULT_MASCOT_ASSETS.sorting_books;
  if (fallbackDefault && !failedSources?.has(fallbackDefault)) {
    return {
      src: fallbackDefault,
      isVideo: false,
      isCustom: false,
      isFallback: true,
    };
  }

  return {
    src: null,
    isVideo: false,
    isCustom: false,
    isFallback: true,
  };
}
