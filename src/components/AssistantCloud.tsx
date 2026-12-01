import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  Check,
  CheckCircle2,
  Database,
  ExternalLink,
  FolderOpen,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  RotateCcw,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  Wand2,
  X,
} from 'lucide-react';
import type { SeriesCleanupConfirmOptions } from '../hooks/useAssistant.ts';
import { MASCOT_SIZE_PX } from '../lib/mascotState.ts';
import type {
  AiChatMessage,
  AiLibraryAccessPrompt,
  AiPendingConfirmation,
  AiPersonaMode,
  AiSettingsView,
  DuplicateDestinationMode,
  DuplicateQuarantineConfig,
  LocalLibraryAccessConfig,
  MascotSize,
  MascotState,
  ProactiveSuggestion,
  SeriesCleanupDiscardItem,
  SeriesCleanupKeepItem,
  SeriesCleanupPlan,
  WorkbenchCleanupPlan,
} from '../types/epub.ts';

export interface AssistantCloudProps {
  isOpen: boolean;
  mode: AiPersonaMode;
  mascotState: MascotState;
  mascotVisible: boolean;
  mascotSize: MascotSize;
  aiSettings: AiSettingsView;
  isConfigured: boolean;
  messages: AiChatMessage[];
  isThinking: boolean;
  toolProgressMessage?: string | null;
  lastError: string | null;
  proactiveSuggestions: ProactiveSuggestion[];
  localLibraryAccess?: LocalLibraryAccessConfig;
  duplicateQuarantineConfig?: DuplicateQuarantineConfig;
  onSendMessage: (message: string) => void;
  onRunAutoOptimize: () => void;
  onConfirmAction: (messageId: string, confirmation: AiPendingConfirmation) => void;
  onConfirmSeriesCleanup?: (
    messageId: string,
    confirmation: AiPendingConfirmation,
    options: SeriesCleanupConfirmOptions
  ) => void;
  onCancelAction: (messageId: string) => void;
  onPickLocalLibraryTarget?: (
    mode?: 'directory' | 'sqlite'
  ) => Promise<LocalLibraryAccessConfig | null> | void;
  onPickDuplicateBaseDir?: () => Promise<DuplicateQuarantineConfig | null> | void;
  onOpenLocalFolder?: (folderPath: string) => void;
  onResolveLibraryAccessPrompt?: (
    messageId: string,
    prompt: AiLibraryAccessPrompt,
    decision: 'granted_always' | 'granted_once' | 'declined'
  ) => void;
  onOpenHttpsUrl?: (url: string) => void;
  onDismissError: () => void;
  onResetChat: () => void;
  onOpenAiSettings: () => void;
  onClose: () => void;
}

export const LIBRARIAN_QUICK_QUESTIONS: ReadonlyArray<{
  id: string;
  label: string;
  prompt: string;
}> = [
  {
    id: 'saga-order',
    label: '¿Cuál es el orden correcto de esta saga?',
    prompt: '¿Cuál es el orden correcto de esta saga según su publicación oficial?',
  },
  {
    id: 'auto-optimize',
    label: 'Auto-ordena y elige las mejores portadas',
    prompt: 'Auto-ordena las sagas y selecciona las mejores portadas HD sin degradar las originales.',
  },
  {
    id: 'missing-or-dups',
    label: '¿Qué libros me faltan o están duplicados?',
    prompt: '¿Qué libros me faltan en mis sagas o están duplicados en la sesión actual?',
  },
  {
    id: 'review-and-nas',
    label: 'Revisa títulos en español y prepara envío al NAS',
    prompt: 'Revisa la ortografía y mayúsculas de los títulos en español y prepara la confirmación de envío al NAS.',
  },
];

type AssistantBubbleTone = 'default' | 'mode' | 'error';

const INLINE_MARKDOWN_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*)/g;

function getInlineToneClasses(tone: AssistantBubbleTone): {
  strong: string;
  code: string;
  pre: string;
} {
  if (tone === 'error') {
    return {
      strong: 'font-extrabold text-[#571612] dark:text-[#FFE4E1]',
      code: 'rounded bg-[#F3DFDC] px-1.5 py-0.5 font-mono text-[13.5px] font-semibold text-[#5E1A16] break-words dark:bg-[#3E2220] dark:text-[#FFD8D4]',
      pre: 'my-1.5 max-w-full whitespace-pre-wrap break-words rounded-lg border border-[#E1C1BC] bg-[#F6E6E3] px-3 py-2 font-mono text-[13.5px] font-semibold leading-snug text-[#5E1A16] dark:border-[#6A3531] dark:bg-[#231211] dark:text-[#FFD8D4]',
    };
  }
  if (tone === 'mode') {
    return {
      strong: 'font-extrabold text-indigo-950 dark:text-white',
      code: 'rounded bg-indigo-100/90 px-1.5 py-0.5 font-mono text-[13.5px] font-semibold text-indigo-950 break-words dark:bg-indigo-900/70 dark:text-indigo-100',
      pre: 'my-1.5 max-w-full whitespace-pre-wrap break-words rounded-lg border border-indigo-200 bg-indigo-100/70 px-3 py-2 font-mono text-[13.5px] font-semibold leading-snug text-indigo-950 dark:border-indigo-700/70 dark:bg-indigo-950/80 dark:text-indigo-100',
    };
  }
  return {
    strong: 'font-extrabold text-[#0F0D0A] dark:text-[#FFFFFF]',
    code: 'rounded bg-[#ECE3D3] px-1.5 py-0.5 font-mono text-[13.5px] font-semibold text-[#153C33] break-words dark:bg-[#181512] dark:text-[#86DFC7]',
    pre: 'my-1.5 max-w-full whitespace-pre-wrap break-words rounded-lg border border-[#D8CEBC] bg-[#F0E9DC] px-3 py-2 font-mono text-[13.5px] font-semibold leading-snug text-[#153C33] dark:border-[#3D362E] dark:bg-[#171411] dark:text-[#86DFC7]',
  };
}

