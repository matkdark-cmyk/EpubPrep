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
  TransferMode,
} from '../types/epub.ts';

interface SettingsModalProps {
  settings: AppSettings;
  canonicalAuthors: CanonicalAlias[];
  canonicalSeries: CanonicalAlias[];
  onSaveSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  onUpsertAuthorAlias: (variant: string, canonical: string) => Promise<void>;
  onDeleteAuthorAlias: (id: number) => Promise<void>;
  onUpsertSeriesAlias: (variant: string, canonical: string) => Promise<void>;
  onDeleteSeriesAlias: (id: number) => Promise<void>;
  onClose: () => void;
}

type ModalTab = 'paths' | 'dictionary';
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
  onSaveSettings,
  onUpsertAuthorAlias,
  onDeleteAuthorAlias,
  onUpsertSeriesAlias,
  onDeleteSeriesAlias,
  onClose,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('paths');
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
