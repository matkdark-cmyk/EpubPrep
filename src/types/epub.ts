export type SeriesStandard = 'epub2' | 'epub3' | 'both' | null;

export type TransferMode = 'copy' | 'move';
export type ThemePreference = 'light' | 'dark';
export type CollectionViewMode = 'rows' | 'grid' | 'compact';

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
  collectionViewMode?: CollectionViewMode;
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

export type ProviderName = 'appleBooks' | 'googleBooks' | 'openLibrary' | 'wikidata';
export type SuggestionSource = 'normalizer' | 'sqlite' | ProviderName;
export type DetectedLanguage = 'es' | 'en' | 'other' | 'unknown';
export type SeriesOrderSource =
  | 'explicit'
  | 'providerSubtitle'
  | 'wikidata'
  | 'publishYear'
  | 'none';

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
  subtitle?: string;
  authors: string[];
  description: string;
  publisher: string;
  date: string;
  firstPublishYear?: number | null;
  series?: string | null;
  seriesIndex?: string | null;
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
  firstPublishYear?: number | null;
  seriesOrderSource?: SeriesOrderSource;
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
  /** Prompt 8: Explicit edit status in the workbench */
  isEdited?: boolean;
  /** Prompt 8: True ONLY when actual NAS export completed with 0 errors */
  exportedToNas?: boolean;
  /** Prompt 8: ISO timestamp when real NAS export completed */
  exportedAt?: string;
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

export type SearchSourceCategory = 'store' | 'repository';
export type SearchSourceEngine =
  | 'html_scrape'
  | 'apple_api'
  | 'google_api'
  | 'archive_api'
  | 'openlibrary_api'
  | 'gutendex_api'
  | 'manual_search';
export type SourceOpenMode = 'embedded' | 'external';

export interface SearchSourceConfig {
  id: string;
  name: string;
  category: SearchSourceCategory;
  engine: SearchSourceEngine;
  baseUrl: string;
  searchUrlTemplate: string;
  enabled: boolean;
  sortOrder: number;
  openMode: SourceOpenMode;
  isOfficialKobo?: boolean;
  updatedAt: string;
}

export interface SeriesOwnedBookInput {
  bookId: string;
  title: string;
  author: string;
  seriesIndex: string | null;
}

export interface SeriesCompletenessRequest {
  seriesName: string;
  authors: string[];
  ownedBooks: SeriesOwnedBookInput[];
}

export interface MissingBookItem {
  id: string;
  seriesName: string;
  seriesIndex: string | null;
  title: string;
  originalTitle?: string;
  author: string;
  publishYear: number | null;
  description: string;
  coverUrl: string | null;
  source: 'wikidata' | 'openLibrary' | 'googleBooks' | 'gap';
  reason: string;
}

export interface SeriesCompletenessResult {
  seriesName: string;
  totalKnownBooks: number;
  ownedCount: number;
  missingBooks: MissingBookItem[];
  sourcesConsulted: string[];
  checkedAt: string;
  note?: string;
}

export interface AvailabilityQueryInput {
  title: string;
  author: string;
  series?: string;
  forceRefresh?: boolean;
}

export interface AvailabilityMatch {
  sourceId: string;
  sourceName: string;
  category: SearchSourceCategory;
  engine: SearchSourceEngine;
  sortOrder: number;
  openMode: SourceOpenMode;
  isOfficialKobo: boolean;
  status: 'found' | 'manual_search' | 'not_found' | 'error';
  matchedTitle: string;
  matchedAuthor?: string;
  price?: string | null;
  format?: string | null;
  coverUrl?: string | null;
  url: string;
  ctaLabel: string;
  badgeLabel?: string;
  note?: string;
}

export interface BookAvailabilityResult {
  queryTitle: string;
  queryAuthor: string;
  stores: AvailabilityMatch[];
  repositories: AvailabilityMatch[];
  searchedAt: string;
  fromCache: boolean;
}

