import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE']);

export function sanitizeWindowsSegment(raw: string, fallback = 'Libros'): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .replace(/^[. ]+/g, '');

  if (!cleaned) return fallback;
  if (WINDOWS_RESERVED_NAMES.has(cleaned.toUpperCase())) {
    return `${cleaned}_`;
  }
  return cleaned.slice(0, 120).replace(/[. ]+$/g, '') || fallback;
}

export function buildSagaDuplicatesDirName(seriesName?: string | null): string {
  const cleanSaga = sanitizeWindowsSegment(seriesName ?? '', '');
  if (!cleanSaga || /^libros independientes$/i.test(cleanSaga)) {
    return 'Libros duplicados';
  }
  if (/\bduplicados$/i.test(cleanSaga)) {
    return cleanSaga;
  }
  return `${cleanSaga} duplicados`;
}

function getErrnoCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : '';
  }
  return '';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withWindowsLockRetry<T>(
  op: () => Promise<T>,
  maxRetries = 4,
  retryDelayMs = 80
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await op();
    } catch (error) {
      const code = getErrnoCode(error);
      if (attempt < maxRetries && RETRYABLE_FS_CODES.has(code)) {
        attempt += 1;
        await delay(retryDelayMs * attempt);
        continue;
      }
      throw error;
    }
  }
}

/**
 * Resolves a guaranteed non-colliding file path inside targetDir.
 * If "Book.epub" already exists, returns "Book (2).epub", "Book (3).epub", etc.
 * Never overwrites an existing file.
 */
export async function resolveUniqueFilePathInDir(
  targetDir: string,
  fileName: string
): Promise<string> {
  const ext = path.extname(fileName) || '.epub';
  const rawBase = path.basename(fileName, ext);
  const safeBase = sanitizeWindowsSegment(rawBase, 'Libro');
  const safeExt = ext.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '') || '.epub';

  let candidate = path.join(targetDir, `${safeBase}${safeExt}`);
  let suffix = 2;

  while (fsSync.existsSync(candidate)) {
    candidate = path.join(targetDir, `${safeBase} (${suffix})${safeExt}`);
    suffix += 1;
  }

  return candidate;
}

export interface SafeMoveFileOptions {
  renameFn?: (src: string, dest: string) => Promise<void>;
  copyFileFn?: (src: string, dest: string) => Promise<void>;
  unlinkFn?: (target: string) => Promise<void>;
  statFn?: (target: string) => Promise<{ size: number }>;
  maxRetries?: number;
  retryDelayMs?: number;
}

export interface SafeMoveFileResult {
  destinationPath: string;
  usedCrossDeviceFallback: boolean;
  sizeBytes: number;
}

/**
 * Safely moves a file into targetDir:
 * - Creates targetDir recursively
 * - Prevents filename collisions using incremental suffixes "(2)", "(3)"
 * - Retries transient Windows file locks (EBUSY / EPERM / EACCES)
 * - Falls back automatically on EXDEV (cross-drive move) via copy + exact byte-size verification + safe source unlink
 */
export async function safeMoveFile(
  sourcePath: string,
  targetDir: string,
  options: SafeMoveFileOptions = {}
): Promise<SafeMoveFileResult> {
  const resolvedSource = path.resolve(sourcePath);
  const resolvedTargetDir = path.resolve(targetDir);
  const renameFn = options.renameFn ?? ((src, dest) => fs.rename(src, dest));
  const copyFileFn = options.copyFileFn ?? ((src, dest) => fs.copyFile(src, dest));
  const unlinkFn = options.unlinkFn ?? ((target) => fs.unlink(target));
  const statFn = options.statFn ?? ((target) => fs.stat(target));
  const maxRetries = options.maxRetries ?? 4;
  const retryDelayMs = options.retryDelayMs ?? 80;

  const srcStat = await withWindowsLockRetry(() => statFn(resolvedSource), maxRetries, retryDelayMs);
  await fs.mkdir(resolvedTargetDir, { recursive: true });

  const destinationPath = await resolveUniqueFilePathInDir(
    resolvedTargetDir,
    path.basename(resolvedSource)
  );

  try {
    await withWindowsLockRetry(
      () => renameFn(resolvedSource, destinationPath),
      maxRetries,
      retryDelayMs
    );
    return {
      destinationPath,
      usedCrossDeviceFallback: false,
      sizeBytes: srcStat.size,
    };
  } catch (error) {
    const code = getErrnoCode(error);
    if (code !== 'EXDEV') {
      throw error;
    }

    // Cross-device fallback: copy -> verify byte-for-byte size -> remove source
    await withWindowsLockRetry(
      () => copyFileFn(resolvedSource, destinationPath),
      maxRetries,
      retryDelayMs
    );

    const destStat = await withWindowsLockRetry(
      () => statFn(destinationPath),
      maxRetries,
      retryDelayMs
    );

    if (destStat.size !== srcStat.size) {
      await unlinkFn(destinationPath).catch(() => undefined);
      throw new Error(
        `Verificación fallida al mover entre unidades: tamaño destino (${destStat.size} B) distinto del origen (${srcStat.size} B).`
      );
    }

    await withWindowsLockRetry(() => unlinkFn(resolvedSource), maxRetries, retryDelayMs);
    return {
      destinationPath,
      usedCrossDeviceFallback: true,
      sizeBytes: destStat.size,
    };
  }
}

/**
 * Safely moves a file to the OS Recycle Bin / Trash via Electron's shell.trashItem.
 * NEVER performs direct permanent deletion (fs.unlink).
 */
export async function safeTrashFile(
  sourcePath: string,
  trashItemFn: (targetPath: string) => Promise<void>,
  options: { maxRetries?: number; retryDelayMs?: number } = {}
): Promise<void> {
  const resolved = path.resolve(sourcePath);
  const maxRetries = options.maxRetries ?? 4;
  const retryDelayMs = options.retryDelayMs ?? 80;

  await withWindowsLockRetry(() => trashItemFn(resolved), maxRetries, retryDelayMs);
}

/**
 * Returns true if candidatePath resides inside parentDir (or equals parentDir).
 * Handles Windows case-insensitivity and separator normalization safely.
 */
export function isPathInsideDirectory(candidatePath: string, parentDir: string): boolean {
  const cleanCandidate = candidatePath.trim();
  const cleanParent = parentDir.trim();
  if (!cleanCandidate || !cleanParent) return false;

  const normCandidate = path.resolve(cleanCandidate).replace(/[\\/]+/g, path.sep);
  const normParent = path.resolve(cleanParent).replace(/[\\/]+/g, path.sep).replace(/[\\/]+$/, '');

  const isCaseInsensitive =
    process.platform === 'win32' ||
    /^[a-zA-Z]:[\\/]/.test(cleanCandidate) ||
    /^[a-zA-Z]:[\\/]/.test(cleanParent);

  const cmpCandidate = isCaseInsensitive ? normCandidate.toLowerCase() : normCandidate;
  const cmpParent = isCaseInsensitive ? normParent.toLowerCase() : normParent;

  if (cmpCandidate === cmpParent) return true;
  return cmpCandidate.startsWith(`${cmpParent}${path.sep}`);
}
