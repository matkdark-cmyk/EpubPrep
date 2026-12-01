import fs from 'node:fs';
import path from 'node:path';
import type {
  DuplicateDestinationMode,
  DuplicateQuarantineConfig,
} from '../../src/types/epub.ts';

const CONFIG_FILENAME = 'duplicates-quarantine-config.json';
const VALID_MODES: ReadonlySet<DuplicateDestinationMode> = new Set(['folder', 'trash']);

export function isValidDuplicateDestinationMode(
  value: unknown
): value is DuplicateDestinationMode {
  return typeof value === 'string' && VALID_MODES.has(value as DuplicateDestinationMode);
}

/**
 * Local-only duplicate quarantine configuration stored strictly inside app.getPath('userData').
 * Never ships with hardcoded personal paths on GitHub; fresh installs start with mode='folder'
 * and baseDir='' until the user picks their preferred local base folder.
 */
export class DuplicateQuarantineStore {
  private readonly configFilePath: string;

  constructor(options: { userDataDir: string }) {
    fs.mkdirSync(options.userDataDir, { recursive: true });
    this.configFilePath = path.join(options.userDataDir, CONFIG_FILENAME);
  }

  public getConfigFilePath(): string {
    return this.configFilePath;
  }

  public getConfig(): DuplicateQuarantineConfig {
    try {
      if (!fs.existsSync(this.configFilePath)) {
        return {
          mode: 'folder',
          baseDir: '',
          updatedAt: '',
        };
      }
      const raw = fs.readFileSync(this.configFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DuplicateQuarantineConfig>;
      return {
        mode: isValidDuplicateDestinationMode(parsed.mode) ? parsed.mode : 'folder',
        baseDir: typeof parsed.baseDir === 'string' ? parsed.baseDir.trim() : '',
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      };
    } catch {
      return {
        mode: 'folder',
        baseDir: '',
        updatedAt: '',
      };
    }
  }

  public saveConfig(partial: {
    mode?: DuplicateDestinationMode;
    baseDir?: string;
  }): DuplicateQuarantineConfig {
    const current = this.getConfig();
    const updated: DuplicateQuarantineConfig = {
      mode: isValidDuplicateDestinationMode(partial.mode) ? partial.mode : current.mode,
      baseDir: typeof partial.baseDir === 'string' ? partial.baseDir.trim() : current.baseDir,
      updatedAt: new Date().toISOString(),
    };

    fs.mkdirSync(path.dirname(this.configFilePath), { recursive: true });
    fs.writeFileSync(this.configFilePath, JSON.stringify(updated, null, 2), 'utf8');
    return updated;
  }

  public resetConfig(): DuplicateQuarantineConfig {
    const cleared: DuplicateQuarantineConfig = {
      mode: 'folder',
      baseDir: '',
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