export interface OpenSourceUrlRequest {
  url: string;
  openMode: SourceOpenMode;
  title?: string;
}

export type AiProviderType = 'openai_compatible' | 'gemini' | 'anthropic';
export type AiPersonaMode = 'librarian' | 'assistant';

export interface AiSettingsView {
  provider: AiProviderType;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  assistantName: string;
  hasWakeAssistantPhrase: boolean;
  returnLibraryPhrase: string;
  proactiveSuggestionsEnabled: boolean;
  encryptionBackend: 'safeStorage' | 'local_aes';
  updatedAt: string;
}

export interface AiSettingsUpdateInput {
  provider?: AiProviderType;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  assistantName?: string;
  wakeAssistantPhrase?: string;
  clearWakeAssistantPhrase?: boolean;
  returnLibraryPhrase?: string;
  proactiveSuggestionsEnabled?: boolean;
}

export interface AiConnectionTestResult {
  ok: boolean;
  provider: AiProviderType;
  model: string;
  latencyMs: number;
  message: string;
}

export interface CoverQualityScore {
  score: number;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  aspectRatio: number | null;
  isIdealProportion: boolean;
  isProtectedOriginal: boolean;
  reasons: string[];
}

export interface AutoOptimizeBookChange {
  bookId: string;
  titleBefore: string;
  titleAfter: string;
  seriesBefore: string;
  seriesAfter: string;
  seriesIndexBefore: string;
  seriesIndexAfter: string;
  coverChanged: boolean;
  coverLabel?: string;
  selectedCover?: SelectedCoverDraft | null;
  reasons: string[];
}

export interface AutoOptimizeRequest {
  scope: 'all' | 'series';
  seriesName?: string;
  orderMode?: 'publication' | 'chronological';
  useAiIfConfigured?: boolean;
  books: EpubBook[];
  draftsById: Record<string, BookDraft>;
  proposalsById: Record<string, BookNormalizationProposal>;
}

export interface AutoOptimizeResult {
  scope: 'all' | 'series';
  seriesName?: string;
  orderedBookIds: string[];
  updatedDraftsById: Record<string, BookDraft>;
  changes: AutoOptimizeBookChange[];
  stats: {
    orderedCount: number;
    coversUpgradedCount: number;
    titlesCleanedCount: number;
    seriesUnifiedCount: number;
  };
  usedAi: boolean;
  summary: string;
}

export type AiToolName =
  | 'auto_optimize_books'
  | 'update_books_metadata'
  | 'select_best_covers'
  | 'discard_duplicates'
  | 'analyze_series_cleanup'
  | 'execute_series_cleanup'
  | 'prepare_nas_export'
  | 'preview_workbench_cleanup'
  | 'clear_completed_from_workbench'
  | 'search_catalog_sources'
  | 'scan_local_library'
  | 'inspect_epub_content';

export interface PersistentCollectionEntry {
  key: string;
  bookId: string;
  title: string;
  author: string;
  series: string | null;
  seriesIndex: string | null;
  isbn: string;
  publisher: string;
  date: string;
  language: string;
  description: string;
  sourceFileName: string;
  edited: boolean;
  inNas: boolean;
  exportedAt: string;
  updatedAt: string;
}

export interface WorkbenchCleanupItem {
  bookId: string;
  fileName: string;
  title: string;
  author: string;
  series: string | null;
  seriesIndex: string | null;
  isEdited: boolean;
  exportedToNas: boolean;
  exportedAt?: string;
  statusReason: string;
}

export interface WorkbenchCleanupPlan {
  planId: string;
  seriesFilter?: string;
  completedToClear: WorkbenchCleanupItem[];
  remainingOnWorkbench: WorkbenchCleanupItem[];
  confirmationQuestion: string;
  createdAt: string;
}

