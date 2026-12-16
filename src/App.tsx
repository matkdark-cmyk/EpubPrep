import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  FilePlus2,
  FolderOpen,
  HardDriveUpload,
  Info,
  Layers,
  List,
  Loader2,
  Moon,
  RefreshCw,
  ScanSearch,
  Search,
  Settings,
  Sun,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { AssistantCloud } from './components/AssistantCloud.tsx';
import { AssistantMascot } from './components/AssistantMascot.tsx';
import { BookTable } from './components/BookTable.tsx';
import { CollectionView } from './components/CollectionView.tsx';
import { CoverPicker } from './components/CoverPicker.tsx';
import { ExportModal } from './components/ExportModal.tsx';
import { MissingBooksPanel } from './components/MissingBooksPanel.tsx';
import { SettingsModal, type SettingsModalTab } from './components/SettingsModal.tsx';
import { UpdateModal } from './components/UpdateModal.tsx';
import { useAssistant } from './hooks/useAssistant.ts';
import { readBrowserEpubFiles } from './lib/browserEpubReader.ts';
import {
  acceptAllProposalsForBook,
  acceptProposalField,
  applyBulkAuthorAndSeries,
  applySelectedCover,
  assignSequentialSeriesIndices,
  createInitialDraft,
  isBookEditedInWorkbench,
  markDraftExportedToNas,
  reorderBooksList,
  revertFieldToOriginal,
  type SequenceSortMode,
} from './lib/reviewHelpers.ts';
import {
  autoOrganizeBooksAndDrafts,
  detectDuplicateBooks,
  normalizeSeriesCapitalization,
  parseNumericIndex,
  renumberBlockByCurrentOrder,
  unifyBlockSeriesName,
  type BlockSortMode,
  type BookBlock,
} from './lib/seriesGrouping.ts';
import { previewWorkbenchCleanup } from './lib/workbenchCleanup.ts';
import type {
  AiAppliedToolAction,
  AppSettings,
  AppUpdateState,
  AvailabilityMatch,
  BookAvailabilityResult,
  BookDraft,
  BookNormalizationProposal,
  CanonicalAlias,
  CollectionRecord,
  EpubBook,
  EpubReadError,
  ExportBatchSummary,
  ExportBookRequest,
  ExportProgressEvent,
  FieldSuggestion,
  MissingBookItem,
  OpenSourceUrlRequest,
  ProposalFieldName,
  ScanResult,
  SearchSourceConfig,
  SelectedCoverDraft,
  SeriesCompletenessResult,
  SeriesOwnedBookInput,
  WorkbenchCleanupPlan,
  WorkspaceSessionSnapshot,
} from './types/epub.ts';

type ThemeMode = 'light' | 'dark';
type WorkspaceTab = 'editor' | 'collection';
type BookViewMode = 'grouped' | 'flat';

const DEFAULT_BROWSER_SETTINGS: AppSettings = {
  nasIngestPath: '\\\\192.168.31.13\\docker\\calibre-web-automated\\ingest',
  backupDir: '',
  transferMode: 'copy',
  renameTemplate: '{author} - {series_part}{title}.epub',
  preferredLanguage: 'es',
  theme: 'light',
  watchDownloadsEnabled: true,
  watchDownloadsDir: '',
  autoNormalizeDetected: true,
  collectionViewMode: 'rows',
};

const DEFAULT_BROWSER_SEARCH_SOURCES: SearchSourceConfig[] = [
  {
    id: 'kobo-store',
    name: 'Kobo Store',
    category: 'store',
    engine: 'html_scrape',
    baseUrl: 'https://www.kobo.com/ww/es',
    searchUrlTemplate: 'https://www.kobo.com/ww/es/search?query={query}',
    enabled: true,
    sortOrder: 1,
    openMode: 'embedded',
    isOfficialKobo: true,
    updatedAt: '',
  },
  {
    id: 'apple-books',
    name: 'Apple Books',
    category: 'store',
    engine: 'apple_api',
    baseUrl: 'https://books.apple.com',
    searchUrlTemplate: 'https://books.apple.com/search?term={query}',
    enabled: true,
    sortOrder: 2,
    openMode: 'external',
    updatedAt: '',
  },
  {
    id: 'google-play-books',
    name: 'Google Play Books',
    category: 'store',
    engine: 'google_api',
    baseUrl: 'https://play.google.com/store/books',
    searchUrlTemplate: 'https://play.google.com/store/search?q={query}&c=books',
    enabled: true,
    sortOrder: 3,
    openMode: 'external',
    updatedAt: '',
  },
  {
    id: 'buscalibre-cl',
    name: 'Buscalibre Chile',
    category: 'store',
    engine: 'manual_search',
    baseUrl: 'https://www.buscalibre.cl',
    searchUrlTemplate: 'https://www.buscalibre.cl/libros/search?q={query}',
    enabled: true,
    sortOrder: 4,
    openMode: 'external',
    updatedAt: '',
  },
  {
    id: 'amazon-kindle',
    name: 'Amazon',
    category: 'store',
    engine: 'manual_search',
    baseUrl: 'https://www.amazon.com',
    searchUrlTemplate: 'https://www.amazon.com/s?k={query}&i=digital-text',
    enabled: true,
    sortOrder: 5,
    openMode: 'external',
    updatedAt: '',
  },
  {
    id: 'internet-archive',
    name: 'Internet Archive',
    category: 'repository',
    engine: 'archive_api',
    baseUrl: 'https://archive.org/details/texts',
    searchUrlTemplate: 'https://archive.org/search?query={query}',
    enabled: true,
    sortOrder: 10,
    openMode: 'external',
    updatedAt: '',
  },
  {
    id: 'open-library',
    name: 'Open Library',
    category: 'repository',
    engine: 'openlibrary_api',
    baseUrl: 'https://openlibrary.org',
    searchUrlTemplate: 'https://openlibrary.org/search?q={query}',
    enabled: true,
    sortOrder: 11,
    openMode: 'external',
    updatedAt: '',
  },
  {
    id: 'project-gutenberg',
    name: 'Proyecto Gutenberg',
    category: 'repository',
    engine: 'gutendex_api',
    baseUrl: 'https://www.gutenberg.org',
    searchUrlTemplate: 'https://www.gutenberg.org/ebooks/search/?query={query}',
    enabled: true,
    sortOrder: 12,
    openMode: 'external',
    updatedAt: '',
  },
];

