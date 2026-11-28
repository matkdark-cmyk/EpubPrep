import { app, BrowserWindow } from 'electron';
import electronUpdater, { type ProgressInfo, type UpdateInfo } from 'electron-updater';
import { markPendingUpdateRestart } from './sessionStore.ts';
import type { AppUpdateState } from '../../src/types/epub.ts';

const { autoUpdater } = electronUpdater;

const INITIAL_CHECK_DELAY_MS = 4000;
const PERIODIC_CHECK_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

function normalizeReleaseNotes(notes: UpdateInfo['releaseNotes']): string | undefined {
  if (!notes) return undefined;
  if (typeof notes === 'string') {
    const cleaned = notes.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return cleaned || undefined;
  }
  if (Array.isArray(notes)) {
    const joined = notes
      .map((entry) => {
        const text = typeof entry.note === 'string' ? entry.note : '';
        return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      })
      .filter(Boolean)
      .join('\n');
    return joined || undefined;
  }
  return undefined;
}

export interface AutoUpdaterController {
  getState: () => AppUpdateState;
  checkForUpdates: (manual?: boolean) => Promise<AppUpdateState>;
  acceptAndInstallUpdate: () => Promise<void>;
  startAutomaticSchedule: () => void;
  stop: () => void;
}

export function createAutoUpdaterController(options: {
  getMainWindow: () => BrowserWindow | null;
  onBeforeQuitForUpdate: () => void;
  onLogError: (scope: string, error: unknown) => void;
}): AutoUpdaterController {
  const currentVersion = app.getVersion();
  let state: AppUpdateState = {
    stage: 'idle',
    currentVersion,
  };
  let initialTimer: NodeJS.Timeout | null = null;
  let periodicTimer: NodeJS.Timeout | null = null;
  let isCheckingOrDownloading = false;
  let lastCheckWasManual = false;

  const emitState = (next: AppUpdateState): void => {
    state = next;
    const win = options.getMainWindow();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('updater:status', state);
    }
  };

  // Configure electron-updater for GitHub Releases:
  // wait for user acceptance in the popup modal, then download + install silently + relaunch.
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;

  autoUpdater.on('checking-for-update', () => {
    emitState({
      stage: 'checking',
      currentVersion,
      message: 'Buscando nuevas versiones en GitHub…',
    });
  });

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    isCheckingOrDownloading = false;
    emitState({
      stage: 'available',
      currentVersion,
      availableVersion: info.version,
      releaseDate: info.releaseDate,
      releaseNotes: normalizeReleaseNotes(info.releaseNotes),
      message: `Hay una nueva versión disponible: v${info.version}.`,
    });
  });

  autoUpdater.on('update-not-available', () => {
    isCheckingOrDownloading = false;
    if (lastCheckWasManual) {
      emitState({
        stage: 'not-available',
        currentVersion,
        message: `Ya tienes la última versión instalada (v${currentVersion}).`,
      });
    } else {
      emitState({
        stage: 'idle',
        currentVersion,
      });
    }
  });

  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    emitState({
      stage: 'downloading',
      currentVersion,
      availableVersion: state.availableVersion,
      releaseDate: state.releaseDate,
      releaseNotes: state.releaseNotes,
      percent: Math.max(0, Math.min(100, Math.round(progress.percent * 10) / 10)),
      transferredBytes: progress.transferred,
      totalBytes: progress.total,
      bytesPerSecond: progress.bytesPerSecond,
      message: 'Descargando actualización desde GitHub…',
    });
  });

  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    isCheckingOrDownloading = false;
    emitState({
      stage: 'installing',
      currentVersion,
      availableVersion: info.version || state.availableVersion,
      percent: 100,
      transferredBytes: state.totalBytes,
      totalBytes: state.totalBytes,
      message: 'Descarga completada. Guardando sesión, instalando y reiniciando EpubPrep…',
    });

    void (async () => {
      try {
        await markPendingUpdateRestart(app.getPath('userData'), currentVersion);
      } catch (err) {
        options.onLogError('updater:mark-session', err);
      }

      // Brief pause so the user sees 100% and the "Installing & restarting" notice cleanly
      setTimeout(() => {
        try {
          options.onBeforeQuitForUpdate();
        } catch (err) {
          options.onLogError('updater:before-quit', err);
        }
        // isSilent = true (no NSIS wizard clicks needed), isForceRunAfter = true (relaunch automatically)
        autoUpdater.quitAndInstall(true, true);
      }, 900);
    })();
  });

  autoUpdater.on('error', (error: Error) => {
    isCheckingOrDownloading = false;
    options.onLogError('updater:error', error);
    const rawMsg = error?.message || 'Error al comprobar actualizaciones.';
    const friendly =
      /net::|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(rawMsg)
        ? 'No se pudo conectar con GitHub para comprobar actualizaciones. Verifica tu conexión a internet.'
        : /404|No published versions/i.test(rawMsg)
          ? 'Aún no hay una versión publicada en GitHub Releases para este repositorio.'
          : `Error durante la actualización: ${rawMsg}`;

    if (lastCheckWasManual || state.stage === 'downloading' || state.stage === 'available') {
      emitState({
        stage: 'error',
        currentVersion,
        availableVersion: state.availableVersion,
        error: friendly,
        message: friendly,
      });
    } else {
      emitState({
        stage: 'idle',
        currentVersion,
      });
    }
  });

  async function checkForUpdates(manual = false): Promise<AppUpdateState> {
    lastCheckWasManual = manual;

    if (!app.isPackaged) {
      if (manual) {
        emitState({
          stage: 'unavailable',
          currentVersion,
          message:
            'Las actualizaciones automáticas desde GitHub se activan al ejecutar la aplicación instalada en Windows (.exe).',
        });
      }
      return state;
    }

    if (isCheckingOrDownloading) {
      return state;
    }

    isCheckingOrDownloading = true;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      isCheckingOrDownloading = false;
      options.onLogError('updater:check', error);
      if (manual) {
        emitState({
          stage: 'error',
          currentVersion,
          error: error instanceof Error ? error.message : 'No se pudo comprobar si hay actualizaciones.',
        });
      }
    }
    return state;
  }

  async function acceptAndInstallUpdate(): Promise<void> {
    if (!app.isPackaged) {
      emitState({
        stage: 'unavailable',
        currentVersion,
        message: 'Solo disponible en la versión empaquetada de Windows (.exe).',
      });
      return;
    }

    if (state.stage === 'downloading' || state.stage === 'installing') {
      return;
    }

    isCheckingOrDownloading = true;
    emitState({
      stage: 'downloading',
      currentVersion,
      availableVersion: state.availableVersion,
      releaseDate: state.releaseDate,
      releaseNotes: state.releaseNotes,
      percent: 0,
      message: 'Iniciando descarga de la actualización…',
    });

    try {
      await markPendingUpdateRestart(app.getPath('userData'), currentVersion);
      await autoUpdater.downloadUpdate();
    } catch (error) {
      isCheckingOrDownloading = false;
      options.onLogError('updater:download', error);
      emitState({
        stage: 'error',
        currentVersion,
        availableVersion: state.availableVersion,
        error:
          error instanceof Error
            ? `No se pudo descargar la actualización: ${error.message}`
            : 'No se pudo descargar la actualización.',
      });
    }
  }

  function startAutomaticSchedule(): void {
    if (!app.isPackaged) return;

    initialTimer = setTimeout(() => {
      void checkForUpdates(false);
    }, INITIAL_CHECK_DELAY_MS);

    periodicTimer = setInterval(() => {
      void checkForUpdates(false);
    }, PERIODIC_CHECK_INTERVAL_MS);
  }

  function stop(): void {
    if (initialTimer) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    if (periodicTimer) {
      clearInterval(periodicTimer);
      periodicTimer = null;
    }
  }

  return {
    getState: () => state,
    checkForUpdates,
    acceptAndInstallUpdate,
    startAutomaticSchedule,
    stop,
  };
}