export interface ClearCompletedWorkbenchResult {
  ok: boolean;
  planId: string;
  clearedCount: number;
  remainingCount: number;
  clearedBookIds: string[];
  remainingBookIds: string[];
  savedCollectionEntries: PersistentCollectionEntry[];
  summary: string;
  error?: string;
}

export type DuplicateDestinationMode = 'folder' | 'trash';

export interface DuplicateQuarantineConfig {
  mode: DuplicateDestinationMode;
  baseDir: string;
  updatedAt: string;
}

export interface SeriesCleanupKeepItem {
  bookId: string;
  fileName: string;
  filePath: string;
  originalTitle: string;
  cleanTitle: string;
  author: string;
  series: string;
  seriesIndex: string;
  canonicalKey: string;
  groupKey: string | null;
  coverSummary: string;
  fileSizeKb: number;
  qualityScore: number;
  selectedCover?: SelectedCoverDraft | null;
  keepReason?: string;
}

export interface SeriesCleanupDiscardItem {
  bookId: string;
  fileName: string;
  filePath: string;
  title: string;
  author: string;
  series: string | null;
  seriesIndex: string | null;
  canonicalKey: string;
  groupKey: string | null;
  duplicateOfBookId: string | null;
  duplicateOfTitle: string | null;
  reason: string;
  isDamaged: boolean;
  coverSummary: string;
  fileSizeKb: number;
  qualityScore: number;
}

export interface SeriesCleanupPlan {
  planId: string;
  seriesName: string;
  sagaFolderName: string;
  orderMode: 'publication' | 'chronological';
  keepItems: SeriesCleanupKeepItem[];
  discardItems: SeriesCleanupDiscardItem[];
  splitVolumeWarnings: string[];
  orderedBookIds: string[];
  updatedDraftsById: Record<string, BookDraft>;
  suggestedDestinationMode: DuplicateDestinationMode;
  suggestedBaseDir: string;
  confirmationQuestion: string;
  createdAt: string;
}

export interface SeriesCleanupExecuteRequest {
  planId: string;
  confirmedByUser: boolean;
  seriesName: string;
  destinationMode: DuplicateDestinationMode;
  baseDir?: string;
  discardBooks: Array<{
    bookId: string;
    filePath: string;
    fileName: string;
  }>;
  keepBookIds: string[];
}

export interface SeriesCleanupMovedFile {
  bookId: string;
  fileName: string;
  sourcePath: string;
  destinationPath?: string;
  action: 'moved_to_folder' | 'sent_to_trash';
  usedCrossDeviceFallback?: boolean;
}

export interface SeriesCleanupFailedFile {
  bookId: string;
  fileName: string;
  sourcePath: string;
  error: string;
}

export interface SeriesCleanupExecuteResult {
  ok: boolean;
  planId: string;
  seriesName: string;
  destinationMode: DuplicateDestinationMode;
  targetFolderPath?: string;
  orderedCount: number;
  discardedCount: number;
  discardedBookIds: string[];
  discardedFilePaths: string[];
  movedFiles: SeriesCleanupMovedFile[];
  failedFiles: SeriesCleanupFailedFile[];
  summary: string;
  error?: string;
}

export type LocalLibraryPermission = 'unset' | 'ask_every_time' | 'granted_always' | 'denied';
export type LocalLibraryPathKind = 'directory' | 'sqlite' | null;
export type EpubInternalReadMode = 'structural' | 'excerpt';

export interface EpubTocEntry {
  title: string;
  href?: string;
  level: number;
}

export interface EpubStructuralInternals {
  filePath: string;
  fileName: string;
  mode: 'structural';
  opfPath: string;
  contentOpf: string;
  tocSourcePath: string | null;
  tocRaw: string;
  tocEntries: EpubTocEntry[];
  sinopsisPath: string | null;
  sinopsis: string;
  infoPath: string | null;
  info: string;
  portadillaPath: string | null;
  portadilla: string;
  chapterTitles: string[];
}

