import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AiChatRequest,
  AiChatResponse,
  AiConnectionTestResult,
  AiPersonaMode,
  AiSettingsUpdateInput,
  AiSettingsView,
  AiToolProgressEvent,
  AppSettings,
  AppUpdateState,
  AutoOptimizeRequest,
  AutoOptimizeResult,
  AvailabilityQueryInput,
  BookAvailabilityResult,
  BookNormalizationProposal,
  CanonicalAlias,
  ClearCompletedWorkbenchRequest,
  ClearCompletedWorkbenchResult,
  CollectionRecord,
  DirectoryAccessResult,
  DuplicateDestinationMode,
  DuplicateQuarantineConfig,
  EpubBook,
  EpubInternalReadMode,
  EpubInternalsResult,
  EpubPrepApi,
  ExportBatchSummary,
  ExportBookRequest,
  ExportProgressEvent,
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
  WatcherDetectedPayload,
  WorkspaceSessionSnapshot,
} from '../src/types/epub.ts';

const epubPrepApi: EpubPrepApi = {
  isElectron: true,
  selectFiles: (): Promise<ScanResult> => ipcRenderer.invoke('epub:select-files'),
  selectFolder: (): Promise<ScanResult> => ipcRenderer.invoke('epub:select-folder'),
  scanPaths: (paths: string[]): Promise<ScanResult> => {
    const safePaths = Array.isArray(paths)
      ? paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    return ipcRenderer.invoke('epub:scan-paths', safePaths);
  },
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('db:get-settings'),
  saveSettings: (partial: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke('db:save-settings', partial),
  listCanonicalAuthors: (): Promise<CanonicalAlias[]> =>
    ipcRenderer.invoke('db:list-canonical-authors'),
  upsertCanonicalAuthor: (variant: string, canonical: string): Promise<CanonicalAlias> =>
    ipcRenderer.invoke('db:upsert-canonical-author', { variant, canonical }),
  deleteCanonicalAuthor: (id: number): Promise<boolean> =>
    ipcRenderer.invoke('db:delete-canonical-author', id),
  listCanonicalSeries: (): Promise<CanonicalAlias[]> =>
    ipcRenderer.invoke('db:list-canonical-series'),
  upsertCanonicalSeries: (variant: string, canonical: string): Promise<CanonicalAlias> =>
    ipcRenderer.invoke('db:upsert-canonical-series', { variant, canonical }),
  deleteCanonicalSeries: (id: number): Promise<boolean> =>
    ipcRenderer.invoke('db:delete-canonical-series', id),
  normalizeBooks: (books: EpubBook[]): Promise<BookNormalizationProposal[]> =>
    ipcRenderer.invoke('normalizer:run', books),
  testDirectoryAccess: (dirPath: string): Promise<DirectoryAccessResult> =>
    ipcRenderer.invoke('fs:test-directory', dirPath),
  selectDirectoryDialog: (title?: string): Promise<string | null> =>
    ipcRenderer.invoke('fs:select-directory', title),
  pickLocalCoverImage: (): Promise<SelectedCoverDraft | null> =>
    ipcRenderer.invoke('cover:pick-local'),
  readLocalCoverImage: (filePath: string): Promise<SelectedCoverDraft> =>
    ipcRenderer.invoke('cover:read-local', filePath),
  exportBooks: (items: ExportBookRequest[]): Promise<ExportBatchSummary> =>
    ipcRenderer.invoke('epub:export-batch', items),
  onExportProgress: (listener: (event: ExportProgressEvent) => void): (() => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: ExportProgressEvent) => {
      listener(payload);
    };
    ipcRenderer.on('epub:export-progress', handler);
    return () => {
      ipcRenderer.removeListener('epub:export-progress', handler);
    };
  },
  getAppVersion: (): Promise<string> => ipcRenderer.invoke('app:get-version'),
  getUpdateState: (): Promise<AppUpdateState> => ipcRenderer.invoke('updater:get-state'),
  checkForUpdates: (): Promise<AppUpdateState> => ipcRenderer.invoke('updater:check'),
  acceptAndInstallUpdate: (): Promise<void> => ipcRenderer.invoke('updater:accept-and-install'),
  onUpdateState: (listener: (state: AppUpdateState) => void): (() => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: AppUpdateState) => {
      listener(payload);
    };
    ipcRenderer.on('updater:status', handler);
    return () => {
      ipcRenderer.removeListener('updater:status', handler);
    };
  },
  saveSessionSnapshot: (snapshot: WorkspaceSessionSnapshot): Promise<void> =>
    ipcRenderer.invoke('session:save-snapshot', snapshot),
  loadSessionSnapshot: (): Promise<RestoredSessionPayload> =>
    ipcRenderer.invoke('session:load-snapshot'),
  clearUpdateRestoredFlag: (): Promise<void> =>
    ipcRenderer.invoke('session:clear-updated-flag'),
  listCollectionHistory: (): Promise<CollectionRecord[]> =>
    ipcRenderer.invoke('db:list-collection'),
  deleteCollectionEntry: (id: number): Promise<boolean> =>
    ipcRenderer.invoke('db:delete-collection-entry', id),
  onWatcherEpubDetected: (listener: (payload: WatcherDetectedPayload) => void): (() => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: WatcherDetectedPayload) => {
      listener(payload);
    };
    ipcRenderer.on('watcher:epub-detected', handler);
    return () => {
      ipcRenderer.removeListener('watcher:epub-detected', handler);
    };
  },
  scanWatchedFolderNow: (): Promise<ScanResult> => ipcRenderer.invoke('watcher:scan-now'),
  checkSeriesCompleteness: (
    request: SeriesCompletenessRequest
  ): Promise<SeriesCompletenessResult> => ipcRenderer.invoke('series:check-completeness', request),
  findBookAvailability: (query: AvailabilityQueryInput): Promise<BookAvailabilityResult> =>
    ipcRenderer.invoke('availability:find', query),
  listSearchSources: (): Promise<SearchSourceConfig[]> =>
    ipcRenderer.invoke('db:list-search-sources'),
  upsertSearchSource: (
    source: Omit<SearchSourceConfig, 'updatedAt'>
  ): Promise<SearchSourceConfig> => ipcRenderer.invoke('db:upsert-search-source', source),
  deleteSearchSource: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('db:delete-search-source', id),
  openSourceUrl: (payload: OpenSourceUrlRequest): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('sources:open-url', payload),
  getAiSettings: (): Promise<AiSettingsView> => ipcRenderer.invoke('ai:get-settings'),
  saveAiSettings: (input: AiSettingsUpdateInput): Promise<AiSettingsView> =>
    ipcRenderer.invoke('ai:save-settings', input),
  testAiConnection: (override?: AiSettingsUpdateInput): Promise<AiConnectionTestResult> =>
    ipcRenderer.invoke('ai:test-connection', override),
  getAiPersonaState: (): Promise<{ mode: AiPersonaMode; assistantName: string }> =>
    ipcRenderer.invoke('ai:get-persona-state'),
  resetAiChatSession: (): Promise<{ mode: AiPersonaMode }> =>
    ipcRenderer.invoke('ai:reset-session'),
  sendAiChatMessage: (request: AiChatRequest): Promise<AiChatResponse> =>
    ipcRenderer.invoke('ai:chat', request),
  autoOptimizeBooks: (request: AutoOptimizeRequest): Promise<AutoOptimizeResult> =>
    ipcRenderer.invoke('optimizer:run', request),
  getMascotPreferences: (): Promise<MascotPreferences> =>
    ipcRenderer.invoke('mascot:get-preferences'),
  saveMascotPreferences: (partial: MascotPreferencesUpdateInput): Promise<MascotPreferences> =>
    ipcRenderer.invoke('mascot:save-preferences', partial),
  pickMascotOverrideAsset: (state: MascotState): Promise<MascotPreferences | null> =>
    ipcRenderer.invoke('mascot:pick-override-asset', state),
  resetMascotOverrides: (state?: MascotState): Promise<MascotPreferences> =>
    ipcRenderer.invoke('mascot:reset-overrides', state),
  getLocalLibraryAccess: (): Promise<LocalLibraryAccessConfig> =>
    ipcRenderer.invoke('library:get-access'),
  saveLocalLibraryAccess: (partial: {
    libraryPath?: string;
    permission?: LocalLibraryPermission;
    epubInternalReadPermission?: LocalLibraryPermission;
  }): Promise<LocalLibraryAccessConfig> => ipcRenderer.invoke('library:save-access', partial),
  getEpubInternalReadPermission: (): Promise<LocalLibraryPermission> =>
    ipcRenderer.invoke('library:get-epub-internal-permission'),
  saveEpubInternalReadPermission: (
    permission: LocalLibraryPermission
  ): Promise<LocalLibraryAccessConfig> =>
    ipcRenderer.invoke('library:save-epub-internal-permission', permission),
  readEpubInternals: (
    filePath: string,
    mode: EpubInternalReadMode
  ): Promise<EpubInternalsResult> =>
    ipcRenderer.invoke('epub:read-internals', { filePath, mode }),
  pickLocalLibraryTarget: (
    mode?: 'directory' | 'sqlite'
  ): Promise<LocalLibraryAccessConfig | null> => ipcRenderer.invoke('library:pick-target', mode),
  revokeLocalLibraryAccess: (): Promise<LocalLibraryAccessConfig> =>
    ipcRenderer.invoke('library:revoke-access'),
  openExternalHttpsUrl: (url: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('ai:open-external-https', url),
  onAiToolProgress: (listener: (event: AiToolProgressEvent) => void): (() => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: AiToolProgressEvent) => {
      listener(payload);
    };
    ipcRenderer.on('ai:tool-progress', handler);
    return () => {
      ipcRenderer.removeListener('ai:tool-progress', handler);
    };
  },
  getDuplicateQuarantineConfig: (): Promise<DuplicateQuarantineConfig> =>
    ipcRenderer.invoke('duplicates:get-config'),
  saveDuplicateQuarantineConfig: (partial: {
    mode?: DuplicateDestinationMode;
    baseDir?: string;
  }): Promise<DuplicateQuarantineConfig> => ipcRenderer.invoke('duplicates:save-config', partial),
  pickDuplicateBaseDir: (): Promise<DuplicateQuarantineConfig | null> =>
    ipcRenderer.invoke('duplicates:pick-base-dir'),
  executeSeriesCleanup: (
    request: SeriesCleanupExecuteRequest
  ): Promise<SeriesCleanupExecuteResult> =>
    ipcRenderer.invoke('duplicates:execute-cleanup', request),
  openLocalFolderPath: (folderPath: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('duplicates:open-folder', folderPath),
  clearCompletedFromWorkbench: (
    request: ClearCompletedWorkbenchRequest
  ): Promise<ClearCompletedWorkbenchResult> =>
    ipcRenderer.invoke('workbench:clear-completed', request),
};

contextBridge.exposeInMainWorld('epubPrep', epubPrepApi);
