import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { formatRenamePreview } from '../lib/reviewHelpers.ts';
import type {
  AppSettings,
  CanonicalAlias,
  DirectoryAccessResult,
  SearchSourceCategory,
  SearchSourceConfig,
  SearchSourceEngine,
  SourceOpenMode,
  TransferMode,
} from '../types/epub.ts';

export type SettingsModalTab = 'paths' | 'dictionary' | 'sources';

interface SettingsModalProps {
  settings: AppSettings;
  canonicalAuthors: CanonicalAlias[];
  canonicalSeries: CanonicalAlias[];
  searchSources: SearchSourceConfig[];
  initialTab?: SettingsModalTab;
  onSaveSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  onUpsertAuthorAlias: (variant: string, canonical: string) => Promise<void>;
  onDeleteAuthorAlias: (id: number) => Promise<void>;
  onUpsertSeriesAlias: (variant: string, canonical: string) => Promise<void>;
  onDeleteSeriesAlias: (id: number) => Promise<void>;
  onUpsertSearchSource: (source: Omit<SearchSourceConfig, 'updatedAt'>) => Promise<void>;
  onDeleteSearchSource: (id: string) => Promise<void>;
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

export function SettingsModal({
  settings,
  canonicalAuthors,
  canonicalSeries,
  searchSources,
  initialTab = 'paths',
  onSaveSettings,
  onUpsertAuthorAlias,
  onDeleteAuthorAlias,
  onUpsertSeriesAlias,
  onDeleteSeriesAlias,
  onUpsertSearchSource,
  onDeleteSearchSource,
  onClose,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsModalTab>(initialTab);
  const [dictTab, setDictTab] = useState<DictTab>('authors');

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

  // Editable drafts for search sources + add custom source form
  const [sourceDrafts, setSourceDrafts] = useState<Record<string, SearchSourceConfig>>({});
  const [newSrcName, setNewSrcName] = useState('');
  const [newSrcCategory, setNewSrcCategory] = useState<SearchSourceCategory>('repository');
  const [newSrcEngine, setNewSrcEngine] = useState<SearchSourceEngine>('html_scrape');
  const [newSrcBaseUrl, setNewSrcBaseUrl] = useState('');
  const [newSrcTemplate, setNewSrcTemplate] = useState('');
  const [newSrcOpenMode, setNewSrcOpenMode] = useState<SourceOpenMode>('external');
  const [sourceError, setSourceError] = useState<string | null>(null);

  useEffect(() => {
    const map: Record<string, SearchSourceConfig> = {};
    for (const src of searchSources) {
      map[src.id] = src;
    }
    setSourceDrafts(map);
  }, [searchSources]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#14110E]/70 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={onClose}
    >
      <div
        className="book-paper flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#D4CBB9] dark:border-[#3A342C]"
        onClick={(e) => e.stopPropagation()}
      >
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
            className="rounded-lg p-1.5 text-[#6B6155] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Section tabs */}
        <div className="flex items-center gap-1 border-b border-[#DDD4C5] bg-[#F2ECE0]/70 px-6 py-2 dark:border-[#332D27] dark:bg-[#1B1815]">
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
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {activeTab === 'paths' ? (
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
          ) : (
            <div className="space-y-5">
              {/* Sub-switch Authors vs Series */}
              <div className="flex items-center justify-between gap-4">
                <div className="inline-flex rounded-lg border border-[#D4CBB9] bg-[#F2ECE0] p-1 dark:border-[#3B342C] dark:bg-[#1B1815]">
                  <button
                    type="button"
                    onClick={() => {
                      setDictTab('authors');
                      setAliasError(null);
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
                        <th className="w-16 px-3.5 py-2.5 text-right font-medium">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E7DFD2] dark:divide-[#2C2722]">
                      {activeAliases.map((alias) => (
                        <tr key={alias.id}>
                          <td className="px-3.5 py-2.5 text-[#5C5347] dark:text-[#BEB5A7]">
                            {alias.variant}
                          </td>
                          <td className="px-3.5 py-2.5 font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                            {alias.canonical}
                          </td>
                          <td className="px-3.5 py-2.5 text-right">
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
                          </td>
                        </tr>
                      ))}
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
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-4 border-t border-[#DDD4C5] px-6 py-4 dark:border-[#332D27]">
          <div className="text-xs">
            {saveMessage && (
              <span className="font-medium text-[#1F4E43] dark:text-[#5AB39C]">{saveMessage}</span>
            )}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-4 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
            >
              Cerrar
            </button>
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
          </div>
        </div>
      </div>
    </div>
  );
}