function sortSearchSourcesList(sources: SearchSourceConfig[]): SearchSourceConfig[] {
  return [...sources]
    .map((src) =>
      src.id === 'kobo-store'
        ? { ...src, sortOrder: 1, category: 'store' as const, isOfficialKobo: true }
        : src
    )
    .sort((a, b) => {
      if (a.category !== b.category) return a.category === 'store' ? -1 : 1;
      if (a.id === 'kobo-store') return -1;
      if (b.id === 'kobo-store') return 1;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.name.localeCompare(b.name, 'es');
    });
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem('epubprep-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage access errors
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function loadBrowserSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem('epubprep-settings');
    if (raw) {
      return { ...DEFAULT_BROWSER_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
    }
  } catch {
    // Ignore storage errors
  }
  return { ...DEFAULT_BROWSER_SETTINGS, theme: getInitialTheme() };
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(loadBrowserSettings);
  const [canonicalAuthors, setCanonicalAuthors] = useState<CanonicalAlias[]>([]);
  const [canonicalSeries, setCanonicalSeries] = useState<CanonicalAlias[]>([]);
  const [searchSources, setSearchSources] = useState<SearchSourceConfig[]>(
    DEFAULT_BROWSER_SEARCH_SOURCES
  );

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('editor');
  const [viewMode, setViewMode] = useState<BookViewMode>('grouped');
  const [collectionRecords, setCollectionRecords] = useState<CollectionRecord[]>([]);

  const [books, setBooks] = useState<EpubBook[]>([]);
  const [draftsById, setDraftsById] = useState<Record<string, BookDraft>>({});
  const [proposalsById, setProposalsById] = useState<Record<string, BookNormalizationProposal>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [blockSortModes, setBlockSortModes] = useState<Record<string, BlockSortMode>>({});

  const [coverPickerBookId, setCoverPickerBookId] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsModalTab>('paths');

  // Missing books & availability finder modal state
  const [activeMissingBlock, setActiveMissingBlock] = useState<BookBlock | null>(null);
  const [completenessByBlockId, setCompletenessByBlockId] = useState<
    Record<string, SeriesCompletenessResult>
  >({});
  const [isCheckingMissingSeries, setIsCheckingMissingSeries] = useState(false);
  const [missingSeriesError, setMissingSeriesError] = useState<string | null>(null);
  const [availabilityByBookId, setAvailabilityByBookId] = useState<
    Record<string, BookAvailabilityResult>
  >({});
  const [loadingAvailabilityIds, setLoadingAvailabilityIds] = useState<Set<string>>(new Set());

  // Step 4: Export modal & live batch progress state
  const [exportItems, setExportItems] = useState<ExportBookRequest[] | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgressById, setExportProgressById] = useState<Record<string, ExportProgressEvent>>({});
  const [exportSummary, setExportSummary] = useState<ExportBatchSummary | null>(null);

  const [errors, setErrors] = useState<EpubReadError[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isNormalizing, setIsNormalizing] = useState(false);
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [isDragActive, setIsDragActive] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Step 5: Automatic GitHub updates & session restore state
  const [appVersion, setAppVersion] = useState('0.1.0');
  const [updateState, setUpdateState] = useState<AppUpdateState>({
    stage: 'idle',
    currentVersion: '0.1.0',
  });
  const [dismissedAvailableVersion, setDismissedAvailableVersion] = useState<string | null>(null);
  const [justUpdatedInfo, setJustUpdatedInfo] = useState<{
    fromVersion: string;
    toVersion: string;
    restoredBooksCount: number;
    restoredDraftsCount: number;
  } | null>(null);
  const [isSessionHydrated, setIsSessionHydrated] = useState(false);

  const dragCounterRef = useRef(0);
  const assistantOpenRef = useRef(false);
  const triggerExportSuccessRef = useRef<(() => void) | null>(null);
  const promptProactiveWorkbenchCleanupRef = useRef<((plan: WorkbenchCleanupPlan) => void) | null>(
    null
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const booksRef = useRef<EpubBook[]>(books);
  const draftsRef = useRef<Record<string, BookDraft>>(draftsById);
  const proposalsRef = useRef<Record<string, BookNormalizationProposal>>(proposalsById);
  const blockSortModesRef = useRef<Record<string, BlockSortMode>>(blockSortModes);

  booksRef.current = books;
  draftsRef.current = draftsById;
  proposalsRef.current = proposalsById;
  blockSortModesRef.current = blockSortModes;

  const theme = settings.theme;

  const buildCurrentSessionSnapshot = useCallback((): WorkspaceSessionSnapshot => {
    const draftsByPath: Record<string, BookDraft> = {};
    const proposalsByPath: Record<string, BookNormalizationProposal> = {};
    const selectedPaths: string[] = [];
    const bookPaths: string[] = [];

    for (const book of books) {
      if (!book.filePath) continue;
      bookPaths.push(book.filePath);
      const draft = draftsById[book.id];
      if (draft) {
        draftsByPath[book.filePath] = draft;
      }
      const proposal = proposalsById[book.id];
      if (proposal) {
        proposalsByPath[book.filePath] = proposal;
      }
      if (selectedIds.has(book.id)) {
        selectedPaths.push(book.filePath);
      }
    }

    return {
      version: appVersion,
      savedAt: new Date().toISOString(),
      bookPaths,
      draftsByPath,
      proposalsByPath,
      selectedPaths,
      searchQuery,
    };
  }, [appVersion, books, draftsById, proposalsById, searchQuery, selectedIds]);

  useEffect(() => {
    if (!window.epubPrep) {
      setIsSessionHydrated(true);
      return;
    }
    let active = true;
    void Promise.all([
      window.epubPrep.getSettings(),
      window.epubPrep.listCanonicalAuthors(),
      window.epubPrep.listCanonicalSeries(),
      window.epubPrep.getAppVersion(),
      window.epubPrep.getUpdateState(),
      window.epubPrep.loadSessionSnapshot(),
      window.epubPrep.listCollectionHistory(),
      window.epubPrep.listSearchSources(),
    ])
      .then(
        async ([
          savedSettings,
          authors,
          series,
          version,
          currentUpdate,
          restored,
          history,
          sources,
        ]) => {
          if (!active) return;
          setSettings(savedSettings);
          setCanonicalAuthors(authors);
          setCanonicalSeries(series);
          setAppVersion(version);
          setUpdateState(currentUpdate);
          setCollectionRecords(history);
          if (sources.length > 0) {
            setSearchSources(sortSearchSourcesList(sources));
          }

        let restoredBooksCount = 0;
        let restoredDraftsCount = 0;

        if (restored.snapshot) {
          if (restored.snapshot.searchQuery) {
            setSearchQuery(restored.snapshot.searchQuery);
          }

          if (restored.snapshot.bookPaths.length > 0 && window.epubPrep) {
            setIsLoading(true);
            try {
              const scanResult = await window.epubPrep.scanPaths(restored.snapshot.bookPaths);
              if (!active) return;

              const orderedBySnapshot: EpubBook[] = [];
              const byPath = new Map(scanResult.books.map((b) => [b.filePath, b]));
              for (const savedPath of restored.snapshot.bookPaths) {
                const found = byPath.get(savedPath);
                if (found) orderedBySnapshot.push(found);
              }

              const nextDrafts: Record<string, BookDraft> = {};
              const nextProposals: Record<string, BookNormalizationProposal> = {};
              const nextSelected = new Set<string>();
              const selectedSet = new Set(restored.snapshot.selectedPaths);

              for (const book of orderedBySnapshot) {
                const savedDraft = restored.snapshot.draftsByPath[book.filePath];
                if (savedDraft) {
                  nextDrafts[book.id] = { ...savedDraft, bookId: book.id };
                  restoredDraftsCount += 1;
                } else {
                  nextDrafts[book.id] = createInitialDraft(book);
                }

                const savedProposal = restored.snapshot.proposalsByPath[book.filePath];
                if (savedProposal) {
                  nextProposals[book.id] = { ...savedProposal, bookId: book.id };
                }

                if (selectedSet.has(book.filePath)) {
                  nextSelected.add(book.id);
                }
              }

              restoredBooksCount = orderedBySnapshot.length;
              setBooks(orderedBySnapshot);
              setDraftsById(nextDrafts);
              setProposalsById(nextProposals);
              setSelectedIds(nextSelected);
            } catch {
              // Ignore missing files on restore without blocking startup
            } finally {
              if (active) setIsLoading(false);
            }
          }
        }

        if (restored.justUpdatedFromVersion && active) {
          setJustUpdatedInfo({
            fromVersion: restored.justUpdatedFromVersion,
            toVersion: restored.currentVersion,
            restoredBooksCount,
            restoredDraftsCount,
          });
        }

        if (active) {
          setIsSessionHydrated(true);
        }
      })
      .catch(() => {
        if (active) setIsSessionHydrated(true);
      });

    return () => {
      active = false;
    };
  }, []);

  // Auto-save active workspace session snapshot (debounced) so an update/restart never loses progress
  useEffect(() => {
    if (!window.epubPrep || !isSessionHydrated) return;
    const timer = window.setTimeout(() => {
      void window.epubPrep?.saveSessionSnapshot(buildCurrentSessionSnapshot());
    }, 600);
    return () => window.clearTimeout(timer);
  }, [buildCurrentSessionSnapshot, isSessionHydrated]);

  // Subscribe to real-time export progress events from Electron main process
  useEffect(() => {
    if (!window.epubPrep) return;
    const unsubscribe = window.epubPrep.onExportProgress((progress) => {
      setExportProgressById((prev) => ({
        ...prev,
        [progress.bookId]: progress,
      }));
    });
    return unsubscribe;
  }, []);

  // Subscribe to live GitHub Releases updater status events
  useEffect(() => {
    if (!window.epubPrep) return;
    const unsubscribe = window.epubPrep.onUpdateState((nextState) => {
      setUpdateState(nextState);
      if (nextState.stage === 'available') {
        setDismissedAvailableVersion(null);
      }
    });
    return unsubscribe;
  }, []);

  const handleCheckForUpdates = useCallback(async () => {
    if (!window.epubPrep) {
      setUpdateState({
        stage: 'unavailable',
        currentVersion: appVersion,
        message:
          'Las actualizaciones automáticas desde GitHub se ejecutan en la aplicación instalada de Windows (.exe).',
      });
      return;
    }
    setDismissedAvailableVersion(null);
    await window.epubPrep.checkForUpdates();
  }, [appVersion]);

  const handleAcceptUpdate = useCallback(async () => {
    if (!window.epubPrep) return;
    // Flush the exact current workspace state to disk BEFORE downloading & restarting
    await window.epubPrep.saveSessionSnapshot({
      ...buildCurrentSessionSnapshot(),
      updatedBeforeRestart: true,
    });
    await window.epubPrep.acceptAndInstallUpdate();
  }, [buildCurrentSessionSnapshot]);

  const handleDismissJustUpdated = useCallback(() => {
    setJustUpdatedInfo(null);
    void window.epubPrep?.clearUpdateRestoredFlag();
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem('epubprep-theme', theme);
    } catch {
      // Ignore storage access errors
    }
  }, [theme]);

  const handleSaveSettings = useCallback(async (partial: Partial<AppSettings>): Promise<AppSettings> => {
    if (window.epubPrep) {
      const updated = await window.epubPrep.saveSettings(partial);
      setSettings(updated);
      return updated;
    }
    let nextSettings: AppSettings = DEFAULT_BROWSER_SETTINGS;
    setSettings((prev) => {
      nextSettings = { ...prev, ...partial };
      try {
        window.localStorage.setItem('epubprep-settings', JSON.stringify(nextSettings));
      } catch {
        // Ignore storage errors
      }
      return nextSettings;
    });
    return nextSettings;
  }, []);

  const handleToggleTheme = useCallback(() => {
    const nextTheme: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    void handleSaveSettings({ theme: nextTheme });
  }, [handleSaveSettings, theme]);

  const handleUpsertAuthorAlias = useCallback(async (variant: string, canonical: string) => {
    if (window.epubPrep) {
      await window.epubPrep.upsertCanonicalAuthor(variant, canonical);
      const refreshed = await window.epubPrep.listCanonicalAuthors();
      setCanonicalAuthors(refreshed);
      return;
    }
    setCanonicalAuthors((prev) => {
      const key = variant.trim().toLowerCase();
      const filtered = prev.filter((item) => item.variantKey !== key);
      return [
        ...filtered,
        {
          id: Date.now(),
          variant: variant.trim(),
          variantKey: key,
          canonical: canonical.trim(),
          updatedAt: new Date().toISOString(),
        },
      ];
    });
  }, []);

  const handleDeleteAuthorAlias = useCallback(async (id: number) => {
    if (window.epubPrep) {
      await window.epubPrep.deleteCanonicalAuthor(id);
      const refreshed = await window.epubPrep.listCanonicalAuthors();
      setCanonicalAuthors(refreshed);
      return;
    }
    setCanonicalAuthors((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleUpsertSeriesAlias = useCallback(async (variant: string, canonical: string) => {
    if (window.epubPrep) {
      await window.epubPrep.upsertCanonicalSeries(variant, canonical);
      const refreshed = await window.epubPrep.listCanonicalSeries();
      setCanonicalSeries(refreshed);
      return;
    }
    setCanonicalSeries((prev) => {
      const key = variant.trim().toLowerCase();
      const filtered = prev.filter((item) => item.variantKey !== key);
      return [
        ...filtered,
        {
          id: Date.now(),
          variant: variant.trim(),
          variantKey: key,
          canonical: canonical.trim(),
          updatedAt: new Date().toISOString(),
        },
      ];
    });
  }, []);

  const handleDeleteSeriesAlias = useCallback(async (id: number) => {
    if (window.epubPrep) {
      await window.epubPrep.deleteCanonicalSeries(id);
      const refreshed = await window.epubPrep.listCanonicalSeries();
      setCanonicalSeries(refreshed);
      return;
    }
    setCanonicalSeries((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleUpsertSearchSource = useCallback(
    async (source: Omit<SearchSourceConfig, 'updatedAt'>) => {
      if (window.epubPrep) {
        await window.epubPrep.upsertSearchSource(source);
        const refreshed = await window.epubPrep.listSearchSources();
        setSearchSources(sortSearchSourcesList(refreshed));
        return;
      }
      setSearchSources((prev) => {
        const filtered = prev.filter((item) => item.id !== source.id);
        return sortSearchSourcesList([
          ...filtered,
          { ...source, updatedAt: new Date().toISOString() },
        ]);
      });
    },
    []
  );

  const handleDeleteSearchSource = useCallback(async (id: string) => {
    if (id === 'kobo-store') return;
    if (window.epubPrep) {
      await window.epubPrep.deleteSearchSource(id);
      const refreshed = await window.epubPrep.listSearchSources();
      setSearchSources(sortSearchSourcesList(refreshed));
      return;
    }
    setSearchSources((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleOpenSourceUrl = useCallback((payload: OpenSourceUrlRequest) => {
    if (window.epubPrep) {
      void window.epubPrep.openSourceUrl(payload);
    }
  }, []);

  const handleFindAvailability = useCallback(
    async (missingBook: MissingBookItem, forceRefresh = false) => {
      setLoadingAvailabilityIds((prev) => {
        const next = new Set(prev);
        next.add(missingBook.id);
        return next;
      });
      try {
        if (window.epubPrep) {
          const result = await window.epubPrep.findBookAvailability({
            title: missingBook.title,
            author: missingBook.author,
            series: missingBook.seriesName,
            forceRefresh,
          });
          setAvailabilityByBookId((prev) => ({
            ...prev,
            [missingBook.id]: result,
          }));
          return;
        }

        // Browser preview fallback: build direct search links respecting Kobo #1 priority
        const queryStr = [missingBook.title, missingBook.author].filter(Boolean).join(' ').trim();
        const encoded = encodeURIComponent(queryStr);
        const enabledSources = sortSearchSourcesList(searchSources).filter((s) => s.enabled);

        const toFallbackMatch = (src: SearchSourceConfig): AvailabilityMatch => {
          const isKobo = src.id === 'kobo-store' || Boolean(src.isOfficialKobo);
          const url = src.searchUrlTemplate.replace(/\{query\}/g, encoded);
          return {
            sourceId: src.id,
            sourceName: src.name,
            category: src.category,
            engine: src.engine,
            sortOrder: isKobo ? 1 : src.sortOrder,
            openMode: src.openMode,
            isOfficialKobo: isKobo,
            status: 'manual_search',
            matchedTitle: missingBook.title,
            matchedAuthor: missingBook.author || undefined,
            url,
            ctaLabel: isKobo
              ? 'Comprar en Kobo'
              : src.category === 'store'
                ? 'Buscar en tienda'
                : 'Buscar en catálogo',
            badgeLabel: isKobo ? 'Tienda oficial Kobo' : undefined,
            note: isKobo
              ? 'Búsqueda directa en Kobo Store (modo vista previa web).'
              : 'Búsqueda directa en el catálogo configurado.',
          };
        };

        const stores = enabledSources
          .filter((s) => s.category === 'store')
          .map(toFallbackMatch);
        const repositories = enabledSources
          .filter((s) => s.category === 'repository')
          .map(toFallbackMatch);

        setAvailabilityByBookId((prev) => ({
          ...prev,
          [missingBook.id]: {
            queryTitle: missingBook.title,
            queryAuthor: missingBook.author,
            stores,
            repositories,
            searchedAt: new Date().toISOString(),
            fromCache: false,
          },
        }));
      } finally {
        setLoadingAvailabilityIds((prev) => {
          const next = new Set(prev);
          next.delete(missingBook.id);
          return next;
        });
      }
    },
    [searchSources]
  );

  const runSeriesCompletenessCheck = useCallback(
    async (block: BookBlock) => {
      setIsCheckingMissingSeries(true);
      setMissingSeriesError(null);
      try {
        const ownedBooks: SeriesOwnedBookInput[] = block.books.map((book) => {
          const draft = draftsRef.current[book.id];
          return {
            bookId: book.id,
            title: draft?.title || book.title,
            author: draft?.author || book.authorDisplay,
            seriesIndex: draft?.seriesIndex || book.seriesIndex,
          };
        });

        let result: SeriesCompletenessResult;
        if (window.epubPrep) {
          result = await window.epubPrep.checkSeriesCompleteness({
            seriesName: block.title,
            authors: block.authors,
            ownedBooks,
          });
        } else {
          // Browser preview fallback: local numeric gap detection
          const ints = new Set<number>();
          for (const owned of ownedBooks) {
            const num = parseNumericIndex(owned.seriesIndex);
            if (num !== null && Number.isInteger(num) && num >= 1 && num <= 40) {
              ints.add(num);
            }
          }
          const missingBooks: MissingBookItem[] = [];
          if (ints.size > 0) {
            const maxInt = Math.max(...Array.from(ints));
            for (let idx = 1; idx <= maxInt; idx += 1) {
              if (!ints.has(idx)) {
                missingBooks.push({
                  id: `local-gap:${block.id}:${idx}`,
                  seriesName: block.title,
                  seriesIndex: String(idx),
                  title: `${block.title} #${idx}`,
                  author: block.authors[0] || '',
                  publishYear: null,
                  description: '',
                  coverUrl: null,
                  source: 'gap',
                  reason: `Hueco numérico detectado entre los tomos cargados (falta el #${idx}).`,
                });
              }
            }
          }
          result = {
            seriesName: block.title,
            totalKnownBooks: ints.size + missingBooks.length,
            ownedCount: ownedBooks.length,
            missingBooks,
            sourcesConsulted: ['Detección local de huecos'],
            checkedAt: new Date().toISOString(),
            note: 'En vista previa web se muestran huecos numéricos locales; la consulta en línea a Wikidata, Open Library y Google Books se ejecuta en la app de escritorio Electron.',
          };
        }

        setCompletenessByBlockId((prev) => ({
          ...prev,
          [block.id]: result,
        }));

        // Trigger background availability search for the first missing books right away
        for (const item of result.missingBooks.slice(0, 3)) {
          void handleFindAvailability(item, false);
        }
      } catch (error) {
        setMissingSeriesError(
          error instanceof Error
            ? error.message
            : 'No se pudo consultar el catálogo completo de la saga.'
        );
      } finally {
        setIsCheckingMissingSeries(false);
      }
    },
    [handleFindAvailability]
  );

  const handleOpenMissingBooks = useCallback(
    (block: BookBlock) => {
      setActiveMissingBlock(block);
      setMissingSeriesError(null);
      void runSeriesCompletenessCheck(block);
    },
    [runSeriesCompletenessCheck]
  );

  const mergeScanResult = useCallback(
    (result: ScanResult, options?: { source?: 'manual' | 'watcher'; watchedDir?: string }) => {
      if (result.books.length > 0) {
        const byPath = new Map<string, EpubBook>();
        for (const item of booksRef.current) byPath.set(item.filePath, item);
        for (const item of result.books) byPath.set(item.filePath, item);
        const combined = Array.from(byPath.values());

        const draftsWithAll: Record<string, BookDraft> = { ...draftsRef.current };
        for (const item of combined) {
          if (!draftsWithAll[item.id]) {
            draftsWithAll[item.id] = createInitialDraft(item);
          }
        }

        const organized = autoOrganizeBooksAndDrafts(
          combined,
          draftsWithAll,
          proposalsRef.current,
          blockSortModesRef.current
        );
        booksRef.current = organized.orderedBooks;
        draftsRef.current = organized.draftsById;

        setBooks(organized.orderedBooks);
        setDraftsById(organized.draftsById);

        const sagaSummaryText =
          organized.sagaCount > 0
            ? organized.unconfirmedSagaCount > 0
              ? ` en ${organized.sagaCount} ${organized.sagaCount === 1 ? 'bloque de saga' : 'bloques de saga'} (${organized.unconfirmedSagaCount} con orden sin confirmar — revisa los índices)`
              : ` en ${organized.sagaCount} ${organized.sagaCount === 1 ? 'bloque de saga ordenado' : 'bloques de saga ordenados'}`
            : '';

        if (options?.source === 'watcher') {
          setNotice(
            `Se ${result.books.length === 1 ? 'detectó 1 libro EPUB nuevo' : `detectaron ${result.books.length} libros EPUB nuevos`} en Descargas${sagaSummaryText}. Revísalos antes de exportar al NAS.`
          );
        } else {
          setActiveTab('editor');
          if (organized.sagaCount > 0) {
            setNotice(
              organized.unconfirmedSagaCount > 0
                ? `Libros separados${sagaSummaryText}. Usa «Buscar y normalizar», «Por fecha de publicación» o «Renumerar según orden actual» para confirmar el orden real.`
                : `Libros separados y ordenados automáticamente${sagaSummaryText} para tu revisión final.`
            );
          }
        }
      }
      if (result.errors.length > 0) {
        setErrors((prev) => [...result.errors, ...prev].slice(0, 20));
      }
    },
    []
  );

  // Automatic Downloads folder watcher listener
  useEffect(() => {
    if (!window.epubPrep) return;
    const unsubscribe = window.epubPrep.onWatcherEpubDetected((payload) => {
      if (payload.books.length === 0 && payload.errors.length === 0) return;

      mergeScanResult(
        {
          books: payload.books,
          errors: payload.errors,
          totalFound: payload.books.length,
        },
        { source: 'watcher', watchedDir: payload.watchedDir }
      );

      if (payload.books.length > 0 && settings.autoNormalizeDetected && window.epubPrep) {
        setIsNormalizing(true);
        void window.epubPrep
          .normalizeBooks(payload.books)
          .then((proposals) => {
            const addedProposals: Record<string, BookNormalizationProposal> = {};
            for (const prop of proposals) {
              addedProposals[prop.bookId] = prop;
            }
            const mergedProposals = { ...proposalsRef.current, ...addedProposals };
            proposalsRef.current = mergedProposals;
            setProposalsById(mergedProposals);

            const organized = autoOrganizeBooksAndDrafts(
              booksRef.current,
              draftsRef.current,
              mergedProposals,
              blockSortModesRef.current
            );
            booksRef.current = organized.orderedBooks;
            draftsRef.current = organized.draftsById;
            setBooks(organized.orderedBooks);
            setDraftsById(organized.draftsById);

            const totalSuggestions = proposals.reduce((acc, p) => acc + p.suggestions.length, 0);
            const totalCovers = proposals.reduce((acc, p) => acc + p.coverCandidates.length, 0);
            setNotice(
              `Descarga detectada (${payload.books.length} ${payload.books.length === 1 ? 'libro' : 'libros'}): ${totalSuggestions} ${totalSuggestions === 1 ? 'sugerencia' : 'sugerencias'} y ${totalCovers} ${totalCovers === 1 ? 'portada candidata' : 'portadas candidatas'} listas para revisión${organized.unconfirmedSagaCount > 0 ? ' (hay sagas con orden sin confirmar — revisa los índices)' : ''}.`
            );
          })
          .catch(() => {
            // Keep detected books loaded even if remote provider check fails offline
          })
          .finally(() => {
            setIsNormalizing(false);
          });
      }
    });
    return unsubscribe;
  }, [mergeScanResult, settings.autoNormalizeDetected]);

  const handleScanDownloadsNow = useCallback(async () => {
    if (!window.epubPrep) return;
    setIsLoading(true);
    try {
      const result = await window.epubPrep.scanWatchedFolderNow();
      if (result.books.length === 0 && result.errors.length === 0) {
        setNotice(
          settings.watchDownloadsDir
            ? `No se encontraron archivos .epub en ${settings.watchDownloadsDir}.`
            : 'Configura una carpeta de Descargas en Ajustes para escanearla.'
        );
      } else {
        setActiveTab('editor');
        mergeScanResult(result, { source: 'watcher', watchedDir: settings.watchDownloadsDir });
      }
    } finally {
      setIsLoading(false);
    }
  }, [mergeScanResult, settings.watchDownloadsDir]);

  const handleDeleteCollectionEntry = useCallback(async (id: number) => {
    if (window.epubPrep) {
      await window.epubPrep.deleteCollectionEntry(id);
      const refreshed = await window.epubPrep.listCollectionHistory();
      setCollectionRecords(refreshed);
      return;
    }
    setCollectionRecords((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleSelectFiles = useCallback(async () => {
    if (window.epubPrep) {
      setIsLoading(true);
      try {
        const result = await window.epubPrep.selectFiles();
        mergeScanResult(result);
      } finally {
        setIsLoading(false);
      }
      return;
    }
    fileInputRef.current?.click();
  }, [mergeScanResult]);

  const handleSelectFolder = useCallback(async () => {
    if (window.epubPrep) {
      setIsLoading(true);
      try {
        const result = await window.epubPrep.selectFolder();
        mergeScanResult(result);
      } finally {
        setIsLoading(false);
      }
      return;
    }
    folderInputRef.current?.click();
  }, [mergeScanResult]);

  const handleBrowserFileInput = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      setIsLoading(true);
      try {
        const result = await readBrowserEpubFiles(Array.from(fileList));
        mergeScanResult(result);
      } finally {
        setIsLoading(false);
      }
    },
    [mergeScanResult]
  );

  const handleDroppedFiles = useCallback(
    async (fileList: FileList) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      setIsLoading(true);
      try {
        if (window.epubPrep) {
          const paths = files
            .map((file) => window.epubPrep!.getPathForFile(file))
            .filter((p) => p.length > 0);
          if (paths.length > 0) {
            const result = await window.epubPrep.scanPaths(paths);
            mergeScanResult(result);
          }
        } else {
          const result = await readBrowserEpubFiles(files);
          mergeScanResult(result);
        }
      } finally {
        setIsLoading(false);
      }
    },
    [mergeScanResult]
  );

  const handleNormalizeBooks = useCallback(async () => {
    if (books.length === 0) return;

    if (!window.epubPrep) {
      setNotice(
        'Las consultas paralelas a Apple Books, Google Books, Open Library, Wikidata y el diccionario SQLite se ejecutan exclusivamente desde el proceso principal de Electron en escritorio.'
      );
      return;
    }

    setNotice(null);
    setIsNormalizing(true);
    try {
      const proposals = await window.epubPrep.normalizeBooks(books);
      const nextMap: Record<string, BookNormalizationProposal> = {};
      for (const prop of proposals) {
        nextMap[prop.bookId] = prop;
      }
      proposalsRef.current = nextMap;
      setProposalsById(nextMap);

      const organized = autoOrganizeBooksAndDrafts(
        booksRef.current,
        draftsRef.current,
        nextMap,
        blockSortModesRef.current
      );
      booksRef.current = organized.orderedBooks;
      draftsRef.current = organized.draftsById;
      setBooks(organized.orderedBooks);
      setDraftsById(organized.draftsById);

      const totalSuggestions = proposals.reduce((acc, p) => acc + p.suggestions.length, 0);
      const totalCovers = proposals.reduce((acc, p) => acc + p.coverCandidates.length, 0);
      setNotice(
        `Análisis completado en ${proposals.length} ${proposals.length === 1 ? 'libro' : 'libros'}: ${totalSuggestions} ${totalSuggestions === 1 ? 'sugerencia' : 'sugerencias'} y ${totalCovers} ${totalCovers === 1 ? 'portada candidata' : 'portadas candidatas'}${organized.unconfirmedSagaCount > 0 ? `. Quedan ${organized.unconfirmedSagaCount} ${organized.unconfirmedSagaCount === 1 ? 'saga con orden sin confirmar' : 'sagas con orden sin confirmar'} — revisa los índices.` : '.'}`
      );
    } catch (error) {
      setErrors((prev) => [
        {
          filePath: 'normalizer',
          fileName: 'Buscar y normalizar',
          message:
            error instanceof Error ? error.message : 'No se pudo completar la normalización.',
        },
        ...prev,
      ]);
    } finally {
      setIsNormalizing(false);
    }
  }, [books]);

  // Global drag & drop listener (disabled while modals are open)
  useEffect(() => {
    if (coverPickerBookId || isSettingsOpen || exportItems || activeMissingBlock) return;

    const onDragEnter = (event: DragEvent) => {
      if (assistantOpenRef.current) return;
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      dragCounterRef.current += 1;
      setIsDragActive(true);
    };

    const onDragOver = (event: DragEvent) => {
      if (assistantOpenRef.current) return;
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    };

    const onDragLeave = (event: DragEvent) => {
      if (assistantOpenRef.current) return;
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
      if (dragCounterRef.current === 0) {
        setIsDragActive(false);
      }
    };

    const onDrop = (event: DragEvent) => {
      if (assistantOpenRef.current) return;
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      dragCounterRef.current = 0;
      setIsDragActive(false);
      if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
        void handleDroppedFiles(event.dataTransfer.files);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);

    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [activeMissingBlock, coverPickerBookId, exportItems, handleDroppedFiles, isSettingsOpen]);

  // Step 3: Interactive Review Handlers
  const handleToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleToggleSelectAllVisible = useCallback((visibleIds: string[]) => {
    setSelectedIds((prev) => {
      const allSelected = visibleIds.length > 0 && visibleIds.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
    });
  }, []);

  const handleSelectBlock = useCallback((blockIds: string[]) => {
    setSelectedIds((prev) => {
      const allSelected = blockIds.length > 0 && blockIds.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allSelected) {
        for (const id of blockIds) next.delete(id);
      } else {
        for (const id of blockIds) next.add(id);
      }
      return next;
    });
  }, []);

  const handleApproveBlock = useCallback((blockIds: string[], approve: boolean) => {
    setDraftsById((prev) => {
      const next = { ...prev };
      for (const id of blockIds) {
        const current = next[id];
        if (current) {
          next[id] = { ...current, approved: approve };
        }
      }
      return next;
    });
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handleUpdateField = useCallback(
    (bookId: string, field: ProposalFieldName, value: string) => {
      setDraftsById((prev) => {
        const current = prev[bookId];
        if (!current) return prev;
        return {
          ...prev,
          [bookId]: { ...current, [field]: value },
        };
      });
    },
    []
  );

  const handleAcceptSuggestion = useCallback((bookId: string, suggestion: FieldSuggestion) => {
    setDraftsById((prev) => {
      const current = prev[bookId];
      if (!current) return prev;
      return {
        ...prev,
        [bookId]: acceptProposalField(current, suggestion),
      };
    });
  }, []);

  const handleAcceptAllSuggestionsForBook = useCallback(
    (bookId: string) => {
      const proposal = proposalsById[bookId];
      if (!proposal) return;
      setDraftsById((prev) => {
        const current = prev[bookId];
        if (!current) return prev;
        return {
          ...prev,
          [bookId]: acceptAllProposalsForBook(current, proposal),
        };
      });
    },
    [proposalsById]
  );

  const handleAcceptAllSuggestionsForSelected = useCallback(() => {
    setDraftsById((prev) => {
      const next = { ...prev };
      for (const id of selectedIds) {
        const proposal = proposalsById[id];
        const current = next[id];
        if (proposal && current) {
          next[id] = acceptAllProposalsForBook(current, proposal);
        }
      }
      return next;
    });
  }, [proposalsById, selectedIds]);

  const handleRevertField = useCallback(
    (bookId: string, field: ProposalFieldName) => {
      const book = books.find((b) => b.id === bookId);
      if (!book) return;
      setDraftsById((prev) => {
        const current = prev[bookId];
        if (!current) return prev;
        return {
          ...prev,
          [bookId]: revertFieldToOriginal(book, current, field),
        };
      });
    },
    [books]
  );

  const handleRevertBook = useCallback(
    (bookId: string) => {
      const book = books.find((b) => b.id === bookId);
      if (!book) return;
      setDraftsById((prev) => ({
        ...prev,
        [bookId]: createInitialDraft(book),
      }));
    },
    [books]
  );

  const handleToggleApproved = useCallback((bookId: string) => {
    setDraftsById((prev) => {
      const current = prev[bookId];
      if (!current) return prev;
      return {
        ...prev,
        [bookId]: { ...current, approved: !current.approved },
      };
    });
  }, []);

  const handleApplyBulk = useCallback(
    async (payload: { author: string; series: string; saveCanonical: boolean }) => {
      const selectedBooks = books.filter((b) => selectedIds.has(b.id));
      const unifiedSeries = payload.series.trim();

      setDraftsById((prev) =>
        applyBulkAuthorAndSeries(prev, selectedIds, {
          author: payload.author,
          series: unifiedSeries,
        })
      );

      if (payload.saveCanonical) {
        if (payload.author) {
          const authorVariants = new Set<string>([payload.author]);
          for (const b of selectedBooks) {
            if (b.authorDisplay.trim()) authorVariants.add(b.authorDisplay.trim());
          }
          for (const variant of authorVariants) {
            await handleUpsertAuthorAlias(variant, payload.author);
          }
        }
        if (unifiedSeries) {
          const seriesVariants = new Set<string>([unifiedSeries]);
          for (const b of selectedBooks) {
            if (b.series?.trim()) seriesVariants.add(b.series.trim());
          }
          for (const variant of seriesVariants) {
            await handleUpsertSeriesAlias(variant, unifiedSeries);
          }
        }
      }
    },
    [books, handleUpsertAuthorAlias, handleUpsertSeriesAlias, selectedIds]
  );

  const handleAssignSequence = useCallback(
    (sortBy: SequenceSortMode, startAt: number) => {
      const { orderedBooks, draftsById: nextDrafts } = assignSequentialSeriesIndices(
        books,
        draftsById,
        selectedIds,
        { sortBy, startAt }
      );
      setBooks(orderedBooks);
      setDraftsById(nextDrafts);
    },
    [books, draftsById, selectedIds]
  );

  const handleChangeBlockSortMode = useCallback((blockId: string, mode: BlockSortMode) => {
    setBlockSortModes((prev) => ({
      ...prev,
      [blockId]: mode,
    }));
  }, []);

  const handleRenumberBlock = useCallback(
    (
      blockId: string,
      orderedIds: string[],
      options: { startAt?: number; customIndices?: string[] }
    ) => {
      setDraftsById((prev) => renumberBlockByCurrentOrder(orderedIds, prev, options));
      setBlockSortModes((prev) => ({
        ...prev,
        [blockId]: 'index',
      }));
    },
    []
  );

  const handleUnifyBlockSeries = useCallback(
    (
      blockIds: string[],
      unifiedSeriesName: string,
      options?: { preserveExactCasing?: boolean }
    ) => {
      const trimmed = unifiedSeriesName.trim();
      if (!trimmed) return;
      const cleanUnified = options?.preserveExactCasing
        ? trimmed
        : normalizeSeriesCapitalization(trimmed);
      setDraftsById((prev) => unifyBlockSeriesName(prev, blockIds, cleanUnified));
    },
    []
  );

  const handleReorderBooks = useCallback(
    (
      sourceId: string,
      targetId: string,
      blockId?: string,
      currentBlockOrderIds?: string[]
    ) => {
      setBooks((prev) => {
        let base = prev;
        // If reordering inside a sorted block (e.g. publishYear or index), first align those books
        // to their current visual order so dragging/arrows behaves 100% WYSIWYG.
        if (currentBlockOrderIds && currentBlockOrderIds.length > 1) {
          const idSet = new Set(currentBlockOrderIds);
          const byId = new Map(prev.map((b) => [b.id, b]));
          const aligned = currentBlockOrderIds
            .map((id) => byId.get(id))
            .filter((b): b is EpubBook => Boolean(b));
          let cursor = 0;
          base = prev.map((book) => {
            if (!idSet.has(book.id)) return book;
            const replacement = aligned[cursor];
            cursor += 1;
            return replacement ?? book;
          });
        }
        return reorderBooksList(base, sourceId, targetId);
      });

      if (blockId && blockId.startsWith('saga:')) {
        setBlockSortModes((prev) => ({
          ...prev,
          [blockId]: 'manual',
        }));
      }
    },
    []
  );

  const handleConfirmCover = useCallback(
    (selection: SelectedCoverDraft | null) => {
      if (!coverPickerBookId) return;
      setDraftsById((prev) => {
        const current = prev[coverPickerBookId];
        if (!current) return prev;
        return {
          ...prev,
          [coverPickerBookId]: applySelectedCover(current, selection),
        };
      });
      setCoverPickerBookId(null);
    },
    [coverPickerBookId]
  );

  // Step 4: Prepare & execute safe export batch
  const exportTargetBooks = useMemo(() => {
    const approved = books.filter((b) => draftsById[b.id]?.approved);
    if (approved.length > 0) return { mode: 'approved' as const, list: approved };
    const selected = books.filter((b) => selectedIds.has(b.id));
    return { mode: 'selected' as const, list: selected };
  }, [books, draftsById, selectedIds]);

  const handleOpenExportModal = useCallback(() => {
    if (exportTargetBooks.list.length === 0) {
      setNotice('Marca al menos un libro como «Aprobado» o selecciónalo con casilla antes de exportar al NAS.');
      return;
    }

    const reqs: ExportBookRequest[] = exportTargetBooks.list
      .map((book) => {
        const draft = draftsById[book.id];
        return draft ? { book, draft } : null;
      })
      .filter((item): item is ExportBookRequest => item !== null);

    setExportProgressById({});
    setExportSummary(null);
    setExportItems(reqs);
  }, [draftsById, exportTargetBooks.list]);

  const handleStartExport = useCallback(async () => {
    if (!exportItems || exportItems.length === 0) return;

    if (!window.epubPrep) {
      setExportSummary({
        total: exportItems.length,
        succeeded: 0,
        failed: exportItems.length,
        results: exportItems.map(({ book }) => ({
          bookId: book.id,
          sourcePath: book.filePath,
          ok: false,
          stage: 'error',
          error:
            'La escritura de archivos EPUB, el respaldo local y el envío SMB al NAS se ejecutan exclusivamente desde la aplicación de escritorio Electron.',
        })),
      });
      return;
    }

    setIsExporting(true);
    setExportProgressById({});
    setExportSummary(null);
    try {
      const summary = await window.epubPrep.exportBooks(exportItems);
      setExportSummary(summary);

      const exportedSuccessIds = new Set(
        summary.results.filter((r) => r.ok).map((r) => r.bookId)
      );
      const movedSuccessIds = new Set(
        summary.results.filter((r) => r.ok && r.removedSource).map((r) => r.bookId)
      );

      let nextBooksSnapshot = booksRef.current;
      if (movedSuccessIds.size > 0) {
        nextBooksSnapshot = booksRef.current.filter((b) => !movedSuccessIds.has(b.id));
        booksRef.current = nextBooksSnapshot;
        setBooks(nextBooksSnapshot);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of movedSuccessIds) next.delete(id);
          return next;
        });
      }

      let nextDraftsSnapshot = draftsRef.current;
      if (exportedSuccessIds.size > 0) {
        const exportedAt = new Date().toISOString();
        const updatedDrafts: Record<string, BookDraft> = { ...draftsRef.current };
        for (const bookId of exportedSuccessIds) {
          if (movedSuccessIds.has(bookId)) {
            delete updatedDrafts[bookId];
            continue;
          }
          const existingDraft = updatedDrafts[bookId];
          const sourceItem = exportItems.find((item) => item.book.id === bookId);
          const baseDraft =
            existingDraft ??
            sourceItem?.draft ??
            (sourceItem?.book ? createInitialDraft(sourceItem.book) : null);
          if (baseDraft) {
            updatedDrafts[bookId] = markDraftExportedToNas(baseDraft, exportedAt);
          }
        }
        nextDraftsSnapshot = updatedDrafts;
        draftsRef.current = updatedDrafts;
        setDraftsById(updatedDrafts);
      }

      // Refresh persistent "Mi colección" history immediately after export & celebrate for 3s
      if (summary.succeeded > 0) {
        triggerExportSuccessRef.current?.();
        const refreshedHistory = await window.epubPrep.listCollectionHistory();
        setCollectionRecords(refreshedHistory);

        // Prompt 8B: Proactively ask in Nova's cloud if eligible edited & exported books are ready to clear
        const cleanupPlan = previewWorkbenchCleanup({
          books: nextBooksSnapshot,
          draftsById: nextDraftsSnapshot,
        });
        if (cleanupPlan.completedToClear.length > 0) {
          promptProactiveWorkbenchCleanupRef.current?.(cleanupPlan);
        }
      }
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Error inesperado al ejecutar el lote de exportación.';
      setExportSummary({
        total: exportItems.length,
        succeeded: 0,
        failed: exportItems.length,
        results: exportItems.map(({ book }) => ({
          bookId: book.id,
          sourcePath: book.filePath,
          ok: false,
          stage: 'error',
          error: msg,
        })),
      });
    } finally {
      setIsExporting(false);
    }
  }, [exportItems]);

  const handleCloseExportModal = useCallback(() => {
    if (isExporting) return;
    setExportItems(null);
    setExportProgressById({});
    setExportSummary(null);
  }, [isExporting]);

  const handleRemoveBook = useCallback((id: string) => {
    setBooks((prev) => prev.filter((book) => book.id !== id));
    setDraftsById((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setProposalsById((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const handleClearAll = useCallback(() => {
    setBooks([]);
    setDraftsById({});
    setProposalsById({});
    setSelectedIds(new Set());
    setBlockSortModes({});
    setCompletenessByBlockId({});
    setAvailabilityByBookId({});
    setActiveMissingBlock(null);
    setErrors([]);
    setNotice(null);
    setSearchQuery('');
  }, []);

  const missingCountsByBlockId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [blockId, result] of Object.entries(completenessByBlockId)) {
      counts[blockId] = result.missingBooks.length;
    }
    return counts;
  }, [completenessByBlockId]);

  const duplicatesById = useMemo(
    () => detectDuplicateBooks(books, draftsById, proposalsById),
    [books, draftsById, proposalsById]
  );

  const duplicateGroupCount = useMemo(() => {
    const groups = new Set<string>();
    for (const info of Object.values(duplicatesById)) {
      groups.add(info.groupKey);
    }
    return groups.size;
  }, [duplicatesById]);

  const handleAutoOptimize = useCallback(
    async (scope: 'all' | 'series', seriesName?: string) => {
      if (booksRef.current.length === 0 || isOptimizing) return;
      setIsOptimizing(true);
      try {
        if (window.epubPrep) {
          const result = await window.epubPrep.autoOptimizeBooks({
            books: booksRef.current,
            draftsById: draftsRef.current,
            proposalsById: proposalsRef.current,
            scope,
            seriesName,
            useAiIfConfigured: true,
          });
          if (result.orderedBookIds.length > 0) {
            const byId = new Map(booksRef.current.map((b) => [b.id, b]));
            const reordered = result.orderedBookIds
              .map((id) => byId.get(id))
              .filter((b): b is EpubBook => Boolean(b));
            for (const b of booksRef.current) {
              if (!result.orderedBookIds.includes(b.id)) reordered.push(b);
            }
            setBooks(reordered);
          }
          setDraftsById(result.updatedDraftsById);
          setNotice(result.summary);
        } else {
          const organized = autoOrganizeBooksAndDrafts(
            booksRef.current,
            draftsRef.current,
            proposalsRef.current,
            blockSortModesRef.current
          );
          setBooks(organized.orderedBooks);
          setDraftsById(organized.draftsById);
          setNotice(
            scope === 'series' && seriesName
              ? `Bloque «${seriesName}» reorganizado localmente (la evaluación completa de portadas HD y respaldo IA se ejecuta en Electron).`
              : 'Lista reorganizada localmente por sagas (la evaluación completa de portadas HD y respaldo IA se ejecuta en Electron).'
          );
        }
      } catch (error) {
        setNotice(
          error instanceof Error
            ? `No se pudo auto-optimizar: ${error.message}`
            : 'No se pudo completar la auto-optimización.'
        );
      } finally {
        setIsOptimizing(false);
      }
    },
    [isOptimizing]
  );

  const [discardedBookIds, setDiscardedBookIds] = useState<string[]>([]);

  const handleApplyAssistantActions = useCallback((actions: AiAppliedToolAction[]) => {
    let appliedCount = 0;
    let lastSummary = '';

    for (const action of actions) {
      const discardSet = new Set(action.discardedBookIds ?? []);

      if (discardSet.size > 0) {
        setDiscardedBookIds((prev) => Array.from(new Set([...prev, ...discardSet])));
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of discardSet) next.delete(id);
          return next;
        });
        setProposalsById((prev) => {
          const next = { ...prev };
          for (const id of discardSet) delete next[id];
          return next;
        });
      }

      if ((action.orderedBookIds && action.orderedBookIds.length > 0) || discardSet.size > 0) {
        setBooks((prev) => {
          const remaining = prev.filter((b) => !discardSet.has(b.id));
          if (!action.orderedBookIds || action.orderedBookIds.length === 0) {
            return remaining;
          }
          const byId = new Map(remaining.map((b) => [b.id, b]));
          const next = action.orderedBookIds
            .filter((id) => !discardSet.has(id))
            .map((id) => byId.get(id))
            .filter((b): b is EpubBook => Boolean(b));
          const placed = new Set(next.map((b) => b.id));
          for (const b of remaining) {
            if (!placed.has(b.id)) next.push(b);
          }
          return next;
        });
      }

      if (action.updatedDraftsById || discardSet.size > 0) {
        setDraftsById((prev) => {
          const next = { ...prev };
          if (action.updatedDraftsById) {
            for (const [bookId, updatedDraft] of Object.entries(action.updatedDraftsById)) {
              if (!discardSet.has(bookId)) {
                next[bookId] = updatedDraft;
              }
            }
          }
          for (const id of discardSet) {
            delete next[id];
          }
          return next;
        });
        appliedCount += 1;
        lastSummary = action.summary;
      }

      if (action.metadataUpdates && action.metadataUpdates.length > 0) {
        setDraftsById((prev) => {
          const next = { ...prev };
          for (const upd of action.metadataUpdates!) {
            const current = next[upd.bookId];
            if (!current || discardSet.has(upd.bookId)) continue;
            next[upd.bookId] = {
              ...current,
              ...(typeof upd.title === 'string' ? { title: upd.title } : {}),
              ...(typeof upd.author === 'string' ? { author: upd.author } : {}),
              ...(typeof upd.series === 'string' ? { series: upd.series } : {}),
              ...(typeof upd.seriesIndex === 'string' ? { seriesIndex: upd.seriesIndex } : {}),
            };
          }
          return next;
        });
        appliedCount += 1;
        lastSummary = action.summary;
      }

      if (action.coverSelections && action.coverSelections.length > 0) {
        setDraftsById((prev) => {
          const next = { ...prev };
          for (const item of action.coverSelections!) {
            const current = next[item.bookId];
            if (!current || discardSet.has(item.bookId)) continue;
            next[item.bookId] = applySelectedCover(current, item.cover);
          }
          return next;
        });
        appliedCount += 1;
        lastSummary = action.summary;
      }

      const clearedSet = new Set(action.clearedCompletedBookIds ?? []);
      if (clearedSet.size > 0) {
        setBooks((prev) => prev.filter((b) => !clearedSet.has(b.id)));
        setDraftsById((prev) => {
          const next = { ...prev };
          for (const id of clearedSet) delete next[id];
          return next;
        });
        setProposalsById((prev) => {
          const next = { ...prev };
          for (const id of clearedSet) delete next[id];
          return next;
        });
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of clearedSet) next.delete(id);
          return next;
        });
        triggerExportSuccessRef.current?.();
        appliedCount += 1;
        lastSummary = action.summary;
      }
    }

    if (appliedCount > 0 && lastSummary) {
      setNotice(`Asistente IA: ${lastSummary}`);
    }
  }, []);

  const handleConfirmDiscardDuplicates = useCallback((discardIds: string[]) => {
    const discardSet = new Set(discardIds);
    setDiscardedBookIds((prev) => Array.from(new Set([...prev, ...discardIds])));
    setBooks((prev) => prev.filter((b) => !discardSet.has(b.id)));
    setDraftsById((prev) => {
      const next = { ...prev };
      for (const id of discardSet) delete next[id];
      return next;
    });
    setProposalsById((prev) => {
      const next = { ...prev };
      for (const id of discardSet) delete next[id];
      return next;
    });
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of discardSet) next.delete(id);
      return next;
    });
    setNotice(
      discardIds.length === 1
        ? 'Se descartó 1 libro duplicado de la sesión actual.'
        : `Se descartaron ${discardIds.length} libros duplicados de la sesión actual.`
    );
  }, []);

  const handleConfirmPrepareNasExport = useCallback(
    (bookIds: string[]) => {
      const discardedSet = new Set(discardedBookIds);
      const idSet = new Set(bookIds.filter((id) => !discardedSet.has(id)));
      const reqs: ExportBookRequest[] = booksRef.current
        .filter((b) => idSet.has(b.id) && !discardedSet.has(b.id))
        .map((book) => {
          const draft = draftsRef.current[book.id];
          return draft ? { book, draft } : null;
        })
        .filter((item): item is ExportBookRequest => item !== null);

      if (reqs.length === 0) {
        setNotice('No se encontraron libros válidos en la sesión para abrir la exportación al NAS.');
        return;
      }

      setExportProgressById({});
      setExportSummary(null);
      setExportItems(reqs);
    },
    [discardedBookIds]
  );

  const assistant = useAssistant({
    books,
    draftsById,
    proposalsById,
    blockSortModes,
    duplicatesById,
    missingCountsByBlockId,
    defaultDestinationPath: settings.nasIngestPath,
    discardedBookIds,
    onApplyToolActions: handleApplyAssistantActions,
    onConfirmDiscardDuplicates: handleConfirmDiscardDuplicates,
    onConfirmPrepareNasExport: handleConfirmPrepareNasExport,
  });

  assistantOpenRef.current = assistant.isOpen;
  triggerExportSuccessRef.current = assistant.triggerExportSuccess;
  promptProactiveWorkbenchCleanupRef.current = assistant.promptProactiveWorkbenchCleanup;

  // Prompt 8B: Books eligible to leave the workbench (edited === true && exportedToNas === true)
  const completedExportedBooks = useMemo(
    () =>
      books.filter(
        (b) =>
          isBookEditedInWorkbench(b, draftsById[b.id]) &&
          draftsById[b.id]?.exportedToNas === true
      ),
    [books, draftsById]
  );

  const handleClearExportedFromWorkbench = useCallback(async () => {
    if (completedExportedBooks.length === 0) return;

    let clearedIds: string[] = [];
    let summaryText = '';

    if (window.epubPrep?.clearCompletedFromWorkbench) {
      const result = await window.epubPrep.clearCompletedFromWorkbench({
        confirmed: true,
        books: booksRef.current,
        draftsById: draftsRef.current,
      });
      if (!result.ok) {
        setNotice(result.summary);
        return;
      }
      clearedIds = result.clearedBookIds;
      summaryText = result.summary;
    } else {
      const plan = previewWorkbenchCleanup({
        books: booksRef.current,
        draftsById: draftsRef.current,
      });
      clearedIds = plan.completedToClear.map((item) => item.bookId);
      const remainingCount = plan.remainingOnWorkbench.length;
      summaryText = `Mesa de trabajo despejada: se retiraron ${clearedIds.length} ${clearedIds.length === 1 ? 'libro completado' : 'libros completados'} (siguen guardados en tu colección y en el NAS) y ${remainingCount} ${remainingCount === 1 ? 'libro pendiente permanece' : 'libros pendientes permanecen'} en la mesa.`;
    }

    if (clearedIds.length === 0) return;

    const clearedSet = new Set(clearedIds);
    setBooks((prev) => prev.filter((b) => !clearedSet.has(b.id)));
    setDraftsById((prev) => {
      const next = { ...prev };
      for (const id of clearedSet) delete next[id];
      return next;
    });
    setProposalsById((prev) => {
      const next = { ...prev };
      for (const id of clearedSet) delete next[id];
      return next;
    });
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of clearedSet) next.delete(id);
      return next;
    });

    assistant.triggerExportSuccess();
    setNotice(summaryText);
  }, [assistant, completedExportedBooks.length, settings.nasIngestPath]);

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return books;
    return books.filter((book) => {
      const draft = draftsById[book.id];
      return (
        (draft?.title || book.title).toLowerCase().includes(q) ||
        (draft?.author || book.authorDisplay).toLowerCase().includes(q) ||
        (draft?.series || book.series || '').toLowerCase().includes(q) ||
        book.fileName.toLowerCase().includes(q) ||
        (draft?.language || book.language).toLowerCase().includes(q)
      );
    });
  }, [books, draftsById, searchQuery]);

  const stats = useMemo(() => {
    const withCover = books.filter((b) => Boolean(draftsById[b.id]?.selectedCover || b.cover)).length;
    const withSeries = books.filter((b) => Boolean((draftsById[b.id]?.series ?? b.series)?.trim())).length;
    const approvedCount = books.filter((b) => draftsById[b.id]?.approved).length;
    return {
      total: books.length,
      withCover,
      withSeries,
      approvedCount,
    };
  }, [books, draftsById]);

  const coverPickerBook = coverPickerBookId
    ? books.find((b) => b.id === coverPickerBookId) ?? null
    : null;

  return (
    <div className="book-canvas min-h-screen text-[#1E1B18] transition-colors dark:text-[#EDE8DF]">
      {/* Hidden browser fallback inputs when running outside Electron */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".epub,application/epub+zip"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleBrowserFileInput(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        onChange={(e) => {
          void handleBrowserFileInput(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Full-window drag overlay */}
      {isDragActive && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#14110E]/70 p-6 backdrop-blur-[2px]"
          aria-live="polite"
        >
          <div className="book-paper flex max-w-lg flex-col items-center rounded-xl border-2 border-dashed border-[#1F4E43] px-10 py-12 text-center dark:border-[#4E9A84]">
            <Upload className="h-10 w-10 text-[#1F4E43] dark:text-[#5AB39C]" />
            <h2 className="mt-4 text-xl font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
              Suelta tus archivos EPUB o carpetas
            </h2>
            <p className="mt-2 text-sm text-[#635A4F] dark:text-[#A89E90]">
              Se escanearán automáticamente todas las subcarpetas para extraer metadatos y portadas.
            </p>
          </div>
        </div>
      )}

      {/* Top Bar */}
      <header className="book-paper sticky top-0 z-30 border-b border-[#DDD4C5] backdrop-blur-sm dark:border-[#332D27]">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-6 px-6">
          <div className="flex items-center gap-6 shrink-0">
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="font-display text-xl font-bold tracking-tight text-[#1E1B18] dark:text-[#F2EDE4] whitespace-nowrap">
                EpubPrep
              </span>
              <span className="font-mono text-[11px] text-[#7D7264] dark:text-[#968D80] tabular-nums">
                v{appVersion}
              </span>
            </div>

            <nav aria-label="Navegación principal" className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setActiveTab('editor')}
                aria-current={activeTab === 'editor' ? 'page' : undefined}
                className={`relative px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  activeTab === 'editor'
                    ? 'text-[#1F4E43] dark:text-[#6EC5AD]'
                    : 'text-[#6B6155] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:text-[#F0EBE1]'
                }`}
              >
                Mesa de edición{books.length > 0 ? ` (${books.length})` : ''}
                {activeTab === 'editor' && (
                  <span className="absolute inset-x-3 -bottom-[11px] h-0.5 bg-[#1F4E43] dark:bg-[#6EC5AD]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('collection')}
                aria-current={activeTab === 'collection' ? 'page' : undefined}
                className={`relative px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  activeTab === 'collection'
                    ? 'text-[#1F4E43] dark:text-[#6EC5AD]'
                    : 'text-[#6B6155] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:text-[#F0EBE1]'
                }`}
              >
                Mi colección{collectionRecords.length > 0 ? ` (${collectionRecords.length})` : ''}
                {activeTab === 'collection' && (
                  <span className="absolute inset-x-3 -bottom-[11px] h-0.5 bg-[#1F4E43] dark:bg-[#6EC5AD]" />
                )}
              </button>
            </nav>
          </div>

          <div className="hidden xl:flex items-center gap-2 text-xs text-[#6B6155] dark:text-[#A39A8C] tabular-nums">
            {activeTab === 'editor' && stats.total > 0 ? (
              <>
                <span>{stats.withCover} con portada</span>
                <span aria-hidden="true">·</span>
                <span>{stats.withSeries} en serie</span>
                {stats.approvedCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[#1F4E43] dark:text-[#5AB39C]">
                      {stats.approvedCount} {stats.approvedCount === 1 ? 'aprobado' : 'aprobados'}
                    </span>
                  </>
                )}
              </>
            ) : settings.watchDownloadsEnabled && settings.watchDownloadsDir ? (
              <span>Vigilancia de Descargas activa</span>
            ) : (
              <span>Preparación segura de EPUB para Calibre-Web y Kobo</span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleSelectFiles()}
              disabled={isLoading || isNormalizing || isExporting}
              className="inline-flex items-center gap-2 rounded-lg bg-[#1F4E43] px-3.5 py-2 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] disabled:opacity-60 dark:bg-[#2A6859] dark:text-[#F6F2EA] dark:hover:bg-[#337B6A] dark:focus-visible:outline-[#5AB39C] whitespace-nowrap shrink-0"
            >
              <FilePlus2 className="h-4 w-4" />
              Añadir EPUB
            </button>

            <button
              type="button"
              onClick={() => void handleSelectFolder()}
              disabled={isLoading || isNormalizing || isExporting}
              className="inline-flex items-center gap-2 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3.5 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] disabled:opacity-60 dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] dark:focus-visible:outline-[#5AB39C] whitespace-nowrap shrink-0"
            >
              <FolderOpen className="h-4 w-4" />
              Abrir carpeta
            </button>

            <button
              type="button"
              onClick={() => void handleCheckForUpdates()}
              disabled={
                isExporting ||
                updateState.stage === 'checking' ||
                updateState.stage === 'downloading' ||
                updateState.stage === 'installing'
              }
              aria-label="Buscar actualizaciones en GitHub"
              title="Buscar actualizaciones en GitHub"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#D4CBB9] bg-[#F6F1E7] text-[#5C5347] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] disabled:opacity-60 dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#C4BBB0] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1] shrink-0"
            >
              <RefreshCw
                className={`h-4 w-4 ${
                  updateState.stage === 'checking' ||
                  updateState.stage === 'downloading' ||
                  updateState.stage === 'installing'
                    ? 'animate-spin text-[#1F4E43] dark:text-[#6EC5AD]'
                    : ''
                }`}
              />
            </button>

            <button
              type="button"
              onClick={() => {
                setSettingsInitialTab('paths');
                setIsSettingsOpen(true);
              }}
              disabled={isExporting}
              aria-label="Abrir configuración"
              title="Configuración NAS, diccionario SQLite y fuentes de búsqueda"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4CBB9] bg-[#F6F1E7] px-3 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] disabled:opacity-60 dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap shrink-0"
            >
              <Settings className="h-4 w-4" />
              Ajustes
            </button>

            <button
              type="button"
              onClick={handleToggleTheme}
              aria-label={theme === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
              title={theme === 'dark' ? 'Tema claro (papel)' : 'Tema oscuro (tela)'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#D4CBB9] bg-[#F6F1E7] text-[#5C5347] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#C4BBB0] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1] shrink-0"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content — generous bottom clearance so the fixed mascot never covers rows or buttons */}
      <main className="mx-auto max-w-[1440px] space-y-5 px-6 pt-6 pb-36">
        {notice && (
          <div
            role="status"
            className="flex items-start justify-between gap-4 rounded-lg border border-[#C6D8D2] bg-[#F2F7F5] px-4 py-3 text-sm text-[#1D433A] dark:border-[#2C4F45] dark:bg-[#192824] dark:text-[#CBE7DD]"
          >
            <div className="flex items-start gap-3">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#1F4E43] dark:text-[#5AB39C]" />
              <p className="text-xs leading-relaxed">{notice}</p>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Cerrar aviso"
              className="rounded p-1 text-[#1F4E43] transition-colors hover:bg-[#E1EEE9] dark:text-[#7ACBB6] dark:hover:bg-[#223933]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {errors.length > 0 && (
          <div
            role="alert"
            className="flex items-start justify-between gap-4 rounded-lg border border-[#D9B6B1] bg-[#FBF2F0] px-4 py-3 text-sm text-[#7A2722] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#9B2C25] dark:text-[#E5847D]" />
              <div className="space-y-1">
                <p className="font-medium">
                  No se pudieron procesar {errors.length}{' '}
                  {errors.length === 1 ? 'elemento' : 'elementos'}
                </p>
                <ul className="space-y-0.5 text-xs text-[#8C342E] dark:text-[#E3A9A4]">
                  {errors.slice(0, 4).map((err, idx) => (
                    <li key={`${err.filePath}-${idx}`}>
                      <span className="font-mono font-medium">{err.fileName}</span>: {err.message}
                    </li>
                  ))}
                  {errors.length > 4 && <li>… y {errors.length - 4} más.</li>}
                </ul>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setErrors([])}
              aria-label="Cerrar aviso de errores"
              className="rounded p-1 text-[#8C342E] transition-colors hover:bg-[#F3DFDC] dark:text-[#E3A9A4] dark:hover:bg-[#3E2220]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {activeTab === 'collection' ? (
          <CollectionView
            records={collectionRecords}
            viewMode={settings.collectionViewMode ?? 'rows'}
            onChangeViewMode={(nextMode) => {
              void handleSaveSettings({ collectionViewMode: nextMode });
            }}
            onDeleteEntry={handleDeleteCollectionEntry}
            onGoToEditor={() => setActiveTab('editor')}
          />
        ) : books.length === 0 && !isLoading ? (
          <section
            aria-label="Zona de carga de archivos EPUB"
            className="book-paper flex min-h-[520px] flex-col items-center justify-center rounded-xl border border-dashed border-[#C7BCA9] px-8 py-16 text-center transition-colors dark:border-[#433C34]"
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-[#D5CCBC] bg-[#F2ECE0] text-[#1F4E43] dark:border-[#3A342C] dark:bg-[#27231E] dark:text-[#5AB39C]">
              <Upload className="h-7 w-7" />
            </div>

            <h1 className="mt-6 max-w-xl text-balance text-2xl font-semibold tracking-tight text-[#1E1B18] dark:text-[#F2EDE4]">
              Arrastra archivos .epub o carpetas completas aquí
            </h1>

            <p className="mt-2.5 max-w-lg text-sm leading-relaxed text-[#635A4F] dark:text-[#A89E90]">
              EpubPrep detecta automáticamente tus descargas de EPUB, separa las sagas en bloques
              ordenados listos para revisión, busca portadas y sinopsis en español y guarda tu
              historial en Mi colección al enviarlos al NAS.
            </p>

            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => void handleSelectFiles()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#1F4E43] px-5 py-2.5 text-sm font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] dark:bg-[#2A6859] dark:text-[#F6F2EA] dark:hover:bg-[#337B6A] dark:focus-visible:outline-[#5AB39C] whitespace-nowrap"
              >
                <FilePlus2 className="h-4 w-4" />
                Seleccionar archivos .epub
              </button>

              <button
                type="button"
                onClick={() => void handleSelectFolder()}
                className="inline-flex items-center gap-2 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-5 py-2.5 text-sm font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] dark:focus-visible:outline-[#5AB39C] whitespace-nowrap"
              >
                <FolderOpen className="h-4 w-4" />
                Seleccionar carpeta
              </button>

              {window.epubPrep && settings.watchDownloadsDir && (
                <button
                  type="button"
                  onClick={() => void handleScanDownloadsNow()}
                  className="inline-flex items-center gap-2 rounded-lg border border-[#1F4E43] bg-[#EAF2EF] px-4 py-2.5 text-sm font-medium text-[#1F4E43] transition-colors hover:bg-[#DCEAE4] dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD] dark:hover:bg-[#223B34] whitespace-nowrap"
                >
                  <Download className="h-4 w-4" />
                  Escanear Descargas
                </button>
              )}

              <button
                type="button"
                onClick={() => assistant.setIsOpen((prev) => !prev)}
                className="inline-flex items-center gap-2 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-4 py-2.5 text-sm font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
              >
                <Bot className="h-4 w-4 text-[#1F4E43] dark:text-[#6EC5AD]" />
                Asistente IA
              </button>
            </div>

            <p className="mt-8 text-xs text-[#756A5C] dark:text-[#968D80]">
              Detección en Descargas · Bloques automáticos por saga · Respaldo local y envío verificado al NAS
            </p>
          </section>
        ) : (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-1 flex-wrap items-center gap-2.5">
                <div className="relative w-full max-w-xs">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#857A6C] dark:text-[#8E8477]" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filtrar por título, autor, serie o archivo…"
                    className="book-paper w-full rounded-lg border border-[#D4CBB9] py-2 pl-9 pr-3 text-sm text-[#1E1B18] placeholder:text-[#8E8375] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:placeholder:text-[#7E7569] dark:focus:border-[#5AB39C] dark:focus:ring-[#5AB39C]/20"
                  />
                </div>

                {/* Grouped Saga Blocks vs Flat List switch */}
                <div className="inline-flex rounded-lg border border-[#D4CBB9] bg-[#F2ECE0] p-0.5 dark:border-[#3B342C] dark:bg-[#1B1815]">
                  <button
                    type="button"
                    onClick={() => setViewMode('grouped')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      viewMode === 'grouped'
                        ? 'bg-[#FBF8F1] text-[#1F4E43] shadow-xs dark:bg-[#2B2621] dark:text-[#6EC5AD]'
                        : 'text-[#6B6155] hover:text-[#1E1B18] dark:text-[#A09688] dark:hover:text-[#F0EBE1]'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    Por sagas
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('flat')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      viewMode === 'flat'
                        ? 'bg-[#FBF8F1] text-[#1F4E43] shadow-xs dark:bg-[#2B2621] dark:text-[#6EC5AD]'
                        : 'text-[#6B6155] hover:text-[#1E1B18] dark:text-[#A09688] dark:hover:text-[#F0EBE1]'
                    }`}
                  >
                    <List className="h-3.5 w-3.5" />
                    Lista plana
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleNormalizeBooks()}
                  disabled={isNormalizing || isOptimizing || isExporting || books.length === 0}
                  className="inline-flex items-center gap-2 rounded-lg border border-[#1F4E43] bg-[#EAF2EF] px-3.5 py-2 text-xs font-medium text-[#1F4E43] transition-colors hover:bg-[#DCEAE4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] disabled:opacity-60 dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD] dark:hover:bg-[#223B34] whitespace-nowrap shrink-0"
                >
                  {isNormalizing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ScanSearch className="h-4 w-4" />
                  )}
                  {isNormalizing ? 'Buscando y normalizando…' : 'Buscar y normalizar'}
                </button>

                <button
                  type="button"
                  onClick={() => void handleAutoOptimize('all')}
                  disabled={isOptimizing || isNormalizing || isExporting || books.length === 0}
                  title="Ordenar sagas sin inventar orden alfabético, limpiar mayúsculas en español y elegir las mejores portadas HD"
                  className="inline-flex items-center gap-2 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3.5 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] disabled:opacity-60 dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap shrink-0"
                >
                  {isOptimizing ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#1F4E43] dark:text-[#6EC5AD]" />
                  ) : (
                    <Wand2 className="h-4 w-4 text-[#1F4E43] dark:text-[#6EC5AD]" />
                  )}
                  {isOptimizing ? 'Optimizando…' : 'Auto-ordenar y mejores portadas'}
                </button>

                <button
                  type="button"
                  onClick={() => assistant.setIsOpen((prev) => !prev)}
                  disabled={isExporting}
                  title={
                    assistant.mode === 'librarian'
                      ? 'Abrir Bibliotecario IA y sugerencias proactivas'
                      : `Abrir ${assistant.aiSettings.assistantName} (modo Asistente Personal)`
                  }
                  className="inline-flex items-center gap-2 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3.5 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] disabled:opacity-60 dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap shrink-0 tabular-nums"
                >
                  <Bot className="h-4 w-4 text-[#1F4E43] dark:text-[#6EC5AD]" />
                  <span>Asistente IA</span>
                  {assistant.proactiveSuggestions.length > 0 && (
                    <span className="rounded bg-[#9A5B13] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[#FAF7F0] dark:bg-[#B06C1E]">
                      {assistant.proactiveSuggestions.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleOpenExportModal}
                  disabled={isNormalizing || isOptimizing || isExporting || exportTargetBooks.list.length === 0}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#1F4E43] px-3.5 py-2 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] disabled:opacity-50 dark:bg-[#2A6859] dark:text-[#F6F2EA] dark:hover:bg-[#337B6A] whitespace-nowrap shrink-0 tabular-nums"
                >
                  <HardDriveUpload className="h-4 w-4" />
                  {exportTargetBooks.list.length > 0
                    ? exportTargetBooks.mode === 'approved'
                      ? `Exportar aprobados al NAS (${exportTargetBooks.list.length})`
                      : `Exportar seleccionados al NAS (${exportTargetBooks.list.length})`
                    : 'Exportar al NAS'}
                </button>

                <button
                  type="button"
                  onClick={() => void handleClearExportedFromWorkbench()}
                  disabled={
                    isNormalizing ||
                    isOptimizing ||
                    isExporting ||
                    completedExportedBooks.length === 0
                  }
                  data-testid="clear-exported-workbench-btn"
                  title="Retirar de la mesa los libros que ya fueron editados y exportados al NAS (permanecen guardados en tu colección y en el NAS)"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#B8D2C8] bg-[#EAF2EF] px-3 py-2 text-xs font-medium text-[#1F4E43] transition-colors hover:bg-[#DCEAE4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F4E43] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#305A4D] dark:bg-[#192B26] dark:text-[#6EC5AD] dark:hover:bg-[#223B34] whitespace-nowrap shrink-0 tabular-nums"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>
                    Limpiar exportados
                    {completedExportedBooks.length > 0 ? ` (${completedExportedBooks.length})` : ''}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-3 text-xs text-[#6B6155] dark:text-[#A39A8C]">
                {window.epubPrep && settings.watchDownloadsDir && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleScanDownloadsNow()}
                      disabled={isLoading || isNormalizing || isExporting}
                      className="inline-flex items-center gap-1 font-medium text-[#1F4E43] hover:underline disabled:opacity-50 dark:text-[#6EC5AD] whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Escanear Descargas
                    </button>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span className="tabular-nums whitespace-nowrap">
                  Mostrando {filteredBooks.length} de {books.length}
                </span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={handleClearAll}
                  disabled={isNormalizing || isExporting}
                  className="font-medium text-[#544B41] transition-colors hover:text-[#8E2A2A] focus-visible:outline-2 focus-visible:outline-[#1F4E43] disabled:opacity-50 dark:text-[#C4BBB0] dark:hover:text-red-400 whitespace-nowrap"
                >
                  Limpiar lista
                </button>
              </div>
            </div>

            {duplicateGroupCount > 0 && (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-lg border border-[#E2BE88] bg-[#FDF5E7] px-4 py-2.5 text-xs text-[#8A4B0F] dark:border-[#63431B] dark:bg-[#2C2012] dark:text-[#F0C178]"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p className="leading-relaxed">
                  <span className="font-semibold">
                    {duplicateGroupCount === 1
                      ? 'Se detectó 1 libro posiblemente duplicado'
                      : `Se detectaron ${duplicateGroupCount} títulos posiblemente duplicados`}
                  </span>{' '}
                  en la sesión (incluyendo copias repartidas en bloques distintos). Compara la
                  resolución de portada y el peso del archivo en las filas marcadas antes de
                  exportar al NAS.
                </p>
              </div>
            )}

            <BookTable
              books={filteredBooks}
              draftsById={draftsById}
              proposalsById={proposalsById}
              selectedIds={selectedIds}
              canonicalAuthors={canonicalAuthors}
              canonicalSeries={canonicalSeries}
              isLoading={isLoading}
              isNormalizing={isNormalizing}
              isOptimizing={isOptimizing}
              viewMode={viewMode}
              blockSortModes={blockSortModes}
              duplicatesById={duplicatesById}
              missingCountsByBlockId={missingCountsByBlockId}
              onToggleSelect={handleToggleSelect}
              onToggleSelectAllVisible={handleToggleSelectAllVisible}
              onSelectBlock={handleSelectBlock}
              onApproveBlock={handleApproveBlock}
              onChangeBlockSortMode={handleChangeBlockSortMode}
              onRenumberBlock={handleRenumberBlock}
              onUnifyBlockSeries={handleUnifyBlockSeries}
              onOpenMissingBooks={handleOpenMissingBooks}
              onAutoOptimizeBlock={(seriesName) => void handleAutoOptimize('series', seriesName)}
              onClearSelection={handleClearSelection}
              onUpdateField={handleUpdateField}
              onAcceptSuggestion={handleAcceptSuggestion}
              onAcceptAllSuggestionsForBook={handleAcceptAllSuggestionsForBook}
              onAcceptAllSuggestionsForSelected={handleAcceptAllSuggestionsForSelected}
              onRevertField={handleRevertField}
              onRevertBook={handleRevertBook}
              onToggleApproved={handleToggleApproved}
              onApplyBulk={handleApplyBulk}
              onAssignSequence={handleAssignSequence}
              onReorderBooks={handleReorderBooks}
              onOpenCoverPicker={(bookId) => setCoverPickerBookId(bookId)}
              onRemoveBook={handleRemoveBook}
            />
          </section>
        )}
      </main>

      {/* CoverPicker Modal */}
      {coverPickerBook && draftsById[coverPickerBook.id] && (
        <CoverPicker
          book={coverPickerBook}
          currentSelection={draftsById[coverPickerBook.id].selectedCover}
          proposal={proposalsById[coverPickerBook.id]}
          onConfirm={handleConfirmCover}
          onClose={() => setCoverPickerBookId(null)}
        />
      )}

      {/* Missing Books & Availability Finder Modal */}
      {activeMissingBlock && (
        <MissingBooksPanel
          seriesName={activeMissingBlock.title}
          completeness={completenessByBlockId[activeMissingBlock.id] ?? null}
          isCheckingSeries={isCheckingMissingSeries}
          seriesError={missingSeriesError}
          availabilityByBookId={availabilityByBookId}
          loadingAvailabilityIds={loadingAvailabilityIds}
          onRecheckSeries={() => void runSeriesCompletenessCheck(activeMissingBlock)}
          onFindAvailability={(book, forceRefresh) =>
            void handleFindAvailability(book, forceRefresh)
          }
          onOpenSourceUrl={handleOpenSourceUrl}
          onOpenSourceSettings={() => {
            setActiveMissingBlock(null);
            setSettingsInitialTab('sources');
            setIsSettingsOpen(true);
          }}
          onClose={() => setActiveMissingBlock(null)}
        />
      )}

      {/* Settings Modal */}
      {isSettingsOpen && (
        <SettingsModal
          settings={settings}
          canonicalAuthors={canonicalAuthors}
          canonicalSeries={canonicalSeries}
          searchSources={searchSources}
          aiSettings={assistant.aiSettings}
          mascotPrefs={assistant.mascotPrefs}
          localLibraryAccess={assistant.localLibraryAccess}
          duplicateQuarantineConfig={assistant.duplicateQuarantineConfig}
          initialTab={settingsInitialTab}
          onSaveSettings={handleSaveSettings}
          onUpsertAuthorAlias={handleUpsertAuthorAlias}
          onDeleteAuthorAlias={handleDeleteAuthorAlias}
          onUpsertSeriesAlias={handleUpsertSeriesAlias}
          onDeleteSeriesAlias={handleDeleteSeriesAlias}
          onUpsertSearchSource={handleUpsertSearchSource}
          onDeleteSearchSource={handleDeleteSearchSource}
          onSaveAiSettings={assistant.saveAiSettings}
          onTestAiConnection={assistant.testConnection}
          onSaveMascotPrefs={assistant.saveMascotPrefs}
          onPickMascotOverride={assistant.pickMascotOverride}
          onResetMascotOverrides={assistant.resetMascotOverrides}
          onSaveLocalLibraryAccess={assistant.saveLocalLibraryAccess}
          onPickLocalLibraryTarget={assistant.pickLocalLibraryTarget}
          onRevokeLocalLibraryAccess={assistant.revokeLocalLibraryAccess}
          onSaveDuplicateQuarantineConfig={assistant.saveDuplicateQuarantineConfig}
          onPickDuplicateBaseDir={assistant.pickDuplicateBaseDir}
          onClose={() => setIsSettingsOpen(false)}
        />
      )}

      {/* Prompt 5, 6 & 7: Floating Context Cloud & Animated Worm Mascot */}
      <AssistantCloud
        isOpen={assistant.isOpen}
        mode={assistant.mode}
        mascotState={assistant.mascotState}
        mascotVisible={assistant.mascotPrefs.visible}
        mascotSize={assistant.mascotPrefs.size}
        aiSettings={assistant.aiSettings}
        isConfigured={assistant.isConfigured}
        messages={assistant.messages}
        isThinking={assistant.isThinking}
        toolProgressMessage={assistant.toolProgressMessage}
        lastError={assistant.lastError}
        proactiveSuggestions={assistant.proactiveSuggestions}
        localLibraryAccess={assistant.localLibraryAccess}
        duplicateQuarantineConfig={assistant.duplicateQuarantineConfig}
        onSendMessage={(msg) => void assistant.sendMessage(msg)}
        onRunAutoOptimize={() => void handleAutoOptimize('all')}
        onConfirmAction={assistant.confirmPendingAction}
        onConfirmSeriesCleanup={(messageId, confirmation, options) =>
          void assistant.confirmSeriesCleanupAction(messageId, confirmation, options)
        }
        onCancelAction={assistant.cancelPendingAction}
        onPickLocalLibraryTarget={assistant.pickLocalLibraryTarget}
        onResolveLibraryAccessPrompt={(messageId, prompt, decision) =>
          void assistant.resolveLibraryAccessPrompt(messageId, prompt, decision)
        }
        onPickDuplicateBaseDir={assistant.pickDuplicateBaseDir}
        onOpenLocalFolder={(folderPath) => void assistant.openLocalFolderPath(folderPath)}
        onOpenHttpsUrl={(url) => void assistant.openExternalHttpsUrl(url)}
        onDismissError={assistant.dismissError}
        onResetChat={() => void assistant.resetChat()}
        onOpenAiSettings={() => {
          assistant.setIsOpen(false);
          setSettingsInitialTab('ai');
          setIsSettingsOpen(true);
        }}
        onClose={() => assistant.setIsOpen(false)}
      />

      <AssistantMascot
        state={assistant.mascotState}
        assistantName={assistant.aiSettings.assistantName}
        visible={assistant.mascotPrefs.visible}
        backgroundMode={assistant.mascotPrefs.backgroundMode}
        size={assistant.mascotPrefs.size}
        customOverrides={assistant.mascotPrefs.customOverrides}
        isCloudOpen={assistant.isOpen}
        proactiveCount={assistant.proactiveSuggestions.length}
        onToggleCloud={() => assistant.setIsOpen((prev) => !prev)}
      />

      {/* Step 4: Batch Export & NAS Transfer Modal */}
      {exportItems && (
        <ExportModal
          items={exportItems}
          settings={settings}
          isExporting={isExporting}
          progressByBookId={exportProgressById}
          summary={exportSummary}
          onStartExport={() => void handleStartExport()}
          onClose={handleCloseExportModal}
        />
      )}

      {/* Step 5: Automatic GitHub Updates Popup, Live Progress & Post-Update Confirmation */}
      <UpdateModal
        updateState={updateState}
        dismissedAvailableVersion={dismissedAvailableVersion}
        justUpdatedInfo={justUpdatedInfo}
        onAcceptUpdate={() => void handleAcceptUpdate()}
        onDismissAvailable={() => setDismissedAvailableVersion(updateState.availableVersion ?? null)}
        onRetryCheck={() => void handleCheckForUpdates()}
        onDismissStatus={() =>
          setUpdateState((prev) => ({
            stage: 'idle',
            currentVersion: prev.currentVersion,
          }))
        }
        onDismissJustUpdated={handleDismissJustUpdated}
      />
    </div>
  );
}
