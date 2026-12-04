import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import sharp from 'sharp';
import { AiChatService } from './ai/chatService.ts';
import {
  DuplicateQuarantineStore,
  isValidDuplicateDestinationMode,
} from './ai/duplicatesStore.ts';
import {
  isValidLocalLibraryPermission,
  LocalLibraryAccessStore,
} from './ai/localLibraryStore.ts';
import { isValidMascotState, MascotAssetStore } from './ai/mascotStore.ts';
import { testAiProviderConnection } from './ai/providerAdapter.ts';
import { AiSecretStore } from './ai/secretStore.ts';
import { executeSeriesCleanupOnDisk } from './ai/seriesCleanupEngine.ts';
import { validateSafeHttpsUrl } from './ai/urlSafety.ts';
import {
  clearCompletedFromWorkbench,
  PersistentCollectionStore,
} from './ai/workbenchCollectionStore.ts';
import { createUserDataDatabase, type EpubPrepDatabase } from './db/sqlite.ts';
import { readEpubInternals } from './epub/epubInternalReader.ts';
import { scanEpubPaths } from './epub/reader.ts';
import {
  cleanupOrphanedTempFiles,
  cleanupTempFilesSync,
  exportApprovedBatch,
} from './epub/writer.ts';
import { autoOptimizeBooksBatch } from './normalizer/autoOptimizer.ts';
import { normalizeAndSearchBatch } from './normalizer/rules.ts';
import {
  clearAvailabilityCache,
  findBookAvailability,
} from './providers/availabilityFinder.ts';
import { detectMissingSeriesBooks } from './providers/seriesCompleteness.ts';
import {
  createAutoUpdaterController,
  type AutoUpdaterController,
} from './updater/autoUpdater.ts';
import {
  clearJustUpdatedFlag,
  loadWorkspaceSession,
  saveWorkspaceSession,
} from './updater/sessionStore.ts';
import { testDirectoryAccessPath } from './utils/fsCheck.ts';
import { DownloadsWatcher } from './watcher/downloadsWatcher.ts';
import { markDraftExportedToNas } from '../src/lib/reviewHelpers.ts';
import type {
  AiChatRequest,
  AiChatResponse,
  AiConnectionTestResult,
  AiPersonaMode,
  AiSettingsUpdateInput,
  AiSettingsView,
  AppSettings,
  AppUpdateState,
  AutoOptimizeRequest,
  AutoOptimizeResult,
  AvailabilityQueryInput,
  BookAvailabilityResult,
  BookDraft,
  BookNormalizationProposal,
  CanonicalAlias,
  ClearCompletedWorkbenchRequest,
  ClearCompletedWorkbenchResult,
  CollectionModification,
  CollectionRecord,
  DirectoryAccessResult,
  DuplicateDestinationMode,
  DuplicateQuarantineConfig,
  EpubBook,
  EpubInternalReadMode,
  EpubInternalsResult,
  ExportBatchSummary,
  ExportBookRequest,
  LocalLibraryAccessConfig,
  LocalLibraryPermission,
  MascotPreferences,
  MascotPreferencesUpdateInput,
  MascotState,
  OpenSourceUrlRequest,
  RestoredSessionPayload,
  ScanResult,
  SearchSourceConfig,
  SelectedCoverDraft,
  SeriesCleanupExecuteRequest,
  SeriesCleanupExecuteResult,
  SeriesCompletenessRequest,
  SeriesCompletenessResult,
  WorkspaceSessionSnapshot,
} from '../src/types/epub.ts';

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
const isSmokeTest = process.argv.includes('--smoke-test') || process.env.ELECTRON_SMOKE_TEST === '1';

let mainWindow: BrowserWindow | null = null;
let db: EpubPrepDatabase | null = null;
let aiSecretStore: AiSecretStore | null = null;
let aiChatService: AiChatService | null = null;
let mascotAssetStore: MascotAssetStore | null = null;
let localLibraryStore: LocalLibraryAccessStore | null = null;
let duplicateQuarantineStore: DuplicateQuarantineStore | null = null;
let persistentCollectionStore: PersistentCollectionStore | null = null;
const quarantinedBookIds = new Set<string>();
const quarantinedFilePaths = new Set<string>();
let updater: AutoUpdaterController | null = null;
let downloadsWatcher: DownloadsWatcher | null = null;
let isHandlingFatalError = false;

function appendErrorLog(scope: string, error: unknown): void {
  const details =
    error instanceof Error
      ? `${error.name}: ${error.message}\n${error.stack ?? ''}`
      : String(error);
  const entry = `[${new Date().toISOString()}] [${scope}] ${details}\n\n`;
  console.error(entry);

  try {
    const logDir = path.join(app.getPath('userData'), 'logs');
    fsSync.mkdirSync(logDir, { recursive: true });
    fsSync.appendFileSync(path.join(logDir, 'epubprep.log'), entry, 'utf8');
  } catch {
    // Ignore logging errors during early boot or restricted environments
  }
}