function renderInlineMarkdown(text: string, tone: AssistantBubbleTone, keyPrefix: string): ReactNode[] {
  const styles = getInlineToneClasses(tone);
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIndex = 0;

  for (const match of text.matchAll(INLINE_MARKDOWN_TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      nodes.push(text.slice(lastIndex, index));
    }

    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code key={`${keyPrefix}-code-${tokenIndex}`} className={styles.code}>
          {token.slice(1, -1)}
        </code>
      );
    } else if (
      ((token.startsWith('**') && token.endsWith('**')) ||
        (token.startsWith('__') && token.endsWith('__'))) &&
      token.length >= 4
    ) {
      nodes.push(
        <strong key={`${keyPrefix}-strong-${tokenIndex}`} className={styles.strong}>
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      nodes.push(
        <em key={`${keyPrefix}-em-${tokenIndex}`} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    } else {
      nodes.push(token);
    }

    lastIndex = index + token.length;
    tokenIndex += 1;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function AssistantMessageContent({
  content,
  tone,
}: {
  content: string;
  tone: AssistantBubbleTone;
}) {
  const styles = getInlineToneClasses(tone);
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank separator lines
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block (``` ... ```)
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i += 1;
      }
      blocks.push(
        <pre key={`b-${blockKey++}`} className={styles.pre}>
          <code className="font-mono text-[13.5px] font-semibold">{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // Short heading (#, ##, ###, ####) kept at 15px font-semibold
    const headingMatch = line.match(/^\s*#{1,4}\s+(.+)$/);
    if (headingMatch) {
      blocks.push(
        <p
          key={`b-${blockKey++}`}
          className="text-[15px] font-semibold leading-relaxed break-words"
        >
          {renderInlineMarkdown(headingMatch[1].trim(), tone, `h-${blockKey}`)}
        </p>
      );
      i += 1;
      continue;
    }

    // Unordered list (-, *, •)
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*[-*•]\s+(.+)$/);
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push(
        <ul
          key={`b-${blockKey++}`}
          className="list-disc space-y-1 pl-5 text-[15px] font-semibold leading-relaxed"
        >
          {items.map((item, idx) => (
            <li key={idx} className="break-words">
              {renderInlineMarkdown(item, tone, `ul-${blockKey}-${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list (1. / 1))
    const firstOrdered = line.match(/^\s*(\d+)[.)]\s+(.+)$/);
    if (firstOrdered) {
      const startNum = Number.parseInt(firstOrdered[1], 10) || 1;
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*\d+[.)]\s+(.+)$/);
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push(
        <ol
          key={`b-${blockKey++}`}
          start={startNum}
          className="list-decimal space-y-1 pl-5 text-[15px] font-semibold leading-relaxed"
        >
          {items.map((item, idx) => (
            <li key={idx} className="break-words">
              {renderInlineMarkdown(item, tone, `ol-${blockKey}-${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Standard paragraph (collect consecutive normal lines until blank/block delimiter)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !/^\s*#{1,4}\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }

    blocks.push(
      <p
        key={`b-${blockKey++}`}
        className="text-[15px] font-semibold leading-relaxed break-words"
      >
        {paraLines.map((pLine, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInlineMarkdown(pLine, tone, `p-${blockKey}-${idx}`)}
          </Fragment>
        ))}
      </p>
    );
  }

  return <div className="min-w-0 space-y-2">{blocks}</div>;
}

interface SeriesCleanupConfirmationCardProps {
  messageId: string;
  confirmation: AiPendingConfirmation;
  plan: SeriesCleanupPlan;
  duplicateQuarantineConfig?: DuplicateQuarantineConfig;
  isThinking: boolean;
  onConfirmSeriesCleanup?: (
    messageId: string,
    confirmation: AiPendingConfirmation,
    options: SeriesCleanupConfirmOptions
  ) => void;
  onConfirmAction: (messageId: string, confirmation: AiPendingConfirmation) => void;
  onCancelAction: (messageId: string) => void;
  onPickDuplicateBaseDir?: () => Promise<DuplicateQuarantineConfig | null> | void;
  onOpenLocalFolder?: (folderPath: string) => void;
}

function SeriesCleanupConfirmationCard({
  messageId,
  confirmation,
  plan,
  duplicateQuarantineConfig,
  isThinking,
  onConfirmSeriesCleanup,
  onConfirmAction,
  onCancelAction,
  onPickDuplicateBaseDir,
  onOpenLocalFolder,
}: SeriesCleanupConfirmationCardProps) {
  const [keepItems, setKeepItems] = useState<SeriesCleanupKeepItem[]>(() => plan.keepItems);
  const [discardItems, setDiscardItems] = useState<SeriesCleanupDiscardItem[]>(
    () => plan.discardItems
  );
  const [destinationMode, setDestinationMode] = useState<DuplicateDestinationMode>(
    () => duplicateQuarantineConfig?.mode ?? plan.suggestedDestinationMode
  );
  const [pickedBaseDir, setPickedBaseDir] = useState<string>('');
  const [isPickingDir, setIsPickingDir] = useState(false);

  const effectiveBaseDir = (
    pickedBaseDir ||
    duplicateQuarantineConfig?.baseDir ||
    plan.suggestedBaseDir ||
    ''
  ).trim();

  const needsBaseDir =
    destinationMode === 'folder' && discardItems.length > 0 && !effectiveBaseDir;

  const handleSwapCopy = (discard: SeriesCleanupDiscardItem) => {
    const keepIdx = keepItems.findIndex(
      (k) =>
        (discard.groupKey && k.groupKey && k.groupKey === discard.groupKey) ||
        (discard.duplicateOfBookId && k.bookId === discard.duplicateOfBookId)
    );
    if (keepIdx < 0) return;

    const previousKeep = keepItems[keepIdx];
    const promotedKeep: SeriesCleanupKeepItem = {
      bookId: discard.bookId,
      fileName: discard.fileName,
      filePath: discard.filePath,
      originalTitle: discard.title,
      cleanTitle: previousKeep.cleanTitle,
      author: previousKeep.author || discard.author,
      series: previousKeep.series,
      seriesIndex: previousKeep.seriesIndex,
      canonicalKey: previousKeep.canonicalKey,
      groupKey: previousKeep.groupKey ?? discard.groupKey,
      coverSummary: discard.coverSummary,
      fileSizeKb: discard.fileSizeKb,
      qualityScore: discard.qualityScore,
      keepReason: 'Seleccionada manualmente por el usuario',
    };

    const demotedDiscard: SeriesCleanupDiscardItem = {
      bookId: previousKeep.bookId,
      fileName: previousKeep.fileName,
      filePath: previousKeep.filePath,
      title: previousKeep.originalTitle || previousKeep.cleanTitle,
      author: previousKeep.author,
      series: previousKeep.series || null,
      seriesIndex: previousKeep.seriesIndex || null,
      canonicalKey: previousKeep.canonicalKey,
      groupKey: previousKeep.groupKey ?? discard.groupKey,
      duplicateOfBookId: promotedKeep.bookId,
      duplicateOfTitle: promotedKeep.cleanTitle,
      reason: 'Intercambiada manualmente por el usuario',
      isDamaged: false,
      coverSummary: previousKeep.coverSummary,
      fileSizeKb: previousKeep.fileSizeKb,
      qualityScore: previousKeep.qualityScore,
    };

    setKeepItems((prev) => prev.map((item, idx) => (idx === keepIdx ? promotedKeep : item)));
    setDiscardItems((prev) =>
      prev.map((item) => (item.bookId === discard.bookId ? demotedDiscard : item))
    );
  };

  const handleKeepBoth = (discard: SeriesCleanupDiscardItem) => {
    setDiscardItems((prev) => prev.filter((item) => item.bookId !== discard.bookId));
    setKeepItems((prev) => [
      ...prev,
      {
        bookId: discard.bookId,
        fileName: discard.fileName,
        filePath: discard.filePath,
        originalTitle: discard.title,
        cleanTitle: discard.title,
        author: discard.author,
        series: discard.series || plan.seriesName,
        seriesIndex: discard.seriesIndex || '',
        canonicalKey: discard.canonicalKey,
        groupKey: discard.groupKey,
        coverSummary: discard.coverSummary,
        fileSizeKb: discard.fileSizeKb,
        qualityScore: discard.qualityScore,
        keepReason: 'Conservada manualmente por el usuario',
      },
    ]);
  };

  const handlePickBaseDirClick = async () => {
    if (!onPickDuplicateBaseDir || isPickingDir) return;
    setIsPickingDir(true);
    try {
      const updated = await onPickDuplicateBaseDir();
      if (updated && typeof updated.baseDir === 'string' && updated.baseDir.trim()) {
        setPickedBaseDir(updated.baseDir.trim());
      }
    } finally {
      setIsPickingDir(false);
    }
  };

  const handleConfirmClick = () => {
    if (onConfirmSeriesCleanup) {
      onConfirmSeriesCleanup(messageId, confirmation, {
        destinationMode,
        baseDir: effectiveBaseDir,
        finalKeepItems: keepItems,
        finalDiscardItems: discardItems,
      });
    } else {
      onConfirmAction(messageId, confirmation);
    }
  };

  const isPending = confirmation.status === 'pending';

  return (
    <div
      className="w-full rounded-xl border border-[#C98A3A] bg-[#FDF6E7] p-3.5 text-[15px] leading-relaxed dark:border-[#7B5220] dark:bg-[#2C2012]"
      data-testid="series-cleanup-confirmation-card"
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5B13] dark:text-[#F0C178]" />
        <div className="min-w-0 flex-1 space-y-2.5">
          <div>
            <p className="text-[15px] font-bold text-[#5E3409] dark:text-[#F5CF92]">
              {confirmation.title}
            </p>
            <p className="mt-0.5 text-[14px] font-semibold text-[#7C4C17] dark:text-[#E7C997]">
              {plan.confirmationQuestion}
            </p>
          </div>

          {/* Books to keep & order */}
          {keepItems.length > 0 && (
            <div className="rounded-lg border border-[#D9C7A3] bg-[#FFFDF8] p-2.5 dark:border-[#523E21] dark:bg-[#1F1810]">
              <p className="mb-1.5 text-[12px] font-bold uppercase tracking-wide text-[#1F4E43] dark:text-[#7FD1BA]">
                Se conservan y ordenan ({keepItems.length})
              </p>
              <ol className="space-y-1.5">
                {keepItems.map((item, idx) => (
                  <li
                    key={item.bookId}
                    className="rounded-md border border-[#EAE2D3] bg-[#FAF6EC] px-2.5 py-1.5 dark:border-[#3A3022] dark:bg-[#261F17]"
                  >
                    <p className="text-[13.5px] font-semibold text-[#1E1B18] dark:text-[#F3EEE5] break-words">
                      <span className="mr-1.5 font-mono text-[12px] font-bold text-[#1F4E43] dark:text-[#7FD1BA]">
                        #{item.seriesIndex || idx + 1}
                      </span>
                      {item.cleanTitle}
                    </p>
                    <p className="mt-0.5 text-[12px] text-[#665C50] dark:text-[#B5AA9A] break-words">
                      {item.fileName} · {item.coverSummary}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {/* Duplicates to quarantine / trash */}
          {discardItems.length > 0 && (
            <div className="rounded-lg border border-[#E0B89C] bg-[#FFF9F4] p-2.5 dark:border-[#633C24] dark:bg-[#241812]">
              <p className="mb-1.5 text-[12px] font-bold uppercase tracking-wide text-[#92400E] dark:text-[#F4B886]">
                Duplicados a apartar ({discardItems.length})
              </p>
              <ul className="space-y-2">
                {discardItems.map((item) => {
                  const hasCounterpart = keepItems.some(
                    (k) =>
                      (item.groupKey && k.groupKey && k.groupKey === item.groupKey) ||
                      (item.duplicateOfBookId && k.bookId === item.duplicateOfBookId)
                  );
                  return (
                    <li
                      key={item.bookId}
                      className="rounded-md border border-[#EBD1BE] bg-[#FFFDFB] px-2.5 py-2 dark:border-[#4D3020] dark:bg-[#1C1410]"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13.5px] font-semibold text-[#2E1E14] dark:text-[#F3E4D7] break-words">
                          {item.fileName || item.title}
                        </span>
                        {item.isDamaged && (
                          <span className="rounded border border-[#D9827C] bg-[#FBEAE8] px-1.5 py-0.5 text-[10.5px] font-bold text-[#8E2620] dark:border-[#7B332E] dark:bg-[#3A1917] dark:text-[#F5B0AB]">
                            Copia dañada
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12px] text-[#78543A] dark:text-[#CFB29B] break-words">
                        {item.reason} · {item.coverSummary}
                        {item.fileSizeKb > 0 ? ` · ${item.fileSizeKb} KB` : ''}
                      </p>
                      {isPending && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {hasCounterpart && !item.isDamaged && (
                            <button
                              type="button"
                              onClick={() => handleSwapCopy(item)}
                              className="inline-flex items-center gap-1 rounded border border-[#CBBFA9] bg-[#F6EFE2] px-2 py-0.5 text-[11.5px] font-semibold text-[#3C3329] hover:bg-[#ECE1CE] dark:border-[#4D4234] dark:bg-[#2B241C] dark:text-[#E5DACB] dark:hover:bg-[#362E24]"
                            >
                              <ArrowLeftRight className="h-3 w-3" />
                              Conservar esta copia
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleKeepBoth(item)}
                            className="inline-flex items-center gap-1 rounded border border-[#D4CBB9] bg-transparent px-2 py-0.5 text-[11.5px] font-medium text-[#5C5347] hover:bg-[#F3ECE0] dark:border-[#463D33] dark:text-[#BFB5A6] dark:hover:bg-[#2A231C]"
                          >
                            No apartar
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* Split-volume notice */}
          {plan.splitVolumeWarnings.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-[#D9C08B] bg-[#FAF1DB] px-2.5 py-2 text-[12.5px] font-medium text-[#6B4510] dark:border-[#6A5123] dark:bg-[#261D0F] dark:text-[#E6C589]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 space-y-0.5">
                {plan.splitVolumeWarnings.map((warning, i) => (
                  <p key={i}>{warning}</p>
                ))}
              </div>
            </div>
          )}

          {/* Destination selector & action buttons */}
          {isPending ? (
            <div className="space-y-2.5 pt-0.5">
              {discardItems.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[12px] font-bold text-[#5E3409] dark:text-[#F5CF92]">
                    Destino para duplicados apartados (nunca se copian al NAS):
                  </p>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setDestinationMode('folder')}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-[12.5px] font-semibold transition-colors ${
                        destinationMode === 'folder'
                          ? 'border-[#1F4E43] bg-[#EAF2EF] text-[#173D34] dark:border-[#5AB39C] dark:bg-[#192F29] dark:text-[#88DEC6]'
                          : 'border-[#D9C7A3] bg-[#FFFDF8] text-[#5C4930] hover:bg-[#F6EBD4] dark:border-[#523E21] dark:bg-[#1F1810] dark:text-[#D5BC96]'
                      }`}
                    >
                      <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">Carpeta «{plan.sagaFolderName}»</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDestinationMode('trash')}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-[12.5px] font-semibold transition-colors ${
                        destinationMode === 'trash'
                          ? 'border-[#9A3412] bg-[#FEF0E6] text-[#7C2D12] dark:border-[#C26A3D] dark:bg-[#331E15] dark:text-[#F7B997]'
                          : 'border-[#D9C7A3] bg-[#FFFDF8] text-[#5C4930] hover:bg-[#F6EBD4] dark:border-[#523E21] dark:bg-[#1F1810] dark:text-[#D5BC96]'
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" />
                      <span>Enviar a la Papelera</span>
                    </button>
                  </div>

                  {destinationMode === 'folder' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#DFCCA8] bg-[#FFFDF8] px-2.5 py-1.5 text-[12px] dark:border-[#523E21] dark:bg-[#1D1710]">
                      <span className="min-w-0 flex-1 truncate font-mono text-[#4B3B26] dark:text-[#D7C09C]">
                        {effectiveBaseDir
                          ? `${effectiveBaseDir}/${plan.sagaFolderName}`
                          : 'Elige una carpeta base local (se guarda solo en tu equipo)'}
                      </span>
                      {onPickDuplicateBaseDir && (
                        <button
                          type="button"
                          disabled={isPickingDir}
                          onClick={() => void handlePickBaseDirClick()}
                          className="inline-flex shrink-0 items-center gap-1 rounded border border-[#1F4E43] bg-[#EAF2EF] px-2 py-0.5 text-[11.5px] font-semibold text-[#1F4E43] hover:bg-[#DCEBE5] disabled:opacity-50 dark:border-[#5AB39C] dark:bg-[#192F29] dark:text-[#88DEC6]"
                        >
                          <FolderOpen className="h-3 w-3" />
                          {effectiveBaseDir ? 'Cambiar carpeta' : 'Elegir carpeta base'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={isThinking || needsBaseDir}
                  onClick={handleConfirmClick}
                  data-testid="confirm-series-cleanup-btn"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E43] px-3 py-1.5 text-[13px] font-semibold text-[#FAF7F0] hover:bg-[#173D34] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
                >
                  <Check className="h-3.5 w-3.5" />
                  {discardItems.length > 0
                    ? 'Sí, ordenar y apartar duplicados'
                    : 'Sí, ordenar la saga'}
                </button>
                <button
                  type="button"
                  disabled={isThinking}
                  onClick={() => onCancelAction(messageId)}
                  className="rounded-lg border border-[#CFC5B4] bg-[#F8F3E8] px-3 py-1.5 text-[13px] font-semibold text-[#4C443B] hover:bg-[#ECE4D5] dark:border-[#4A4035] dark:bg-[#241E18] dark:text-[#D5CCC0]"
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : confirmation.status === 'confirmed' ? (
            <div className="space-y-1.5 pt-0.5">
              <p className="text-[14px] font-bold text-[#1F4E43] dark:text-[#7FD1BA]">
                ✓ {confirmation.executionResult?.summary || 'Saga ordenada y duplicados apartados.'}
              </p>
              {confirmation.executionResult?.targetFolderPath && onOpenLocalFolder && (
                <button
                  type="button"
                  onClick={() => onOpenLocalFolder(confirmation.executionResult!.targetFolderPath!)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#B3CCC3] bg-[#EAF2EF] px-2.5 py-1 text-[12.5px] font-semibold text-[#1F4E43] hover:bg-[#DCEBE5] dark:border-[#32594E] dark:bg-[#1A2D28] dark:text-[#7FD1BA]"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Abrir carpeta de duplicados
                </button>
              )}
            </div>
          ) : (
            <p className="pt-0.5 text-[13.5px] font-semibold text-[#7C4C17] dark:text-[#DEC08D]">
              Acción cancelada. No se movió ni modificó ningún archivo.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

interface WorkbenchCleanupConfirmationCardProps {
  messageId: string;
  confirmation: AiPendingConfirmation;
  plan: WorkbenchCleanupPlan;
  isThinking: boolean;
  onConfirmAction: (messageId: string, confirmation: AiPendingConfirmation) => void;
  onCancelAction: (messageId: string) => void;
}

function WorkbenchCleanupConfirmationCard({
  messageId,
  confirmation,
  plan,
  isThinking,
  onConfirmAction,
  onCancelAction,
}: WorkbenchCleanupConfirmationCardProps) {
  const isPending = confirmation.status === 'pending';

  return (
    <div
      className="w-full rounded-xl border border-[#C6D8D2] bg-[#F2F7F5] p-3.5 text-[15px] leading-relaxed dark:border-[#2C4F45] dark:bg-[#182622]"
      data-testid="workbench-cleanup-confirmation-card"
    >
      <div className="flex items-start gap-2.5">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#1F4E43] dark:text-[#7FD1BA]" />
        <div className="min-w-0 flex-1 space-y-2.5">
          <div>
            <p className="text-[15px] font-bold text-[#183E35] dark:text-[#86D5BE]">
              {confirmation.title}
            </p>
            <p className="mt-0.5 text-[14px] font-semibold text-[#2E574C] dark:text-[#B9DCD2]">
              {plan.confirmationQuestion}
            </p>
          </div>

          {/* Completed & exported books leaving the workbench */}
          {plan.completedToClear.length > 0 && (
            <div className="rounded-lg border border-[#B8D2C8] bg-[#FAFDFB] p-2.5 dark:border-[#2C5549] dark:bg-[#131F1C]">
              <p className="mb-1.5 text-[12px] font-bold uppercase tracking-wide text-[#1F4E43] dark:text-[#7FD1BA]">
                Salen de la mesa — siguen guardados en tu colección y NAS ({plan.completedToClear.length})
              </p>
              <ul className="space-y-1.5">
                {plan.completedToClear.map((item) => (
                  <li
                    key={item.bookId}
                    className="rounded-md border border-[#DCEAE4] bg-[#F3F8F5] px-2.5 py-1.5 dark:border-[#264139] dark:bg-[#192824]"
                  >
                    <p className="text-[13.5px] font-semibold text-[#1E1B18] dark:text-[#F3EEE5] break-words">
                      {item.series ? (
                        <span className="mr-1.5 font-mono text-[12px] font-bold text-[#1F4E43] dark:text-[#7FD1BA]">
                          {item.series}
                          {item.seriesIndex ? ` #${item.seriesIndex}` : ''} ·
                        </span>
                      ) : null}
                      {item.title}
                    </p>
                    <p className="mt-0.5 text-[12px] text-[#4C655D] dark:text-[#A3C2B8] break-words">
                      {item.author} · {item.fileName} · Editado y en NAS
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Pending books staying on the workbench */}
          <div className="rounded-lg border border-[#DFCCA8] bg-[#FFFDF8] p-2.5 dark:border-[#523E21] dark:bg-[#1F1810]">
            <p className="mb-1.5 text-[12px] font-bold uppercase tracking-wide text-[#7C4C17] dark:text-[#F0C178]">
              Se quedan en la mesa — pendientes ({plan.remainingOnWorkbench.length})
            </p>
            {plan.remainingOnWorkbench.length > 0 ? (
              <ul className="space-y-1.5">
                {plan.remainingOnWorkbench.map((item) => (
                  <li
                    key={item.bookId}
                    className="rounded-md border border-[#EAE2D3] bg-[#FAF6EC] px-2.5 py-1.5 dark:border-[#3A3022] dark:bg-[#261F17]"
                  >
                    <p className="text-[13.5px] font-semibold text-[#1E1B18] dark:text-[#F3EEE5] break-words">
                      {item.series ? (
                        <span className="mr-1.5 font-mono text-[12px] font-bold text-[#7C4C17] dark:text-[#F0C178]">
                          {item.series}
                          {item.seriesIndex ? ` #${item.seriesIndex}` : ''} ·
                        </span>
                      ) : null}
                      {item.title}
                    </p>
                    <p className="mt-0.5 text-[12px] text-[#665C50] dark:text-[#B5AA9A] break-words">
                      {item.author} ·{' '}
                      {!item.isEdited
                        ? 'En edición (sin cambios aplicados aún)'
                        : 'Editado · Pendiente de exportar al NAS'}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[12.5px] font-medium text-[#665C50] dark:text-[#B5AA9A]">
                No hay otros libros pendientes; la mesa quedará despejada para nuevos lotes.
              </p>
            )}
          </div>

          {isPending ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={isThinking || plan.completedToClear.length === 0}
                onClick={() => onConfirmAction(messageId, confirmation)}
                data-testid="confirm-workbench-cleanup-btn"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E43] px-3 py-1.5 text-[13px] font-semibold text-[#FAF7F0] hover:bg-[#173D34] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
              >
                <Check className="h-3.5 w-3.5" />
                Sí, limpiar y dejar pendientes
              </button>
              <button
                type="button"
                disabled={isThinking}
                onClick={() => onCancelAction(messageId)}
                data-testid="cancel-workbench-cleanup-btn"
                className="rounded-lg border border-[#CFC5B4] bg-[#F8F3E8] px-3 py-1.5 text-[13px] font-semibold text-[#4C443B] hover:bg-[#ECE4D5] dark:border-[#4A4035] dark:bg-[#241E18] dark:text-[#D5CCC0]"
              >
                Mantener todo en la mesa
              </button>
            </div>
          ) : confirmation.status === 'confirmed' ? (
            <p className="pt-0.5 text-[14px] font-bold text-[#1F4E43] dark:text-[#7FD1BA]">
              ✓{' '}
              {confirmation.workbenchExecutionResult?.summary ||
                'Mesa despejada. Tus libros completados siguen intactos en tu colección y en el NAS.'}
            </p>
          ) : (
            <p className="pt-0.5 text-[13.5px] font-semibold text-[#5C5347] dark:text-[#B8AEA0]">
              Se mantuvieron todos los libros en la mesa de trabajo.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Floating context cloud anchored directly above the animated worm mascot.
 * Replaces the temporary slide-over drawer from Prompt 4, connecting directly to
 * useAssistant and personaManager while keeping session history across minimize/reopen.
 */
export function AssistantCloud({
  isOpen,
  mode,
  mascotState,
  mascotVisible,
  mascotSize,
  aiSettings,
  isConfigured,
  messages,
  isThinking,
  toolProgressMessage,
  lastError,
  proactiveSuggestions,
  localLibraryAccess,
  duplicateQuarantineConfig,
  onSendMessage,
  onRunAutoOptimize,
  onConfirmAction,
  onConfirmSeriesCleanup,
  onCancelAction,
  onPickLocalLibraryTarget,
  onPickDuplicateBaseDir,
  onOpenLocalFolder,
  onResolveLibraryAccessPrompt,
  onOpenHttpsUrl,
  onDismissError,
  onResetChat,
  onOpenAiSettings,
  onClose,
}: AssistantCloudProps) {
  const [inputValue, setInputValue] = useState('');
  const [isExpanded, setIsExpanded] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    endRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [isOpen, messages, isThinking]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isSleeping = !isConfigured || mascotState === 'sleeping';
  const isPersonal = !isSleeping && mode === 'assistant';
  const assistantName = aiSettings.assistantName.trim() || 'Nova';
  const returnPhrase = aiSettings.returnLibraryPhrase.trim() || 'vuelve a la biblioteca';

  const statusBadge = isSleeping
    ? {
        label: 'Durmiendo',
        className:
          'border-[#D4CBB9] bg-[#EFE9DC] text-[#5C5347] dark:border-[#3E372F] dark:bg-[#2A2520] dark:text-[#B8AEA0]',
      }
    : isPersonal
      ? {
          label: 'Modo Asistente Personal',
          className:
            'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-700/70 dark:bg-indigo-950/60 dark:text-indigo-200',
        }
      : {
          label: 'Modo Bibliotecario',
          className:
            'border-[#B8D2C8] bg-[#EAF2EF] text-[#1F4E43] dark:border-[#305A4D] dark:bg-[#192B26] dark:text-[#6EC5AD]',
        };

  const mascotHeightPx = mascotVisible ? (MASCOT_SIZE_PX[mascotSize] ?? 120) : 0;
  const bottomOffsetPx = mascotVisible ? mascotHeightPx + 32 : 20;

  const submitCurrentInput = () => {
    const trimmed = inputValue.trim();
    if (!trimmed || isThinking || isSleeping) return;
    setInputValue('');
    onSendMessage(trimmed);
  };

  const handleFormSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    submitCurrentInput();
  };

  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitCurrentInput();
    }
  };

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label={`Nube de ${assistantName}`}
      data-testid="assistant-cloud"
      data-cloud-state={isSleeping ? 'sleeping' : mode}
      style={{ bottom: `${bottomOffsetPx}px` }}
      className={`mascot-cloud-enter book-paper fixed right-5 z-50 flex flex-col rounded-2xl border shadow-2xl transition-[width,height] duration-200 ${
        isPersonal
          ? 'border-indigo-300/80 dark:border-indigo-700/60'
          : 'border-[#CFC5B4] dark:border-[#3D362E]'
      } ${
        isExpanded
          ? 'h-[min(76vh,660px)] w-[min(92vw,540px)]'
          : 'h-[min(66vh,520px)] w-[min(92vw,410px)]'
      }`}
    >
      {/* 1. Header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[#DDD4C5] px-4 py-3 dark:border-[#332D27]">
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
              isSleeping
                ? 'border-[#D4CBB9] bg-[#F2ECE0] text-[#6B6155] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#A89E90]'
                : isPersonal
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700/70 dark:bg-indigo-950/60 dark:text-indigo-300'
                  : 'border-[#C6D8D2] bg-[#EAF2EF] text-[#1F4E43] dark:border-[#2C4F45] dark:bg-[#192824] dark:text-[#6EC5AD]'
            }`}
          >
            {isSleeping ? (
              <Moon className="h-4 w-4" />
            ) : isPersonal ? (
              <User className="h-4 w-4" />
            ) : (
              <BookOpen className="h-4 w-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="truncate text-sm font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                {assistantName}
              </h2>
              <span
                className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-none whitespace-nowrap ${statusBadge.className}`}
                data-testid="assistant-cloud-status"
              >
                {statusBadge.label}
              </span>
            </div>
            <p className="truncate text-[11px] text-[#6B6155] dark:text-[#A39A8C]">
              {isSleeping
                ? 'Sin proveedor de IA activo'
                : isPersonal
                  ? `Di «${returnPhrase}» para volver`
                  : `${aiSettings.model}`}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setIsExpanded((prev) => !prev)}
            title={isExpanded ? 'Contraer nube' : 'Expandir nube'}
            aria-label={isExpanded ? 'Contraer nube' : 'Expandir nube'}
            className="rounded-md p-1.5 text-[#6B6155] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1]"
          >
            {isExpanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onResetChat}
            title="Limpiar chat"
            aria-label="Limpiar chat"
            className="rounded-md p-1.5 text-[#6B6155] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Minimizar nube (Escape)"
            aria-label="Cerrar nube del asistente"
            data-testid="assistant-cloud-close"
            className="rounded-md p-1.5 text-[#6B6155] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* 2. Top Zone: Context Quick Questions / Mode Action / Sleeping Card */}
      <div className="shrink-0 border-b border-[#E5DDD0] bg-[#F4EEE2]/70 px-4 py-2.5 dark:border-[#2E2923] dark:bg-[#1B1815]">
        {isSleeping ? (
          <div className="space-y-2.5" data-testid="assistant-sleeping-panel">
            <p className="text-xs leading-relaxed text-[#4C443B] dark:text-[#C4BBB0]">
              <strong>{assistantName}</strong> está descansando porque aún no hay un proveedor de IA
              conectado. Conecta tu clave cifrada en Ajustes o usa el auto-ordenado local sin IA.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onOpenAiSettings}
                data-testid="assistant-connect-ai-btn"
                className="inline-flex items-center gap-1.5 rounded-md bg-[#1F4E43] px-3 py-1.5 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A] whitespace-nowrap"
              >
                <Settings className="h-3.5 w-3.5" />
                Conectar IA en Ajustes
              </button>
              <button
                type="button"
                onClick={onRunAutoOptimize}
                data-testid="assistant-local-optimize-btn"
                className="inline-flex items-center gap-1.5 rounded-md border border-[#CFC5B4] bg-[#F8F3E8] px-3 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
              >
                <Wand2 className="h-3.5 w-3.5 text-[#1F4E43] dark:text-[#6EC5AD]" />
                Usar auto-ordenado local (sin IA)
              </button>
            </div>
          </div>
        ) : isPersonal ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[#5C5347] dark:text-[#A89E90]">
              Conversación personal activa (herramientas de biblioteca pausadas).
            </span>
            <button
              type="button"
              onClick={() => onSendMessage(returnPhrase)}
              disabled={isThinking}
              data-testid="assistant-return-library-btn"
              className="shrink-0 rounded-md border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-800 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-700/70 dark:bg-indigo-950/60 dark:text-indigo-200 dark:hover:bg-indigo-900/60 whitespace-nowrap"
            >
              Volver a la biblioteca
            </button>
          </div>
        ) : (
          <div className="space-y-1.5" data-testid="assistant-librarian-chips">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-[#756A5C] dark:text-[#968D80]">
              Acciones rápidas
            </p>
            <div className="flex flex-wrap gap-1.5">
              {LIBRARIAN_QUICK_QUESTIONS.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  disabled={isThinking}
                  onClick={() => onSendMessage(q.prompt)}
                  data-testid={`quick-chip-${q.id}`}
                  className="rounded-md border border-[#D4CBB9] bg-[#FAF7F0] px-2.5 py-1 text-left text-[11px] font-medium text-[#2E2924] transition-colors hover:border-[#1F4E43] hover:bg-[#EAF2EF] hover:text-[#1F4E43] disabled:opacity-50 dark:border-[#3A342C] dark:bg-[#24201B] dark:text-[#E5DFD3] dark:hover:border-[#4E9A84] dark:hover:bg-[#1A2D28] dark:hover:text-[#6EC5AD]"
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 3. Center Zone: Scrollable Conversation, Proactive 1-Click Cards & Confirmations */}
      <div className="min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto px-4 py-3">
        {lastError && (
          <div
            role="alert"
            className="flex items-start justify-between gap-2 rounded-lg border border-[#D9B6B1] bg-[#FBF2F0] px-3 py-2 text-xs text-[#7A2722] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="leading-snug">{lastError}</span>
            </div>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Cerrar aviso de error"
              className="rounded p-0.5 hover:bg-[#F3DFDC] dark:hover:bg-[#3E2220]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Proactive 1-click suggestion cards (Librarian mode only) */}
        {!isPersonal && proactiveSuggestions.length > 0 && (
          <div className="space-y-2" data-testid="assistant-proactive-cards">
            {proactiveSuggestions.map((item) => (
              <div
                key={item.id}
                className="rounded-lg border border-[#E2BE88] bg-[#FDF6E7] p-2.5 dark:border-[#63431B] dark:bg-[#2B2115]"
              >
                <div className="flex items-start gap-2">
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9A5B13] dark:text-[#E8B162]" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <p className="text-xs font-semibold text-[#5E3409] dark:text-[#F3CA8A]">
                      {item.title}
                    </p>
                    <p className="text-[11px] leading-snug text-[#7C4C17] dark:text-[#D9B67F]">
                      {item.description}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={isThinking}
                        onClick={() => {
                          if (item.actionKind === 'optimize' && isSleeping) {
                            onRunAutoOptimize();
                          } else if (item.actionKind === 'optimize') {
                            onRunAutoOptimize();
                          } else if (!isSleeping) {
                            onSendMessage(item.actionPrompt);
                          } else {
                            onOpenAiSettings();
                          }
                        }}
                        className="rounded-md bg-[#9A5B13] px-2.5 py-1 text-[11px] font-medium text-[#FAF7F0] transition-colors hover:bg-[#7D490E] disabled:opacity-50 dark:bg-[#B06C1E] dark:hover:bg-[#C47C29]"
                      >
                        Sí, hazlo por mí
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Empty state hint inside conversation */}
        {messages.length === 0 && !isSleeping && (
          <div className="rounded-lg border border-dashed border-[#D4CBB9] px-3.5 py-4 text-center text-xs text-[#6B6155] dark:border-[#3A342C] dark:text-[#A39A8C]">
            {isPersonal
              ? `Hola, soy ${assistantName}. Pregúntame lo que necesites.`
              : 'Elige una acción rápida arriba o escríbeme qué necesitas ordenar, revisar o preparar para tu Kobo y NAS.'}
          </div>
        )}

        {/* Messages */}
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          const assistantTone: AssistantBubbleTone = msg.isError
            ? 'error'
            : msg.isModeTransition
              ? 'mode'
              : 'default';
          return (
            <div
              key={msg.id}
              className={`flex min-w-0 flex-col gap-1.5 ${isUser ? 'items-end' : 'items-start'}`}
            >
              <div
                data-testid={isUser ? 'assistant-msg-user' : 'assistant-msg-nova'}
                className={`min-w-0 break-words [overflow-wrap:anywhere] rounded-xl px-3.5 py-2.5 leading-relaxed ${
                  isUser
                    ? 'max-w-[88%] whitespace-pre-wrap bg-[#1F4E43] text-[14.5px] font-medium text-[#FAF7F0] dark:bg-[#2A6859]'
                    : msg.isError
                      ? 'max-w-[92%] border border-[#D9B6B1] bg-[#FBF2F0] text-[15px] font-semibold text-[#7A2722] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]'
                      : msg.isModeTransition
                        ? 'max-w-[92%] border border-indigo-300 bg-indigo-50/90 text-[15px] font-semibold text-indigo-900 dark:border-indigo-700/60 dark:bg-indigo-950/50 dark:text-indigo-100'
                        : 'max-w-[92%] border border-[#DDD4C5] bg-[#FAF7F0] text-[15px] font-semibold text-[#2A2520] dark:border-[#3A342C] dark:bg-[#27231E] dark:text-[#DFD8CC]'
                }`}
              >
                {isUser ? (
                  msg.content
                ) : (
                  <AssistantMessageContent content={msg.content} tone={assistantTone} />
                )}
              </div>

              {/* Applied reversible tool badges */}
              {msg.actions && msg.actions.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {msg.actions.map((action, idx) => (
                    <span
                      key={`${msg.id}-act-${idx}`}
                      className="inline-flex items-center gap-1 rounded border border-[#C6D8D2] bg-[#F2F7F5] px-2 py-0.5 text-[10px] font-medium text-[#1F4E43] dark:border-[#2C4F45] dark:bg-[#192824] dark:text-[#6EC5AD]"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      {action.summary}
                    </span>
                  ))}
                </div>
              )}

              {/* Mandatory 1-click confirmation card for series cleanup, workbench cleanup, discard_duplicates & prepare_nas_export */}
              {msg.pendingConfirmation &&
                (msg.pendingConfirmation.payload.cleanupPlan ? (
                  <SeriesCleanupConfirmationCard
                    messageId={msg.id}
                    confirmation={msg.pendingConfirmation}
                    plan={msg.pendingConfirmation.payload.cleanupPlan}
                    duplicateQuarantineConfig={duplicateQuarantineConfig}
                    isThinking={isThinking}
                    onConfirmSeriesCleanup={onConfirmSeriesCleanup}
                    onConfirmAction={onConfirmAction}
                    onCancelAction={onCancelAction}
                    onPickDuplicateBaseDir={onPickDuplicateBaseDir}
                    onOpenLocalFolder={onOpenLocalFolder}
                  />
                ) : msg.pendingConfirmation.payload.workbenchCleanupPlan ? (
                  <WorkbenchCleanupConfirmationCard
                    messageId={msg.id}
                    confirmation={msg.pendingConfirmation}
                    plan={msg.pendingConfirmation.payload.workbenchCleanupPlan}
                    isThinking={isThinking}
                    onConfirmAction={onConfirmAction}
                    onCancelAction={onCancelAction}
                  />
                ) : (
                  <div
                    className="w-full rounded-lg border border-[#C98A3A] bg-[#FDF6E7] p-3 text-xs dark:border-[#7B5220] dark:bg-[#2C2012]"
                    data-testid="assistant-confirmation-card"
                  >
                    <div className="flex items-start gap-2">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5B13] dark:text-[#F0C178]" />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <p className="text-[14.5px] font-semibold text-[#5E3409] dark:text-[#F5CF92]">
                          {msg.pendingConfirmation.title}
                        </p>
                        <p className="text-[13px] leading-snug text-[#7C4C17] dark:text-[#DEC08D]">
                          {msg.pendingConfirmation.summary}
                        </p>
                        {msg.pendingConfirmation.details.length > 0 && (
                          <ul className="space-y-0.5 text-[12px] text-[#6B4214] dark:text-[#D1B27D]">
                            {msg.pendingConfirmation.details.slice(0, 4).map((detail, i) => (
                              <li key={i} className="truncate">
                                • {detail}
                              </li>
                            ))}
                          </ul>
                        )}
                        {msg.pendingConfirmation.status === 'pending' ? (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => onConfirmAction(msg.id, msg.pendingConfirmation!)}
                              className="inline-flex items-center gap-1 rounded-md bg-[#1F4E43] px-2.5 py-1 text-[12px] font-semibold text-[#FAF7F0] hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
                            >
                              <Check className="h-3 w-3" />
                              Confirmar acción
                            </button>
                            <button
                              type="button"
                              onClick={() => onCancelAction(msg.id)}
                              className="rounded-md border border-[#CFC5B4] bg-[#F8F3E8] px-2.5 py-1 text-[12px] font-semibold text-[#4C443B] hover:bg-[#ECE4D5] dark:border-[#4A4035] dark:bg-[#241E18] dark:text-[#D5CCC0]"
                            >
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <p className="pt-0.5 text-[12.5px] font-semibold text-[#1F4E43] dark:text-[#6EC5AD]">
                            {msg.pendingConfirmation.status === 'confirmed'
                              ? '✓ Acción confirmada y aplicada.'
                              : 'Acción cancelada.'}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              {/* Prompt 6: Structured numbered catalog & missing-books list with En tu biblioteca vs Faltante badges */}
              {msg.catalogResults && msg.catalogResults.length > 0 && (
                <div
                  className="w-full rounded-xl border border-[#D4CBB9] bg-[#FAF7F0] p-3 text-xs dark:border-[#3A342C] dark:bg-[#231F1B]"
                  data-testid="catalog-results-list"
                >
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[#5C5347] dark:text-[#AFA596]">
                    Catálogo consultado ({msg.catalogResults.length})
                  </p>
                  <ol className="space-y-2">
                    {msg.catalogResults.map((item, idx) => {
                      const isSafeHttps =
                        typeof item.referenceUrl === 'string' &&
                        item.referenceUrl.toLowerCase().startsWith('https://');
                      return (
                        <li
                          key={`${msg.id}-cat-${idx}`}
                          className="rounded-lg border border-[#E2DACB] bg-[#FFFDF8] px-2.5 py-2 dark:border-[#342E27] dark:bg-[#1B1815]"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <p className="font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                                <span className="mr-1.5 font-mono text-[11px] text-[#7A6F60] dark:text-[#9E9486]">
                                  {item.seriesIndex ? `#${item.seriesIndex}` : `${idx + 1}.`}
                                </span>
                                {item.title}
                              </p>
                              <p className="mt-0.5 text-[11px] text-[#6B6155] dark:text-[#A39A8C]">
                                {[
                                  item.author || null,
                                  item.publishYear ? String(item.publishYear) : null,
                                  item.coverResolution ? `Portada ${item.coverResolution}` : null,
                                  item.source,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                              {item.matchedLocalEntry && (
                                <p className="mt-0.5 truncate text-[10px] text-[#1F4E43] dark:text-[#6EC5AD]">
                                  Coincidencia local: {item.matchedLocalEntry}
                                </p>
                              )}
                            </div>

                            {typeof item.ownedInLibrary === 'boolean' && (
                              <span
                                className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                  item.ownedInLibrary
                                    ? 'border-[#B6D5C9] bg-[#EAF4F0] text-[#1C4D41] dark:border-[#2C5549] dark:bg-[#162924] dark:text-[#7FD1BA]'
                                    : 'border-[#E6C596] bg-[#FDF5E6] text-[#8E5310] dark:border-[#6B481B] dark:bg-[#2B1F11] dark:text-[#F0C178]'
                                }`}
                              >
                                {item.ownedInLibrary ? 'En tu biblioteca' : 'Faltante'}
                              </span>
                            )}
                          </div>

                          {isSafeHttps && item.referenceUrl && onOpenHttpsUrl && (
                            <div className="mt-1.5">
                              <button
                                type="button"
                                data-testid="catalog-result-link"
                                onClick={() => onOpenHttpsUrl(item.referenceUrl!)}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1F4E43] underline decoration-[#1F4E43]/40 underline-offset-2 hover:decoration-[#1F4E43] dark:text-[#6EC5AD] dark:decoration-[#6EC5AD]/40"
                              >
                                <ExternalLink className="h-3 w-3" />
                                Ver ficha en {item.source}
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}

              {/* Prompt 6: Interactive local directory & read-only permission card */}
              {msg.libraryAccessPrompt && (
                <div
                  className="w-full rounded-xl border border-[#C6D8D2] bg-[#F2F7F5] p-3 text-xs dark:border-[#2C4F45] dark:bg-[#182622]"
                  data-testid="library-access-card"
                >
                  {(() => {
                    const prompt = msg.libraryAccessPrompt!;
                    const effectivePath = prompt.currentPath || localLibraryAccess?.libraryPath || '';
                    const effectiveKind = prompt.pathKind || localLibraryAccess?.pathKind || null;
                    const hasPath = effectivePath.trim().length > 0;
                    return (
                      <div className="space-y-2.5">
                        <div className="flex items-start gap-2">
                          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#1F4E43] dark:text-[#6EC5AD]" />
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-[#183E35] dark:text-[#86D5BE]">
                              {hasPath
                                ? 'Autorizar revisión de tu biblioteca (solo lectura)'
                                : 'Vincular carpeta de biblioteca o índice (.db)'}
                            </p>
                            <p className="mt-0.5 text-[11px] leading-snug text-[#39574F] dark:text-[#A9C7BE]">
                              {hasPath
                                ? 'Nunca se modifican, mueven ni borran archivos. Tu ruta se guarda solo en tu equipo.'
                                : 'Elige tu carpeta de libros/NAS o un archivo SQLite (.db) como metadata.db de Calibre para cruzar qué tomos ya tienes.'}
                            </p>
                          </div>
                        </div>

                        <div className="rounded-md border border-[#D4E3DD] bg-[#FAFDFB] px-2.5 py-1.5 font-mono text-[11px] text-[#2B433D] dark:border-[#264139] dark:bg-[#131F1C] dark:text-[#B9D6CE]">
                          {hasPath ? (
                            <span className="break-all">
                              [{effectiveKind === 'sqlite' ? 'SQLite .db' : 'Carpeta'}] {effectivePath}
                            </span>
                          ) : (
                            <span className="italic text-[#677D76] dark:text-[#7E9890]">
                              Ninguna carpeta o índice (.db) seleccionado todavía
                            </span>
                          )}
                        </div>

                        {prompt.status === 'pending' ? (
                          <div className="space-y-2">
                            {onPickLocalLibraryTarget && (
                              <div className="flex flex-wrap gap-1.5">
                                <button
                                  type="button"
                                  data-testid="pick-library-dir-btn"
                                  onClick={() => void onPickLocalLibraryTarget('directory')}
                                  className="inline-flex items-center gap-1 rounded-md border border-[#B3CCC3] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1F4E43] hover:bg-[#EAF2EF] dark:border-[#32594E] dark:bg-[#1D302A] dark:text-[#7FD1BA] dark:hover:bg-[#253D36]"
                                >
                                  <FolderOpen className="h-3 w-3" />
                                  {hasPath ? 'Cambiar carpeta' : 'Elegir carpeta'}
                                </button>
                                <button
                                  type="button"
                                  data-testid="pick-library-db-btn"
                                  onClick={() => void onPickLocalLibraryTarget('sqlite')}
                                  className="inline-flex items-center gap-1 rounded-md border border-[#B3CCC3] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1F4E43] hover:bg-[#EAF2EF] dark:border-[#32594E] dark:bg-[#1D302A] dark:text-[#7FD1BA] dark:hover:bg-[#253D36]"
                                >
                                  <Database className="h-3 w-3" />
                                  Elegir índice (.db)
                                </button>
                              </div>
                            )}

                            {onResolveLibraryAccessPrompt && (
                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  disabled={!hasPath || isThinking}
                                  data-testid="library-allow-always-btn"
                                  onClick={() =>
                                    onResolveLibraryAccessPrompt(msg.id, prompt, 'granted_always')
                                  }
                                  className="rounded-md bg-[#1F4E43] px-2.5 py-1 text-[11px] font-medium text-[#FAF7F0] hover:bg-[#173D34] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
                                >
                                  Permitir siempre que sea necesario (solo lectura)
                                </button>
                                <button
                                  type="button"
                                  disabled={!hasPath || isThinking}
                                  data-testid="library-allow-once-btn"
                                  onClick={() =>
                                    onResolveLibraryAccessPrompt(msg.id, prompt, 'granted_once')
                                  }
                                  className="rounded-md border border-[#1F4E43] bg-[#EAF2EF] px-2.5 py-1 text-[11px] font-medium text-[#1F4E43] hover:bg-[#DCEAE4] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#4E9A84] dark:bg-[#1B312B] dark:text-[#7FD1BA]"
                                >
                                  Permitir solo esta vez
                                </button>
                                <button
                                  type="button"
                                  disabled={isThinking}
                                  data-testid="library-decline-btn"
                                  onClick={() =>
                                    onResolveLibraryAccessPrompt(msg.id, prompt, 'declined')
                                  }
                                  className="rounded-md border border-[#CFC5B4] bg-[#F8F3E8] px-2.5 py-1 text-[11px] font-medium text-[#4C443B] hover:bg-[#ECE4D5] dark:border-[#4A4035] dark:bg-[#241E18] dark:text-[#D5CCC0]"
                                >
                                  Ahora no
                                </button>
                              </div>
                            )}
                          </div>
                        ) : (
                          <p className="text-[11px] font-semibold text-[#1F4E43] dark:text-[#6EC5AD]">
                            {prompt.status === 'granted_always'
                              ? '✓ Permiso de solo lectura guardado para futuras consultas.'
                              : prompt.status === 'granted_once'
                                ? '✓ Lectura puntual autorizada (se volverá a preguntar la próxima vez).'
                                : 'Lectura local omitida por ahora.'}
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          );
        })}

        {isThinking && (
          <div
            data-testid="assistant-thinking-indicator"
            className="inline-flex items-center gap-2 rounded-lg border border-[#DDD4C5] bg-[#FAF7F0] px-3 py-2 text-xs text-[#6B6155] dark:border-[#3A342C] dark:bg-[#27231E] dark:text-[#B8AEA0]"
          >
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#1F4E43] dark:text-[#6EC5AD]" />
            <span>{toolProgressMessage || `${assistantName} está pensando…`}</span>
          </div>
        )}

        <div ref={endRef} />
      </div>

      {/* 4. Bottom Zone: Free-text input connected to useAssistant & personaManager */}
      <form
        onSubmit={handleFormSubmit}
        className="shrink-0 border-t border-[#DDD4C5] bg-[#F4EEE2]/70 px-3.5 py-2.5 dark:border-[#332D27] dark:bg-[#1B1815]"
      >
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={2}
            value={inputValue}
            disabled={isSleeping || isThinking}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder={
              isSleeping
                ? 'Conecta un proveedor en Ajustes para escribir consultas…'
                : isPersonal
                  ? `Escribe a ${assistantName}… (Enter envía · Shift+Enter nueva línea)`
                  : 'Escribe tu consulta o instrucción… (Enter envía · Shift+Enter nueva línea)'
            }
            aria-label="Consulta al asistente IA"
            data-testid="assistant-cloud-input"
            className="book-paper max-h-28 min-h-[42px] flex-1 resize-none rounded-lg border border-[#D4CBB9] px-3 py-2 text-xs text-[#1E1B18] placeholder:text-[#8E8375] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 disabled:cursor-not-allowed disabled:opacity-60 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:placeholder:text-[#7E7569] dark:focus:border-[#5AB39C]"
          />
          <button
            type="submit"
            disabled={isSleeping || isThinking || !inputValue.trim()}
            aria-label="Enviar mensaje"
            data-testid="assistant-cloud-send"
            className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-lg bg-[#1F4E43] text-[#FAF7F0] transition-colors hover:bg-[#173D34] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
          >
            {isThinking ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </button>
        </div>
        {isSleeping && (
          <p className="mt-1.5 text-[11px] text-[#756A5C] dark:text-[#968D80]">
            Conecta un proveedor de IA en{' '}
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="font-semibold text-[#1F4E43] underline hover:no-underline dark:text-[#6EC5AD]"
            >
              Ajustes → Asistente IA y Modos
            </button>{' '}
            para despertar a {assistantName}.
          </p>
        )}
      </form>

      {/* Speech-bubble pointer tail pointing down toward the worm mascot */}
      {mascotVisible && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -bottom-2 right-11 h-4 w-4 rotate-45 border-r border-b bg-[#F4EEE2] dark:bg-[#1B1815] ${
            isPersonal
              ? 'border-indigo-300/80 dark:border-indigo-700/60'
              : 'border-[#CFC5B4] dark:border-[#3D362E]'
          }`}
        />
      )}
    </section>
  );
}