export interface EpubExcerptInternals {
  filePath: string;
  fileName: string;
  mode: 'excerpt';
  opfPath: string;
  sinopsisPath: string | null;
  sinopsis: string;
  excerptText: string;
  charCount: number;
  truncated: boolean;
  chaptersSampled: string[];
  chapterTitles: string[];
}

export type EpubInternalsResult = EpubStructuralInternals | EpubExcerptInternals;

export interface LocalLibraryAccessConfig {
  libraryPath: string;
  pathKind: LocalLibraryPathKind;
  permission: LocalLibraryPermission;
  epubInternalReadPermission?: LocalLibraryPermission;
  updatedAt: string;
}

export interface InspectEpubContentTarget {
  bookId: string;
  fileName: string;
  title: string;
}

export interface InspectEpubContentItemResult {
  bookId: string;
  fileName: string;
  title: string;
  ok: boolean;
  data?: EpubInternalsResult;
  error?: string;
}

export interface InspectEpubContentResult {
  status: 'ok' | 'needs_permission' | 'error';
  mode: EpubInternalReadMode;
  permission: LocalLibraryPermission;
  reason?: string;
  requestedBooks: InspectEpubContentTarget[];
  results: InspectEpubContentItemResult[];
  note?: string;
}

export interface CatalogSourceItem {
  title: string;
  author: string;
  series: string | null;
  seriesIndex: string | null;
  publishYear: number | null;
  coverResolution: string | null;
  source: string;
  referenceUrl: string | null;
  ownedInLibrary?: boolean;
  matchedLocalEntry?: string | null;
}

export interface SearchCatalogSourcesResult {
  query: string;
  type: 'series' | 'author' | 'title';
  sourcesConsulted: string[];
  skippedDisabledSources: string[];
  timedOutSources: string[];
  items: CatalogSourceItem[];
}

export interface LocalLibraryMatchItem {
  title: string;
  author?: string;
  series?: string | null;
  seriesIndex?: string | null;
  sourceKind: 'epub' | 'folder' | 'sqlite' | 'collection_registry';
  label: string;
  edited?: boolean;
  inNas?: boolean;
  exportedAt?: string;
}

export interface ScanLocalLibraryResult {
  status: 'ok' | 'needs_directory' | 'needs_permission' | 'unavailable';
  available: boolean;
  permission: LocalLibraryPermission;
  pathConfigured: boolean;
  pathKind: LocalLibraryPathKind;
  query: string;
  author?: string;
  matches: LocalLibraryMatchItem[];
  totalScanned?: number;
  note?: string;
}

export interface AiLibraryAccessPrompt {
  id: string;
  kind: 'needs_directory' | 'needs_permission';
  query: string;
  author?: string;
  originalUserMessage: string;
  currentPath: string;
  pathKind: LocalLibraryPathKind;
  permission: LocalLibraryPermission;
  status: 'pending' | 'granted_always' | 'granted_once' | 'declined';
}

export interface AiToolProgressEvent {
  active: boolean;
  message: string;
}

export interface LibraryBookSummaryItem {
  bookId: string;
  title: string;
  author: string;
  series: string | null;
  seriesIndex: string | null;
  publishYear: number | null;
  language: string;
  fileSizeKb: number;
  coverWidth: number | null;
  coverHeight: number | null;
  coverSizeKb: number | null;
  bestCandidateCoverWidth: number | null;
  bestCandidateCoverHeight: number | null;
  coverCandidatesCount: number;
  approved: boolean;
  isEdited?: boolean;
  exportedToNas?: boolean;
  exportedAt?: string;
  duplicateGroupKey: string | null;
}

