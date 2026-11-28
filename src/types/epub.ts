export type SeriesStandard = 'epub2' | 'epub3' | 'both' | null;

export type TransferMode = 'copy' | 'move';
export type ThemePreference = 'light' | 'dark';

export interface EpubCover {
  dataUrl: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  sizeKb: number;
  href: string;
}

export interface EpubBook {
  id: string;
  filePath: string;
  fileName: string;
  fileSizeBytes: number;
  opfPath: string;
  epubVersion: string;
  title: string;
  authors: string[];
  authorDisplay: string;
  series: string | null;
  seriesIndex: string | null;
  seriesSource: SeriesStandard;
  description: string;
  publisher: string;
  date: string;
  isbn: string;
  language: string;
  cover: EpubCover | null;
  warnings: string[];
}

export interface EpubReadError {
  filePath: string;
  fileName: string;
  message: string;
}

export interface ScanResult {
  books: EpubBook[];
  errors: EpubReadError[];
  totalFound: number;
}

export interface AppSettings {
  nasIngestPath: string;
  backupDir: string;
  transferMode: TransferMode;
  renameTemplate: string;
  preferredLanguage: string;
  theme: ThemePreference;
  watchDownloadsEnabled: boolean;
  watchDownloadsDir: string;
  autoNormalizeDetected: boolean;
}

export interface CollectionModification {
  field: string;
  before: string;
  after: string;
}

export interface CollectionRecord {
  id: number;
  sourcePath: string;
  outputFileName: string;
  destinationPath: string;
  title: string;
  author: string;
  series: string | null;
  seriesIndex: string | null;
  isbn: string;
  publisher: string;
  language: string;
  coverDataUrl: string | null;
  modifiedAt: string;
  sentToNasAt: string;
  transferMode: TransferMode;
  backupPath: string;
  sizeBytes: number;
  modifications: CollectionModification[];
}

export interface WatcherDetectedPayload {
  books: EpubBook[];
  errors: EpubReadError[];
  watchedDir: string;
}

export interface CanonicalAlias {
  id: number;
  variant: string;
  variantKey: string;
  canonical: string;
  updatedAt: string;
}

export type ProviderName = 'appleBooks' | 'googleBooks' | 'openLibrary';
export type SuggestionSource = 'normalizer' | 'sqlite' | ProviderName;
export type DetectedLanguage = 'es' | 'en' | 'other' | 'unknown';

export type ProposalFieldName =
  | 'title'
  | 'author'
  | 'series'
  | 'seriesIndex'
  | 'description'
  | 'publisher'
  | 'date'
  | 'isbn'
  | 'language';

export interface ProviderCoverCandidate {
  provider: ProviderName;
  url: string;
  width: number | null;
  height: number | null;
  label: string;
}

export interface ProviderBookMatch {
  provider: ProviderName;
  title: string;
  authors: string[];
  description: string;
  publisher: string;
  date: string;
  isbn: string;
  language: string;
  categories: string[];
  coverUrl: string | null;
  coverWidth: number | null;
  coverHeight: number | null;
  score: number;
}

export interface ProviderSearchStatus {
  provider: ProviderName;
  ok: boolean;
  count: number;
  error?: string;
}

export interface FieldSuggestion {
  field: ProposalFieldName;
  currentValue: string;
  proposedValue: string;
  source: SuggestionSource;
  reason: string;
}

export interface BookNormalizationProposal {
  bookId: string;
  cleanedTitle: string;
  cleanedAuthor: string;
  detectedSeries: string | null;
  detectedSeriesIndex: string | null;
  currentTitleLanguage: DetectedLanguage;
  currentDescriptionLanguage: DetectedLanguage;
  suggestions: FieldSuggestion[];
  blockedNotes: string[];
  coverCandidates: ProviderCoverCandidate[];
  providerStatuses: ProviderSearchStatus[];
  appliedCanonicalAuthor: boolean;
  appliedCanonicalSeries: boolean;
}

export type CoverDraftSource = 'original' | ProviderName | 'local';

export interface SelectedCoverDraft {
  source: CoverDraftSource;
  label: string;
  previewUrl: string;
  remoteUrl?: string;
  localPath?: string;
  dataUrl?: string;
  mimeType?: string;
  width: number | null;
  height: number | null;
  sizeBytes?: number;
  sizeKb?: number;
}

