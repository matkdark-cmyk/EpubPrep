import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  CheckCircle2,
  Database,
  FolderOpen,
  KeyRound,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  MASCOT_SIZE_PX,
  MASCOT_STATE_CATALOG,
  resolveMascotAsset,
} from '../lib/mascotState.ts';
import { formatRenamePreview } from '../lib/reviewHelpers.ts';
import type {
  AiConnectionTestResult,
  AiProviderType,
  AiSettingsUpdateInput,
  AiSettingsView,
  AppSettings,
  CanonicalAlias,
  DirectoryAccessResult,
  DuplicateDestinationMode,
  DuplicateQuarantineConfig,
  LocalLibraryAccessConfig,
  LocalLibraryPermission,
  MascotBackgroundMode,
  MascotPreferences,
  MascotPreferencesUpdateInput,
  MascotSize,
  MascotState,
  SearchSourceCategory,
  SearchSourceConfig,
  SearchSourceEngine,
  SourceOpenMode,
  TransferMode,
} from '../types/epub.ts';

export type SettingsModalTab = 'paths' | 'dictionary' | 'sources' | 'ai' | 'mascot';

interface SettingsModalProps {
  settings: AppSettings;
  canonicalAuthors: CanonicalAlias[];
  canonicalSeries: CanonicalAlias[];
  searchSources: SearchSourceConfig[];
  aiSettings: AiSettingsView;
  mascotPrefs: MascotPreferences;
  localLibraryAccess?: LocalLibraryAccessConfig;
  duplicateQuarantineConfig?: DuplicateQuarantineConfig;
  initialTab?: SettingsModalTab;
  onSaveSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  onUpsertAuthorAlias: (variant: string, canonical: string) => Promise<void>;
  onDeleteAuthorAlias: (id: number) => Promise<void>;
  onUpsertSeriesAlias: (variant: string, canonical: string) => Promise<void>;
  onDeleteSeriesAlias: (id: number) => Promise<void>;
  onUpsertSearchSource: (source: Omit<SearchSourceConfig, 'updatedAt'>) => Promise<void>;
  onDeleteSearchSource: (id: string) => Promise<void>;
  onSaveAiSettings: (input: AiSettingsUpdateInput) => Promise<AiSettingsView>;
  onTestAiConnection: (override?: AiSettingsUpdateInput) => Promise<AiConnectionTestResult>;
  onSaveMascotPrefs: (partial: MascotPreferencesUpdateInput) => Promise<MascotPreferences>;
  onPickMascotOverride: (state: MascotState) => Promise<MascotPreferences | null>;
  onResetMascotOverrides: (state?: MascotState) => Promise<MascotPreferences>;
  onSaveLocalLibraryAccess?: (partial: {
    libraryPath?: string;
    permission?: LocalLibraryPermission;
  }) => Promise<LocalLibraryAccessConfig>;
  onPickLocalLibraryTarget?: (
    mode?: 'directory' | 'sqlite'
  ) => Promise<LocalLibraryAccessConfig | null>;
  onRevokeLocalLibraryAccess?: () => Promise<LocalLibraryAccessConfig>;
  onSaveDuplicateQuarantineConfig?: (partial: {
    mode?: DuplicateDestinationMode;
    baseDir?: string;
  }) => Promise<DuplicateQuarantineConfig>;
  onPickDuplicateBaseDir?: () => Promise<DuplicateQuarantineConfig | null>;
  onClose: () => void;
}

type DictTab = 'authors' | 'series';

const RENAME_TOKENS = [
  '{author}',
  '{series_part}',
  '{series}',
  '{series_index}',
  '{title}',
];

const PROVIDER_DEFAULTS: Record<AiProviderType, { baseUrl: string; model: string }> = {
  openai_compatible: {
    baseUrl: 'https://opencode.ai/zen/v1',
    model: 'gpt-4o-mini',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
  },
  anthropic: {
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-3-5-sonnet-latest',
  },
};

