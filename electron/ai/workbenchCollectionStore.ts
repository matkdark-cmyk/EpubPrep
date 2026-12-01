import fs from 'node:fs';
import path from 'node:path';
import { normalizeCanonicalText } from '../../src/lib/duplicateDetector.ts';
import {
  buildProactiveWorkbenchCleanupQuestion,
  formatCompletedTargetLabel,
  previewWorkbenchCleanup,
  type PreviewWorkbenchCleanupInput,
} from '../../src/lib/workbenchCleanup.ts';
import type {
  BookDraft,
  ClearCompletedWorkbenchResult,
  EpubBook,
  LocalLibraryMatchItem,
  PersistentCollectionEntry,
  WorkbenchCleanupPlan,
} from '../../src/types/epub.ts';

export {
  buildProactiveWorkbenchCleanupQuestion,
  formatCompletedTargetLabel,
  previewWorkbenchCleanup,
  type PreviewWorkbenchCleanupInput,
};

const COLLECTION_REGISTRY_FILENAME = 'collection-registry.json';

function buildEntryKey(title: string, author: string, series: string | null, seriesIndex: string | null): string {
  const normTitle = normalizeCanonicalText(title);
  const normAuthor = normalizeCanonicalText(author);
  const normSeries = normalizeCanonicalText(series ?? '');
  const normIndex = (seriesIndex ?? '').trim().toLowerCase();
  if (normSeries && normIndex) {
    return `${normSeries}::#${normIndex}::${normTitle}`;
  }
  return `${normAuthor}::${normTitle}`;
}

/**
 * Local-only persistent collection registry stored inside `app.getPath('userData')`.
 * Records books that have been edited and exported to the NAS (`edited: true, inNas: true`)
 * so that removing completed books from the active workbench session NEVER loses their
 * metadata or status, and `scan_local_library` knows the user already edited and exported them.
 *
 * Strictly zero disk deletion: this store never calls `fs.unlink`, `fs.rm`, or `shell.trashItem`
 * on any user EPUB or NAS file.
 */
export class PersistentCollectionStore {
  private readonly registryFilePath: string;

  constructor(options: { userDataDir: string }) {
    fs.mkdirSync(options.userDataDir, { recursive: true });
    this.registryFilePath = path.join(options.userDataDir, COLLECTION_REGISTRY_FILENAME);
  }

  public getRegistryFilePath(): string {
    return this.registryFilePath;
  }

  public listEntries(): PersistentCollectionEntry[] {
    try {
      if (!fs.existsSync(this.registryFilePath)) {
        return [];
      }
      const raw = fs.readFileSync(this.registryFilePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is PersistentCollectionEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as PersistentCollectionEntry).title === 'string' &&
          typeof (item as PersistentCollectionEntry).edited === 'boolean' &&
          typeof (item as PersistentCollectionEntry).inNas === 'boolean'
      );
    } catch {
      return [];
    }
  }

  public upsertCompletedBooks(
    items: Array<{ book: EpubBook; draft: BookDraft }>
  ): PersistentCollectionEntry[] {
    const existing = this.listEntries();
    const byKey = new Map<string, PersistentCollectionEntry>(
      existing.map((entry) => [entry.key, entry])
    );

    const now = new Date().toISOString();
    const savedBatch: PersistentCollectionEntry[] = [];

    for (const { book, draft } of items) {
      const title = (draft.title || book.title || book.fileName).trim();
      const author = (draft.author || book.authorDisplay || 'Autor desconocido').trim();
      const series = (draft.series ?? book.series ?? '').trim() || null;
      const seriesIndex = (draft.seriesIndex ?? book.seriesIndex ?? '').trim() || null;
      const key = buildEntryKey(title, author, series, seriesIndex);

      const entry: PersistentCollectionEntry = {
        key,
        bookId: book.id,
        title,
        author,
        series,
        seriesIndex,
        isbn: (draft.isbn || book.isbn || '').trim(),
        publisher: (draft.publisher || book.publisher || '').trim(),
        date: (draft.date || book.date || '').trim(),
        language: (draft.language || book.language || 'es').trim(),
        description: (draft.description || book.description || '').trim(),
        sourceFileName: book.fileName,
        edited: true,
        inNas: true,
        exportedAt: draft.exportedAt?.trim() || now,
        updatedAt: now,
      };

      byKey.set(key, entry);
      savedBatch.push(entry);
    }

    const allEntries = Array.from(byKey.values());
    fs.mkdirSync(path.dirname(this.registryFilePath), { recursive: true });
    fs.writeFileSync(this.registryFilePath, JSON.stringify(allEntries, null, 2), 'utf8');

    return savedBatch;
  }

  /**
   * Searches the persistent collection registry in `userData` for books matching a saga, title, or author.
   * Used by `scan_local_library` so Nova always knows which books were already edited and exported to the NAS.
   */
  public searchMatches(query: string, author?: string): LocalLibraryMatchItem[] {
    const normQuery = normalizeCanonicalText(query);
    const normAuthor = author ? normalizeCanonicalText(author) : '';
    const entries = this.listEntries();
    const matches: LocalLibraryMatchItem[] = [];

    for (const entry of entries) {
      const haystack = normalizeCanonicalText(
        [entry.title, entry.series ?? '', entry.author, entry.sourceFileName].join(' ')
      );
      if (!haystack) continue;

      const queryTokens = normQuery.split(' ').filter((t) => t.length >= 2);
      const queryMatched =
        !normQuery ||
        haystack.includes(normQuery) ||
        (queryTokens.length > 0 &&
          queryTokens.filter((t) => haystack.includes(t)).length / queryTokens.length >= 0.6);

      if (!queryMatched) continue;

      if (normAuthor) {
        const entryAuthorNorm = normalizeCanonicalText(entry.author);
        const authorTokens = normAuthor.split(' ').filter((t) => t.length >= 2);
        const surname = authorTokens.at(-1) ?? normAuthor;
        if (surname && !entryAuthorNorm.includes(surname) && !haystack.includes(surname)) {
          continue;
        }
      }

      const seriesTag = entry.series
        ? ` (${entry.series}${entry.seriesIndex ? ` #${entry.seriesIndex}` : ''})`
        : '';

      matches.push({
        title: entry.title,
        author: entry.author || undefined,
        series: entry.series,
        seriesIndex: entry.seriesIndex,
        sourceKind: 'collection_registry',
        label: `${entry.title}${seriesTag} [Editado y en NAS]`,
        edited: entry.edited,
        inNas: entry.inNas,
        exportedAt: entry.exportedAt,
      });
    }

    return matches;
  }
}

