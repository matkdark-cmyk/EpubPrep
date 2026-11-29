import fs from 'node:fs';
import path from 'node:path';
import type {
  MascotBackgroundMode,
  MascotCustomOverride,
  MascotPreferences,
  MascotPreferencesUpdateInput,
  MascotSize,
  MascotState,
} from '../../src/types/epub.ts';

const VALID_MASCOT_STATES = new Set<MascotState>([
  'sleeping',
  'sorting_books',
  'thinking',
  'personal_mode',
  'proactive_idea',
  'exporting_success',
  'error_confused',
]);

const ALLOWED_EXTENSIONS: Record<string, { mimeType: string; isVideo: boolean }> = {
  '.webp': { mimeType: 'image/webp', isVideo: false },
  '.gif': { mimeType: 'image/gif', isVideo: false },
  '.png': { mimeType: 'image/png', isVideo: false },
  '.webm': { mimeType: 'video/webm', isVideo: true },
};

const MAX_OVERRIDE_BYTES = 8 * 1024 * 1024; // 8 MB safety cap for local mascot assets
const CONFIG_FILE_NAME = 'mascot-config.json';
const OVERRIDES_DIR_NAME = 'mascot-overrides';

interface PersistedOverrideMeta {
  storedFile: string;
  fileName: string;
  mimeType: string;
  isVideo: boolean;
  updatedAt: string;
}

interface PersistedMascotConfig {
  version: 1;
  visible: boolean;
  backgroundMode: MascotBackgroundMode;
  size: MascotSize;
  overrides: Partial<Record<MascotState, PersistedOverrideMeta>>;
}

function isValidBackgroundMode(value: unknown): value is MascotBackgroundMode {
  return value === 'transparent' || value === 'medallion' || value === 'auto';
}

function isValidSize(value: unknown): value is MascotSize {
  return value === 'small' || value === 'medium' || value === 'large';
}

export function isValidMascotState(value: unknown): value is MascotState {
  return typeof value === 'string' && VALID_MASCOT_STATES.has(value as MascotState);
}

/**
 * Local-only mascot visual preferences and custom animation override store.
 * Always writes strictly inside app.getPath('userData') — never inside the Git repository.
 */
export class MascotAssetStore {
  private readonly userDataDir: string;
  private readonly configPath: string;
  private readonly overridesDir: string;

  constructor(options: { userDataDir: string }) {
    this.userDataDir = path.resolve(options.userDataDir);
    this.configPath = path.join(this.userDataDir, CONFIG_FILE_NAME);
    this.overridesDir = path.join(this.userDataDir, OVERRIDES_DIR_NAME);
  }

  private readConfig(): PersistedMascotConfig {
    const defaults: PersistedMascotConfig = {
      version: 1,
      visible: true,
      backgroundMode: 'transparent',
      size: 'medium',
      overrides: {},
    };

    try {
      if (!fs.existsSync(this.configPath)) {
        return defaults;
      }
      const parsed = JSON.parse(
        fs.readFileSync(this.configPath, 'utf8')
      ) as Partial<PersistedMascotConfig>;
      return {
        version: 1,
        visible: typeof parsed.visible === 'boolean' ? parsed.visible : defaults.visible,
        backgroundMode: isValidBackgroundMode(parsed.backgroundMode)
          ? parsed.backgroundMode
          : defaults.backgroundMode,
        size: isValidSize(parsed.size) ? parsed.size : defaults.size,
        overrides:
          parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
      };
    } catch {
      return defaults;
    }
  }