export interface BookDraft {
  bookId: string;
  title: string;
  author: string;
  series: string;
  seriesIndex: string;
  description: string;
  publisher: string;
  date: string;
  isbn: string;
  language: string;
  selectedCover: SelectedCoverDraft | null;
  approved: boolean;
}

export interface DirectoryAccessResult {
  ok: boolean;
  exists: boolean;
  writable: boolean;
  path: string;
  message: string;
}

export type ExportStage =
  | 'queued'
  | 'backup'
  | 'packaging'
  | 'validating'
  | 'transferring'
  | 'done'
  | 'error';

export interface ExportBookRequest {
  book: EpubBook;
  draft: BookDraft;
}

export interface ExportProgressEvent {
  bookId: string;
  bookTitle: string;
  index: number;
  total: number;
  stage: ExportStage;
  message: string;
}

export interface ExportBookResult {
  bookId: string;
  sourcePath: string;
  ok: boolean;
  stage: ExportStage;
  backupPath?: string;
  outputFileName?: string;
  destinationPath?: string;
  sizeBytes?: number;
  removedSource?: boolean;
  coverDimensions?: { width: number; height: number } | null;
  error?: string;
}

export interface ExportBatchSummary {
  total: number;
  succeeded: number;
  failed: number;
  results: ExportBookResult[];
}

export type UpdateStage =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'installing'
  | 'error'
  | 'unavailable';

export interface AppUpdateState {
  stage: UpdateStage;
  currentVersion: string;
  availableVersion?: string;
  releaseDate?: string;
  releaseNotes?: string;
  percent?: number;
  transferredBytes?: number;
  totalBytes?: number;
  bytesPerSecond?: number;
  message?: string;
  error?: string;
}

export interface WorkspaceSessionSnapshot {
  version: string;
  savedAt: string;
  updatedBeforeRestart?: boolean;
  bookPaths: string[];
  draftsByPath: Record<string, BookDraft>;
  proposalsByPath: Record<string, BookNormalizationProposal>;
  selectedPaths: string[];
  searchQuery: string;
}

export interface RestoredSessionPayload {
  snapshot: WorkspaceSessionSnapshot | null;
  currentVersion: string;
  justUpdatedFromVersion: string | null;
}

export interface EpubPrepApi {
  readonly isElectron: true;
  selectFiles: () => Promise<ScanResult>;
  selectFolder: () => Promise<ScanResult>;
  scanPaths: (paths: string[]) => Promise<ScanResult>;
  getPathForFile: (file: File) => string;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  listCanonicalAuthors: () => Promise<CanonicalAlias[]>;
  upsertCanonicalAuthor: (variant: string, canonical: string) => Promise<CanonicalAlias>;
  deleteCanonicalAuthor: (id: number) => Promise<boolean>;
  listCanonicalSeries: () => Promise<CanonicalAlias[]>;
  upsertCanonicalSeries: (variant: string, canonical: string) => Promise<CanonicalAlias>;
  deleteCanonicalSeries: (id: number) => Promise<boolean>;
  normalizeBooks: (books: EpubBook[]) => Promise<BookNormalizationProposal[]>;
  testDirectoryAccess: (dirPath: string) => Promise<DirectoryAccessResult>;
  selectDirectoryDialog: (title?: string) => Promise<string | null>;
  pickLocalCoverImage: () => Promise<SelectedCoverDraft | null>;
  readLocalCoverImage: (filePath: string) => Promise<SelectedCoverDraft>;
  exportBooks: (items: ExportBookRequest[]) => Promise<ExportBatchSummary>;
  onExportProgress: (listener: (event: ExportProgressEvent) => void) => () => void;
  getAppVersion: () => Promise<string>;
  getUpdateState: () => Promise<AppUpdateState>;
  checkForUpdates: () => Promise<AppUpdateState>;
  acceptAndInstallUpdate: () => Promise<void>;
  onUpdateState: (listener: (state: AppUpdateState) => void) => () => void;
  saveSessionSnapshot: (snapshot: WorkspaceSessionSnapshot) => Promise<void>;
  loadSessionSnapshot: () => Promise<RestoredSessionPayload>;
  clearUpdateRestoredFlag: () => Promise<void>;
  listCollectionHistory: () => Promise<CollectionRecord[]>;
  deleteCollectionEntry: (id: number) => Promise<boolean>;
  onWatcherEpubDetected: (listener: (payload: WatcherDetectedPayload) => void) => () => void;
  scanWatchedFolderNow: () => Promise<ScanResult>;
}

declare global {
  interface Window {
    epubPrep?: EpubPrepApi;
  }
}
