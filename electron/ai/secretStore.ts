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

export interface StoredEncryptedValue {
  scheme: 'safeStorage' | 'local_aes';
  payload: string;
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
const FALLBACK_KEY_FILE = '.ai-keystore.bin';

/**
 * Local encrypted configuration store for AI credentials and persona trigger phrases.
 * Uses Electron safeStorage (OS keychain / DPAPI on Windows) when available, with a
 * local per-user AES-256-GCM fallback inside app.getPath('userData').
 * Secrets are never returned in AiSettingsView, never logged, and never committed to Git.
 */
export class AiSecretStore {
  private readonly userDataDir: string;
  private readonly safeStorage?: SafeStorageBridge;
  private readonly configPath: string;
  private readonly fallbackKeyPath: string;

  constructor(options: { userDataDir: string; safeStorage?: SafeStorageBridge }) {
    this.userDataDir = options.userDataDir;
    this.safeStorage = options.safeStorage;
    this.configPath = path.join(this.userDataDir, CONFIG_FILE_NAME);
    this.fallbackKeyPath = path.join(this.userDataDir, FALLBACK_KEY_FILE);
  }

  private isSafeStorageReady(): boolean {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  private getOrCreateFallbackKey(): Buffer {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    if (fs.existsSync(this.fallbackKeyPath)) {
      const existing = fs.readFileSync(this.fallbackKeyPath);
      if (existing.length === 32) {
        return existing;
      }
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.fallbackKeyPath, key, { mode: 0o600 });
    return key;
  }

  private encryptSecret(plainText: string): StoredEncryptedValue | null {
    const trimmed = plainText.trim();
    if (!trimmed) return null;

    if (this.isSafeStorageReady() && this.safeStorage) {
      const encrypted = this.safeStorage.encryptString(trimmed);
      return {
        scheme: 'safeStorage',
        payload: encrypted.toString('base64'),
      };
    }

    const key = this.getOrCreateFallbackKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const combined = Buffer.concat([iv, tag, encrypted]);

    return {
      scheme: 'local_aes',
      payload: combined.toString('base64'),
    };
  }

  private decryptSecret(stored: StoredEncryptedValue | null | undefined): string {
    if (!stored || !stored.payload) return '';
    try {
      const raw = Buffer.from(stored.payload, 'base64');
      if (stored.scheme === 'safeStorage') {
        if (this.isSafeStorageReady() && this.safeStorage) {
          return this.safeStorage.decryptString(raw).trim();
        }
        return '';
      }
      if (stored.scheme === 'local_aes') {
        if (raw.length < 29) return '';
        const key = this.getOrCreateFallbackKey();
        const iv = raw.subarray(0, 12);
        const tag = raw.subarray(12, 28);
        const ciphertext = raw.subarray(28);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return decrypted.toString('utf8').trim();
      }
    } catch {
      return '';
    }
    return '';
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

    try {
      if (!fs.existsSync(this.configPath)) {
        return defaultConfig;
      }
      const rawText = fs.readFileSync(this.configPath, 'utf8');
      const parsed = JSON.parse(rawText) as Partial<PersistedAiConfigFile>;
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
      return defaultConfig;
    }
  }

  private writeRawFile(config: PersistedAiConfigFile): void {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  /**
   * Returns full decrypted config for EXCLUSIVE use inside Electron main process.
   */
  public getDecryptedConfig(): DecryptedAiConfig {
    const raw = this.readRawFile();
    return {
      provider: raw.provider,
      baseUrl: raw.baseUrl,
      model: raw.model,
      apiKey: this.decryptSecret(raw.apiKey),
      assistantName: raw.assistantName,
      wakeAssistantPhrase: this.decryptSecret(raw.wakeAssistantPhrase),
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
    }

    let nextWakePhrase = current.wakeAssistantPhrase ?? null;
    if (input.clearWakeAssistantPhrase) {
      nextWakePhrase = null;
    } else if (
      typeof input.wakeAssistantPhrase === 'string' &&
      input.wakeAssistantPhrase.trim().length > 0
    ) {
      nextWakePhrase = this.encryptSecret(input.wakeAssistantPhrase);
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
