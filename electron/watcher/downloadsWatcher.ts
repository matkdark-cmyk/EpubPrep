import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readEpubFile, scanEpubPaths } from '../epub/reader.ts';
import type { EpubBook, EpubReadError, ScanResult, WatcherDetectedPayload } from '../../src/types/epub.ts';

export interface DownloadsWatcherOptions {
  enabled: boolean;
  dir: string;
  onDetected: (payload: WatcherDetectedPayload) => void;
  onLogError?: (scope: string, error: unknown) => void;
  pollIntervalMs?: number;
  stabilityCheckMs?: number;
}

function isCompatibleEpubPath(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  if (!base.endsWith('.epub')) return false;
  if (base.startsWith('~$') || base.startsWith('.')) return false;
  return true;
}

function normalizePathKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export class DownloadsWatcher {
  private enabled: boolean;
  private dir: string;
  private readonly onDetected: (payload: WatcherDetectedPayload) => void;
  private readonly onLogError?: (scope: string, error: unknown) => void;
  private readonly pollIntervalMs: number;
  private readonly stabilityCheckMs: number;

  private fsWatcher: fsSync.FSWatcher | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private isScanning = false;
  private isStopped = true;

  // Map normalized file path -> signature ("size:mtimeMs") already seen or processed
  private knownSignatures = new Map<string, string>();
  private inFlightPaths = new Set<string>();
  private pendingBooks: EpubBook[] = [];
  private pendingErrors: EpubReadError[] = [];

  constructor(options: DownloadsWatcherOptions) {
    this.enabled = options.enabled;
    this.dir = options.dir.trim();
    this.onDetected = options.onDetected;
    this.onLogError = options.onLogError;
    this.pollIntervalMs = options.pollIntervalMs ?? 3500;
    this.stabilityCheckMs = options.stabilityCheckMs ?? 650;
  }

  public start(): void {
    this.stop();
    this.isStopped = false;
    if (!this.enabled || !this.dir) return;

    const targetDir = path.resolve(this.dir);
    if (!fsSync.existsSync(targetDir)) return;

    this.snapshotExistingFilesSync(targetDir);

    try {
      this.fsWatcher = fsSync.watch(targetDir, { persistent: false }, (_eventType, fileName) => {
        if (!fileName || this.isStopped) return;
        const fullPath = path.join(targetDir, fileName.toString());
        if (isCompatibleEpubPath(fullPath)) {
          void this.inspectCandidateFile(fullPath);
        }
      });
      this.fsWatcher.on('error', (error) => {
        this.onLogError?.('watcher:fsWatch', error);
      });
    } catch (error) {
      this.onLogError?.('watcher:start', error);
    }

    // Resilient polling fallback catches browser temp-file renames (.crdownload/.part -> .epub) reliably on Windows
    this.pollTimer = setInterval(() => {
      void this.pollDirectory();
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  public updateConfig(next: { enabled: boolean; dir: string }): void {
    const cleanDir = next.dir.trim();
    const changed = this.enabled !== next.enabled || this.dir !== cleanDir;
    this.enabled = next.enabled;
    this.dir = cleanDir;

    if (!changed && !this.isStopped) return;
    this.knownSignatures.clear();
    this.inFlightPaths.clear();
    if (this.enabled && this.dir) {
      this.start();
    } else {
      this.stop();
    }
  }

  public markPathsKnown(paths: string[]): void {
    for (const filePath of paths) {
      if (!filePath) continue;
      const key = normalizePathKey(filePath);
      try {
        const stat = fsSync.statSync(filePath);
        if (stat.isFile()) {
          this.knownSignatures.set(key, `${stat.size}:${Math.trunc(stat.mtimeMs)}`);
        }
      } catch {
        this.knownSignatures.set(key, 'known');
      }
    }
  }

  public async scanNow(): Promise<ScanResult> {
    if (!this.dir) {
      return { books: [], errors: [], totalFound: 0 };
    }
    const targetDir = path.resolve(this.dir);
    if (!fsSync.existsSync(targetDir)) {
      return { books: [], errors: [], totalFound: 0 };
    }

    const entries = await fs.readdir(targetDir, { withFileTypes: true });
    const epubPaths = entries
      .filter((entry) => entry.isFile() && isCompatibleEpubPath(entry.name))
      .map((entry) => path.join(targetDir, entry.name));

    if (epubPaths.length === 0) {
      return { books: [], errors: [], totalFound: 0 };
    }

    const result = await scanEpubPaths(epubPaths);
    this.markPathsKnown(epubPaths);
    return result;
  }

  public stop(): void {
    this.isStopped = true;
    if (this.fsWatcher) {
      try {
        this.fsWatcher.close();
      } catch {
        // Ignore close errors
      }
      this.fsWatcher = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.pendingBooks = [];
    this.pendingErrors = [];
  }

  private snapshotExistingFilesSync(targetDir: string): void {
    try {
      const entries = fsSync.readdirSync(targetDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !isCompatibleEpubPath(entry.name)) continue;
        const fullPath = path.join(targetDir, entry.name);
        try {
          const stat = fsSync.statSync(fullPath);
          this.knownSignatures.set(
            normalizePathKey(fullPath),
            `${stat.size}:${Math.trunc(stat.mtimeMs)}`
          );
        } catch {
          // Ignore transient stat error during startup snapshot
        }
      }
    } catch (error) {
      this.onLogError?.('watcher:snapshot', error);
    }
  }

  private async pollDirectory(): Promise<void> {
    if (this.isStopped || !this.enabled || !this.dir || this.isScanning) return;
    const targetDir = path.resolve(this.dir);
    this.isScanning = true;
    try {
      const entries = await fs.readdir(targetDir, { withFileTypes: true });
      for (const entry of entries) {
        if (this.isStopped) break;
        if (!entry.isFile() || !isCompatibleEpubPath(entry.name)) continue;
        const fullPath = path.join(targetDir, entry.name);
        await this.inspectCandidateFile(fullPath);
      }
    } catch {
      // Directory may be temporarily unavailable
    } finally {
      this.isScanning = false;
    }
  }

  private async waitForStableFile(filePath: string): Promise<string | null> {
    let previousSig = '';
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (this.isStopped) return null;
      try {
        const stat = await fs.stat(filePath);
        if (!stat.isFile() || stat.size === 0) {
          await delay(this.stabilityCheckMs);
          continue;
        }
        const sig = `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
        if (sig === previousSig) {
          return sig;
        }
        previousSig = sig;
      } catch {
        return null;
      }
      await delay(this.stabilityCheckMs);
    }
    return previousSig || null;
  }

  private async inspectCandidateFile(filePath: string): Promise<void> {
    if (this.isStopped || !isCompatibleEpubPath(filePath)) return;
    const key = normalizePathKey(filePath);
    if (this.inFlightPaths.has(key)) return;

    try {
      const initialStat = await fs.stat(filePath);
      if (!initialStat.isFile()) return;
      const initialSig = `${initialStat.size}:${Math.trunc(initialStat.mtimeMs)}`;
      if (this.knownSignatures.get(key) === initialSig) return;
    } catch {
      return;
    }

    this.inFlightPaths.add(key);
    try {
      const stableSig = await this.waitForStableFile(filePath);
      if (!stableSig || this.isStopped) return;
      if (this.knownSignatures.get(key) === stableSig) return;

      this.knownSignatures.set(key, stableSig);
      try {
        const book = await readEpubFile(filePath);
        if (!this.isStopped) {
          this.pendingBooks.push(book);
          this.scheduleFlush();
        }
      } catch (error) {
        if (!this.isStopped) {
          this.pendingErrors.push({
            filePath,
            fileName: path.basename(filePath),
            message:
              error instanceof Error
                ? error.message
                : 'No se pudo leer el archivo EPUB detectado.',
          });
          this.scheduleFlush();
        }
      }
    } finally {
      this.inFlightPaths.delete(key);
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
    }
    // Batch rapid multi-file downloads (e.g. downloading a full saga) into a single clean emission
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (this.isStopped) return;
      if (this.pendingBooks.length === 0 && this.pendingErrors.length === 0) return;

      const payload: WatcherDetectedPayload = {
        books: this.pendingBooks,
        errors: this.pendingErrors,
        watchedDir: this.dir,
      };
      this.pendingBooks = [];
      this.pendingErrors = [];
      this.onDetected(payload);
    }, 450);
  }
}
