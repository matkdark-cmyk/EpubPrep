import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ImageOff,
  ImagePlus,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import type {
  BookNormalizationProposal,
  EpubBook,
  ProviderCoverCandidate,
  SelectedCoverDraft,
} from '../types/epub.ts';

interface CoverPickerProps {
  book: EpubBook;
  currentSelection: SelectedCoverDraft | null;
  proposal?: BookNormalizationProposal;
  onConfirm: (selection: SelectedCoverDraft | null) => void;
  onClose: () => void;
}

interface MeasuredDims {
  width: number;
  height: number;
}

function readBrowserImageFile(file: File): Promise<SelectedCoverDraft> {
  return new Promise((resolve, reject) => {
    const ext = file.name.toLowerCase();
    if (!/\.(jpe?g|png|webp)$/.test(ext) && !file.type.startsWith('image/')) {
      reject(new Error('Formato no compatible. Selecciona una imagen JPG, PNG o WebP.'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        reject(new Error('La imagen seleccionada está vacía.'));
        return;
      }

      const img = new Image();
      img.onload = () => {
        resolve({
          source: 'local',
          label: `Imagen local (${file.name})`,
          previewUrl: dataUrl,
          dataUrl,
          mimeType: file.type || 'image/jpeg',
          width: img.naturalWidth || null,
          height: img.naturalHeight || null,
          sizeBytes: file.size,
          sizeKb: Math.round((file.size / 1024) * 10) / 10,
        });
      };
      img.onerror = () => {
        reject(new Error('El archivo no es una imagen válida.'));
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function CoverPicker({
  book,
  currentSelection,
  proposal,
  onConfirm,
  onClose,
}: CoverPickerProps) {
  const [draftCover, setDraftCover] = useState<SelectedCoverDraft | null>(currentSelection);
  const [measuredDims, setMeasuredDims] = useState<Record<string, MeasuredDims>>({});
  const [failedUrls, setFailedUrls] = useState<Set<string>>(new Set());
  const [localError, setLocalError] = useState<string | null>(null);
  const [isDraggingLocal, setIsDraggingLocal] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const candidates: ProviderCoverCandidate[] = proposal?.coverCandidates ?? [];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSelectCandidate = useCallback(
    (cand: ProviderCoverCandidate) => {
      setLocalError(null);
      const measured = measuredDims[cand.url];
      setDraftCover({
        source: cand.provider,
        label: cand.label,
        previewUrl: cand.url,
        remoteUrl: cand.url,
        width: measured?.width ?? cand.width,
        height: measured?.height ?? cand.height,
      });
    },
    [measuredDims]
  );

  const handleRevertToOriginal = useCallback(() => {
    setLocalError(null);
    setDraftCover(null);
  }, []);

  const handlePickLocalCover = useCallback(async () => {
    setLocalError(null);
    if (window.epubPrep) {
      try {
        const picked = await window.epubPrep.pickLocalCoverImage();
        if (picked) {
          setDraftCover(picked);
        }
      } catch (error) {
        setLocalError(error instanceof Error ? error.message : 'No se pudo cargar la imagen local.');
      }
      return;
    }
    fileInputRef.current?.click();
  }, []);

  const handleLocalFileObject = useCallback(async (file: File) => {
    setLocalError(null);
    try {
      if (window.epubPrep) {
        const filePath = window.epubPrep.getPathForFile(file);
        if (filePath) {
          const loaded = await window.epubPrep.readLocalCoverImage(filePath);
          setDraftCover(loaded);
          return;
        }
      }
      const loaded = await readBrowserImageFile(file);
      setDraftCover(loaded);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'No se pudo cargar la imagen.');
    }
  }, []);

  const activePreviewUrl = draftCover?.previewUrl ?? book.cover?.dataUrl ?? null;
  const activeDims = draftCover
    ? draftCover.width && draftCover.height
      ? `${draftCover.width} × ${draftCover.height} px`
      : 'Resolución detectada al cargar'
    : book.cover?.width && book.cover?.height
      ? `${book.cover.width} × ${book.cover.height} px`
      : 'Sin dimensiones';

  const activeSizeText = draftCover?.sizeKb
    ? `${draftCover.sizeKb} KB`
    : !draftCover && book.cover
      ? `${book.cover.sizeKb} KB`
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#14110E]/70 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cover-picker-title"
      onClick={onClose}
    >
      <div
        className="book-paper flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[#D4CBB9] dark:border-[#3A342C]"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleLocalFileObject(file);
            e.target.value = '';
          }}
        />

        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#DDD4C5] px-6 py-4 dark:border-[#332D27]">
          <div className="min-w-0">
            <h2
              id="cover-picker-title"
              className="truncate text-lg font-semibold text-[#1E1B18] dark:text-[#F2EDE4]"
            >
              Comparador de portadas
            </h2>
            <p className="mt-0.5 truncate text-xs text-[#6B6155] dark:text-[#A39A8C]">
              {book.title || book.fileName}
              {book.authorDisplay ? ` · ${book.authorDisplay}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar comparador de portadas"
            className="rounded-lg p-1.5 text-[#6B6155] transition-colors hover:bg-[#ECE4D5] hover:text-[#1E1B18] dark:text-[#A39A8C] dark:hover:bg-[#322D27] dark:hover:text-[#F0EBE1]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body: Side-by-side comparison */}
        <div className="grid flex-1 grid-cols-1 gap-6 overflow-y-auto p-6 lg:grid-cols-12">
          {/* Left: Current EPUB Cover vs Active Selection */}
          <div className="space-y-5 lg:col-span-5">
            <div className="grid grid-cols-2 gap-4">
              {/* Original EPUB cover */}
              <div className="space-y-2">
                <p className="text-xs font-medium text-[#6B6155] dark:text-[#A09688]">
                  Portada original del EPUB
                </p>
                <div className="book-cover-frame flex aspect-[2/3] w-full items-center justify-center overflow-hidden rounded-r-md rounded-l-[2px] border border-[#D4CBB9] bg-[#EFE9DC] dark:border-[#3D3730] dark:bg-[#27231E]">
                  {book.cover ? (
                    <img
                      src={book.cover.dataUrl}
                      alt="Portada original del EPUB"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 px-3 text-center text-[#8B7E6C] dark:text-[#8E8477]">
                      <ImageOff className="h-6 w-6" />
                      <span className="text-xs">Sin portada</span>
                    </div>
                  )}
                </div>
                <div className="font-mono text-xs tabular-nums text-[#5C5347] dark:text-[#B8AFA2]">
                  {book.cover ? (
                    <>
                      <p>
                        {book.cover.width && book.cover.height
                          ? `${book.cover.width} × ${book.cover.height} px`
                          : 'Dimensiones N/D'}
                      </p>
                      <p className="text-[#756A5C] dark:text-[#968D80]">{book.cover.sizeKb} KB</p>
                    </>
                  ) : (
                    <p>—</p>
                  )}
                </div>
              </div>

              {/* Proposed / Selected cover */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#1F4E43] dark:text-[#5AB39C]">
                  {draftCover ? 'Portada seleccionada' : 'Selección actual (original)'}
                </p>
                <div className="book-cover-frame flex aspect-[2/3] w-full items-center justify-center overflow-hidden rounded-r-md rounded-l-[2px] border-2 border-[#1F4E43] bg-[#EFE9DC] dark:border-[#4E9A84] dark:bg-[#27231E]">
                  {activePreviewUrl ? (
                    <img
                      src={activePreviewUrl}
                      alt="Portada seleccionada"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 px-3 text-center text-[#8B7E6C] dark:text-[#8E8477]">
                      <ImageOff className="h-6 w-6" />
                      <span className="text-xs">Sin portada</span>
                    </div>
                  )}
                </div>
                <div className="text-xs">
                  <p className="truncate font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                    {draftCover ? draftCover.label : 'Original del EPUB'}
                  </p>
                  <p className="font-mono tabular-nums text-[#5C5347] dark:text-[#B8AFA2]">
                    {activeDims}
                    {activeSizeText ? ` · ${activeSizeText}` : ''}
                  </p>
                </div>
              </div>
            </div>

            {draftCover && (
              <button
                type="button"
                onClick={handleRevertToOriginal}
                className="inline-flex items-center gap-2 rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-3.5 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Revertir a portada original
              </button>
            )}

            {/* Local Cover Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDraggingLocal(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDraggingLocal(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDraggingLocal(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void handleLocalFileObject(file);
              }}
              className={`rounded-lg border border-dashed p-4 text-center transition-colors ${
                isDraggingLocal
                  ? 'border-[#1F4E43] bg-[#EBF3F0] dark:border-[#5AB39C] dark:bg-[#1B2D28]'
                  : 'border-[#C7BCA9] bg-[#F3EDE1]/70 dark:border-[#433C34] dark:bg-[#1A1714]/70'
              }`}
            >
              <Upload className="mx-auto h-5 w-5 text-[#1F4E43] dark:text-[#5AB39C]" />
              <p className="mt-2 text-xs font-medium text-[#2E2924] dark:text-[#E5DFD3]">
                Arrastra una imagen local (.jpg, .png, .webp) aquí
              </p>
              <button
                type="button"
                onClick={() => void handlePickLocalCover()}
                className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border border-[#CFC5B4] bg-[#FBF8F1] px-3 py-1.5 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                Cargar imagen desde equipo
              </button>
              {localError && (
                <p className="mt-2 text-xs font-medium text-[#9B2C25] dark:text-[#E5847D]">
                  {localError}
                </p>
              )}
            </div>
          </div>

          {/* Right: Provider Candidates Grid */}
          <div className="space-y-3 lg:col-span-7">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#1E1B18] dark:text-[#F0EBE1]">
                Portadas encontradas en proveedores
              </h3>
              <span className="font-mono text-xs tabular-nums text-[#6B6155] dark:text-[#A09688]">
                {candidates.length} {candidates.length === 1 ? 'candidata' : 'candidatas'}
              </span>
            </div>

            {candidates.length === 0 ? (
              <div className="rounded-lg border border-[#DDD4C5] bg-[#F3EDE1]/60 p-8 text-center dark:border-[#332D27] dark:bg-[#191613]/60">
                <ImageOff className="mx-auto h-7 w-7 text-[#9E9281] dark:text-[#665D53]" />
                <p className="mt-3 text-sm font-medium text-[#38312A] dark:text-[#D5CEC2]">
                  No hay portadas de proveedores para este libro todavía
                </p>
                <p className="mt-1 text-xs text-[#756A5C] dark:text-[#9E9588]">
                  Ejecuta «Buscar y normalizar» para consultar Apple Books, Google Books y Open Library,
                  o carga una imagen local desde el panel izquierdo.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                {candidates.map((cand) => {
                  const isSelected = draftCover?.remoteUrl === cand.url;
                  const dims = measuredDims[cand.url];
                  const failed = failedUrls.has(cand.url);
                  const width = dims?.width ?? cand.width;
                  const height = dims?.height ?? cand.height;

                  return (
                    <button
                      key={cand.url}
                      type="button"
                      disabled={failed}
                      onClick={() => handleSelectCandidate(cand)}
                      className={`group flex flex-col rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[#1F4E43] disabled:opacity-50 ${
                        isSelected
                          ? 'border-[#1F4E43] bg-[#EAF2EF] dark:border-[#5AB39C] dark:bg-[#1A2D28]'
                          : 'border-[#DDD4C5] bg-[#FBF8F1]/80 hover:border-[#B5AA9A] hover:bg-[#F3EDE1] dark:border-[#332D27] dark:bg-[#1B1815] dark:hover:border-[#574F46] dark:hover:bg-[#24201C]'
                      }`}
                    >
                      <div className="book-cover-frame relative flex aspect-[2/3] w-full items-center justify-center overflow-hidden rounded-r-sm rounded-l-[2px] bg-[#EFE9DC] dark:bg-[#27231E]">
                        {failed ? (
                          <div className="flex flex-col items-center gap-1 text-[#8B7E6C]">
                            <ImageOff className="h-5 w-5" />
                            <span className="text-[11px]">No disponible</span>
                          </div>
                        ) : (
                          <img
                            src={cand.url}
                            alt={`Candidata ${cand.label}`}
                            referrerPolicy="no-referrer"
                            onLoad={(e) => {
                              const target = e.currentTarget;
                              if (target.naturalWidth && target.naturalHeight) {
                                setMeasuredDims((prev) => ({
                                  ...prev,
                                  [cand.url]: {
                                    width: target.naturalWidth,
                                    height: target.naturalHeight,
                                  },
                                }));
                                // Keep active draft dimensions synchronized if already selected
                                setDraftCover((curr) =>
                                  curr?.remoteUrl === cand.url
                                    ? {
                                        ...curr,
                                        width: target.naturalWidth,
                                        height: target.naturalHeight,
                                      }
                                    : curr
                                );
                              }
                            }}
                            onError={() => {
                              setFailedUrls((prev) => new Set(prev).add(cand.url));
                            }}
                            className="h-full w-full object-cover"
                          />
                        )}
                        {isSelected && (
                          <span className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-[#1F4E43] text-white shadow">
                            <Check className="h-3.5 w-3.5" />
                          </span>
                        )}
                      </div>

                      <div className="mt-2 space-y-0.5">
                        <p className="truncate text-xs font-medium text-[#1E1B18] dark:text-[#F0EBE1]">
                          {cand.label}
                        </p>
                        <p className="font-mono text-[11px] tabular-nums text-[#6B6155] dark:text-[#A09688]">
                          {width && height ? `${width} × ${height} px` : 'Midiendo píxeles…'}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-4 border-t border-[#DDD4C5] px-6 py-4 dark:border-[#332D27]">
          <p className="text-xs text-[#6B6155] dark:text-[#A39A8C]">
            La portada elegida se guarda en la vista previa y se incrustará en el EPUB en el paso de exportación.
          </p>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#CFC5B4] bg-[#F6F1E7] px-4 py-2 text-xs font-medium text-[#2E2924] transition-colors hover:bg-[#ECE4D5] dark:border-[#3E372F] dark:bg-[#27231E] dark:text-[#E5DFD3] dark:hover:bg-[#322D27]"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => onConfirm(draftCover)}
              className="rounded-lg bg-[#1F4E43] px-4 py-2 text-xs font-medium text-[#FAF7F0] transition-colors hover:bg-[#173D34] dark:bg-[#2A6859] dark:hover:bg-[#337B6A]"
            >
              Confirmar portada
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