export interface ClearCompletedFromWorkbenchInput {
  confirmed: boolean;
  planId?: string;
  books: EpubBook[];
  draftsById: Record<string, BookDraft>;
  seriesName?: string;
  collectionStore?: PersistentCollectionStore;
  onRecordCompletedInSqlite?: (
    items: Array<{ book: EpubBook; draft: BookDraft; entry: PersistentCollectionEntry }>
  ) => void;
}

/**
 * Executes safe workbench cleanup ONLY when `confirmed === true`:
 * 1. Filters books strictly by `isEdited === true && exportedToNas === true`.
 * 2. Saves/updates their persistent metadata ficha in `userData` (`edited: true, inNas: true`).
 * 3. Returns the IDs to remove from the active workbench session and the remaining books.
 * 4. NEVER deletes, unlinks, or trashes any file on disk or NAS.
 */
export function clearCompletedFromWorkbench(
  input: ClearCompletedFromWorkbenchInput
): ClearCompletedWorkbenchResult {
  const plan = previewWorkbenchCleanup({
    books: input.books,
    draftsById: input.draftsById,
    seriesName: input.seriesName,
  });
  const planId = input.planId?.trim() || plan.planId;

  if (input.confirmed !== true) {
    return {
      ok: false,
      planId,
      clearedCount: 0,
      remainingCount: input.books.length,
      clearedBookIds: [],
      remainingBookIds: input.books.map((b) => b.id),
      savedCollectionEntries: [],
      summary:
        'Limpieza de mesa bloqueada: se requiere confirmación explícita del usuario (`confirmed: true`) antes de retirar los libros completados de la sesión.',
      error: 'CONFIRMATION_REQUIRED',
    };
  }

  if (plan.completedToClear.length === 0) {
    return {
      ok: true,
      planId,
      clearedCount: 0,
      remainingCount: plan.remainingOnWorkbench.length,
      clearedBookIds: [],
      remainingBookIds: plan.remainingOnWorkbench.map((item) => item.bookId),
      savedCollectionEntries: [],
      summary:
        'No hay libros editados y exportados al NAS para retirar; todos los libros en curso permanecen en la mesa.',
    };
  }

  const bookById = new Map(input.books.map((b) => [b.id, b]));
  const completedPairs: Array<{ book: EpubBook; draft: BookDraft }> = [];

  for (const item of plan.completedToClear) {
    const book = bookById.get(item.bookId);
    const draft = input.draftsById[item.bookId];
    if (book && draft) {
      completedPairs.push({ book, draft });
    }
  }

  const savedCollectionEntries = input.collectionStore
    ? input.collectionStore.upsertCompletedBooks(completedPairs)
    : completedPairs.map(({ book, draft }): PersistentCollectionEntry => {
        const now = new Date().toISOString();
        const title = (draft.title || book.title || book.fileName).trim();
        const author = (draft.author || book.authorDisplay || 'Autor desconocido').trim();
        const series = (draft.series ?? book.series ?? '').trim() || null;
        const seriesIndex = (draft.seriesIndex ?? book.seriesIndex ?? '').trim() || null;
        return {
          key: buildEntryKey(title, author, series, seriesIndex),
          bookId: book.id,
          title,
          author,
          series,
          seriesIndex,
          isbn: (draft.isbn || book.isbn || '').trim(),
          publisher: (draft.publisher || book.publisher || '').trim(),
          date: (draft.date || book.date || '').trim(),
          language: (draft.language || book.language || 'es').trim(),
          description: (draft.description || book.description || '').trim(),
          sourceFileName: book.fileName,
          edited: true,
          inNas: true,
          exportedAt: draft.exportedAt?.trim() || now,
          updatedAt: now,
        };
      });

  if (input.onRecordCompletedInSqlite && completedPairs.length > 0) {
    const joined = completedPairs.map((pair, idx) => ({
      book: pair.book,
      draft: pair.draft,
      entry: savedCollectionEntries[idx],
    }));
    input.onRecordCompletedInSqlite(joined);
  }

  const clearedBookIds = plan.completedToClear.map((item) => item.bookId);
  const remainingBookIds = plan.remainingOnWorkbench.map((item) => item.bookId);

  return {
    ok: true,
    planId,
    clearedCount: clearedBookIds.length,
    remainingCount: remainingBookIds.length,
    clearedBookIds,
    remainingBookIds,
    savedCollectionEntries,
    summary: `Listo: se retiraron de la mesa ${clearedBookIds.length} ${clearedBookIds.length === 1 ? 'libro completado (editado y en NAS)' : 'libros completados (editados y en NAS)'}, su ficha quedó guardada en tu colección local y permanecen ${remainingBookIds.length} ${remainingBookIds.length === 1 ? 'libro pendiente' : 'libros pendientes'} en la mesa (0 archivos borrados en disco).`,
  };
}