function resolveAppIconPath(): string | undefined {
  const fileNames = process.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico'];
  const candidateDirs = [
    path.join(__dirname, '../build'),
    path.join(app.getAppPath(), 'build'),
    path.join(process.resourcesPath ?? '', 'build'),
  ];

  for (const dir of candidateDirs) {
    if (!dir) continue;
    for (const fileName of fileNames) {
      const candidate = path.join(dir, fileName);
      if (fsSync.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function registerGlobalErrorHandlers(): void {
  process.on('uncaughtException', (error) => {
    appendErrorLog('main:uncaughtException', error);
    if (isSmokeTest || isHandlingFatalError) return;
    isHandlingFatalError = true;
    try {
      if (app.isReady()) {
        dialog.showErrorBox(
          'Error inesperado en EpubPrep',
          `Se produjo un problema interno y se registró en el historial de diagnóstico.\n\nDetalle: ${error.message}`
        );
      }
    } finally {
      isHandlingFatalError = false;
    }
  });

  process.on('unhandledRejection', (reason) => {
    appendErrorLog('main:unhandledRejection', reason);
  });

  app.on('child-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') {
      appendErrorLog('main:child-process-gone', `${details.type} (${details.reason})`);
    }
  });
}

let hasCheckedLegacyUserData = false;

/**
 * Ensures saved credentials, SQLite settings, and local configs survive updates even if
 * an earlier version or dev/portable build wrote into a sibling folder name ("epub-prep" vs "EpubPrep").
 * Copies only missing files; never overwrites newer user data.
 */
function migrateLegacyUserDataIfNeeded(currentUserDataDir: string): void {
  if (hasCheckedLegacyUserData) return;
  hasCheckedLegacyUserData = true;
  try {
    const parentDir = path.dirname(currentUserDataDir);
    const currentBase = path.basename(currentUserDataDir).toLowerCase();
    const siblingCandidates = ['EpubPrep', 'epub-prep', 'epubprep'].filter(
      (name) => name.toLowerCase() !== currentBase
    );
    const filesToPreserve = [
      'ai-config.json',
      'ai-config.backup.json',
      '.ai-keystore.bin',
      '.ai-keystore.bin.bak',
      'epub-prep.sqlite',
      'local-library-access.json',
      'duplicates-quarantine-config.json',
      'mascot-config.json',
      'collection-registry.json',
    ];

    fsSync.mkdirSync(currentUserDataDir, { recursive: true });
    for (const sibling of siblingCandidates) {
      const legacyDir = path.join(parentDir, sibling);
      if (!fsSync.existsSync(legacyDir)) continue;
      for (const fileName of filesToPreserve) {
        const src = path.join(legacyDir, fileName);
        const dest = path.join(currentUserDataDir, fileName);
        if (fsSync.existsSync(src) && !fsSync.existsSync(dest)) {
          try {
            fsSync.copyFileSync(src, dest);
          } catch {
            // Ignore individual migration copy errors
          }
        }
      }
    }
  } catch {
    // Ignore filesystem errors during best-effort legacy migration
  }
}

function getDb(): EpubPrepDatabase {
  if (!db) {
    const userDataDir = app.getPath('userData');
    migrateLegacyUserDataIfNeeded(userDataDir);
    let defaultDownloadsDir = '';
    try {
      defaultDownloadsDir = app.getPath('downloads');
    } catch {
      defaultDownloadsDir = '';
    }
    db = createUserDataDatabase(userDataDir, defaultDownloadsDir);
  }
  return db;
}

function getAiSecretStore(): AiSecretStore {
  if (!aiSecretStore) {
    const userDataDir = app.getPath('userData');
    migrateLegacyUserDataIfNeeded(userDataDir);
    aiSecretStore = new AiSecretStore({
      userDataDir,
      safeStorage,
      backupStorage: {
        readConfig: () => getDb().getRawSetting('ai_config_encrypted_backup'),
        writeConfig: (rawJson) => getDb().setRawSetting('ai_config_encrypted_backup', rawJson),
        readKeystore: () => getDb().getRawSetting('ai_keystore_backup'),
        writeKeystore: (keyBase64) => getDb().setRawSetting('ai_keystore_backup', keyBase64),
      },
    });
  }
  return aiSecretStore;
}

function getLocalLibraryStore(): LocalLibraryAccessStore {
  if (!localLibraryStore) {
    localLibraryStore = new LocalLibraryAccessStore({
      userDataDir: app.getPath('userData'),
    });
  }
  return localLibraryStore;
}

function getPersistentCollectionStore(): PersistentCollectionStore {
  if (!persistentCollectionStore) {
    persistentCollectionStore = new PersistentCollectionStore({
      userDataDir: app.getPath('userData'),
    });
  }
  return persistentCollectionStore;
}

function getAiChatService(): AiChatService {
  if (!aiChatService) {
    aiChatService = new AiChatService({
      secretStore: getAiSecretStore(),
      getSearchSources: () => getDb().listSearchSources(),
      localLibraryStore: getLocalLibraryStore(),
      duplicateQuarantineStore: getDuplicateQuarantineStore(),
      collectionStore: getPersistentCollectionStore(),
      executeCleanupOnDisk: (req) =>
        executeSeriesCleanupOnDisk(req, {
          trashItemFn: (targetPath) => shell.trashItem(targetPath),
          defaultBaseDir: getDuplicateQuarantineStore().getConfig().baseDir,
        }),
      onDiscardedRecorded: (bookIds, filePaths) => {
        for (const id of bookIds) quarantinedBookIds.add(id);
        for (const p of filePaths) quarantinedFilePaths.add(p);
      },
    });
  }
  return aiChatService;
}

function getDuplicateQuarantineStore(): DuplicateQuarantineStore {
  if (!duplicateQuarantineStore) {
    duplicateQuarantineStore = new DuplicateQuarantineStore({
      userDataDir: app.getPath('userData'),
    });
  }
  return duplicateQuarantineStore;
}

function getMascotStore(): MascotAssetStore {
  if (!mascotAssetStore) {
    mascotAssetStore = new MascotAssetStore({
      userDataDir: app.getPath('userData'),
    });
  }
  return mascotAssetStore;
}

function truncateHistoryValue(value: string, maxLen = 110): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (!clean) return '—';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function buildCollectionModifications(
  book: EpubBook,
  draft: BookDraft,
  coverDimensions?: { width: number; height: number } | null
): CollectionModification[] {
  const diffs: CollectionModification[] = [];

  const compare = (label: string, beforeRaw: string | null | undefined, afterRaw: string) => {
    const before = (beforeRaw ?? '').trim();
    const after = afterRaw.trim();
    if (before !== after) {
      diffs.push({
        field: label,
        before: truncateHistoryValue(before),
        after: truncateHistoryValue(after),
      });
    }
  };

  compare('Título', book.title, draft.title);
  compare('Autor', book.authorDisplay, draft.author);
  compare('Serie', book.series ?? '', draft.series);
  compare('Índice de serie', book.seriesIndex ?? '', draft.seriesIndex);
  compare('Editorial', book.publisher, draft.publisher);
  compare('Fecha', book.date, draft.date);
  compare('ISBN', book.isbn, draft.isbn);
  compare('Idioma', book.language, draft.language);

  if (book.description.trim() !== draft.description.trim()) {
    diffs.push({
      field: 'Sinopsis',
      before: book.description.trim() ? truncateHistoryValue(book.description, 70) : 'Sin sinopsis',
      after: draft.description.trim() ? truncateHistoryValue(draft.description, 70) : 'Eliminada',
    });
  }

  if (draft.selectedCover) {
    const beforeDims =
      book.cover?.width && book.cover?.height
        ? `${book.cover.width} × ${book.cover.height}`
        : book.cover
          ? 'Portada original'
          : 'Sin portada';
    const afterDims = coverDimensions
      ? `${coverDimensions.width} × ${coverDimensions.height}`
      : draft.selectedCover.width && draft.selectedCover.height
        ? `${draft.selectedCover.width} × ${draft.selectedCover.height}`
        : 'Optimizada';
    diffs.push({
      field: 'Portada',
      before: beforeDims,
      after: `${afterDims} (${draft.selectedCover.label})`,
    });
  }

  if (diffs.length === 0) {
    diffs.push({
      field: 'Empaquetado',
      before: `EPUB ${book.epubVersion}`,
      after: 'Metadatos EPUB 2 + EPUB 3 verificados y archivo renombrado',
    });
  }

  return diffs;
}

async function createCollectionCoverThumbnail(
  book: EpubBook,
  draft: BookDraft
): Promise<string | null> {
  try {
    let rawBuffer: Buffer | null = null;
    const selected = draft.selectedCover;

    if (selected?.dataUrl) {
      const commaIdx = selected.dataUrl.indexOf(',');
      if (commaIdx >= 0) {
        rawBuffer = Buffer.from(selected.dataUrl.slice(commaIdx + 1), 'base64');
      }
    } else if (selected?.localPath) {
      rawBuffer = await fs.readFile(selected.localPath);
    } else if (selected?.remoteUrl) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(selected.remoteUrl, { signal: controller.signal });
        if (res.ok) {
          rawBuffer = Buffer.from(await res.arrayBuffer());
        }
      } finally {
        clearTimeout(timeout);
      }
    } else if (book.cover?.dataUrl) {
      const commaIdx = book.cover.dataUrl.indexOf(',');
      if (commaIdx >= 0) {
        rawBuffer = Buffer.from(book.cover.dataUrl.slice(commaIdx + 1), 'base64');
      }
    }

    if (!rawBuffer || rawBuffer.byteLength === 0) {
      return null;
    }

    const resized = await sharp(rawBuffer)
      .resize({ width: 220, height: 330, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer();

    return `data:image/jpeg;base64,${resized.toString('base64')}`;
  } catch {
    return book.cover?.dataUrl ?? null;
  }
}

function inferImageMime(filePath: string, sharpFormat?: string): string {
  if (sharpFormat === 'png') return 'image/png';
  if (sharpFormat === 'webp') return 'image/webp';
  if (sharpFormat === 'jpeg' || sharpFormat === 'jpg') return 'image/jpeg';
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

async function readLocalCoverFromDisk(filePath: string): Promise<SelectedCoverDraft> {
  const ext = path.extname(filePath).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    throw new Error('Formato no compatible. Usa una imagen JPG, PNG o WebP.');
  }
  const buffer = await fs.readFile(filePath);
  const metadata = await sharp(buffer).metadata();
  const mimeType = inferImageMime(filePath, metadata.format);
  const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
  const sizeBytes = buffer.byteLength;
  const sizeKb = Math.round((sizeBytes / 1024) * 10) / 10;

  return {
    source: 'local',
    label: `Imagen local (${path.basename(filePath)})`,
    previewUrl: dataUrl,
    dataUrl,
    localPath: path.resolve(filePath),
    mimeType,
    width: typeof metadata.width === 'number' ? metadata.width : null,
    height: typeof metadata.height === 'number' ? metadata.height : null,
    sizeBytes,
    sizeKb,
  };
}

function buildContentSecurityPolicy(): string {
  if (isDev) {
    return [
      "default-src 'self' http://localhost:3000 http://127.0.0.1:3000",
      "script-src 'self' 'unsafe-inline' http://localhost:3000 http://127.0.0.1:3000",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https:",
      "media-src 'self' data: blob:",
      "connect-src 'self' http://localhost:3000 http://127.0.0.1:3000 ws://localhost:3000 ws://127.0.0.1:3000",
      "object-src 'none'",
      "base-uri 'self'",
    ].join('; ');
  }

  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ');
}

function registerSecurityHeaders(): void {
  const csp = buildContentSecurityPolicy();
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('epub:select-files', async (): Promise<ScanResult> => {
    const result = await dialog.showOpenDialog({
      title: 'Seleccionar archivos EPUB',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Libros EPUB', extensions: ['epub'] }],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { books: [], errors: [], totalFound: 0 };
    }
    const scan = await scanEpubPaths(result.filePaths);
    downloadsWatcher?.markPathsKnown(scan.books.map((b) => b.filePath));
    return scan;
  });

  ipcMain.handle('epub:select-folder', async (): Promise<ScanResult> => {
    const result = await dialog.showOpenDialog({
      title: 'Seleccionar carpeta con libros EPUB',
      properties: ['openDirectory', 'multiSelections'],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { books: [], errors: [], totalFound: 0 };
    }
    const scan = await scanEpubPaths(result.filePaths);
    downloadsWatcher?.markPathsKnown(scan.books.map((b) => b.filePath));
    return scan;
  });

  ipcMain.handle('epub:scan-paths', async (_event, paths: unknown): Promise<ScanResult> => {
    if (!Array.isArray(paths)) {
      return { books: [], errors: [], totalFound: 0 };
    }
    const validPaths = paths.filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0
    );
    if (validPaths.length === 0) {
      return { books: [], errors: [], totalFound: 0 };
    }
    const scan = await scanEpubPaths(validPaths);
    downloadsWatcher?.markPathsKnown(scan.books.map((b) => b.filePath));
    return scan;
  });

  // SQLite settings & canonical dictionary IPC
  ipcMain.handle('db:get-settings', (): AppSettings => {
    return getDb().getSettings();
  });

  ipcMain.handle('db:save-settings', (_event, partial: unknown): AppSettings => {
    if (!partial || typeof partial !== 'object') {
      return getDb().getSettings();
    }
    const saved = getDb().saveSettings(partial as Partial<AppSettings>);
    downloadsWatcher?.updateConfig({
      enabled: saved.watchDownloadsEnabled,
      dir: saved.watchDownloadsDir,
    });
    return saved;
  });

  // Collection history IPC
  ipcMain.handle('db:list-collection', (): CollectionRecord[] => {
    return getDb().listCollectionRecords();
  });

  ipcMain.handle('db:delete-collection-entry', (_event, id: unknown): boolean => {
    if (typeof id !== 'number' || !Number.isInteger(id)) {
      return false;
    }
    return getDb().deleteCollectionRecord(id);
  });

  ipcMain.handle('watcher:scan-now', async (): Promise<ScanResult> => {
    if (downloadsWatcher) {
      return downloadsWatcher.scanNow();
    }
    const currentSettings = getDb().getSettings();
    if (!currentSettings.watchDownloadsDir) {
      return { books: [], errors: [], totalFound: 0 };
    }
    return scanEpubPaths([currentSettings.watchDownloadsDir]);
  });

  ipcMain.handle('db:list-canonical-authors', (): CanonicalAlias[] => {
    return getDb().listCanonicalAuthors();
  });

  ipcMain.handle(
    'db:upsert-canonical-author',
    (_event, payload: unknown): CanonicalAlias => {
      const record = (payload ?? {}) as { variant?: unknown; canonical?: unknown };
      if (typeof record.variant !== 'string' || typeof record.canonical !== 'string') {
        throw new Error('Parámetros inválidos para guardar autor canónico.');
      }
      return getDb().upsertCanonicalAuthor(record.variant, record.canonical);
    }
  );

  ipcMain.handle('db:delete-canonical-author', (_event, id: unknown): boolean => {
    if (typeof id !== 'number' || !Number.isInteger(id)) {
      return false;
    }
    return getDb().deleteCanonicalAuthor(id);
  });

  ipcMain.handle('db:list-canonical-series', (): CanonicalAlias[] => {
    return getDb().listCanonicalSeries();
  });

  ipcMain.handle(
    'db:upsert-canonical-series',
    (_event, payload: unknown): CanonicalAlias => {
      const record = (payload ?? {}) as { variant?: unknown; canonical?: unknown };
      if (typeof record.variant !== 'string' || typeof record.canonical !== 'string') {
        throw new Error('Parámetros inválidos para guardar serie canónica.');
      }
      return getDb().upsertCanonicalSeries(record.variant, record.canonical);
    }
  );

  ipcMain.handle('db:delete-canonical-series', (_event, id: unknown): boolean => {
    if (typeof id !== 'number' || !Number.isInteger(id)) {
      return false;
    }
    return getDb().deleteCanonicalSeries(id);
  });

  // Parallel free providers + normalizer + anti-English proposals
  ipcMain.handle(
    'normalizer:run',
    async (_event, books: unknown): Promise<BookNormalizationProposal[]> => {
      if (!Array.isArray(books) || books.length === 0) {
        return [];
      }
      return normalizeAndSearchBatch(books as EpubBook[], {
        db: getDb(),
        concurrency: 3,
        timeoutMs: 6500,
      });
    }
  );

  // Directory access check, directory picker, and local cover inspection
  ipcMain.handle(
    'fs:test-directory',
    async (_event, dirPath: unknown): Promise<DirectoryAccessResult> => {
      if (typeof dirPath !== 'string') {
        return {
          ok: false,
          exists: false,
          writable: false,
          path: '',
          message: 'Ruta inválida.',
        };
      }
      return testDirectoryAccessPath(dirPath);
    }
  );

  ipcMain.handle(
    'fs:select-directory',
    async (_event, title: unknown): Promise<string | null> => {
      const result = await dialog.showOpenDialog({
        title: typeof title === 'string' && title.trim() ? title : 'Seleccionar carpeta',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0];
    }
  );

  ipcMain.handle('cover:pick-local', async (): Promise<SelectedCoverDraft | null> => {
    const result = await dialog.showOpenDialog({
      title: 'Seleccionar imagen de portada',
      properties: ['openFile'],
      filters: [{ name: 'Imágenes', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return readLocalCoverFromDisk(result.filePaths[0]);
  });

  ipcMain.handle(
    'cover:read-local',
    async (_event, filePath: unknown): Promise<SelectedCoverDraft> => {
      if (typeof filePath !== 'string' || !filePath.trim()) {
        throw new Error('Ruta de imagen no válida.');
      }
      return readLocalCoverFromDisk(filePath);
    }
  );

  // Step 4: Safe EPUB export batch (backup -> package -> validate -> verified NAS copy/move)
  ipcMain.handle(
    'epub:export-batch',
    async (event, items: unknown): Promise<ExportBatchSummary> => {
      if (!Array.isArray(items) || items.length === 0) {
        return { total: 0, succeeded: 0, failed: 0, results: [] };
      }

      const exportRequests = items as ExportBookRequest[];
      const currentSettings = getDb().getSettings();
      const quarantineConfig = getDuplicateQuarantineStore().getConfig();
      const summary = await exportApprovedBatch(exportRequests, {
        settings: currentSettings,
        duplicatesBaseDir: quarantineConfig.baseDir,
        excludedBookIds: quarantinedBookIds,
        excludedFilePaths: quarantinedFilePaths,
        onProgress: (progress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('epub:export-progress', progress);
          }
        },
      });

      // Record every successfully exported book into persistent SQLite "Mi colección" history
      // and into the userData collection registry (for Nova's scan_local_library & workbench cleanup)
      const requestByBookId = new Map(exportRequests.map((req) => [req.book.id, req]));
      const sentTimestamp = new Date().toISOString();
      for (const result of summary.results) {
        if (!result.ok) continue;
        const req = requestByBookId.get(result.bookId);
        if (!req) continue;
        try {
          getPersistentCollectionStore().upsertCompletedBooks([
            {
              book: req.book,
              draft: markDraftExportedToNas(req.draft, sentTimestamp),
            },
          ]);
        } catch (error) {
          appendErrorLog('collection:registry', error);
        }
        try {
          const coverDataUrl = await createCollectionCoverThumbnail(req.book, req.draft);
          const modifications = buildCollectionModifications(
            req.book,
            req.draft,
            result.coverDimensions
          );
          getDb().addCollectionRecord({
            sourcePath: req.book.filePath,
            outputFileName: result.outputFileName ?? req.book.fileName,
            destinationPath: result.destinationPath ?? currentSettings.nasIngestPath,
            title: req.draft.title.trim() || req.book.title || req.book.fileName,
            author: req.draft.author.trim() || req.book.authorDisplay || 'Autor desconocido',
            series: req.draft.series.trim() || null,
            seriesIndex: req.draft.seriesIndex.trim() || null,
            isbn: req.draft.isbn.trim(),
            publisher: req.draft.publisher.trim(),
            language: req.draft.language.trim() || req.book.language || 'es',
            coverDataUrl,
            modifiedAt: sentTimestamp,
            sentToNasAt: sentTimestamp,
            transferMode: currentSettings.transferMode,
            backupPath: result.backupPath ?? '',
            sizeBytes: result.sizeBytes ?? req.book.fileSizeBytes,
            modifications,
          });
        } catch (error) {
          appendErrorLog('collection:record', error);
        }
      }

      return summary;
    }
  );

  // Step 5: Automatic GitHub Releases updater & session-preserving restart IPC
  ipcMain.handle('app:get-version', (): string => app.getVersion());

  ipcMain.handle('updater:get-state', (): AppUpdateState => {
    return (
      updater?.getState() ?? {
        stage: 'idle',
        currentVersion: app.getVersion(),
      }
    );
  });

  ipcMain.handle('updater:check', async (): Promise<AppUpdateState> => {
    if (!updater) {
      return {
        stage: 'unavailable',
        currentVersion: app.getVersion(),
        message: 'Actualizador no inicializado.',
      };
    }
    return updater.checkForUpdates(true);
  });

  ipcMain.handle('updater:accept-and-install', async (): Promise<void> => {
    if (!updater) return;
    await updater.acceptAndInstallUpdate();
  });

  ipcMain.handle(
    'session:save-snapshot',
    async (_event, snapshot: unknown): Promise<void> => {
      if (!snapshot || typeof snapshot !== 'object') return;
      await saveWorkspaceSession(
        app.getPath('userData'),
        snapshot as WorkspaceSessionSnapshot
      );
    }
  );

  ipcMain.handle('session:load-snapshot', async (): Promise<RestoredSessionPayload> => {
    return loadWorkspaceSession(app.getPath('userData'), app.getVersion());
  });

  ipcMain.handle('session:clear-updated-flag', async (): Promise<void> => {
    await clearJustUpdatedFlag(app.getPath('userData'), app.getVersion());
  });

  // Missing saga books detector + direct availability finder + configurable search sources
  ipcMain.handle(
    'series:check-completeness',
    async (_event, request: unknown): Promise<SeriesCompletenessResult> => {
      const payload = request as SeriesCompletenessRequest;
      if (!payload || typeof payload.seriesName !== 'string' || !payload.seriesName.trim()) {
        return {
          seriesName: '',
          totalKnownBooks: 0,
          ownedCount: 0,
          missingBooks: [],
          sourcesConsulted: [],
          checkedAt: new Date().toISOString(),
          note: 'Nombre de serie vacío.',
        };
      }
      return detectMissingSeriesBooks(payload);
    }
  );

  ipcMain.handle(
    'availability:find',
    async (_event, query: unknown): Promise<BookAvailabilityResult> => {
      const payload = query as AvailabilityQueryInput;
      const sources = getDb().listSearchSources();
      return findBookAvailability(
        {
          title: typeof payload?.title === 'string' ? payload.title : '',
          author: typeof payload?.author === 'string' ? payload.author : '',
          series: typeof payload?.series === 'string' ? payload.series : undefined,
          forceRefresh: Boolean(payload?.forceRefresh),
        },
        sources
      );
    }
  );

  ipcMain.handle('db:list-search-sources', (): SearchSourceConfig[] => {
    return getDb().listSearchSources();
  });

  ipcMain.handle(
    'db:upsert-search-source',
    (_event, source: unknown): SearchSourceConfig => {
      const saved = getDb().upsertSearchSource(source as Omit<SearchSourceConfig, 'updatedAt'>);
      clearAvailabilityCache();
      return saved;
    }
  );

  ipcMain.handle('db:delete-search-source', (_event, id: unknown): boolean => {
    if (typeof id !== 'string') return false;
    const deleted = getDb().deleteSearchSource(id);
    if (deleted) clearAvailabilityCache();
    return deleted;
  });

  ipcMain.handle(
    'sources:open-url',
    async (_event, payload: unknown): Promise<{ ok: boolean; error?: string }> => {
      const req = payload as OpenSourceUrlRequest;
      if (!req || typeof req.url !== 'string') {
        return { ok: false, error: 'URL inválida.' };
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(req.url.trim());
      } catch {
        return { ok: false, error: 'La dirección web no tiene un formato válido.' };
      }

      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        return { ok: false, error: 'Solo se permiten enlaces http:// o https://.' };
      }

      try {
        if (req.openMode === 'embedded') {
          const popup = new BrowserWindow({
            width: 1120,
            height: 780,
            minWidth: 820,
            minHeight: 560,
            parent: mainWindow ?? undefined,
            title: req.title ? `EpubPrep — ${req.title}` : 'EpubPrep — Tienda / Fuente',
            autoHideMenuBar: true,
            icon: resolveAppIconPath(),
            webPreferences: {
              partition: 'persist:epubprep-sources',
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              webSecurity: true,
            },
          });

          popup.webContents.setWindowOpenHandler(({ url }) => {
            try {
              const target = new URL(url);
              if (target.protocol === 'https:' || target.protocol === 'http:') {
                void popup.loadURL(target.toString());
              }
            } catch {
              // Ignore invalid popup URLs
            }
            return { action: 'deny' };
          });

          await popup.loadURL(parsedUrl.toString());
          return { ok: true };
        }

        await shell.openExternal(parsedUrl.toString());
        return { ok: true };
      } catch (error) {
        appendErrorLog('sources:open-url', error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'No se pudo abrir el enlace.',
        };
      }
    }
  );

  // Prompt 4: Encrypted AI settings, PersonaManager, Multi-Provider Chat & Auto-Optimizer
  ipcMain.handle('ai:get-settings', (): AiSettingsView => {
    return getAiSecretStore().getSettingsView();
  });

  ipcMain.handle('ai:save-settings', (_event, input: unknown): AiSettingsView => {
    const safeInput =
      input && typeof input === 'object' ? (input as AiSettingsUpdateInput) : {};
    return getAiSecretStore().saveSettings(safeInput);
  });

  ipcMain.handle(
    'ai:test-connection',
    async (_event, override?: unknown): Promise<AiConnectionTestResult> => {
      const safeOverride =
        override && typeof override === 'object'
          ? (override as AiSettingsUpdateInput)
          : undefined;
      const effectiveConfig = getAiSecretStore().resolveEffectiveConfig(safeOverride);
      return testAiProviderConnection(effectiveConfig);
    }
  );

  ipcMain.handle(
    'ai:get-persona-state',
    (): { mode: AiPersonaMode; assistantName: string } => {
      return getAiChatService().getPersonaState();
    }
  );

  ipcMain.handle('ai:reset-session', (): { mode: AiPersonaMode } => {
    return getAiChatService().resetSession();
  });

  ipcMain.handle('ai:chat', async (event, payload: unknown): Promise<AiChatResponse> => {
    const req = payload as AiChatRequest;
    const settings = getDb().getSettings();
    try {
      return await getAiChatService().handleChatMessage(
        {
          message: typeof req?.message === 'string' ? req.message : '',
          sessionId: typeof req?.sessionId === 'string' ? req.sessionId : undefined,
          oneTimeLibraryApproval: req?.oneTimeLibraryApproval === true,
          oneTimeEpubInternalReadApproval: req?.oneTimeEpubInternalReadApproval === true,
          hasPendingWorkbenchCleanup: req?.hasPendingWorkbenchCleanup === true,
          books: Array.isArray(req?.books) ? req.books : [],
          draftsById: req?.draftsById && typeof req.draftsById === 'object' ? req.draftsById : {},
          proposalsById:
            req?.proposalsById && typeof req.proposalsById === 'object' ? req.proposalsById : {},
          libraryContext: Array.isArray(req?.libraryContext) ? req.libraryContext : [],
          defaultDestinationPath: req?.defaultDestinationPath || settings.nasIngestPath,
          discardedBookIds: Array.isArray(req?.discardedBookIds) ? req.discardedBookIds : [],
        },
        {
          onToolProgress: (message) => {
            if (!event.sender.isDestroyed()) {
              event.sender.send('ai:tool-progress', { active: true, message });
            }
          },
        }
      );
    } finally {
      if (!event.sender.isDestroyed()) {
        event.sender.send('ai:tool-progress', { active: false, message: '' });
      }
    }
  });

  ipcMain.handle(
    'optimizer:run',
    async (_event, payload: unknown): Promise<AutoOptimizeResult> => {
      const req = payload as AutoOptimizeRequest;
      const aiConfig = getAiSecretStore().getDecryptedConfig();
      return autoOptimizeBooksBatch(
        {
          scope: req?.scope === 'series' ? 'series' : 'all',
          seriesName: typeof req?.seriesName === 'string' ? req.seriesName : undefined,
          orderMode: req?.orderMode === 'chronological' ? 'chronological' : 'publication',
          useAiIfConfigured: req?.useAiIfConfigured !== false,
          books: Array.isArray(req?.books) ? req.books : [],
          draftsById: req?.draftsById && typeof req.draftsById === 'object' ? req.draftsById : {},
          proposalsById:
            req?.proposalsById && typeof req.proposalsById === 'object' ? req.proposalsById : {},
        },
        { aiConfig }
      );
    }
  );

  // Prompt 5: Local mascot preferences & custom animation overrides (stored only in userData)
  ipcMain.handle('mascot:get-preferences', (): MascotPreferences => {
    return getMascotStore().getPreferences();
  });

  ipcMain.handle(
    'mascot:save-preferences',
    (_event, partial: unknown): MascotPreferences => {
      const safePartial =
        partial && typeof partial === 'object' ? (partial as MascotPreferencesUpdateInput) : {};
      return getMascotStore().savePreferences(safePartial);
    }
  );

  ipcMain.handle(
    'mascot:pick-override-asset',
    async (_event, state: unknown): Promise<MascotPreferences | null> => {
      if (!isValidMascotState(state)) {
        throw new Error('Estado de mascota inválido.');
      }
      const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
      const openDialogOptions: Electron.OpenDialogOptions = {
        title: `Seleccionar animación para estado (${state})`,
        properties: ['openFile'],
        filters: [
          {
            name: 'Animaciones e imágenes compatibles',
            extensions: ['webp', 'gif', 'png', 'webm'],
          },
        ],
      };
      const result = win
        ? await dialog.showOpenDialog(win, openDialogOptions)
        : await dialog.showOpenDialog(openDialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return getMascotStore().setCustomOverride(state as MascotState, result.filePaths[0]);
    }
  );

  ipcMain.handle(
    'mascot:reset-overrides',
    (_event, state?: unknown): MascotPreferences => {
      const targetState = isValidMascotState(state) ? (state as MascotState) : undefined;
      return getMascotStore().resetOverrides(targetState);
    }
  );

  // Prompt 6: Local-only library directory / SQLite (.db) access config & strict https:// opener
  ipcMain.handle('library:get-access', (): LocalLibraryAccessConfig => {
    return getLocalLibraryStore().getConfig();
  });

  ipcMain.handle(
    'library:save-access',
    (_event, partial: unknown): LocalLibraryAccessConfig => {
      const obj = partial && typeof partial === 'object' ? (partial as Record<string, unknown>) : {};
      const libraryPath = typeof obj.libraryPath === 'string' ? obj.libraryPath : undefined;
      const permission: LocalLibraryPermission | undefined = isValidLocalLibraryPermission(
        obj.permission
      )
        ? obj.permission
        : undefined;
      const epubInternalReadPermission: LocalLibraryPermission | undefined =
        isValidLocalLibraryPermission(obj.epubInternalReadPermission)
          ? obj.epubInternalReadPermission
          : undefined;
      return getLocalLibraryStore().saveConfig({
        libraryPath,
        permission,
        epubInternalReadPermission,
      });
    }
  );

  ipcMain.handle('library:get-epub-internal-permission', (): LocalLibraryPermission => {
    return getLocalLibraryStore().getEpubInternalReadPermission();
  });

  ipcMain.handle(
    'library:save-epub-internal-permission',
    (_event, permission: unknown): LocalLibraryAccessConfig => {
      if (!isValidLocalLibraryPermission(permission)) {
        return getLocalLibraryStore().getConfig();
      }
      return getLocalLibraryStore().saveEpubInternalReadPermission(permission);
    }
  );

  ipcMain.handle(
    'epub:read-internals',
    async (_event, payload: unknown): Promise<EpubInternalsResult> => {
      const req =
        payload && typeof payload === 'object'
          ? (payload as { filePath?: unknown; mode?: unknown })
          : {};
      if (typeof req.filePath !== 'string' || !req.filePath.trim()) {
        throw new Error('Ruta de archivo EPUB inválida para lectura interna.');
      }
      const mode: EpubInternalReadMode = req.mode === 'excerpt' ? 'excerpt' : 'structural';
      return readEpubInternals(req.filePath.trim(), mode);
    }
  );

  ipcMain.handle(
    'library:pick-target',
    async (_event, mode?: unknown): Promise<LocalLibraryAccessConfig | null> => {
      const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
      const isSqlitePicker = mode === 'sqlite';
      const dialogOptions: Electron.OpenDialogOptions = isSqlitePicker
        ? {
            title: 'Seleccionar índice SQLite (.db / .sqlite) en modo solo lectura',
            properties: ['openFile'],
            filters: [
              {
                name: 'Bases de datos SQLite (Calibre / índice local)',
                extensions: ['db', 'sqlite', 'sqlite3'],
              },
            ],
          }
        : {
            title: 'Seleccionar carpeta de biblioteca o NAS (solo lectura)',
            properties: ['openDirectory'],
          };

      const result = win
        ? await dialog.showOpenDialog(win, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);

      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }

      return getLocalLibraryStore().saveConfig({ libraryPath: result.filePaths[0] });
    }
  );

  ipcMain.handle('library:revoke-access', (): LocalLibraryAccessConfig => {
    return getLocalLibraryStore().revokeAndForget();
  });

  ipcMain.handle(
    'ai:open-external-https',
    async (_event, rawUrl: unknown): Promise<{ ok: boolean; error?: string }> => {
      const validation = validateSafeHttpsUrl(rawUrl);
      if (!validation.ok) {
        return validation;
      }
      try {
        await shell.openExternal(validation.url);
        return { ok: true };
      } catch (error) {
        appendErrorLog('ai:open-external-https', error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'No se pudo abrir el enlace externo.',
        };
      }
    }
  );

  // Prompt 7: Local-only duplicate quarantine settings, confirmed cleanup execution & folder opener
  ipcMain.handle('duplicates:get-config', (): DuplicateQuarantineConfig => {
    return getDuplicateQuarantineStore().getConfig();
  });

  ipcMain.handle(
    'duplicates:save-config',
    (_event, partial: unknown): DuplicateQuarantineConfig => {
      const obj =
        partial && typeof partial === 'object' ? (partial as Record<string, unknown>) : {};
      const mode: DuplicateDestinationMode | undefined = isValidDuplicateDestinationMode(obj.mode)
        ? obj.mode
        : undefined;
      const baseDir = typeof obj.baseDir === 'string' ? obj.baseDir : undefined;
      return getDuplicateQuarantineStore().saveConfig({ mode, baseDir });
    }
  );

  ipcMain.handle(
    'duplicates:pick-base-dir',
    async (): Promise<DuplicateQuarantineConfig | null> => {
      const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
      const dialogOptions: Electron.OpenDialogOptions = {
        title: 'Seleccionar carpeta base local para duplicados apartados',
        properties: ['openDirectory', 'createDirectory'],
      };
      const result = win
        ? await dialog.showOpenDialog(win, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return getDuplicateQuarantineStore().saveConfig({ baseDir: result.filePaths[0] });
    }
  );

  ipcMain.handle(
    'duplicates:execute-cleanup',
    async (_event, payload: unknown): Promise<SeriesCleanupExecuteResult> => {
      const req = payload as SeriesCleanupExecuteRequest;
      if (!req || typeof req !== 'object') {
        return {
          ok: false,
          planId: '',
          seriesName: '',
          destinationMode: 'folder',
          orderedCount: 0,
          discardedCount: 0,
          discardedBookIds: [],
          discardedFilePaths: [],
          movedFiles: [],
          failedFiles: [],
          summary: 'Solicitud de limpieza inválida.',
          error: 'INVALID_REQUEST',
        };
      }

      const storeCfg = getDuplicateQuarantineStore().getConfig();
      const execResult = await executeSeriesCleanupOnDisk(
        {
          planId: typeof req.planId === 'string' ? req.planId : `cleanup_${Date.now()}`,
          confirmedByUser: req.confirmedByUser === true,
          seriesName: typeof req.seriesName === 'string' ? req.seriesName : 'Saga',
          destinationMode: req.destinationMode === 'trash' ? 'trash' : 'folder',
          baseDir: typeof req.baseDir === 'string' && req.baseDir.trim() ? req.baseDir : storeCfg.baseDir,
          discardBooks: Array.isArray(req.discardBooks) ? req.discardBooks : [],
          keepBookIds: Array.isArray(req.keepBookIds) ? req.keepBookIds : [],
        },
        {
          trashItemFn: (targetPath) => shell.trashItem(targetPath),
          defaultBaseDir: storeCfg.baseDir,
        }
      );

      if (execResult.discardedBookIds.length > 0 || execResult.discardedFilePaths.length > 0) {
        for (const id of execResult.discardedBookIds) quarantinedBookIds.add(id);
        for (const p of execResult.discardedFilePaths) quarantinedFilePaths.add(p);
        getAiChatService().recordExternalDiscard(
          execResult.discardedBookIds,
          execResult.discardedFilePaths
        );
      }
      if (execResult.ok) {
        getAiChatService().clearPendingCleanupPlan();
      }
      return execResult;
    }
  );

  ipcMain.handle(
    'duplicates:open-folder',
    async (_event, folderPath: unknown): Promise<{ ok: boolean; error?: string }> => {
      if (typeof folderPath !== 'string' || !folderPath.trim()) {
        return { ok: false, error: 'Ruta de carpeta inválida.' };
      }
      const resolved = path.resolve(folderPath.trim());
      if (!fsSync.existsSync(resolved)) {
        return { ok: false, error: 'La carpeta de duplicados no existe todavía en disco.' };
      }
      try {
        const errText = await shell.openPath(resolved);
        if (errText) {
          return { ok: false, error: errText };
        }
        return { ok: true };
      } catch (error) {
        appendErrorLog('duplicates:open-folder', error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'No se pudo abrir la carpeta.',
        };
      }
    }
  );

  // Prompt 8B: Workbench cleanup (clear completed & exported books while persisting to userData collection)
  ipcMain.handle(
    'workbench:clear-completed',
    (_event, payload: unknown): ClearCompletedWorkbenchResult => {
      const req = payload as ClearCompletedWorkbenchRequest;
      if (!req || typeof req !== 'object') {
        return {
          ok: false,
          planId: 'invalid',
          clearedCount: 0,
          remainingCount: 0,
          clearedBookIds: [],
          remainingBookIds: [],
          savedCollectionEntries: [],
          summary: 'Solicitud inválida para despejar la mesa de trabajo.',
          error: 'INVALID_REQUEST',
        };
      }

      const result = clearCompletedFromWorkbench({
        confirmed: req.confirmed === true,
        planId: typeof req.planId === 'string' ? req.planId : undefined,
        seriesName: typeof req.seriesName === 'string' ? req.seriesName : undefined,
        books: Array.isArray(req.books) ? req.books : [],
        draftsById: req.draftsById && typeof req.draftsById === 'object' ? req.draftsById : {},
        collectionStore: getPersistentCollectionStore(),
      });

      if (result.ok) {
        getAiChatService().recordCompletedWorkbenchClear(result.clearedBookIds);
      }
      return result;
    }
  );
}

async function createMainWindow(): Promise<void> {
  const preloadPath = path.join(__dirname, 'preload.cjs');
  const iconPath = resolveAppIconPath();

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    title: 'EpubPrep',
    icon: iconPath,
    show: !isSmokeTest,
    backgroundColor: '#161412',
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    appendErrorLog('renderer:process-gone', `${details.reason} (exitCode=${details.exitCode})`);
    if (isSmokeTest) return;

    const choice = dialog.showMessageBoxSync({
      type: 'error',
      title: 'Interfaz interrumpida',
      message: 'La ventana de EpubPrep se detuvo de forma inesperada.',
      detail: 'Tus archivos EPUB originales siguen intactos. ¿Deseas recargar la interfaz?',
      buttons: ['Recargar', 'Cerrar'],
      defaultId: 0,
      cancelId: 1,
    });

    if (choice === 0 && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    } else {
      app.quit();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedDev = process.env.VITE_DEV_SERVER_URL;
    if (allowedDev && targetUrl.startsWith(allowedDev)) {
      return;
    }
    if (!targetUrl.startsWith('file://')) {
      event.preventDefault();
    }
  });

  if (isSmokeTest) {
    const consoleErrors: string[] = [];
    mainWindow.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) {
        consoleErrors.push(`[level=${level}] ${message}`);
      }
    });

    mainWindow.webContents.on('did-finish-load', async () => {
      try {
        const bridgeCheck = await mainWindow?.webContents.executeJavaScript(
          `({
            hasBridge: Boolean(window.epubPrep),
            isElectron: Boolean(window.epubPrep?.isElectron),
            hasNormalize: typeof window.epubPrep?.normalizeBooks === 'function',
            hasTestDir: typeof window.epubPrep?.testDirectoryAccess === 'function',
            hasExport: typeof window.epubPrep?.exportBooks === 'function',
            title: document.title,
            rootHasChildren: (document.getElementById('root')?.children.length ?? 0) > 0
          })`
        );
        console.log('SMOKE_TEST_RESULT:' + JSON.stringify({ bridgeCheck, consoleErrors }));
        app.exit(
          consoleErrors.length > 0 ||
            !bridgeCheck?.hasBridge ||
            !bridgeCheck?.hasNormalize ||
            !bridgeCheck?.hasTestDir ||
            !bridgeCheck?.hasExport ||
            !bridgeCheck?.rootHasChildren
            ? 1
            : 0
        );
      } catch (err) {
        console.error('SMOKE_TEST_ERROR:', err);
        app.exit(1);
      }
    });
  }

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    await mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    const indexHtml = path.join(__dirname, '../dist/index.html');
    await mainWindow.loadFile(indexHtml);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

registerGlobalErrorHandlers();

const hasSingleInstanceLock = isSmokeTest ? true : app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    await cleanupOrphanedTempFiles(undefined, 60 * 60 * 1000);
    getDb();
    // Eagerly touch AI secret store on boot so legacy safeStorage-only records auto-upgrade
    // with a resilient AES-256-GCM fallback copy before the next app update.
    getAiSecretStore().getSettingsView();
    updater = createAutoUpdaterController({
      getMainWindow: () => mainWindow,
      onBeforeQuitForUpdate: () => finalizeResources(),
      onLogError: appendErrorLog,
    });
    registerSecurityHeaders();
    registerIpcHandlers();
    await createMainWindow();
    if (!isSmokeTest) {
      updater.startAutomaticSchedule();

      const initialSettings = getDb().getSettings();
      downloadsWatcher = new DownloadsWatcher({
        enabled: initialSettings.watchDownloadsEnabled,
        dir: initialSettings.watchDownloadsDir,
        onDetected: (payload) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('watcher:epub-detected', payload);
          }
        },
        onLogError: appendErrorLog,
      });
      downloadsWatcher.start();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow();
      }
    });
  });
}

function finalizeResources(): void {
  downloadsWatcher?.stop();
  downloadsWatcher = null;
  updater?.stop();
  cleanupTempFilesSync();
  if (db) {
    try {
      db.close();
    } catch (error) {
      appendErrorLog('main:db-close', error);
    }
    db = null;
  }
}

app.on('before-quit', () => {
  finalizeResources();
});

app.on('will-quit', () => {
  finalizeResources();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