const OPENAI_COMPAT_PRESETS: Array<{ label: string; baseUrl: string; model: string }> = [
  { label: 'OpenCode Go', baseUrl: 'https://opencode.ai/inference/go/openai/v1', model: 'kimi-k3' },
  { label: 'Ollama local', baseUrl: 'http://localhost:11434/v1', model: 'llama3.1' },
  { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
];

export function SettingsModal({
  settings,
  canonicalAuthors,
  canonicalSeries,
  searchSources,
  aiSettings,
  mascotPrefs,
  localLibraryAccess,
  duplicateQuarantineConfig,
  initialTab = 'paths',
  onSaveSettings,
  onUpsertAuthorAlias,
  onDeleteAuthorAlias,
  onUpsertSeriesAlias,
  onDeleteSeriesAlias,
  onUpsertSearchSource,
  onDeleteSearchSource,
  onSaveAiSettings,
  onTestAiConnection,
  onSaveMascotPrefs,
  onPickMascotOverride,
  onResetMascotOverrides,
  onSaveLocalLibraryAccess,
  onPickLocalLibraryTarget,
  onRevokeLocalLibraryAccess,
  onSaveDuplicateQuarantineConfig,
  onPickDuplicateBaseDir,
  onClose,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsModalTab>(initialTab);
  const [dictTab, setDictTab] = useState<DictTab>('authors');
  const [mascotError, setMascotError] = useState<string | null>(null);
  const [busyMascotState, setBusyMascotState] = useState<MascotState | 'all' | null>(null);

  const [nasIngestPath, setNasIngestPath] = useState(settings.nasIngestPath);
  const [backupDir, setBackupDir] = useState(settings.backupDir);
  const [transferMode, setTransferMode] = useState<TransferMode>(settings.transferMode);
  const [renameTemplate, setRenameTemplate] = useState(settings.renameTemplate);
  const [watchDownloadsEnabled, setWatchDownloadsEnabled] = useState(
    settings.watchDownloadsEnabled
  );
  const [watchDownloadsDir, setWatchDownloadsDir] = useState(settings.watchDownloadsDir);
  const [autoNormalizeDetected, setAutoNormalizeDetected] = useState(
    settings.autoNormalizeDetected
  );

  const [nasCheck, setNasCheck] = useState<DirectoryAccessResult | null>(null);
  const [isTestingNas, setIsTestingNas] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const [newVariant, setNewVariant] = useState('');
  const [newCanonical, setNewCanonical] = useState('');
  const [aliasError, setAliasError] = useState<string | null>(null);
  const [editingAliasId, setEditingAliasId] = useState<number | null>(null);
  const [editingAliasVariant, setEditingAliasVariant] = useState('');
  const [editingAliasCanonical, setEditingAliasCanonical] = useState('');
  const [isSavingAlias, setIsSavingAlias] = useState(false);

  // Editable drafts for search sources + add custom source form
  const [sourceDrafts, setSourceDrafts] = useState<Record<string, SearchSourceConfig>>({});
  const [newSrcName, setNewSrcName] = useState('');
  const [newSrcCategory, setNewSrcCategory] = useState<SearchSourceCategory>('repository');
  const [newSrcEngine, setNewSrcEngine] = useState<SearchSourceEngine>('html_scrape');
  const [newSrcBaseUrl, setNewSrcBaseUrl] = useState('');
  const [newSrcTemplate, setNewSrcTemplate] = useState('');
  const [newSrcOpenMode, setNewSrcOpenMode] = useState<SourceOpenMode>('external');
  const [sourceError, setSourceError] = useState<string | null>(null);

  // AI provider & persona mode state (secrets never prefilled from main)
  const [aiProvider, setAiProvider] = useState<AiProviderType>(aiSettings.provider);
  const [aiBaseUrl, setAiBaseUrl] = useState(aiSettings.baseUrl);
  const [aiModel, setAiModel] = useState(aiSettings.model);
  const [aiApiKeyInput, setAiApiKeyInput] = useState('');
  const [clearAiApiKey, setClearAiApiKey] = useState(false);
  const [assistantName, setAssistantName] = useState(aiSettings.assistantName);
  const [wakePhraseInput, setWakePhraseInput] = useState('');
  const [clearWakePhrase, setClearWakePhrase] = useState(false);
  const [returnLibraryPhrase, setReturnLibraryPhrase] = useState(aiSettings.returnLibraryPhrase);
  const [proactiveSuggestionsEnabled, setProactiveSuggestionsEnabled] = useState(
    aiSettings.proactiveSuggestionsEnabled
  );
  const [isTestingAi, setIsTestingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<AiConnectionTestResult | null>(null);
  const [isSavingAi, setIsSavingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    setAiProvider(aiSettings.provider);
    setAiBaseUrl(aiSettings.baseUrl);
    setAiModel(aiSettings.model);
    setAssistantName(aiSettings.assistantName);
    setReturnLibraryPhrase(aiSettings.returnLibraryPhrase);
    setProactiveSuggestionsEnabled(aiSettings.proactiveSuggestionsEnabled);
  }, [aiSettings]);

  useEffect(() => {
    const map: Record<string, SearchSourceConfig> = {};
    for (const src of searchSources) {
      map[src.id] = src;
    }
    setSourceDrafts(map);
  }, [searchSources]);

  const renamePreview = useMemo(
    () =>
      formatRenamePreview(renameTemplate || '{author} - {series_part}{title}.epub', {
        author: 'Patrick Rothfuss',
        series: 'Crónica del Asesino de Reyes',
        seriesIndex: '1',
        title: 'El nombre del viento',
      }),
    [renameTemplate]
  );

  const handleTestNasAccess = useCallback(async () => {
    setIsTestingNas(true);
    setNasCheck(null);
    try {
      if (window.epubPrep) {
        const result = await window.epubPrep.testDirectoryAccess(nasIngestPath);
        setNasCheck(result);
      } else {
        setNasCheck({
          ok: false,
          exists: false,
          writable: false,
          path: nasIngestPath,
          message:
            'La comprobación de acceso SMB/disco se ejecuta desde la aplicación de escritorio Electron en Windows.',
        });
      }
    } finally {
      setIsTestingNas(false);
    }
  }, [nasIngestPath]);

  const handleBrowseFolder = useCallback(async (target: 'nas' | 'backup' | 'downloads') => {
    if (!window.epubPrep) return;
    const dialogTitle =
      target === 'nas'
        ? 'Seleccionar carpeta ingest del NAS'
        : target === 'backup'
          ? 'Seleccionar carpeta local de respaldos'
          : 'Seleccionar carpeta de Descargas a vigilar';
    const picked = await window.epubPrep.selectDirectoryDialog(dialogTitle);
    if (!picked) return;
    if (target === 'nas') {
      setNasIngestPath(picked);
      setNasCheck(null);
    } else if (target === 'backup') {
      setBackupDir(picked);
    } else {
      setWatchDownloadsDir(picked);
    }
  }, []);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    setSaveMessage(null);
    try {
      await onSaveSettings({
        nasIngestPath: nasIngestPath.trim(),
        backupDir: backupDir.trim(),
        transferMode,
        renameTemplate: renameTemplate.trim() || '{author} - {series_part}{title}.epub',
        watchDownloadsEnabled,
        watchDownloadsDir: watchDownloadsDir.trim(),
        autoNormalizeDetected,
      });
      setSaveMessage('Configuración guardada en SQLite correctamente.');
    } finally {
      setIsSaving(false);
    }
  }, [
    autoNormalizeDetected,
    backupDir,
    nasIngestPath,
    onSaveSettings,
    renameTemplate,
    transferMode,
    watchDownloadsDir,
    watchDownloadsEnabled,
  ]);

  const handleAddAlias = useCallback(async () => {
    setAliasError(null);
    const v = newVariant.trim();
    const c = newCanonical.trim();
    if (!v || !c) {
      setAliasError('Completa tanto la variante como el nombre canónico.');
      return;
    }
    try {
      if (dictTab === 'authors') {
        await onUpsertAuthorAlias(v, c);
      } else {
        await onUpsertSeriesAlias(v, c);
      }
      setNewVariant('');
      setNewCanonical('');
    } catch (error) {
      setAliasError(error instanceof Error ? error.message : 'No se pudo guardar el alias.');
    }
  }, [dictTab, newCanonical, newVariant, onUpsertAuthorAlias, onUpsertSeriesAlias]);

  const handleStartEditAlias = useCallback((alias: CanonicalAlias) => {
    setAliasError(null);
    setEditingAliasId(alias.id);
    setEditingAliasVariant(alias.variant);
    setEditingAliasCanonical(alias.canonical);
  }, []);

  const handleSaveEditAlias = useCallback(
    async (alias: CanonicalAlias) => {
      setAliasError(null);
      const v = editingAliasVariant.trim();
      const c = editingAliasCanonical.trim();
      if (!v || !c) {
        setAliasError('Completa tanto la variante como el nombre canónico.');
        return;
      }
      setIsSavingAlias(true);
      try {
        if (dictTab === 'authors') {
          await onUpsertAuthorAlias(v, c);
          if (v.toLowerCase() !== alias.variant.trim().toLowerCase()) {
            await onDeleteAuthorAlias(alias.id);
          }
        } else {
          await onUpsertSeriesAlias(v, c);
          if (v.toLowerCase() !== alias.variant.trim().toLowerCase()) {
            await onDeleteSeriesAlias(alias.id);
          }
        }
        setEditingAliasId(null);
        setEditingAliasVariant('');
        setEditingAliasCanonical('');
      } catch (error) {
        setAliasError(error instanceof Error ? error.message : 'No se pudo actualizar el alias.');
      } finally {
        setIsSavingAlias(false);
      }
    },
    [
      dictTab,
      editingAliasCanonical,
      editingAliasVariant,
      onDeleteAuthorAlias,
      onDeleteSeriesAlias,
      onUpsertAuthorAlias,
      onUpsertSeriesAlias,
    ]
  );

  const activeAliases = dictTab === 'authors' ? canonicalAuthors : canonicalSeries;

  const handleSaveSourceRow = useCallback(
    async (src: SearchSourceConfig) => {
      setSourceError(null);
      try {
        await onUpsertSearchSource({
          id: src.id,
          name: src.name,
          category: src.category,
          engine: src.engine,
          baseUrl: src.baseUrl,
          searchUrlTemplate: src.searchUrlTemplate,
          enabled: src.enabled,
          sortOrder: src.isOfficialKobo ? 1 : src.sortOrder,
          openMode: src.openMode,
          isOfficialKobo: src.isOfficialKobo,
        });
        setSaveMessage(`Fuente «${src.name}» actualizada en SQLite.`);
      } catch (error) {
        setSourceError(error instanceof Error ? error.message : 'No se pudo actualizar la fuente.');
      }
    },
    [onUpsertSearchSource]
  );

  const handleAddCustomSource = useCallback(async () => {
    setSourceError(null);
    const name = newSrcName.trim();
    const baseUrl = newSrcBaseUrl.trim();
    const template = newSrcTemplate.trim();
    if (!name || !baseUrl || !template) {
      setSourceError('Completa nombre, URL base y plantilla con {query}.');
      return;
    }
    const slug = `custom-${name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || Date.now()}`;
    try {
      await onUpsertSearchSource({
        id: slug,
        name,
        category: newSrcCategory,
        engine: newSrcEngine,
        baseUrl,
        searchUrlTemplate: template,
        enabled: true,
        sortOrder: newSrcCategory === 'store' ? 8 : 20,
        openMode: newSrcOpenMode,
      });
      setNewSrcName('');
      setNewSrcBaseUrl('');
      setNewSrcTemplate('');
      setSaveMessage(`Fuente «${name}» añadida en SQLite.`);
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : 'No se pudo añadir la fuente.');
    }
  }, [
    newSrcBaseUrl,
    newSrcCategory,
    newSrcEngine,
    newSrcName,
    newSrcOpenMode,
    newSrcTemplate,
    onUpsertSearchSource,
  ]);

  const handleAiProviderChange = useCallback((nextProvider: AiProviderType) => {
    setAiProvider(nextProvider);
    setAiBaseUrl(PROVIDER_DEFAULTS[nextProvider].baseUrl);
    setAiModel(PROVIDER_DEFAULTS[nextProvider].model);
    setAiTestResult(null);
    setAiError(null);
  }, []);

  const buildAiUpdatePayload = useCallback((): AiSettingsUpdateInput => {
    const payload: AiSettingsUpdateInput = {
      provider: aiProvider,
      baseUrl: aiBaseUrl.trim(),
      model: aiModel.trim(),
      assistantName: assistantName.trim() || 'Nova',
      returnLibraryPhrase: returnLibraryPhrase.trim() || 'vuelve a la biblioteca',
      proactiveSuggestionsEnabled,
    };
    if (clearAiApiKey) {
      payload.clearApiKey = true;
    } else if (aiApiKeyInput.trim()) {
      payload.apiKey = aiApiKeyInput.trim();
    }
    if (clearWakePhrase) {
      payload.clearWakeAssistantPhrase = true;
    } else if (wakePhraseInput.trim()) {
      payload.wakeAssistantPhrase = wakePhraseInput.trim();
    }
    return payload;
  }, [
    aiApiKeyInput,
    aiBaseUrl,
    aiModel,
    aiProvider,
    assistantName,
    clearAiApiKey,
    clearWakePhrase,
    proactiveSuggestionsEnabled,
    returnLibraryPhrase,
    wakePhraseInput,
  ]);

  const handleTestAiConnection = useCallback(async () => {
    setIsTestingAi(true);
    setAiTestResult(null);
    setAiError(null);
    try {
      const result = await onTestAiConnection(buildAiUpdatePayload());
      setAiTestResult(result);
    } catch (error) {
      setAiError(error instanceof Error ? error.message : 'Error al probar la conexión IA.');
    } finally {
      setIsTestingAi(false);
    }
  }, [buildAiUpdatePayload, onTestAiConnection]);

  const handleSaveAiConfig = useCallback(async () => {
    setIsSavingAi(true);
    setAiError(null);
    setSaveMessage(null);
    try {
      await onSaveAiSettings(buildAiUpdatePayload());
      setAiApiKeyInput('');
      setClearAiApiKey(false);
      setWakePhraseInput('');
      setClearWakePhrase(false);
      setSaveMessage('Configuración del Asistente IA guardada y cifrada localmente.');
    } catch (error) {
      setAiError(
        error instanceof Error ? error.message : 'No se pudo guardar la configuración de IA.'
      );
    } finally {
      setIsSavingAi(false);
    }
  }, [buildAiUpdatePayload, onSaveAiSettings]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#14110E]/70 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div className="book-paper flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#D4CBB9] dark:border-[#3A342C]">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-[#DDD4C5] px-6 py-4 dark:border-[#332D27]">
          <div>
            <h2
              id="settings-modal-title"
              className="text-lg font-semibold text-[#1E1B18] dark:text-[#F2EDE4]"
            >
              Configuración y diccionario SQLite
            </h2>
            <p className="mt-0.5 text-xs text-[#6B6155] dark:text-[#A39A8C]">
              Ajustes de NAS, respaldos locales, renombrado y alias canónicos persistentes.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar configuración"
            title="Cerrar configuración"
            className="rounded-lg p-1.5 text-[#6B6155] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Section tabs */}
        <div className="flex flex-wrap items-center gap-1 border-b border-[#DDD4C5] bg-[#F2ECE0]/70 px-6 py-2 dark:border-[#332D27] dark:bg-[#1B1815]">
          <button
            type="button"
            onClick={() => setActiveTab('paths')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'paths'
                ? 'bg-[#1F4E43] text-[#FAF7F0] dark:bg-[#2A6859]'
                : 'text-[#5C5347] hover:bg-[#E7DFD0] dark:text-[#B8AFA2] dark:hover:bg-[#2B2621]'
            }`}
          >
            Rutas, respaldo y renombrado
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('dictionary')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap tabular-nums ${
              activeTab === 'dictionary'
                ? 'bg-[#1F4E43] text-[#FAF7F0] dark:bg-[#2A6859]'
                : 'text-[#5C5347] hover:bg-[#E7DFD0] dark:text-[#B8AFA2] dark:hover:bg-[#2B2621]'
            }`}
          >
            Diccionario canónico ({canonicalAuthors.length + canonicalSeries.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('sources')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap tabular-nums ${
              activeTab === 'sources'
                ? 'bg-[#1F4E43] text-[#FAF7F0] dark:bg-[#2A6859]'
                : 'text-[#5C5347] hover:bg-[#E7DFD0] dark:text-[#B8AFA2] dark:hover:bg-[#2B2621]'
            }`}
          >
            Fuentes de búsqueda ({searchSources.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('ai')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'ai'
                ? 'bg-[#1F4E43] text-[#FAF7F0] dark:bg-[#2A6859]'
                : 'text-[#5C5347] hover:bg-[#E7DFD0] dark:text-[#B8AFA2] dark:hover:bg-[#2B2621]'
            }`}
          >
            <Bot className="h-3.5 w-3.5" />
            Asistente IA y Modos
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('mascot')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'mascot'
                ? 'bg-[#1F4E43] text-[#FAF7F0] dark:bg-[#2A6859]'
                : 'text-[#5C5347] hover:bg-[#E7DFD0] dark:text-[#B8AFA2] dark:hover:bg-[#2B2621]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Mascota
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {activeTab === 'paths' && (
            <div className="space-y-6">
              {/* NAS Ingest Path */}
              <div className="space-y-2">
                <label
                  htmlFor="nas-ingest-input"
                  className="block text-xs font-semibold text-[#2E2924] dark:text-[#E5DFD3]"
                >
                  Ruta <span className="font-mono">ingest</span> del NAS (Calibre-Web Automated)
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="nas-ingest-input"
                    type="text"
                    value={nasIngestPath}
                    onChange={(e) => {
                      setNasIngestPath(e.target.value);
                      setNasCheck(null);
                    }}
                    placeholder="\\192.168.31.13\docker\calibre-web-automated\ingest"
                    className="book-paper min-w-[260px] flex-1 rounded-lg border border-[#D4CBB9] px-3 py-2 font-mono text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                  />
                  {window.epubPrep && (
                    <button
                      type="button"
                      onClick={() => void handleBrowseFolder('nas')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      Explorar
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleTestNasAccess()}
                    disabled={isTestingNas}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#1F4E43] bg-[#EAF2EF] px-3.5 py-2 text-xs font-medium text-[#1F4E43] transition-colors hover:bg-[#DCEAE4] disabled:opacity-60 dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD] dark:hover:bg-[#223B34] whitespace-nowrap"
                  >
                    {isTestingNas ? 'Probando…' : 'Probar acceso a carpeta'}
                  </button>
                </div>

                {nasCheck && (
                  <div
                    role="status"
                    className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
                      nasCheck.ok
                        ? 'border-[#BBD5CB] bg-[#EFF6F3] text-[#1D4B3F] dark:border-[#2C5549] dark:bg-[#172823] dark:text-[#86D5BE]'
                        : 'border-[#DFBCB7] bg-[#FBF2F0] text-[#842C26] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]'
                    }`}
                  >
                    {nasCheck.ok ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <span>{nasCheck.message}</span>
                  </div>
                )}
              </div>

              {/* Local Backup Folder */}
              <div className="space-y-2">
                <label
                  htmlFor="backup-dir-input"
                  className="block text-xs font-semibold text-[#2E2924] dark:text-[#E5DFD3]"
                >
                  Carpeta local de respaldo de seguridad (antes de modificar cada EPUB)
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="backup-dir-input"
                    type="text"
                    value={backupDir}
                    onChange={(e) => setBackupDir(e.target.value)}
                    placeholder="C:\Users\...\AppData\Roaming\epub-prep\backups"
                    className="book-paper min-w-[260px] flex-1 rounded-lg border border-[#D4CBB9] px-3 py-2 font-mono text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                  />
                  {window.epubPrep && (
                    <button
                      type="button"
                      onClick={() => void handleBrowseFolder('backup')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      Explorar
                    </button>
                  )}
                </div>
              </div>

              {/* Prompt 6: Local-only Read-Only Library Access for Assistant */}
              {localLibraryAccess && (
                <div className="space-y-3 rounded-xl border border-[#C6D8D2] bg-[#F2F7F5]/80 p-4 dark:border-[#2C4F45] dark:bg-[#172622]">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2">
                      <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#1F4E43] dark:text-[#6EC5AD]" />
                      <div>
                        <p className="text-xs font-semibold text-[#183E35] dark:text-[#86D5BE]">
                          Biblioteca local / índice SQLite (.db) para el Asistente (solo lectura)
                        </p>
                        <p className="mt-0.5 text-[11px] text-[#45625A] dark:text-[#9BBAB0]">
                          Se guarda únicamente en tu equipo (userData). El asistente nunca modifica, mueve ni elimina archivos.
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#D4E3DD] bg-[#FAFDFB] px-3 py-2 font-mono text-xs text-[#2B433D] dark:border-[#264139] dark:bg-[#121D1A] dark:text-[#B9D6CE]">
                    {localLibraryAccess.libraryPath ? (
                      <span className="break-all">
                        [{localLibraryAccess.pathKind === 'sqlite' ? 'SQLite .db' : 'Carpeta'}]{' '}
                        {localLibraryAccess.libraryPath}
                      </span>
                    ) : (
                      <span className="italic text-[#677D76] dark:text-[#7E9890]">
                        Ninguno configurado
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {onPickLocalLibraryTarget && (
                      <>
                        <button
                          type="button"
                          onClick={() => void onPickLocalLibraryTarget('directory')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#B3CCC3] bg-white px-3 py-1.5 text-xs font-medium text-[#1F4E43] hover:bg-[#EAF2EF] dark:border-[#32594E] dark:bg-[#1D302A] dark:text-[#7FD1BA] dark:hover:bg-[#253D36]"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          {localLibraryAccess.libraryPath ? 'Cambiar ruta' : 'Elegir carpeta'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void onPickLocalLibraryTarget('sqlite')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#B3CCC3] bg-white px-3 py-1.5 text-xs font-medium text-[#1F4E43] hover:bg-[#EAF2EF] dark:border-[#32594E] dark:bg-[#1D302A] dark:text-[#7FD1BA] dark:hover:bg-[#253D36]"
                        >
                          <Database className="h-3.5 w-3.5" />
                          Elegir índice (.db)
                        </button>
                      </>
                    )}

                    {onRevokeLocalLibraryAccess &&
                      (localLibraryAccess.libraryPath || localLibraryAccess.permission !== 'unset') && (
                        <button
                          type="button"
                          onClick={() => void onRevokeLocalLibraryAccess()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFBCB7] bg-[#FBF2F0] px-3 py-1.5 text-xs font-medium text-[#842C26] hover:bg-[#F5E2DE] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Revocar permiso y olvidar directorio
                        </button>
                      )}
                  </div>

                  {onSaveLocalLibraryAccess && (
                    <div className="space-y-1.5 pt-1">
                      <span className="block text-[11px] font-semibold text-[#183E35] dark:text-[#86D5BE]">
                        Política de permiso de solo lectura
                      </span>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <button
                          type="button"
                          onClick={() =>
                            void onSaveLocalLibraryAccess({ permission: 'ask_every_time' })
                          }
                          className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                            localLibraryAccess.permission !== 'granted_always'
                              ? 'border-[#1F4E43] bg-[#EAF2EF] font-semibold text-[#1F4E43] dark:border-[#5AB39C] dark:bg-[#1B332C] dark:text-[#86D5BE]'
                              : 'border-[#D4E3DD] bg-white/80 text-[#45625A] hover:bg-[#EAF2EF]/60 dark:border-[#264139] dark:bg-[#14211E] dark:text-[#9BBAB0]'
                          }`}
                        >
                          Preguntar cada vez
                        </button>
                        <button
                          type="button"
                          disabled={!localLibraryAccess.libraryPath}
                          onClick={() =>
                            void onSaveLocalLibraryAccess({ permission: 'granted_always' })
                          }
                          className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                            localLibraryAccess.permission === 'granted_always'
                              ? 'border-[#1F4E43] bg-[#EAF2EF] font-semibold text-[#1F4E43] dark:border-[#5AB39C] dark:bg-[#1B332C] dark:text-[#86D5BE]'
                              : 'border-[#D4E3DD] bg-white/80 text-[#45625A] hover:bg-[#EAF2EF]/60 dark:border-[#264139] dark:bg-[#14211E] dark:text-[#9BBAB0]'
                          }`}
                        >
                          Permitir siempre (solo lectura)
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Prompt 7: Duplicates Quarantine & Safe Destination (100% local in userData) */}
              {duplicateQuarantineConfig && (
                <div
                  className="space-y-3 rounded-xl border border-[#DFC9A4] bg-[#FCF7EC] p-4 dark:border-[#5D4827] dark:bg-[#231B11]"
                  data-testid="duplicates-quarantine-settings"
                >
                  <div className="flex items-start gap-2">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5B13] dark:text-[#F0C178]" />
                    <div>
                      <p className="text-xs font-semibold text-[#5E3409] dark:text-[#F5CF92]">
                        Duplicados y cuarentena segura (solo local en tu equipo)
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#7A5428] dark:text-[#D5BC96]">
                        Los archivos apartados como duplicados se guardan únicamente en tu ruta local de userData (o se envían a la Papelera) y quedan excluidos automáticamente de cualquier envío al NAS.
                      </p>
                    </div>
                  </div>

                  {onSaveDuplicateQuarantineConfig && (
                    <div className="space-y-1.5">
                      <span className="block text-[11px] font-semibold text-[#5E3409] dark:text-[#F5CF92]">
                        Destino al confirmar limpieza de duplicados
                      </span>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <button
                          type="button"
                          onClick={() =>
                            void onSaveDuplicateQuarantineConfig({ mode: 'folder' })
                          }
                          className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                            duplicateQuarantineConfig.mode === 'folder'
                              ? 'border-[#1F4E43] bg-[#EAF2EF] font-semibold text-[#1F4E43] dark:border-[#5AB39C] dark:bg-[#1B332C] dark:text-[#86D5BE]'
                              : 'border-[#DFC9A4] bg-white/80 text-[#6B4A23] hover:bg-[#F5E9D0] dark:border-[#523E21] dark:bg-[#1B150E] dark:text-[#D1B892]'
                          }`}
                        >
                          Carpeta «&lt;Saga&gt; duplicados» (recomendado)
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void onSaveDuplicateQuarantineConfig({ mode: 'trash' })
                          }
                          className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                            duplicateQuarantineConfig.mode === 'trash'
                              ? 'border-[#9A3412] bg-[#FEF0E6] font-semibold text-[#7C2D12] dark:border-[#C26A3D] dark:bg-[#331E15] dark:text-[#F7B997]'
                              : 'border-[#DFC9A4] bg-white/80 text-[#6B4A23] hover:bg-[#F5E9D0] dark:border-[#523E21] dark:bg-[#1B150E] dark:text-[#D1B892]'
                          }`}
                        >
                          Enviar a la Papelera de reciclaje
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold text-[#5E3409] dark:text-[#F5CF92]">
                      Carpeta base local para subcarpetas «&lt;Saga&gt; duplicados»
                    </span>
                    <div className="rounded-lg border border-[#E5D3B4] bg-[#FFFDF8] px-3 py-2 font-mono text-xs text-[#4C381F] dark:border-[#4F3B20] dark:bg-[#18130C] dark:text-[#DCC6A4]">
                      {duplicateQuarantineConfig.baseDir ? (
                        <span className="break-all">{duplicateQuarantineConfig.baseDir}</span>
                      ) : (
                        <span className="italic text-[#8A7152] dark:text-[#9E886B]">
                          Ninguna carpeta configurada (se te pedirá elegirla la primera vez)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {onPickDuplicateBaseDir && (
                      <button
                        type="button"
                        onClick={() => void onPickDuplicateBaseDir()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#C9AE80] bg-white px-3 py-1.5 text-xs font-medium text-[#5E3409] hover:bg-[#F5E9D0] dark:border-[#6A4E27] dark:bg-[#2B2013] dark:text-[#F0C886] dark:hover:bg-[#362818]"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        {duplicateQuarantineConfig.baseDir
                          ? 'Cambiar carpeta base'
                          : 'Elegir carpeta base'}
                      </button>
                    )}

                    {onSaveDuplicateQuarantineConfig && duplicateQuarantineConfig.baseDir && (
                      <button
                        type="button"
                        onClick={() => void onSaveDuplicateQuarantineConfig({ baseDir: '' })}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFBCB7] bg-[#FBF2F0] px-3 py-1.5 text-xs font-medium text-[#842C26] hover:bg-[#F5E2DE] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Olvidar carpeta base
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Transfer Mode */}
              <div className="space-y-2">
                <span className="block text-xs font-semibold text-[#2E2924] dark:text-[#E5DFD3]">
                  Acción de salida hacia el NAS
                </span>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setTransferMode('copy')}
                    className={`rounded-lg border p-3.5 text-left transition-colors ${
                      transferMode === 'copy'
                        ? 'border-[#1F4E43] bg-[#EAF2EF] dark:border-[#5AB39C] dark:bg-[#1A2D28]'
                        : 'border-[#DDD4C5] bg-[#FBF8F1]/70 hover:bg-[#F3EDE1] dark:border-[#332D27] dark:bg-[#1B1815] dark:hover:bg-[#24201C]'
                    }`}
                  >
                    <p className="text-xs font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                      Copiar al NAS (recomendado)
                    </p>
                    <p className="mt-1 text-xs text-[#6B6155] dark:text-[#A09688]">
                      Envía una copia verificada a la carpeta ingest y conserva tu archivo local.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTransferMode('move')}
                    className={`rounded-lg border p-3.5 text-left transition-colors ${
                      transferMode === 'move'
                        ? 'border-[#1F4E43] bg-[#EAF2EF] dark:border-[#5AB39C] dark:bg-[#1A2D28]'
                        : 'border-[#DDD4C5] bg-[#FBF8F1]/70 hover:bg-[#F3EDE1] dark:border-[#332D27] dark:bg-[#1B1815] dark:hover:bg-[#24201C]'
                    }`}
                  >
                    <p className="text-xs font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                      Mover al NAS
                    </p>
                    <p className="mt-1 text-xs text-[#6B6155] dark:text-[#A09688]">
                      Retira el archivo de origen solo tras verificar la escritura y guardar respaldo.
                    </p>
                  </button>
                </div>
              </div>

              {/* Rename template */}
              <div className="space-y-2">
                <label
                  htmlFor="rename-template-input"
                  className="block text-xs font-semibold text-[#2E2924] dark:text-[#E5DFD3]"
                >
                  Formato de renombrado de archivo
                </label>
                <input
                  id="rename-template-input"
                  type="text"
                  value={renameTemplate}
                  onChange={(e) => setRenameTemplate(e.target.value)}
                  className="book-paper w-full rounded-lg border border-[#D4CBB9] px-3 py-2 font-mono text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[#756A5C] dark:text-[#968D80]">
                    Variables:
                  </span>
                  {RENAME_TOKENS.map((token) => (
                    <button
                      key={token}
                      type="button"
                      onClick={() => setRenameTemplate((prev) => `${prev}${token}`)}
                      className="rounded border border-[#D4CBB9] bg-[#F3EDE1] px-2 py-0.5 font-mono text-[11px] text-[#38312A] transition-colors hover:bg-[#E7DFD0] dark:border-[#3D3730] dark:bg-[#26221D] dark:text-[#D5CEC2] dark:hover:bg-[#322D27]"
                    >
                      {token}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-[#6B6155] dark:text-[#A09688]">
                  Vista previa:{' '}
                  <span className="font-mono font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                    {renamePreview}
                  </span>
                </p>
              </div>

              {/* Automatic Downloads Watcher */}
              <div className="space-y-3 border-t border-[#DDD4C5] pt-5 dark:border-[#332D27]">
                <div>
                  <h3 className="text-xs font-semibold text-[#2E2924] dark:text-[#E5DFD3]">
                    Detección automática de descargas (.epub)
                  </h3>
                  <p className="mt-0.5 text-xs text-[#6B6155] dark:text-[#A09688]">
                    Cuando descargues libros compatibles en esta carpeta, EpubPrep los importará
                    automáticamente, los separará por saga y los dejará ordenados para tu revisión.
                  </p>
                </div>

                <label className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-[#1E1B18] dark:text-[#EDE8DF]">
                  <input
                    type="checkbox"
                    checked={watchDownloadsEnabled}
                    onChange={(e) => setWatchDownloadsEnabled(e.target.checked)}
                    className="h-4 w-4 accent-[#1F4E43]"
                  />
                  <span>Activar detección automática de archivos .epub nuevos</span>
                </label>

                <div className="flex flex-wrap gap-2">
                  <input
                    id="watch-downloads-dir-input"
                    type="text"
                    value={watchDownloadsDir}
                    onChange={(e) => setWatchDownloadsDir(e.target.value)}
                    disabled={!watchDownloadsEnabled}
                    placeholder="C:\Users\TuUsuario\Downloads"
                    className="book-paper min-w-[260px] flex-1 rounded-lg border border-[#D4CBB9] px-3 py-2 font-mono text-xs text-[#1E1B18] disabled:opacity-55 focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                  />
                  {window.epubPrep && (
                    <button
                      type="button"
                      disabled={!watchDownloadsEnabled}
                      onClick={() => void handleBrowseFolder('downloads')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] disabled:opacity-55 dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      Explorar
                    </button>
                  )}
                </div>

                <label className="flex cursor-pointer items-center gap-2.5 text-xs text-[#5C5347] dark:text-[#C0B7AA]">
                  <input
                    type="checkbox"
                    checked={autoNormalizeDetected}
                    disabled={!watchDownloadsEnabled}
                    onChange={(e) => setAutoNormalizeDetected(e.target.checked)}
                    className="h-4 w-4 accent-[#1F4E43] disabled:opacity-50"
                  />
                  <span>
                    Buscar y proponer metadatos y portadas automáticamente al detectar nuevos EPUB
                  </span>
                </label>
              </div>
            </div>
          )}

          {activeTab === 'dictionary' && (
            <div className="space-y-5">
              {/* Sub-switch Authors vs Series */}
              <div className="flex items-center justify-between gap-4">
                <div className="inline-flex rounded-lg border border-[#D4CBB9] bg-[#F2ECE0] p-1 dark:border-[#3B342C] dark:bg-[#1B1815]">
                  <button
                    type="button"
                    onClick={() => {
                      setDictTab('authors');
                      setAliasError(null);
                      setEditingAliasId(null);
                    }}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors tabular-nums ${
                      dictTab === 'authors'
                        ? 'bg-[#FBF8F1] text-[#1E1B18] shadow-xs dark:bg-[#2B2621] dark:text-[#F2EDE4]'
                        : 'text-[#6B6155] hover:text-[#1E1B18] dark:text-[#A09688] dark:hover:text-[#F0EBE1]'
                    }`}
                  >
                    Autores ({canonicalAuthors.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDictTab('series');
                      setAliasError(null);
                      setEditingAliasId(null);
                    }}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors tabular-nums ${
                      dictTab === 'series'
                        ? 'bg-[#FBF8F1] text-[#1E1B18] shadow-xs dark:bg-[#2B2621] dark:text-[#F2EDE4]'
                        : 'text-[#6B6155] hover:text-[#1E1B18] dark:text-[#A09688] dark:hover:text-[#F0EBE1]'
                    }`}
                  >
                    Series ({canonicalSeries.length})
                  </button>
                </div>
              </div>

              {/* Add new alias row */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <input
                  type="text"
                  value={newVariant}
                  onChange={(e) => setNewVariant(e.target.value)}
                  placeholder={
                    dictTab === 'authors'
                      ? 'Variante (ej. L.M. Montgomery)'
                      : 'Variante (ej. Ana la de Tejas Verdes)'
                  }
                  className="book-paper rounded-lg border border-[#D4CBB9] px-3 py-2 text-xs text-[#1E1B18] placeholder:text-[#8E8375] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF] sm:col-span-5"
                />
                <input
                  type="text"
                  value={newCanonical}
                  onChange={(e) => setNewCanonical(e.target.value)}
                  placeholder={
                    dictTab === 'authors'
                      ? 'Nombre canónico (ej. Lucy Maud Montgomery)'
                      : 'Serie canónica (ej. Ana de las Tejas Verdes)'
                  }
                  className="book-paper rounded-lg border border-[#D4CBB9] px-3 py-2 text-xs text-[#1E1B18] placeholder:text-[#8E8375] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF] sm:col-span-5"
                />
                <button
                  type="button"
                  onClick={() => void handleAddAlias()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1F4E43] px-3 py-2 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A] sm:col-span-2 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Añadir
                </button>
              </div>
              {aliasError && (
                <p className="text-xs font-medium text-[#9B2C25] dark:text-[#E5847D]">{aliasError}</p>
              )}

              {/* Stored aliases table */}
              {activeAliases.length === 0 ? (
                <div className="rounded-lg border border-[#DDD4C5] bg-[#F3EDE1]/60 p-8 text-center text-xs text-[#756A5C] dark:border-[#332D27] dark:bg-[#191613]/60 dark:text-[#9E9588]">
                  Aún no hay alias guardados en esta categoría. También puedes guardarlos
                  automáticamente desde la barra de edición en bloque.
                </div>
              ) : (
                <div className="overflow-hidden rounded-lg border border-[#DDD4C5] dark:border-[#332D27]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#DDD4C5] bg-[#F2ECE0]/80 text-[#6B6155] dark:border-[#332D27] dark:bg-[#25211D]/80 dark:text-[#A59C8E]">
                        <th className="px-3.5 py-2.5 font-medium">Variante detectada</th>
                        <th className="px-3.5 py-2.5 font-medium">Nombre canónico</th>
                        <th className="w-24 px-3.5 py-2.5 text-right font-medium">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E7DFD2] dark:divide-[#2C2722]">
                      {activeAliases.map((alias) => {
                        const isEditingRow = editingAliasId === alias.id;
                        return (
                          <tr key={alias.id}>
                            <td className="px-3.5 py-2.5 text-[#5C5347] dark:text-[#BEB5A7]">
                              {isEditingRow ? (
                                <input
                                  type="text"
                                  value={editingAliasVariant}
                                  onChange={(e) => setEditingAliasVariant(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleSaveEditAlias(alias);
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setEditingAliasId(null);
                                    }
                                  }}
                                  aria-label={`Editar variante ${alias.variant}`}
                                  className="book-paper w-full rounded border border-[#1F4E43] px-2 py-1 text-xs text-[#1E1B18] focus:outline-none dark:border-[#5AB39C] dark:text-[#EDE8DF]"
                                />
                              ) : (
                                alias.variant
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                              {isEditingRow ? (
                                <input
                                  type="text"
                                  value={editingAliasCanonical}
                                  onChange={(e) => setEditingAliasCanonical(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleSaveEditAlias(alias);
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setEditingAliasId(null);
                                    }
                                  }}
                                  aria-label={`Editar nombre canónico ${alias.canonical}`}
                                  autoFocus
                                  className="book-paper w-full rounded border border-[#1F4E43] px-2 py-1 text-xs font-medium text-[#1E1B18] focus:outline-none dark:border-[#5AB39C] dark:text-[#F0EBE1]"
                                />
                              ) : (
                                alias.canonical
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 text-right">
                              <div className="inline-flex items-center justify-end gap-1">
                                {isEditingRow ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isSavingAlias}
                                      onClick={() => void handleSaveEditAlias(alias)}
                                      title="Guardar cambios"
                                      aria-label={`Guardar alias ${alias.variant}`}
                                      className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-[#1F4E43] text-[#FAF7F0] transition-colors hover:bg-[#173D34] disabled:opacity-50 dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
                                    >
                                      <Check className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isSavingAlias}
                                      onClick={() => setEditingAliasId(null)}
                                      title="Cancelar edición"
                                      aria-label="Cancelar edición de alias"
                                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#8E8375] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#857B6E] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1]"
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditAlias(alias)}
                                      title="Editar alias manualmente"
                                      aria-label={`Editar alias ${alias.variant}`}
                                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#6B6155] transition-colors hover:bg-[#ECE4D5] hover:text-[#1F4E43] dark:text-[#A09688] dark:hover:bg-[#322D27] dark:hover:text-[#6EC5AD]"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void (dictTab === 'authors'
                                          ? onDeleteAuthorAlias(alias.id)
                                          : onDeleteSeriesAlias(alias.id))
                                      }
                                      title="Eliminar alias"
                                      aria-label={`Eliminar alias ${alias.variant}`}
                                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#8E8375] transition-colors hover:bg-red-900/10 hover:text-[#8E2A2A] dark:text-[#857B6E] dark:hover:bg-red-950/50 dark:hover:text-red-400"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'sources' && (
            <div className="space-y-5">
              <p className="text-xs leading-relaxed text-[#6B6155] dark:text-[#A39A8C]">
                Configura tiendas y repositorios para buscar tomos faltantes sin recompilar la
                aplicación.{' '}
                <strong className="text-[#1E1B18] dark:text-[#F0EBE1]">Kobo Store</strong> se
                mantiene fija en posición #1 dentro de «Dónde comprar»; puedes ajustar su región
                (por ejemplo <span className="font-mono">ww/es</span> o{' '}
                <span className="font-mono">es/es</span>) y el modo de apertura.
              </p>

              {sourceError && (
                <p className="text-xs font-medium text-[#9B2C25] dark:text-[#E5847D]">
                  {sourceError}
                </p>
              )}

              <div className="space-y-2.5">
                {searchSources.map((src) => {
                  const row = sourceDrafts[src.id] ?? src;
                  const updateRow = (patch: Partial<SearchSourceConfig>) => {
                    setSourceDrafts((prev) => ({
                      ...prev,
                      [src.id]: { ...row, ...patch },
                    }));
                  };

                  return (
                    <div
                      key={src.id}
                      className={`rounded-lg border p-3.5 space-y-2.5 ${
                        src.isOfficialKobo
                          ? 'border-[#1F4E43]/45 bg-[#F2F7F5]/80 dark:border-[#4E9A84]/45 dark:bg-[#182622]/70'
                          : 'border-[#DDD4C5] bg-[#FAF6EE] dark:border-[#332D27] dark:bg-[#1E1B17]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="checkbox"
                            checked={row.enabled}
                            onChange={(e) => {
                              const next = { ...row, enabled: e.target.checked };
                              updateRow({ enabled: e.target.checked });
                              void handleSaveSourceRow(next);
                            }}
                            aria-label={`Activar ${row.name}`}
                            className="h-4 w-4 cursor-pointer accent-[#1F4E43]"
                          />
                          <span className="text-xs font-semibold text-[#1E1B18] dark:text-[#F2EDE4]">
                            {row.name}
                          </span>
                          <span className="text-[11px] text-[#6B6155] dark:text-[#A39A8C]">
                            · {row.category === 'store' ? 'Tienda' : 'Repositorio'}
                            {src.isOfficialKobo ? ' · Posición fija #1 (Tienda oficial Kobo)' : ''}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          {!src.isOfficialKobo && (
                            <label className="inline-flex items-center gap-1 text-[11px] text-[#6B6155] dark:text-[#A39A8C]">
                              Orden
                              <input
                                type="number"
                                min={row.category === 'store' ? 2 : 10}
                                value={row.sortOrder}
                                onChange={(e) =>
                                  updateRow({
                                    sortOrder: Math.max(
                                      row.category === 'store' ? 2 : 10,
                                      Number.parseInt(e.target.value, 10) || 10
                                    ),
                                  })
                                }
                                className="book-paper w-14 rounded border border-[#D4CBB9] px-1.5 py-0.5 font-mono text-xs tabular-nums text-[#1E1B18] dark:border-[#3B342C] dark:text-[#EDE8DF]"
                              />
                            </label>
                          )}

                          <select
                            value={row.openMode}
                            onChange={(e) =>
                              updateRow({ openMode: e.target.value as SourceOpenMode })
                            }
                            aria-label={`Modo de apertura para ${row.name}`}
                            className="book-paper rounded border border-[#D4CBB9] px-2 py-1 text-[11px] text-[#1E1B18] dark:border-[#3B342C] dark:text-[#EDE8DF]"
                          >
                            <option value="embedded">Ventana integrada (sesión persistente)</option>
                            <option value="external">Navegador externo</option>
                          </select>

                          <button
                            type="button"
                            onClick={() => void handleSaveSourceRow(row)}
                            className="rounded border border-[#1F4E43] bg-[#EAF2EF] px-2.5 py-1 text-[11px] font-medium text-[#1F4E43] transition-colors hover:bg-[#DCEAE4] dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD]"
                          >
                            Guardar
                          </button>

                          {!src.isOfficialKobo && (
                            <button
                              type="button"
                              onClick={() => void onDeleteSearchSource(src.id)}
                              title={`Eliminar ${src.name}`}
                              aria-label={`Eliminar ${src.name}`}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#8E8375] transition-colors hover:bg-red-900/10 hover:text-[#8E2A2A] dark:text-[#857B6E] dark:hover:bg-red-950/50 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                        <div className="sm:col-span-4">
                          <label className="mb-0.5 block text-[10px] text-[#756A5C] dark:text-[#9E9588]">
                            Dominio / URL base
                          </label>
                          <input
                            type="text"
                            value={row.baseUrl}
                            onChange={(e) => updateRow({ baseUrl: e.target.value })}
                            className="book-paper w-full rounded border border-[#D4CBB9] px-2 py-1 font-mono text-[11px] text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF]"
                          />
                        </div>
                        <div className="sm:col-span-8">
                          <label className="mb-0.5 block text-[10px] text-[#756A5C] dark:text-[#9E9588]">
                            Plantilla de búsqueda (usa {'{query}'})
                          </label>
                          <input
                            type="text"
                            value={row.searchUrlTemplate}
                            onChange={(e) => updateRow({ searchUrlTemplate: e.target.value })}
                            className="book-paper w-full rounded border border-[#D4CBB9] px-2 py-1 font-mono text-[11px] text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none dark:border-[#3B342C] dark:text-[#EDE8DF]"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Add custom configurable source */}
              <div className="space-y-2.5 rounded-lg border border-dashed border-[#CFC5B4] p-4 dark:border-[#3E372F]">
                <p className="text-xs font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                  Añadir nueva tienda o repositorio configurable
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <input
                    type="text"
                    value={newSrcName}
                    onChange={(e) => setNewSrcName(e.target.value)}
                    placeholder="Nombre (ej. Biblioteca Digital)"
                    className="book-paper rounded-md border border-[#D4CBB9] px-2.5 py-1.5 text-xs text-[#1E1B18] placeholder:text-[#8E8375] dark:border-[#3B342C] dark:text-[#EDE8DF] sm:col-span-4"
                  />
                  <select
                    value={newSrcCategory}
                    onChange={(e) => setNewSrcCategory(e.target.value as SearchSourceCategory)}
                    className="book-paper rounded-md border border-[#D4CBB9] px-2.5 py-1.5 text-xs text-[#1E1B18] dark:border-[#3B342C] dark:text-[#EDE8DF] sm:col-span-3"
                  >
                    <option value="repository">Repositorio</option>
                    <option value="store">Tienda</option>
                  </select>
                  <select
                    value={newSrcEngine}
                    onChange={(e) => setNewSrcEngine(e.target.value as SearchSourceEngine)}
                    className="book-paper rounded-md border border-[#D4CBB9] px-2.5 py-1.5 text-xs text-[#1E1B18] dark:border-[#3B342C] dark:text-[#EDE8DF] sm:col-span-3"
                  >
                    <option value="html_scrape">Búsqueda directa HTML</option>
                    <option value="manual_search">Enlace prellenado</option>
                  </select>
                  <select
                    value={newSrcOpenMode}
                    onChange={(e) => setNewSrcOpenMode(e.target.value as SourceOpenMode)}
                    className="book-paper rounded-md border border-[#D4CBB9] px-2.5 py-1.5 text-xs text-[#1E1B18] dark:border-[#3B342C] dark:text-[#EDE8DF] sm:col-span-2"
                  >
                    <option value="external">Externo</option>
                    <option value="embedded">Integrado</option>
                  </select>
                  <input
                    type="text"
                    value={newSrcBaseUrl}
                    onChange={(e) => setNewSrcBaseUrl(e.target.value)}
                    placeholder="https://ejemplo.org"
                    className="book-paper rounded-md border border-[#D4CBB9] px-2.5 py-1.5 font-mono text-xs text-[#1E1B18] placeholder:text-[#8E8375] dark:border-[#3B342C] dark:text-[#EDE8DF] sm:col-span-4"
                  />
                  <input
                    type="text"
                    value={newSrcTemplate}
                    onChange={(e) => setNewSrcTemplate(e.target.value)}
                    placeholder="https://ejemplo.org/?s={query}"
                    className="book-paper rounded-md border border-[#D4CBB9] px-2.5 py-1.5 font-mono text-xs text-[#1E1B18] placeholder:text-[#8E8375] dark:border-[#3B342C] dark:text-[#EDE8DF] sm:col-span-6"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddCustomSource()}
                    className="inline-flex items-center justify-center gap-1 rounded-md bg-[#1F4E43] px-3 py-1.5 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A] sm:col-span-2 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Añadir
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'ai' && (
            <div className="space-y-6">
              {/* Security notice */}
              <div className="flex items-start gap-2.5 rounded-lg border border-[#C6D8D2] bg-[#F2F7F5] px-4 py-3 text-xs text-[#1D433A] dark:border-[#2C4F45] dark:bg-[#192824] dark:text-[#CBE7DD]">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#1F4E43] dark:text-[#5AB39C]" />
                <div className="space-y-0.5 leading-relaxed">
                  <p className="font-semibold">
                    Guardado solo localmente y cifrado; nunca se sube a GitHub
                  </p>
                  <p>
                    Tu API Key y tu palabra secreta se almacenan cifradas en{' '}
                    <span className="font-mono">
                      {aiSettings.encryptionBackend === 'safeStorage'
                        ? 'Electron safeStorage (OS keychain)'
                        : 'cifrado local AES-256-GCM en userData'}
                    </span>{' '}
                    y jamás se envían al navegador ni aparecen en logs o archivos versionados.
                  </p>
                </div>
              </div>

              {aiError && (
                <div className="flex items-start gap-2 rounded-lg border border-[#D9B6B1] bg-[#FBF2F0] px-3.5 py-2.5 text-xs text-[#7A2722] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{aiError}</span>
                </div>
              )}

              {/* Provider & Connection Section */}
              <div className="space-y-4 rounded-lg border border-[#DDD4C5] bg-[#F7F3EA]/70 p-4 dark:border-[#332D27] dark:bg-[#1E1A16]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5C5347] dark:text-[#B8AFA2]">
                    Proveedor de IA multiproveedor
                  </h3>
                  <button
                    type="button"
                    onClick={() => void handleTestAiConnection()}
                    disabled={isTestingAi}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#1F4E43] bg-[#EAF2EF] px-3 py-1.5 text-xs font-medium text-[#1F4E43] transition-colors hover:bg-[#DCEAE4] disabled:opacity-60 dark:border-[#4E9A84] dark:bg-[#1A2D28] dark:text-[#6EC5AD] dark:hover:bg-[#223B34] whitespace-nowrap"
                  >
                    {isTestingAi ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Zap className="h-3.5 w-3.5" />
                    )}
                    {isTestingAi ? 'Probando…' : 'Probar conexión'}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {(
                    [
                      {
                        id: 'openai_compatible' as const,
                        label: 'Compatible con OpenAI',
                        hint: 'OpenCode Zen, OpenRouter, Ollama, LM Studio, OpenAI',
                      },
                      {
                        id: 'gemini' as const,
                        label: 'Google Gemini',
                        hint: 'SDK oficial @google/genai (gemini-2.5-flash)',
                      },
                      {
                        id: 'anthropic' as const,
                        label: 'Anthropic (Claude)',
                        hint: 'Claude Sonnet / Haiku con tool calling nativo',
                      },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleAiProviderChange(item.id)}
                      className={`rounded-lg border p-3 text-left transition-colors ${
                        aiProvider === item.id
                          ? 'border-[#1F4E43] bg-[#EAF2EF] dark:border-[#5AB39C] dark:bg-[#1A2D28]'
                          : 'border-[#D4CBB9] bg-[#FAF7F0] hover:bg-[#F2ECE0] dark:border-[#3A342C] dark:bg-[#24201B] dark:hover:bg-[#2D2822]'
                      }`}
                    >
                      <p className="text-xs font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                        {item.label}
                      </p>
                      <p className="mt-1 text-[11px] leading-snug text-[#6B6155] dark:text-[#A39A8C]">
                        {item.hint}
                      </p>
                    </button>
                  ))}
                </div>

                {aiProvider === 'openai_compatible' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[#6B6155] dark:text-[#A39A8C]">
                      Atajos rápidos:
                    </span>
                    {OPENAI_COMPAT_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setAiBaseUrl(preset.baseUrl);
                          setAiModel(preset.model);
                          setAiTestResult(null);
                        }}
                        className="rounded border border-[#CFC5B4] bg-[#F6F1E7] px-2 py-0.5 text-[11px] font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="ai-base-url-input"
                      className="block text-xs font-medium text-[#2E2924] dark:text-[#E5DFD3]"
                    >
                      Base URL
                    </label>
                    <input
                      id="ai-base-url-input"
                      type="text"
                      value={aiBaseUrl}
                      onChange={(e) => {
                        setAiBaseUrl(e.target.value);
                        setAiTestResult(null);
                      }}
                      placeholder={PROVIDER_DEFAULTS[aiProvider].baseUrl}
                      className="book-paper w-full rounded-lg border border-[#D4CBB9] px-3 py-2 font-mono text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="ai-model-input"
                      className="block text-xs font-medium text-[#2E2924] dark:text-[#E5DFD3]"
                    >
                      Modelo (editable)
                    </label>
                    <input
                      id="ai-model-input"
                      type="text"
                      value={aiModel}
                      onChange={(e) => {
                        setAiModel(e.target.value);
                        setAiTestResult(null);
                      }}
                      placeholder={PROVIDER_DEFAULTS[aiProvider].model}
                      className="book-paper w-full rounded-lg border border-[#D4CBB9] px-3 py-2 font-mono text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="ai-apikey-input"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[#2E2924] dark:text-[#E5DFD3]"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-[#6B6155] dark:text-[#A39A8C]" />
                      API Key{' '}
                      <span className="font-normal text-[#756A5C] dark:text-[#968D80]">
                        (opcional en Ollama / LM Studio local)
                      </span>
                    </label>
                    {aiSettings.hasApiKey && !clearAiApiKey && (
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="font-medium text-[#1F4E43] dark:text-[#5AB39C]">
                          Clave cifrada guardada
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setClearAiApiKey(true);
                            setAiApiKeyInput('');
                          }}
                          className="text-[#8E2A2A] hover:underline dark:text-red-400"
                        >
                          Borrar clave
                        </button>
                      </div>
                    )}
                    {clearAiApiKey && (
                      <button
                        type="button"
                        onClick={() => setClearAiApiKey(false)}
                        className="text-[11px] text-[#9A5B13] hover:underline dark:text-[#E7A857]"
                      >
                        Se eliminará al guardar (deshacer)
                      </button>
                    )}
                  </div>
                  <input
                    id="ai-apikey-input"
                    type="password"
                    autoComplete="off"
                    value={aiApiKeyInput}
                    onChange={(e) => {
                      setAiApiKeyInput(e.target.value);
                      if (clearAiApiKey) setClearAiApiKey(false);
                      setAiTestResult(null);
                    }}
                    placeholder={
                      aiSettings.hasApiKey && !clearAiApiKey
                        ? '•••••••••••••••• (deja vacío para conservar la clave cifrada)'
                        : 'Pega aquí tu API Key — se guarda solo cifrada en este equipo'
                    }
                    className="book-paper w-full rounded-lg border border-[#D4CBB9] px-3 py-2 font-mono text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                  />
                </div>

                {aiTestResult && (
                  <div
                    className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
                      aiTestResult.ok
                        ? 'border-[#C6D8D2] bg-[#F2F7F5] text-[#1D433A] dark:border-[#2C4F45] dark:bg-[#192824] dark:text-[#CBE7DD]'
                        : 'border-[#D9B6B1] bg-[#FBF2F0] text-[#7A2722] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]'
                    }`}
                  >
                    {aiTestResult.ok ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <span>
                      {aiTestResult.message}
                      {aiTestResult.latencyMs > 0 ? ` (${aiTestResult.latencyMs} ms)` : ''}
                    </span>
                  </div>
                )}
              </div>

              {/* Persona & Secret Wake Phrase Section */}
              <div className="space-y-4 rounded-lg border border-[#DDD4C5] bg-[#F7F3EA]/70 p-4 dark:border-[#332D27] dark:bg-[#1E1A16]">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5C5347] dark:text-[#B8AFA2]">
                    Modos del asistente y palabra secreta
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[#6B6155] dark:text-[#A39A8C]">
                    Por defecto arranca como <strong>Bibliotecario y Catalogador Profesional</strong>{' '}
                    con herramientas de EpubPrep. Al escribir tu palabra secreta cambia de inmediato
                    al modo <strong>Asistente Personal</strong> hasta que indiques la frase de
                    regreso.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="ai-assistant-name-input"
                      className="block text-xs font-medium text-[#2E2924] dark:text-[#E5DFD3]"
                    >
                      Nombre del asistente personal
                    </label>
                    <input
                      id="ai-assistant-name-input"
                      type="text"
                      value={assistantName}
                      onChange={(e) => setAssistantName(e.target.value)}
                      placeholder="Nova"
                      className="book-paper w-full rounded-lg border border-[#D4CBB9] px-3 py-2 text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="ai-return-phrase-input"
                      className="block text-xs font-medium text-[#2E2924] dark:text-[#E5DFD3]"
                    >
                      Frase para volver a la biblioteca
                    </label>
                    <input
                      id="ai-return-phrase-input"
                      type="text"
                      value={returnLibraryPhrase}
                      onChange={(e) => setReturnLibraryPhrase(e.target.value)}
                      placeholder="vuelve a la biblioteca"
                      className="book-paper w-full rounded-lg border border-[#D4CBB9] px-3 py-2 text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="ai-wake-phrase-input"
                      className="block text-xs font-medium text-[#2E2924] dark:text-[#E5DFD3]"
                    >
                      Palabra o frase secreta (activa modo Asistente Personal)
                    </label>
                    {aiSettings.hasWakeAssistantPhrase && !clearWakePhrase && (
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="font-medium text-[#1F4E43] dark:text-[#5AB39C]">
                          Palabra secreta cifrada guardada
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setClearWakePhrase(true);
                            setWakePhraseInput('');
                          }}
                          className="text-[#8E2A2A] hover:underline dark:text-red-400"
                        >
                          Borrar
                        </button>
                      </div>
                    )}
                    {clearWakePhrase && (
                      <button
                        type="button"
                        onClick={() => setClearWakePhrase(false)}
                        className="text-[11px] text-[#9A5B13] hover:underline dark:text-[#E7A857]"
                      >
                        Se eliminará al guardar (deshacer)
                      </button>
                    )}
                  </div>
                  <input
                    id="ai-wake-phrase-input"
                    type="password"
                    autoComplete="off"
                    value={wakePhraseInput}
                    onChange={(e) => {
                      setWakePhraseInput(e.target.value);
                      if (clearWakePhrase) setClearWakePhrase(false);
                    }}
                    placeholder={
                      aiSettings.hasWakeAssistantPhrase && !clearWakePhrase
                        ? '•••••••••••• (deja vacío para conservar tu frase secreta actual)'
                        : 'Define aquí tu palabra o frase secreta (ignora mayúsculas y tildes)'
                    }
                    className="book-paper w-full rounded-lg border border-[#D4CBB9] px-3 py-2 text-xs text-[#1E1B18] focus:border-[#1F4E43] focus:outline-none focus:ring-2 focus:ring-[#1F4E43]/20 dark:border-[#3B342C] dark:text-[#EDE8DF] dark:focus:border-[#5AB39C]"
                  />
                </div>

                <label className="flex cursor-pointer items-start gap-2.5 pt-1">
                  <input
                    type="checkbox"
                    checked={proactiveSuggestionsEnabled}
                    onChange={(e) => setProactiveSuggestionsEnabled(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-[#B9AE9C] accent-[#1F4E43]"
                  />
                  <span className="text-xs leading-relaxed text-[#2E2924] dark:text-[#E5DFD3]">
                    <span className="font-semibold">Activar sugerencias proactivas</span> — detecta
                    localmente (sin gastar tokens) portadas bajas con alternativas HD, posibles
                    duplicados, sagas con orden sin confirmar y tomos faltantes.
                  </span>
                </label>
              </div>
            </div>
          )}

          {activeTab === 'mascot' && (
            <div className="space-y-6">
              {mascotError && (
                <div className="flex items-start gap-2 rounded-lg border border-[#D9B6B1] bg-[#FBF2F0] px-3.5 py-2.5 text-xs text-[#7A2722] dark:border-[#5C2B28] dark:bg-[#2C1817] dark:text-[#F0C2BE]">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{mascotError}</span>
                </div>
              )}

              {/* Appearance controls */}
              <div className="space-y-4 rounded-lg border border-[#DDD4C5] bg-[#F7F3EA]/70 p-4 dark:border-[#332D27] dark:bg-[#1E1A16]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5C5347] dark:text-[#B8AFA2]">
                      Apariencia de la mascota flotante
                    </h3>
                    <p className="mt-0.5 text-xs text-[#6B6155] dark:text-[#A39A8C]">
                      Configura cómo se muestra el gusanito animado en la esquina inferior derecha.
                    </p>
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-[#CFC5B4] bg-[#FAF7F0] px-3 py-1.5 text-xs font-medium text-[#2E2924] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3]">
                    <input
                      type="checkbox"
                      checked={mascotPrefs.visible}
                      onChange={(e) => {
                        setMascotError(null);
                        void onSaveMascotPrefs({ visible: e.target.checked }).then(() =>
                          setSaveMessage(
                            e.target.checked
                              ? 'Mascota flotante activada.'
                              : 'Mascota flotante oculta (aún accesible desde «Asistente IA»).'
                          )
                        );
                      }}
                      className="h-4 w-4 accent-[#1F4E43]"
                    />
                    Mostrar mascota flotante
                  </label>
                </div>

                {/* Background mode */}
                <div className="space-y-2">
                  <p className="text-xs font-medium text-[#2E2924] dark:text-[#E5DFD3]">
                    Modo de fondo
                  </p>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    {(
                      [
                        {
                          id: 'transparent' as MascotBackgroundMode,
                          label: 'Transparente puro',
                          hint: 'Por defecto · optimizado para los .webp transparentes',
                        },
                        {
                          id: 'medallion' as MascotBackgroundMode,
                          label: 'Medallón circular',
                          hint: 'Marco circular suave con borde y sombra editorial',
                        },
                        {
                          id: 'auto' as MascotBackgroundMode,
                          label: 'Automático',
                          hint: 'Halo suave translúcido adaptado a tema claro y oscuro',
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setMascotError(null);
                          void onSaveMascotPrefs({ backgroundMode: opt.id }).then(() =>
                            setSaveMessage(`Modo de fondo cambiado a «${opt.label}».`)
                          );
                        }}
                        className={`rounded-lg border p-3 text-left transition-colors ${
                          mascotPrefs.backgroundMode === opt.id
                            ? 'border-[#1F4E43] bg-[#EAF2EF] dark:border-[#5AB39C] dark:bg-[#1A2D28]'
                            : 'border-[#D4CBB9] bg-[#FAF7F0] hover:bg-[#F2ECE0] dark:border-[#3A342C] dark:bg-[#24201B] dark:hover:bg-[#2D2822]'
                        }`}
                      >
                        <p className="text-xs font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                          {opt.label}
                        </p>
                        <p className="mt-1 text-[11px] leading-snug text-[#6B6155] dark:text-[#A39A8C]">
                          {opt.hint}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Size selector */}
                <div className="space-y-2">
                  <p className="text-xs font-medium text-[#2E2924] dark:text-[#E5DFD3]">
                    Tamaño
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        { id: 'small' as MascotSize, label: `Pequeño (${MASCOT_SIZE_PX.small}px)` },
                        {
                          id: 'medium' as MascotSize,
                          label: `Mediano (${MASCOT_SIZE_PX.medium}px · por defecto)`,
                        },
                        { id: 'large' as MascotSize, label: `Grande (${MASCOT_SIZE_PX.large}px)` },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setMascotError(null);
                          void onSaveMascotPrefs({ size: opt.id }).then(() =>
                            setSaveMessage(`Tamaño de mascota ajustado a ${MASCOT_SIZE_PX[opt.id]}px.`)
                          );
                        }}
                        className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
                          mascotPrefs.size === opt.id
                            ? 'border-[#1F4E43] bg-[#1F4E43] text-[#FAF7F0] dark:border-[#4E9A84] dark:bg-[#2A6859]'
                            : 'border-[#CFC5B4] bg-[#FAF7F0] text-[#2E2924] hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#24201B] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Optional local overrides in userData */}
              <div className="space-y-4 rounded-lg border border-[#DDD4C5] bg-[#F7F3EA]/70 p-4 dark:border-[#332D27] dark:bg-[#1E1A16]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5C5347] dark:text-[#B8AFA2]">
                      Animaciones por estado (personalización local opcional)
                    </h3>
                    <p className="mt-0.5 text-xs text-[#6B6155] dark:text-[#A39A8C]">
                      Puedes reemplazar cualquier estado con un archivo local (
                      <span className="font-mono">.webp, .gif, .png, .webm</span>). Se guarda solo en{' '}
                      <span className="font-mono">userData</span> y nunca en GitHub.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busyMascotState !== null}
                    onClick={() => {
                      setMascotError(null);
                      setBusyMascotState('all');
                      void onResetMascotOverrides()
                        .then(() => setSaveMessage('Gusanito restaurado a sus 7 animaciones por defecto.'))
                        .catch((err) =>
                          setMascotError(
                            err instanceof Error
                              ? err.message
                              : 'No se pudo restaurar la mascota.'
                          )
                        )
                        .finally(() => setBusyMascotState(null));
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#CFC5B4] bg-[#FAF7F0] px-3 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] disabled:opacity-50 dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27] whitespace-nowrap"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restaurar gusanito por defecto
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {MASCOT_STATE_CATALOG.map((item) => {
                    const customOverride = mascotPrefs.customOverrides[item.state];
                    const resolved = resolveMascotAsset(item.state, mascotPrefs.customOverrides);
                    const isBusy = busyMascotState === item.state;
                    return (
                      <div
                        key={item.state}
                        className="flex items-center gap-3 rounded-lg border border-[#DDD4C5] bg-[#FAF7F0] p-2.5 dark:border-[#3A342C] dark:bg-[#24201B]"
                      >
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#E5DDD0] bg-[#F2ECE0]/70 dark:border-[#332D27] dark:bg-[#1B1815]">
                          {resolved.src ? (
                            resolved.isVideo ? (
                              <video
                                src={resolved.src}
                                autoPlay
                                loop
                                muted
                                playsInline
                                className="h-11 w-11 object-contain"
                              />
                            ) : (
                              <img
                                src={resolved.src}
                                alt={item.label}
                                className="h-11 w-11 object-contain"
                              />
                            )
                          ) : null}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <p className="truncate text-xs font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                              {item.label}
                            </p>
                            {customOverride && (
                              <span className="rounded bg-[#EAF2EF] px-1.5 py-0.5 text-[10px] font-medium text-[#1F4E43] dark:bg-[#1A2D28] dark:text-[#6EC5AD]">
                                Local
                              </span>
                            )}
                          </div>
                          <p className="truncate text-[11px] text-[#6B6155] dark:text-[#A39A8C]">
                            {customOverride ? customOverride.fileName : item.description}
                          </p>
                          <div className="mt-1.5 flex items-center gap-2">
                            <button
                              type="button"
                              disabled={!window.epubPrep || busyMascotState !== null}
                              title={
                                window.epubPrep
                                  ? 'Elegir archivo .webp, .gif, .png o .webm desde tu equipo'
                                  : 'Disponible en la aplicación de escritorio Electron'
                              }
                              onClick={() => {
                                setMascotError(null);
                                setBusyMascotState(item.state);
                                void onPickMascotOverride(item.state)
                                  .then((updated) => {
                                    if (updated) {
                                      setSaveMessage(
                                        `Animación personalizada guardada en userData para «${item.label}».`
                                      );
                                    }
                                  })
                                  .catch((err) =>
                                    setMascotError(
                                      err instanceof Error
                                        ? err.message
                                        : 'No se pudo cargar la animación seleccionada.'
                                    )
                                  )
                                  .finally(() => setBusyMascotState(null));
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[#CFC5B4] bg-[#F6F1E7] px-2 py-0.5 text-[11px] font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] disabled:opacity-50 dark:border-[#3E372F] dark:bg-[#2B2621] dark:text-[#E5DFD3] dark:hover:bg-[#352F29]"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Upload className="h-3 w-3" />
                              )}
                              Reemplazar
                            </button>
                            {customOverride && (
                              <button
                                type="button"
                                disabled={busyMascotState !== null}
                                onClick={() => {
                                  setMascotError(null);
                                  setBusyMascotState(item.state);
                                  void onResetMascotOverrides(item.state)
                                    .then(() =>
                                      setSaveMessage(`Estado «${item.label}» restaurado por defecto.`)
                                    )
                                    .finally(() => setBusyMascotState(null));
                                }}
                                className="text-[11px] font-medium text-[#8E2A2A] hover:underline dark:text-red-400"
                              >
                                Restaurar
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-4 border-t border-[#DDD4C5] px-6 py-4 dark:border-[#332D27]">
          <div className="text-xs">
            {saveMessage && (
              <span className="font-medium text-[#1F4E43] dark:text-[#5AB39C]">{saveMessage}</span>
            )}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {activeTab === 'paths' && (
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={isSaving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E43] px-4 py-2 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] disabled:opacity-60 dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
              >
                <Save className="h-3.5 w-3.5" />
                {isSaving ? 'Guardando…' : 'Guardar configuración'}
              </button>
            )}
            {activeTab === 'ai' && (
              <button
                type="button"
                onClick={() => void handleSaveAiConfig()}
                disabled={isSavingAi}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E43] px-4 py-2 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] disabled:opacity-60 dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
              >
                <Save className="h-3.5 w-3.5" />
                {isSavingAi ? 'Guardando…' : 'Guardar configuración IA'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
