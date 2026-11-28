import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, session } from 'electron';
import sharp from 'sharp';
import { createUserDataDatabase, type EpubPrepDatabase } from './db/sqlite.ts';
import { scanEpubPaths } from './epub/reader.ts';
import {
  cleanupOrphanedTempFiles,
  cleanupTempFilesSync,
  exportApprovedBatch,
} from './epub/writer.ts';
import { normalizeAndSearchBatch } from './normalizer/rules.ts';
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
import type {
  AppSettings,
  AppUpdateState,
  BookNormalizationProposal,
  CanonicalAlias,
  DirectoryAccessResult,
  EpubBook,
  ExportBatchSummary,
  ExportBookRequest,
  RestoredSessionPayload,
  ScanResult,
  SelectedCoverDraft,
  WorkspaceSessionSnapshot,
} from '../src/types/epub.ts';

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
const isSmokeTest = process.argv.includes('--smoke-test') || process.env.ELECTRON_SMOKE_TEST === '1';

let mainWindow: BrowserWindow | null = null;
let db: EpubPrepDatabase | null = null;
let updater: AutoUpdaterController | null = null;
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

function getDb(): EpubPrepDatabase {
  if (!db) {
    db = createUserDataDatabase(app.getPath('userData'));
  }
  return db;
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
    return scanEpubPaths(result.filePaths);
  });

  ipcMain.handle('epub:select-folder', async (): Promise<ScanResult> => {
    const result = await dialog.showOpenDialog({
      title: 'Seleccionar carpeta con libros EPUB',
      properties: ['openDirectory', 'multiSelections'],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { books: [], errors: [], totalFound: 0 };
    }
    return scanEpubPaths(result.filePaths);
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
    return scanEpubPaths(validPaths);
  });

  // SQLite settings & canonical dictionary IPC
  ipcMain.handle('db:get-settings', (): AppSettings => {
    return getDb().getSettings();
  });

  ipcMain.handle('db:save-settings', (_event, partial: unknown): AppSettings => {
    if (!partial || typeof partial !== 'object') {
      return getDb().getSettings();
    }
    return getDb().saveSettings(partial as Partial<AppSettings>);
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

      const currentSettings = getDb().getSettings();
      return exportApprovedBatch(items as ExportBookRequest[], {
        settings: currentSettings,
        onProgress: (progress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('epub:export-progress', progress);
          }
        },
      });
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
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow();
      }
    });
  });
}

function finalizeResources(): void {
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