  private writeConfig(config: PersistedMascotConfig): void {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  public getPreferences(): MascotPreferences {
    const config = this.readConfig();
    const customOverrides: Partial<Record<MascotState, MascotCustomOverride>> = {};

    for (const [stateKey, meta] of Object.entries(config.overrides)) {
      if (!isValidMascotState(stateKey) || !meta || typeof meta.storedFile !== 'string') {
        continue;
      }
      // Prevent any path traversal outside overridesDir
      const safeBase = path.basename(meta.storedFile);
      const fullPath = path.join(this.overridesDir, safeBase);
      if (!fs.existsSync(fullPath)) continue;

      try {
        const bytes = fs.readFileSync(fullPath);
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_OVERRIDE_BYTES) continue;
        customOverrides[stateKey] = {
          state: stateKey,
          fileName: meta.fileName || safeBase,
          mimeType: meta.mimeType,
          dataUrl: `data:${meta.mimeType};base64,${bytes.toString('base64')}`,
          isVideo: Boolean(meta.isVideo),
          updatedAt: meta.updatedAt,
        };
      } catch {
        // Ignore unreadable custom override and fall back cleanly to default .webp
      }
    }

    return {
      visible: config.visible,
      backgroundMode: config.backgroundMode,
      size: config.size,
      customOverrides,
    };
  }

  public savePreferences(partial: MascotPreferencesUpdateInput): MascotPreferences {
    const config = this.readConfig();
    if (typeof partial.visible === 'boolean') {
      config.visible = partial.visible;
    }
    if (isValidBackgroundMode(partial.backgroundMode)) {
      config.backgroundMode = partial.backgroundMode;
    }
    if (isValidSize(partial.size)) {
      config.size = partial.size;
    }
    this.writeConfig(config);
    return this.getPreferences();
  }

  public setCustomOverride(state: MascotState, sourceFilePath: string): MascotPreferences {
    if (!isValidMascotState(state)) {
      throw new Error('Estado de mascota inválido.');
    }
    const resolvedSource = path.resolve(sourceFilePath);
    const ext = path.extname(resolvedSource).toLowerCase();
    const formatInfo = ALLOWED_EXTENSIONS[ext];
    if (!formatInfo) {
      throw new Error('Formato no compatible. Usa un archivo .webp, .gif, .png o .webm.');
    }

    const stat = fs.statSync(resolvedSource);
    if (!stat.isFile()) {
      throw new Error('La ruta seleccionada no corresponde a un archivo válido.');
    }
    if (stat.size <= 0 || stat.size > MAX_OVERRIDE_BYTES) {
      throw new Error('El archivo debe pesar menos de 8 MB.');
    }

    const config = this.readConfig();
    fs.mkdirSync(this.overridesDir, { recursive: true });

    // Remove previous stored file for this state if extension changed
    const existing = config.overrides[state];
    if (existing?.storedFile) {
      const oldPath = path.join(this.overridesDir, path.basename(existing.storedFile));
      if (fs.existsSync(oldPath)) {
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // Ignore cleanup errors
        }
      }
    }

    const storedFile = `${state}${ext}`;
    const destPath = path.join(this.overridesDir, storedFile);
    fs.copyFileSync(resolvedSource, destPath);

    config.overrides[state] = {
      storedFile,
      fileName: path.basename(resolvedSource),
      mimeType: formatInfo.mimeType,
      isVideo: formatInfo.isVideo,
      updatedAt: new Date().toISOString(),
    };

    this.writeConfig(config);
    return this.getPreferences();
  }

  public resetOverrides(state?: MascotState): MascotPreferences {
    const config = this.readConfig();

    if (state) {
      if (!isValidMascotState(state)) {
        return this.getPreferences();
      }
      const existing = config.overrides[state];
      if (existing?.storedFile) {
        const oldPath = path.join(this.overridesDir, path.basename(existing.storedFile));
        if (fs.existsSync(oldPath)) {
          try {
            fs.unlinkSync(oldPath);
          } catch {
            // Ignore cleanup errors
          }
        }
      }
      delete config.overrides[state];
    } else {
      for (const meta of Object.values(config.overrides)) {
        if (!meta?.storedFile) continue;
        const oldPath = path.join(this.overridesDir, path.basename(meta.storedFile));
        if (fs.existsSync(oldPath)) {
          try {
            fs.unlinkSync(oldPath);
          } catch {
            // Ignore cleanup errors
          }
        }
      }
      config.overrides = {};
    }

    this.writeConfig(config);
    return this.getPreferences();
  }
}