export interface AiPendingConfirmation {
  id: string;
  toolName:
    | 'discard_duplicates'
    | 'analyze_series_cleanup'
    | 'prepare_nas_export'
    | 'preview_workbench_cleanup'
    | 'inspect_epub_content';
  title: string;
  summary: string;
  details: string[];
  payload: {
    bookIds?: string[];
    discardBookIds?: string[];
    keptBookIds?: string[];
    destinationPath?: string;
    strategy?: 'keep_best_quality';
    cleanupPlan?: SeriesCleanupPlan;
    workbenchCleanupPlan?: WorkbenchCleanupPlan;
    inspectMode?: EpubInternalReadMode;
    inspectReason?: string;
    inspectFiles?: InspectEpubContentTarget[];
    permissionScope?: 'epub_internal_read';
  };
  executionResult?: SeriesCleanupExecuteResult;
  workbenchExecutionResult?: ClearCompletedWorkbenchResult;
  status: 'pending' | 'confirmed' | 'cancelled';
}

export interface AiMetadataUpdateItem {
  bookId: string;
  title?: string;
  author?: string;
  series?: string;
  seriesIndex?: string;
}

export interface AiAppliedToolAction {
  toolName: AiToolName;
  summary: string;
  orderedBookIds?: string[];
  updatedDraftsById?: Record<string, BookDraft>;
  metadataUpdates?: AiMetadataUpdateItem[];
  coverSelections?: Array<{ bookId: string; cover: SelectedCoverDraft }>;
  discardedBookIds?: string[];
  clearedCompletedBookIds?: string[];
  cleanupResult?: SeriesCleanupExecuteResult;
  workbenchCleanupResult?: ClearCompletedWorkbenchResult;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  mode: AiPersonaMode;
  timestamp: string;
  actions?: AiAppliedToolAction[];
  pendingConfirmation?: AiPendingConfirmation;
  catalogResults?: CatalogSourceItem[];
  libraryAccessPrompt?: AiLibraryAccessPrompt;
  isModeTransition?: boolean;
  isError?: boolean;
}

export interface ClearCompletedWorkbenchRequest {
  confirmed: boolean;
  planId?: string;
  seriesName?: string;
  books: EpubBook[];
  draftsById: Record<string, BookDraft>;
}

export interface AiChatRequest {
  message: string;
  sessionId?: string;
  oneTimeLibraryApproval?: boolean;
  oneTimeEpubInternalReadApproval?: boolean;
  hasPendingWorkbenchCleanup?: boolean;
  books: EpubBook[];
  draftsById: Record<string, BookDraft>;
  proposalsById: Record<string, BookNormalizationProposal>;
  libraryContext: LibraryBookSummaryItem[];
  defaultDestinationPath?: string;
  discardedBookIds?: string[];
}

export interface AiChatResponse {
  reply: string;
  mode: AiPersonaMode;
  assistantName: string;
  modeChanged: boolean;
  actions: AiAppliedToolAction[];
  pendingConfirmation?: AiPendingConfirmation;
  catalogResults?: CatalogSourceItem[];
  libraryAccessPrompt?: AiLibraryAccessPrompt;
  isError?: boolean;
}

export interface ProactiveSuggestion {
  id: string;
  kind: 'low_res_cover' | 'duplicates' | 'unconfirmed_order' | 'missing_books';
  title: string;
  description: string;
  count: number;
  actionLabel: string;
  actionKind: 'optimize' | 'discard_duplicates' | 'chat';
  actionPrompt: string;
  seriesName?: string;
}

export type MascotState =
  | 'sleeping'
  | 'sorting_books'
  | 'thinking'
  | 'personal_mode'
  | 'proactive_idea'
  | 'exporting_success'
  | 'error_confused';

export type MascotBackgroundMode = 'transparent' | 'medallion' | 'auto';
export type MascotSize = 'small' | 'medium' | 'large';

export interface MascotCustomOverride {
  state: MascotState;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  isVideo: boolean;
  updatedAt: string;
}

export interface MascotPreferences {
  visible: boolean;
  backgroundMode: MascotBackgroundMode;
  size: MascotSize;
  customOverrides: Partial<Record<MascotState, MascotCustomOverride>>;
}

