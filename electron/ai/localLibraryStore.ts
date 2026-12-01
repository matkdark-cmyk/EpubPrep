import fs from 'node:fs';
import path from 'node:path';
import type {
  LocalLibraryAccessConfig,
  LocalLibraryPathKind,
  LocalLibraryPermission,
} from '../../src/types/epub.ts';

const CONFIG_FILENAME = 'local-library-access.json';
const VALID_PERMISSIONS: ReadonlySet<LocalLibraryPermission> = new Set([
  'unset',
  'ask_every_time',
  'granted_always',
  'denied',
]);

const SQLITE_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3']);

export function detectLocalLibraryPathKind(targetPath: string): LocalLibraryPathKind {
  const trimmed = targetPath.trim();
  if (!trimmed) return null;

  const ext = path.extname(trimmed).toLowerCase();
  if (SQLITE_EXTENSIONS.has(ext)) {
    return 'sqlite';
  }
  return 'directory';
}

export function isValidLocalLibraryPermission(value: unknown): value is LocalLibraryPermission {
  return typeof value === 'string' && VALID_PERMISSIONS.has(value as LocalLibraryPermission);
}

/**
 * Local-only store residing exclusively inside Electron's app.getPath('userData').
 * Never ships with default personal paths, NAS IPs, or pre-granted permissions.
 * Fresh installs and repository clones always start empty with permission = 'unset'.
 */
export class LocalLibraryAccessStore {
  private readonly configFilePath: string;

  constructor(options: { userDataDir: string }) {
    fs.mkdirSync(options.userDataDir, { recursive: true });
    this.configFilePath = path.join(options.userDataDir, CONFIG_FILENAME);
  }

  public getConfigFilePath(): string {
    return this.configFilePath;
  }

  public getConfig(): LocalLibraryAccessConfig {
    try {
      if (!fs.existsSync(this.configFilePath)) {
        return {
          libraryPath: '',
          pathKind: null,
          permission: 'unset',
          epubInternalReadPermission: 'unset',
          updatedAt: '',
        };
      }
      const raw = fs.readFileSync(this.configFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LocalLibraryAccessConfig>;
      const libraryPath = typeof parsed.libraryPath === 'string' ? parsed.libraryPath.trim() : '';
      const pathKind = libraryPath ? detectLocalLibraryPathKind(libraryPath) : null;
      const permission: LocalLibraryPermission = isValidLocalLibraryPermission(parsed.permission)
        ? parsed.permission
        : 'unset';
      const epubInternalReadPermission: LocalLibraryPermission = isValidLocalLibraryPermission(
        parsed.epubInternalReadPermission
      )
        ? parsed.epubInternalReadPermission
        : 'unset';

      return {
        libraryPath,
        pathKind,
        permission,
        epubInternalReadPermission,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      };
    } catch {
      return {
        libraryPath: '',
        pathKind: null,
        permission: 'unset',
        epubInternalReadPermission: 'unset',
        updatedAt: '',
      };
    }
  }

  public getEpubInternalReadPermission(): LocalLibraryPermission {
    return this.getConfig().epubInternalReadPermission ?? 'unset';
  }

  public saveEpubInternalReadPermission(
    epubInternalReadPermission: LocalLibraryPermission
  ): LocalLibraryAccessConfig {
    return this.saveConfig({ epubInternalReadPermission });
  }

  public saveConfig(partial: {
    libraryPath?: string;
    permission?: LocalLibraryPermission;
    epubInternalReadPermission?: LocalLibraryPermission;
  }): LocalLibraryAccessConfig {
    const current = this.getConfig();
    const nextPath =
      typeof partial.libraryPath === 'string' ? partial.libraryPath.trim() : current.libraryPath;
    const nextKind = nextPath ? detectLocalLibraryPathKind(nextPath) : null;

    let nextPermission: LocalLibraryPermission = current.permission;
    if (isValidLocalLibraryPermission(partial.permission)) {
      nextPermission = partial.permission;
    } else if (!nextPath) {
      nextPermission = 'unset';
    } else if (nextPath !== current.libraryPath && current.permission === 'denied') {
      // Choosing a new path resets prior denial to unset so the user can decide explicitly
      nextPermission = 'unset';
    }

    const currentInternalPerm: LocalLibraryPermission = isValidLocalLibraryPermission(
      current.epubInternalReadPermission
    )
      ? current.epubInternalReadPermission
      : 'unset';
    const nextEpubInternalReadPermission: LocalLibraryPermission = isValidLocalLibraryPermission(
      partial.epubInternalReadPermission
    )
      ? partial.epubInternalReadPermission
      : currentInternalPerm;

    const updated: LocalLibraryAccessConfig = {
      libraryPath: nextPath,
      pathKind: nextKind,
      permission: nextPermission,
      epubInternalReadPermission: nextEpubInternalReadPermission,
      updatedAt: new Date().toISOString(),
    };

    fs.mkdirSync(path.dirname(this.configFilePath), { recursive: true });
    fs.writeFileSync(this.configFilePath, JSON.stringify(updated, null, 2), 'utf8');
    return updated;
  }

  public revokeAndForget(): LocalLibraryAccessConfig {
    const cleared: LocalLibraryAccessConfig = {
      libraryPath: '',
      pathKind: null,
      permission: 'unset',
      epubInternalReadPermission: 'unset',
      updatedAt: new Date().toISOString(),
    };
    try {
      if (fs.existsSync(this.configFilePath)) {
        fs.unlinkSync(this.configFilePath);
      }
    } catch {
      fs.writeFileSync(this.configFilePath, JSON.stringify(cleared, null, 2), 'utf8');
    }
    return cleared;
  }
}
