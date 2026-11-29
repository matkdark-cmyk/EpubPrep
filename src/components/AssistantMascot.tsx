import { useCallback, useEffect, useState } from 'react';
import { Check, HelpCircle, Lightbulb } from 'lucide-react';
import {
  MASCOT_SIZE_PX,
  resolveMascotAsset,
} from '../lib/mascotState.ts';
import type {
  MascotBackgroundMode,
  MascotCustomOverride,
  MascotSize,
  MascotState,
} from '../types/epub.ts';

export interface AssistantMascotProps {
  state: MascotState;
  assistantName: string;
  visible: boolean;
  backgroundMode: MascotBackgroundMode;
  size: MascotSize;
  customOverrides?: Partial<Record<MascotState, MascotCustomOverride>>;
  isCloudOpen: boolean;
  proactiveCount: number;
  onToggleCloud: () => void;
}

function getTooltipText(state: MascotState, assistantName: string, proactiveCount: number): string {
  const safeName = assistantName.trim() || 'Nova';
  switch (state) {
    case 'sleeping':
      return `${safeName} está durmiendo · Pincha para configurar una IA`;
    case 'thinking':
      return `${safeName} está pensando…`;
    case 'personal_mode':
      return `${safeName} · Modo Asistente Personal activo`;
    case 'proactive_idea':
      return proactiveCount === 1
        ? `${safeName} tiene 1 sugerencia para tu tabla · Haz clic para verla`
        : `${safeName} tiene ${proactiveCount} sugerencias para tu tabla · Haz clic para verlas`;
    case 'exporting_success':
      return '¡Libros enviados al NAS correctamente!';
    case 'error_confused':
      return 'Hubo un error puntual de conexión · Haz clic para revisar';
    case 'sorting_books':
    default:
      return `${safeName} · Bibliotecario IA listo · Haz clic para abrir`;
  }
}

function MinimalWormFallbackSvg({ sizePx }: { sizePx: number }) {
  return (
    <svg
      width={Math.round(sizePx * 0.72)}
      height={Math.round(sizePx * 0.72)}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      data-testid="mascot-svg-fallback"
    >
      <circle cx="32" cy="34" r="22" fill="#8CC67A" stroke="#1F4E43" strokeWidth="2.5" />
      <circle cx="24" cy="31" r="4" fill="#FAF7F0" stroke="#1E1B18" strokeWidth="1.8" />
      <circle cx="40" cy="31" r="4" fill="#FAF7F0" stroke="#1E1B18" strokeWidth="1.8" />
      <circle cx="24" cy="31" r="1.6" fill="#1E1B18" />
      <circle cx="40" cy="31" r="1.6" fill="#1E1B18" />
      <path d="M27 41c2.5 2.5 7.5 2.5 10 0" stroke="#1E1B18" strokeWidth="2" strokeLinecap="round" />
      <path d="M18 17l14-6 14 6-14 6-14-6z" fill="#3B352F" stroke="#1E1B18" strokeWidth="1.6" />
    </svg>
  );
}

/**
 * Floating animated worm mascot anchored at bottom-right.
 * Renders transparent animated .webp states (or userData custom overrides),
 * enforces safe fallbacks without broken images, and overlays crisp theme-aware CSS/SVG badges.
 */