export interface MascotPreferencesUpdateInput {
  visible?: boolean;
  backgroundMode?: MascotBackgroundMode;
  size?: MascotSize;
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
  checkSeriesCompleteness: (request: SeriesCompletenessRequest) => Promise<SeriesCompletenessResult>;
  findBookAvailability: (query: AvailabilityQueryInput) => Promise<BookAvailabilityResult>;
  listSearchSources: () => Promise<SearchSourceConfig[]>;
  upsertSearchSource: (source: Omit<SearchSourceConfig, 'updatedAt'>) => Promise<SearchSourceConfig>;
  deleteSearchSource: (id: string) => Promise<boolean>;
  openSourceUrl: (payload: OpenSourceUrlRequest) => Promise<{ ok: boolean; error?: string }>;
  getAiSettings: () => Promise<AiSettingsView>;
  saveAiSettings: (input: AiSettingsUpdateInput) => Promise<AiSettingsView>;
  testAiConnection: (override?: AiSettingsUpdateInput) => Promise<AiConnectionTestResult>;
  getAiPersonaState: () => Promise<{ mode: AiPersonaMode; assistantName: string }>;
  resetAiChatSession: () => Promise<{ mode: AiPersonaMode }>;
  sendAiChatMessage: (request: AiChatRequest) => Promise<AiChatResponse>;
  autoOptimizeBooks: (request: AutoOptimizeRequest) => Promise<AutoOptimizeResult>;
  getMascotPreferences: () => Promise<MascotPreferences>;
  saveMascotPreferences: (partial: MascotPreferencesUpdateInput) => Promise<MascotPreferences>;
  pickMascotOverrideAsset: (state: MascotState) => Promise<MascotPreferences | null>;
  resetMascotOverrides: (state?: MascotState) => Promise<MascotPreferences>;
  getLocalLibraryAccess: () => Promise<LocalLibraryAccessConfig>;
  saveLocalLibraryAccess: (partial: {
    libraryPath?: string;
    permission?: LocalLibraryPermission;
    epubInternalReadPermission?: LocalLibraryPermission;
  }) => Promise<LocalLibraryAccessConfig>;
  getEpubInternalReadPermission: () => Promise<LocalLibraryPermission>;
  saveEpubInternalReadPermission: (
    permission: LocalLibraryPermission
  ) => Promise<LocalLibraryAccessConfig>;
  readEpubInternals: (
    filePath: string,
    mode: EpubInternalReadMode
  ) => Promise<EpubInternalsResult>;
  pickLocalLibraryTarget: (mode?: 'directory' | 'sqlite') => Promise<LocalLibraryAccessConfig | null>;
  revokeLocalLibraryAccess: () => Promise<LocalLibraryAccessConfig>;
  openExternalHttpsUrl: (url: string) => Promise<{ ok: boolean; error?: string }>;
  onAiToolProgress: (listener: (event: AiToolProgressEvent) => void) => () => void;
  getDuplicateQuarantineConfig: () => Promise<DuplicateQuarantineConfig>;
  saveDuplicateQuarantineConfig: (partial: {
    mode?: DuplicateDestinationMode;
    baseDir?: string;
  }) => Promise<DuplicateQuarantineConfig>;
  pickDuplicateBaseDir: () => Promise<DuplicateQuarantineConfig | null>;
  executeSeriesCleanup: (
    request: SeriesCleanupExecuteRequest
  ) => Promise<SeriesCleanupExecuteResult>;
  openLocalFolderPath: (folderPath: string) => Promise<{ ok: boolean; error?: string }>;
  clearCompletedFromWorkbench: (
    request: ClearCompletedWorkbenchRequest
  ) => Promise<ClearCompletedWorkbenchResult>;
}

declare global {
  interface Window {
    epubPrep?: EpubPrepApi;
  }
}
