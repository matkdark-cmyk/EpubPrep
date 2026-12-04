import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiProviderType,
  AiSettingsUpdateInput,
  AiSettingsView,
} from '../../src/types/epub.ts';

export interface SafeStorageBridge {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
}

export interface AiSecretBackupStorage {
  readConfig: () => string | null;
  writeConfig: (rawJson: string) => void;
  readKeystore: () => string | null;
  writeKeystore: (keyBase64: string) => void;
}

export interface StoredEncryptedValue {
  scheme: 'safeStorage' | 'local_aes';
  payload: string;
  /** Secondary AES-256-GCM copy resilient to OS/safeStorage key rotation across app updates */
  fallbackPayload?: string;
}

interface PersistedAiConfigFile {
  version: 1;
  provider: AiProviderType;
  baseUrl: string;
  model: string;
  apiKey?: StoredEncryptedValue | null;
  assistantName: string;
  wakeAssistantPhrase?: StoredEncryptedValue | null;
  returnLibraryPhrase: string;
  proactiveSuggestionsEnabled: boolean;
  updatedAt: string;
}

export interface DecryptedAiConfig {
  provider: AiProviderType;
  baseUrl: string;
  model: string;
  apiKey: string;
  assistantName: string;
  wakeAssistantPhrase: string;
  returnLibraryPhrase: string;
  proactiveSuggestionsEnabled: boolean;
  encryptionBackend: 'safeStorage' | 'local_aes';
  updatedAt: string;
}

export const DEFAULT_AI_PROVIDER_URLS: Record<AiProviderType, string> = {
  openai_compatible: 'https://opencode.ai/zen/v1',
  gemini: 'https://generativelanguage.googleapis.com',
  anthropic: 'https://api.anthropic.com/v1',
};

export const DEFAULT_AI_MODELS: Record<AiProviderType, string> = {
  openai_compatible: 'gpt-4o-mini',
  gemini: 'gemini-2.5-flash',
  anthropic: 'claude-3-5-sonnet-latest',
};

export const DEFAULT_RETURN_LIBRARY_PHRASE = 'vuelve a la biblioteca';
export const DEFAULT_ASSISTANT_NAME = 'Nova';

const CONFIG_FILE_NAME = 'ai-config.json';
const CONFIG_BACKUP_FILE_NAME = 'ai-config.backup.json';
const FALLBACK_KEY_FILE = '.ai-keystore.bin';
const FALLBACK_KEY_BACKUP_FILE = '.ai-keystore.bin.bak';

function writeFileAtomic(filePath: string, data: string | Buffer): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    if (typeof data === 'string') {
      fs.writeFileSync(tmpPath, data, { encoding: 'utf8', mode: 0o600 });
    } else {
      fs.writeFileSync(tmpPath, data, { mode: 0o600 });
    }
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    if (typeof data === 'string') {
      fs.writeFileSync(filePath, data, { encoding: 'utf8', mode: 0o600 });
    } else {
      fs.writeFileSync(filePath, data, { mode: 0o600 });
    }
  }
}

/**
 * Local encrypted configuration store for AI credentials and persona trigger phrases.
 * Uses Electron safeStorage (OS keychain / DPAPI on Windows) when available, ALWAYS paired
 * with a secondary per-user AES-256-GCM fallback inside app.getPath('userData') plus atomic
 * backups so saved AI credentials survive Windows NSIS/Portable app updates even if Electron
 * rotates its OSCrypt/safeStorage key.
 * Secrets are never returned in AiSettingsView, never logged, and never committed to Git.
 */
export class AiSecretStore {
  private readonly userDataDir: string;
  private readonly safeStorage?: SafeStorageBridge;
  private readonly backupStorage?: AiSecretBackupStorage;
  private readonly configPath: string;
  private readonly configBackupPath: string;
  private readonly fallbackKeyPath: string;
  private readonly fallbackKeyBackupPath: string;