export function AssistantMascot({
  state,
  assistantName,
  visible,
  backgroundMode,
  size,
  customOverrides,
  isCloudOpen,
  proactiveCount,
  onToggleCloud,
}: AssistantMascotProps) {
  const [failedSources, setFailedSources] = useState<Set<string>>(() => new Set());

  // Clear failure cache when custom overrides change so newly picked assets retry cleanly
  useEffect(() => {
    setFailedSources(new Set());
  }, [customOverrides]);

  const handleAssetError = useCallback((badSrc: string | null) => {
    if (!badSrc) return;
    setFailedSources((prev) => {
      if (prev.has(badSrc)) return prev;
      const next = new Set(prev);
      next.add(badSrc);
      return next;
    });
  }, []);

  if (!visible) return null;

  const sizePx = MASCOT_SIZE_PX[size] ?? MASCOT_SIZE_PX.medium;
  const resolved = resolveMascotAsset(state, customOverrides, failedSources);
  const tooltip = getTooltipText(state, assistantName, proactiveCount);

  const isPersonal = state === 'personal_mode';

  const containerModeClasses =
    backgroundMode === 'medallion'
      ? `book-paper rounded-full border p-1.5 shadow-lg ${
          isPersonal
            ? 'border-indigo-400/70 ring-4 ring-indigo-500/20 dark:border-indigo-400/60 dark:ring-indigo-400/20'
            : 'border-[#CFC5B4] dark:border-[#3E372F]'
        }`
      : backgroundMode === 'auto'
        ? `rounded-full p-1 ${
            isPersonal
              ? 'bg-indigo-500/15 ring-2 ring-indigo-400/45 dark:bg-indigo-400/15 dark:ring-indigo-400/45'
              : 'bg-[#FAF6EC]/70 shadow-md backdrop-blur-[2px] dark:bg-[#231F1B]/75'
          }`
        : 'bg-transparent';

  const mediaEffectClass =
    state === 'personal_mode'
      ? 'mascot-personal-halo'
      : backgroundMode === 'transparent'
        ? 'mascot-transparent-shadow'
        : '';

  return (
    <div
      className="fixed bottom-5 right-5 z-50 select-none"
      data-testid="assistant-mascot"
      data-mascot-state={state}
    >
      {/* Floating proactive callout above the worm */}
      {state === 'proactive_idea' && !isCloudOpen && (
        <button
          type="button"
          onClick={onToggleCloud}
          className="mascot-cloud-enter absolute -top-8 right-1 inline-flex items-center gap-1 rounded-lg border border-[#D4A762] bg-[#FDF6E7] px-2.5 py-1 text-[11px] font-semibold text-[#8A4B0F] shadow-sm transition-transform hover:-translate-y-0.5 dark:border-[#7B5424] dark:bg-[#2B2115] dark:text-[#F0C178] whitespace-nowrap"
          data-testid="mascot-proactive-callout"
        >
          <Lightbulb className="h-3 w-3 shrink-0" />
          ¡Tengo ideas!
        </button>
      )}

      <button
        type="button"
        onClick={onToggleCloud}
        title={tooltip}
        aria-label={tooltip}
        aria-expanded={isCloudOpen}
        aria-haspopup="dialog"
        style={{ width: `${sizePx}px`, height: `${sizePx}px` }}
        className={`group relative flex cursor-pointer items-center justify-center transition-transform duration-200 hover:scale-[1.04] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1F4E43] dark:focus-visible:outline-[#6EC5AD] ${containerModeClasses}`}
        data-testid="assistant-mascot-button"
      >
        {/* Ambient soft aura for Personal Assistant mode (even on pure transparent) */}
        {isPersonal && backgroundMode === 'transparent' && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-1 rounded-full bg-indigo-500/18 blur-md dark:bg-indigo-400/22"
            data-testid="mascot-personal-aura"
          />
        )}

        {/* Primary animated .webp or userData custom override */}
        {resolved.src ? (
          resolved.isVideo ? (
            <video
              key={resolved.src}
              src={resolved.src}
              autoPlay
              loop
              muted
              playsInline
              onError={() => handleAssetError(resolved.src)}
              className={`relative z-10 h-full w-full object-contain pointer-events-none ${
                backgroundMode === 'medallion' ? 'rounded-full' : ''
              } ${mediaEffectClass}`}
              data-testid="mascot-media-video"
            />
          ) : (
            <img
              key={resolved.src}
              src={resolved.src}
              alt={tooltip}
              draggable={false}
              onError={() => handleAssetError(resolved.src)}
              className={`relative z-10 h-full w-full object-contain pointer-events-none ${
                backgroundMode === 'medallion' ? 'rounded-full' : ''
              } ${mediaEffectClass}`}
              data-testid="mascot-media-img"
            />
          )
        ) : (
          <div className="relative z-10 flex h-full w-full items-center justify-center">
            <MinimalWormFallbackSvg sizePx={sizePx} />
          </div>
        )}

        {/* Overlay: Sleeping Zzz */}
        {state === 'sleeping' && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-1 right-1 z-20 flex items-end gap-0.5 font-display font-bold text-[#3D342A] drop-shadow-[0_1px_2px_rgba(255,250,240,0.95)] dark:text-[#E8DFD1] dark:drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]"
            data-testid="mascot-overlay-sleeping"
          >
            <span className="mascot-zzz-1 text-[11px]">z</span>
            <span className="mascot-zzz-2 text-xs">Z</span>
            <span className="mascot-zzz-3 text-sm">Z</span>
          </span>
        )}

        {/* Overlay: Proactive luminous indicator */}
        {state === 'proactive_idea' && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 right-1 z-20 flex h-5 w-5 items-center justify-center rounded-full border border-[#F8F3E8] bg-[#B46918] text-[#FAF7F0] shadow-sm dark:border-[#211D19] dark:bg-[#D48A2F]"
            data-testid="mascot-overlay-proactive"
          >
            <Lightbulb className="h-3 w-3" />
          </span>
        )}

        {/* Overlay: Exporting success temporary animated green check */}
        {state === 'exporting_success' && (
          <span
            aria-hidden="true"
            className="mascot-check-pop pointer-events-none absolute top-0.5 right-0.5 z-20 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[#FAF7F0] bg-[#1F6E54] text-[#FAF7F0] shadow-md dark:border-[#211D19] dark:bg-[#2E8F6E]"
            data-testid="mascot-overlay-success"
          >
            <Check className="h-3.5 w-3.5 stroke-[3]" />
          </span>
        )}

        {/* Overlay: Error confused '?' badge */}
        {state === 'error_confused' && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0.5 right-0.5 z-20 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[#FAF7F0] bg-[#A33029] text-[#FAF7F0] shadow-md dark:border-[#211D19] dark:bg-[#C6453D]"
            data-testid="mascot-overlay-error"
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </span>
        )}
      </button>
    </div>
  );
}
