import { normalizeCanonicalText } from './duplicateDetector.ts';
import { isBookEditedInWorkbench } from './reviewHelpers.ts';
import type {
  BookDraft,
  EpubBook,
  WorkbenchCleanupItem,
  WorkbenchCleanupPlan,
} from '../types/epub.ts';

function makeWorkbenchPlanId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `wb_cleanup_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `wb_cleanup_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Computes a clean human-readable label `<Nombre de la saga/libro>` for the completed books
 * that were edited and exported to the NAS.
 */
export function formatCompletedTargetLabel(
  items: ReadonlyArray<{ title: string; series?: string | null }>
): string {
  if (items.length === 0) return 'tu selección';

  const uniqueSeries: string[] = [];
  const seenSeriesNorm = new Set<string>();
  for (const item of items) {
    const rawSeries = (item.series ?? '').trim();
    if (!rawSeries) continue;
    const norm = normalizeCanonicalText(rawSeries);
    if (norm && !seenSeriesNorm.has(norm)) {
      seenSeriesNorm.add(norm);
      uniqueSeries.push(rawSeries);
    }
  }

  if (uniqueSeries.length === 1) {
    return uniqueSeries[0];
  }
  if (items.length === 1) {
    return items[0].title.trim() || 'el libro';
  }
  if (uniqueSeries.length === 2) {
    return `${uniqueSeries[0]} y ${uniqueSeries[1]}`;
  }
  if (uniqueSeries.length > 2) {
    return `${uniqueSeries[0]} y ${uniqueSeries.length - 1} sagas más`;
  }
  const firstTitle = items[0].title.trim() || 'los libros exportados';
  return `${firstTitle} y ${items.length - 1} más`;
}

/**
 * Exact proactive question required by Prompt 8B when books have been edited and exported to the NAS.
 */
export function buildProactiveWorkbenchCleanupQuestion(targetLabel: string): string {
  const cleanLabel = targetLabel.trim() || 'tu selección';
  return `Terminamos con ${cleanLabel} y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?`;
}

export interface PreviewWorkbenchCleanupInput {
  books: EpubBook[];
  draftsById: Record<string, BookDraft>;
  seriesName?: string;
  targetLabelOverride?: string;
}

/**
 * Strictly classifies workbench books into:
 * - `completedToClear`: ONLY books where `isEdited === true && exportedToNas === true`.
 * - `remainingOnWorkbench`: books still being edited or edited books not yet exported to NAS.
 * Pure read-only preview: never modifies session state or disk.
 */
export function previewWorkbenchCleanup(
  input: PreviewWorkbenchCleanupInput
): WorkbenchCleanupPlan {
  const seriesFilter = input.seriesName?.trim() || undefined;
  const normFilter = seriesFilter ? normalizeCanonicalText(seriesFilter) : '';

  const completedToClear: WorkbenchCleanupItem[] = [];
  const remainingOnWorkbench: WorkbenchCleanupItem[] = [];

  for (const book of input.books) {
    const draft = input.draftsById[book.id];
    const title = (draft?.title || book.title || book.fileName).trim();
    const author = (draft?.author || book.authorDisplay || 'Autor desconocido').trim();
    const series = (draft?.series ?? book.series ?? '').trim() || null;
    const seriesIndex = (draft?.seriesIndex ?? book.seriesIndex ?? '').trim() || null;

    const isEdited = isBookEditedInWorkbench(book, draft);
    const exportedToNas = draft?.exportedToNas === true;
    const exportedAt = draft?.exportedAt;

    const matchesSeries =
      !normFilter ||
      normFilter === 'all' ||
      normFilter === 'todas' ||
      normFilter === 'todos' ||
      normalizeCanonicalText(series ?? '').includes(normFilter) ||
      normalizeCanonicalText(title).includes(normFilter);

    if (matchesSeries && isEdited && exportedToNas) {
      completedToClear.push({
        bookId: book.id,
        fileName: book.fileName,
        title,
        author,
        series,
        seriesIndex,
        isEdited: true,
        exportedToNas: true,
        exportedAt,
        statusReason: 'Editado y exportado al NAS',
      });
    } else {
      const statusReason = !matchesSeries
        ? 'Otra saga en la mesa de trabajo'
        : isEdited && !exportedToNas
          ? 'Editado pendiente de exportar al NAS'
          : !isEdited && exportedToNas
            ? 'Sin marca de edición confirmada en la mesa'
            : 'En edición (pendiente de preparar y exportar)';

      remainingOnWorkbench.push({
        bookId: book.id,
        fileName: book.fileName,
        title,
        author,
        series,
        seriesIndex,
        isEdited,
        exportedToNas,
        exportedAt,
        statusReason,
      });
    }
  }

  const targetLabel =
    input.targetLabelOverride?.trim() || formatCompletedTargetLabel(completedToClear);

  const confirmationQuestion =
    completedToClear.length > 0
      ? buildProactiveWorkbenchCleanupQuestion(targetLabel)
      : 'Ningún libro en la mesa cumple simultáneamente estar editado y ya exportado al NAS. Todos permanecen en la mesa de trabajo.';

  return {
    planId: makeWorkbenchPlanId(),
    seriesFilter,
    completedToClear,
    remainingOnWorkbench,
    confirmationQuestion,
    createdAt: new Date().toISOString(),
  };
}