  constructor(options: {
    userDataDir: string;
    safeStorage?: SafeStorageBridge;
    backupStorage?: AiSecretBackupStorage;
  }) {
    this.userDataDir = options.userDataDir;
    this.safeStorage = options.safeStorage;
    this.backupStorage = options.backupStorage;
    this.configPath = path.join(this.userDataDir, CONFIG_FILE_NAME);
    this.configBackupPath = path.join(this.userDataDir, CONFIG_BACKUP_FILE_NAME);
    this.fallbackKeyPath = path.join(this.userDataDir, FALLBACK_KEY_FILE);
    this.fallbackKeyBackupPath = path.join(this.userDataDir, FALLBACK_KEY_BACKUP_FILE);
  }

  private isSafeStorageReady(): boolean {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  private persistKeystoreFiles(key: Buffer): void {
    try {
      writeFileAtomic(this.fallbackKeyPath, key);
    } catch {
      // Continue attempting backup persistence
    }
    try {
      writeFileAtomic(this.fallbackKeyBackupPath, key);
    } catch {
      // Ignore secondary backup write errors
    }
    try {
      this.backupStorage?.writeKeystore(key.toString('base64'));
    } catch {
      // Ignore SQLite backup mirror errors
    }
  }

  private getOrCreateFallbackKey(): Buffer {
    fs.mkdirSync(this.userDataDir, { recursive: true });

    // 1. Primary keystore file
    if (fs.existsSync(this.fallbackKeyPath)) {
      try {
        const existing = fs.readFileSync(this.fallbackKeyPath);
        if (existing.length === 32) {
          if (!fs.existsSync(this.fallbackKeyBackupPath)) {
            this.persistKeystoreFiles(existing);
          }
          return existing;
        }
      } catch {
        // Fall through to backups
      }
    }

    // 2. Secondary keystore backup file
    if (fs.existsSync(this.fallbackKeyBackupPath)) {
      try {
        const backup = fs.readFileSync(this.fallbackKeyBackupPath);
        if (backup.length === 32) {
          this.persistKeystoreFiles(backup);
          return backup;
        }
      } catch {
        // Fall through to SQLite mirror
      }
    }

    // 3. SQLite backup mirror
    try {
      const mirrored = this.backupStorage?.readKeystore();
      if (mirrored) {
        const buf = Buffer.from(mirrored, 'base64');
        if (buf.length === 32) {
          this.persistKeystoreFiles(buf);
          return buf;
        }
      }
    } catch {
      // Fall through to fresh generation
    }

    // 4. Generate a fresh 32-byte key for new installs
    const key = crypto.randomBytes(32);
    this.persistKeystoreFiles(key);
    return key;
  }

  private encryptWithLocalAes(plainText: string): string {
    const key = this.getOrCreateFallbackKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, encrypted]).toString('base64');
  }

  private decryptWithLocalAes(payloadBase64: string | undefined): string {
    if (!payloadBase64) return '';
    try {
      const raw = Buffer.from(payloadBase64, 'base64');
      if (raw.length < 29) return '';
      const key = this.getOrCreateFallbackKey();
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const ciphertext = raw.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8').trim();
    } catch {
      return '';
    }
  }

  private encryptSecret(plainText: string): StoredEncryptedValue | null {
    const trimmed = plainText.trim();
    if (!trimmed) return null;

    const fallbackPayload = this.encryptWithLocalAes(trimmed);

    if (this.isSafeStorageReady() && this.safeStorage) {
      try {
        const encrypted = this.safeStorage.encryptString(trimmed);
        return {
          scheme: 'safeStorage',
          payload: encrypted.toString('base64'),
          fallbackPayload,
        };
      } catch {
        // Fall back cleanly to local AES-256-GCM if safeStorage throws on this OS session
      }
    }

    return {
      scheme: 'local_aes',
      payload: fallbackPayload,
    };
  }

  private decryptSecretWithMeta(stored: StoredEncryptedValue | null | undefined): {
    value: string;
    needsReseal: boolean;
  } {
    if (!stored || (!stored.payload && !stored.fallbackPayload)) {
      return { value: '', needsReseal: false };
    }

    if (stored.scheme === 'safeStorage') {
      if (this.isSafeStorageReady() && this.safeStorage && stored.payload) {
        try {
          const raw = Buffer.from(stored.payload, 'base64');
          const decrypted = this.safeStorage.decryptString(raw).trim();
          if (decrypted) {
            return {
              value: decrypted,
              // Upgrade legacy pre-update safeStorage-only records to include resilient fallbackPayload
              needsReseal: !stored.fallbackPayload,
            };
          }
        } catch {
          // safeStorage failed (e.g. Electron/DPAPI key rotation after app update): try AES fallback!
        }
      }

      const recovered = this.decryptWithLocalAes(stored.fallbackPayload);
      if (recovered) {
        return {
          value: recovered,
          needsReseal: this.isSafeStorageReady(),
        };
      }
      return { value: '', needsReseal: false };
    }

    if (stored.scheme === 'local_aes') {
      const value =
        this.decryptWithLocalAes(stored.payload) ||
        this.decryptWithLocalAes(stored.fallbackPayload);
      return { value, needsReseal: false };
    }

    return { value: '', needsReseal: false };
  }

  private parseRawConfigJson(rawText: string): PersistedAiConfigFile | null {
    try {
      const parsed = JSON.parse(rawText) as Partial<PersistedAiConfigFile>;
      if (!parsed || typeof parsed !== 'object') return null;

      const provider: AiProviderType =
        parsed.provider === 'gemini' ||
        parsed.provider === 'anthropic' ||
        parsed.provider === 'openai_compatible'
          ? parsed.provider
          : 'openai_compatible';

      return {
        version: 1,
        provider,
        baseUrl:
          typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
            ? parsed.baseUrl.trim()
            : DEFAULT_AI_PROVIDER_URLS[provider],
        model:
          typeof parsed.model === 'string' && parsed.model.trim()
            ? parsed.model.trim()
            : DEFAULT_AI_MODELS[provider],
        apiKey: parsed.apiKey ?? null,
        assistantName:
          typeof parsed.assistantName === 'string' && parsed.assistantName.trim()
            ? parsed.assistantName.trim()
            : DEFAULT_ASSISTANT_NAME,
        wakeAssistantPhrase: parsed.wakeAssistantPhrase ?? null,
        returnLibraryPhrase:
          typeof parsed.returnLibraryPhrase === 'string' && parsed.returnLibraryPhrase.trim()
            ? parsed.returnLibraryPhrase.trim()
            : DEFAULT_RETURN_LIBRARY_PHRASE,
        proactiveSuggestionsEnabled:
          typeof parsed.proactiveSuggestionsEnabled === 'boolean'
            ? parsed.proactiveSuggestionsEnabled
            : true,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      };
    } catch {
      return null;
    }
  }

  private readRawFile(): PersistedAiConfigFile {
    const defaultConfig: PersistedAiConfigFile = {
      version: 1,
      provider: 'openai_compatible',
      baseUrl: DEFAULT_AI_PROVIDER_URLS.openai_compatible,
      model: DEFAULT_AI_MODELS.openai_compatible,
      apiKey: null,
      assistantName: DEFAULT_ASSISTANT_NAME,
      wakeAssistantPhrase: null,
      returnLibraryPhrase: DEFAULT_RETURN_LIBRARY_PHRASE,
      proactiveSuggestionsEnabled: true,
      updatedAt: '',
    };

    // 1. Primary ai-config.json
    if (fs.existsSync(this.configPath)) {
      try {
        const parsed = this.parseRawConfigJson(fs.readFileSync(this.configPath, 'utf8'));
        if (parsed) {
          if (!fs.existsSync(this.configBackupPath)) {
            this.writeRawFile(parsed);
          }
          return parsed;
        }
      } catch {
        // Fall through to backups
      }
    }

    // 2. Secondary ai-config.backup.json
    if (fs.existsSync(this.configBackupPath)) {
      try {
        const parsed = this.parseRawConfigJson(fs.readFileSync(this.configBackupPath, 'utf8'));
        if (parsed) {
          this.writeRawFile(parsed);
          return parsed;
        }
      } catch {
        // Fall through to SQLite mirror
      }
    }

    // 3. SQLite encrypted config mirror
    try {
      const mirrored = this.backupStorage?.readConfig();
      if (mirrored) {
        const parsed = this.parseRawConfigJson(mirrored);
        if (parsed) {
          this.writeRawFile(parsed);
          return parsed;
        }
      }
    } catch {
      // Return default config for fresh install
    }

    return defaultConfig;
  }

  private writeRawFile(config: PersistedAiConfigFile): void {
    const serialized = JSON.stringify(config, null, 2);
    writeFileAtomic(this.configPath, serialized);
    try {
      writeFileAtomic(this.configBackupPath, serialized);
    } catch {
      // Ignore secondary backup write errors
    }
    try {
      this.backupStorage?.writeConfig(serialized);
    } catch {
      // Ignore SQLite backup mirror errors
    }
  }

  /**
   * Returns full decrypted config for EXCLUSIVE use inside Electron main process.
   * Automatically upgrades legacy safeStorage-only records and re-seals secrets recovered
   * via the AES-256-GCM fallback after an app update.
   */
  public getDecryptedConfig(): DecryptedAiConfig {
    const raw = this.readRawFile();
    const apiKeyMeta = this.decryptSecretWithMeta(raw.apiKey);
    const wakeMeta = this.decryptSecretWithMeta(raw.wakeAssistantPhrase);

    if (apiKeyMeta.needsReseal || wakeMeta.needsReseal) {
      try {
        const upgraded: PersistedAiConfigFile = {
          ...raw,
          apiKey: apiKeyMeta.needsReseal && apiKeyMeta.value
            ? this.encryptSecret(apiKeyMeta.value)
            : raw.apiKey,
          wakeAssistantPhrase: wakeMeta.needsReseal && wakeMeta.value
            ? this.encryptSecret(wakeMeta.value)
            : raw.wakeAssistantPhrase,
        };
        this.writeRawFile(upgraded);
      } catch {
        // Never fail read if automatic reseal could not write
      }
    }

    return {
      provider: raw.provider,
      baseUrl: raw.baseUrl,
      model: raw.model,
      apiKey: apiKeyMeta.value,
      assistantName: raw.assistantName,
      wakeAssistantPhrase: wakeMeta.value,
      returnLibraryPhrase: raw.returnLibraryPhrase,
      proactiveSuggestionsEnabled: raw.proactiveSuggestionsEnabled,
      encryptionBackend: this.isSafeStorageReady() ? 'safeStorage' : 'local_aes',
      updatedAt: raw.updatedAt,
    };
  }

  /**
   * Returns a sanitized view safe to send over IPC to the renderer process.
   * Never includes raw API keys or secret phrases.
   */
  public getSettingsView(): AiSettingsView {
    const decrypted = this.getDecryptedConfig();
    return {
      provider: decrypted.provider,
      baseUrl: decrypted.baseUrl,
      model: decrypted.model,
      hasApiKey: decrypted.apiKey.length > 0,
      assistantName: decrypted.assistantName,
      hasWakeAssistantPhrase: decrypted.wakeAssistantPhrase.length > 0,
      returnLibraryPhrase: decrypted.returnLibraryPhrase,
      proactiveSuggestionsEnabled: decrypted.proactiveSuggestionsEnabled,
      encryptionBackend: decrypted.encryptionBackend,
      updatedAt: decrypted.updatedAt,
    };
  }

  /**
   * Applies partial updates, encrypting any new API key or secret phrase before persisting.
   */
  public saveSettings(input: AiSettingsUpdateInput): AiSettingsView {
    const current = this.readRawFile();
    const nextProvider: AiProviderType =
      input.provider === 'gemini' ||
      input.provider === 'anthropic' ||
      input.provider === 'openai_compatible'
        ? input.provider
        : current.provider;

    let nextApiKey = current.apiKey ?? null;
    if (input.clearApiKey) {
      nextApiKey = null;
    } else if (typeof input.apiKey === 'string' && input.apiKey.trim().length > 0) {
      nextApiKey = this.encryptSecret(input.apiKey);
    } else if (nextApiKey) {
      const existingApiMeta = this.decryptSecretWithMeta(nextApiKey);
      if (existingApiMeta.needsReseal && existingApiMeta.value) {
        nextApiKey = this.encryptSecret(existingApiMeta.value);
      }
    }

    let nextWakePhrase = current.wakeAssistantPhrase ?? null;
    if (input.clearWakeAssistantPhrase) {
      nextWakePhrase = null;
    } else if (
      typeof input.wakeAssistantPhrase === 'string' &&
      input.wakeAssistantPhrase.trim().length > 0
    ) {
      nextWakePhrase = this.encryptSecret(input.wakeAssistantPhrase);
    } else if (nextWakePhrase) {
      const existingWakeMeta = this.decryptSecretWithMeta(nextWakePhrase);
      if (existingWakeMeta.needsReseal && existingWakeMeta.value) {
        nextWakePhrase = this.encryptSecret(existingWakeMeta.value);
      }
    }

    const nextConfig: PersistedAiConfigFile = {
      version: 1,
      provider: nextProvider,
      baseUrl:
        typeof input.baseUrl === 'string' && input.baseUrl.trim()
          ? input.baseUrl.trim()
          : input.provider && input.provider !== current.provider
            ? DEFAULT_AI_PROVIDER_URLS[nextProvider]
            : current.baseUrl,
      model:
        typeof input.model === 'string' && input.model.trim()
          ? input.model.trim()
          : input.provider && input.provider !== current.provider
            ? DEFAULT_AI_MODELS[nextProvider]
            : current.model,
      apiKey: nextApiKey,
      assistantName:
        typeof input.assistantName === 'string' && input.assistantName.trim()
          ? input.assistantName.trim()
          : current.assistantName,
      wakeAssistantPhrase: nextWakePhrase,
      returnLibraryPhrase:
        typeof input.returnLibraryPhrase === 'string' && input.returnLibraryPhrase.trim()
          ? input.returnLibraryPhrase.trim()
          : current.returnLibraryPhrase,
      proactiveSuggestionsEnabled:
        typeof input.proactiveSuggestionsEnabled === 'boolean'
          ? input.proactiveSuggestionsEnabled
          : current.proactiveSuggestionsEnabled,
      updatedAt: new Date().toISOString(),
    };

    this.writeRawFile(nextConfig);
    return this.getSettingsView();
  }

  /**
   * Builds an ephemeral effective config (e.g. for "Probar conexión" before saving).
   */
  public resolveEffectiveConfig(override?: AiSettingsUpdateInput): DecryptedAiConfig {
    const base = this.getDecryptedConfig();
    if (!override) return base;

    const provider = override.provider ?? base.provider;
    const apiKey = override.clearApiKey
      ? ''
      : typeof override.apiKey === 'string' && override.apiKey.trim().length > 0
        ? override.apiKey.trim()
        : base.apiKey;
    const wakeAssistantPhrase = override.clearWakeAssistantPhrase
      ? ''
      : typeof override.wakeAssistantPhrase === 'string' && override.wakeAssistantPhrase.trim().length > 0
        ? override.wakeAssistantPhrase.trim()
        : base.wakeAssistantPhrase;

    return {
      ...base,
      provider,
      baseUrl:
        typeof override.baseUrl === 'string' && override.baseUrl.trim()
          ? override.baseUrl.trim()
          : base.baseUrl,
      model:
        typeof override.model === 'string' && override.model.trim()
          ? override.model.trim()
          : base.model,
      apiKey,
      assistantName:
        typeof override.assistantName === 'string' && override.assistantName.trim()
          ? override.assistantName.trim()
          : base.assistantName,
      wakeAssistantPhrase,
      returnLibraryPhrase:
        typeof override.returnLibraryPhrase === 'string' && override.returnLibraryPhrase.trim()
          ? override.returnLibraryPhrase.trim()
          : base.returnLibraryPhrase,
      proactiveSuggestionsEnabled:
        typeof override.proactiveSuggestionsEnabled === 'boolean'
          ? override.proactiveSuggestionsEnabled
          : base.proactiveSuggestionsEnabled,
    };
  }
}
