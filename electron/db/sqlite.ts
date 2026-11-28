import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  AppSettings,
  CanonicalAlias,
  ThemePreference,
  TransferMode,
} from '../../src/types/epub.ts';

export const DEFAULT_NAS_INGEST_PATH =
  '\\\\192.168.31.13\\docker\\calibre-web-automated\\ingest';

export const DEFAULT_RENAME_TEMPLATE = '{author} - {series_part}{title}.epub';

export function normalizeLookupKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/([a-z])\./g, '$1 ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface DatabaseOptions {
  dbPath: string;
  defaultBackupDir?: string;
}

interface SettingRow {
  key: string;
  value: string;
}

interface AliasRow {
  id: number;
  variant: string;
  variant_key: string;
  canonical: string;
  updated_at: string;
}

export class EpubPrepDatabase {
  private readonly db: Database.Database;
  private readonly defaultBackupDir: string;

  constructor(options: DatabaseOptions) {
    if (options.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
    }

    this.defaultBackupDir =
      options.defaultBackupDir ??
      (options.dbPath === ':memory:'
        ? ''
        : path.join(path.dirname(options.dbPath), 'backups'));

    this.db = new Database(options.dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.initializeSchema();
    this.seedDefaultSettings();
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS canonical_authors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        variant TEXT NOT NULL,
        variant_key TEXT NOT NULL UNIQUE,
        canonical TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS canonical_series (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        variant TEXT NOT NULL,
        variant_key TEXT NOT NULL UNIQUE,
        canonical TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_canonical_authors_key
        ON canonical_authors(variant_key);

      CREATE INDEX IF NOT EXISTS idx_canonical_series_key
        ON canonical_series(variant_key);
    `);
  }

  private seedDefaultSettings(): void {
    const now = new Date().toISOString();
    const defaults: Record<string, string> = {
      nas_ingest_path: DEFAULT_NAS_INGEST_PATH,
      backup_dir: this.defaultBackupDir,
      transfer_mode: 'copy',
      rename_template: DEFAULT_RENAME_TEMPLATE,
      preferred_language: 'es',
      theme: 'light',
    };

    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)`
    );

    const seedTx = this.db.transaction(() => {
      for (const [key, value] of Object.entries(defaults)) {
        stmt.run(key, value, now);
      }
    });
    seedTx();
  }

  public getSettings(): AppSettings {
    const rows = this.db
      .prepare(`SELECT key, value FROM settings`)
      .all() as SettingRow[];

    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.key, row.value);
    }

    const rawTransfer = map.get('transfer_mode');
    const transferMode: TransferMode = rawTransfer === 'move' ? 'move' : 'copy';

    const rawTheme = map.get('theme');
    const theme: ThemePreference = rawTheme === 'dark' ? 'dark' : 'light';

    return {
      nasIngestPath: map.get('nas_ingest_path') ?? DEFAULT_NAS_INGEST_PATH,
      backupDir: map.get('backup_dir') ?? this.defaultBackupDir,
      transferMode,
      renameTemplate: map.get('rename_template') ?? DEFAULT_RENAME_TEMPLATE,
      preferredLanguage: map.get('preferred_language') ?? 'es',
      theme,
    };
  }

  public saveSettings(partial: Partial<AppSettings>): AppSettings {
    const now = new Date().toISOString();
    const updates: Array<[string, string]> = [];

    if (typeof partial.nasIngestPath === 'string') {
      updates.push(['nas_ingest_path', partial.nasIngestPath.trim()]);
    }
    if (typeof partial.backupDir === 'string') {
      updates.push(['backup_dir', partial.backupDir.trim()]);
    }
    if (partial.transferMode === 'copy' || partial.transferMode === 'move') {
      updates.push(['transfer_mode', partial.transferMode]);
    }
    if (typeof partial.renameTemplate === 'string' && partial.renameTemplate.trim()) {
      updates.push(['rename_template', partial.renameTemplate.trim()]);
    }
    if (typeof partial.preferredLanguage === 'string' && partial.preferredLanguage.trim()) {
      updates.push(['preferred_language', partial.preferredLanguage.trim().toLowerCase()]);
    }
    if (partial.theme === 'light' || partial.theme === 'dark') {
      updates.push(['theme', partial.theme]);
    }

    if (updates.length > 0) {
      const stmt = this.db.prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      );
      const tx = this.db.transaction(() => {
        for (const [key, value] of updates) {
          stmt.run(key, value, now);
        }
      });
      tx();
    }

    return this.getSettings();
  }

  private mapAliasRow(row: AliasRow): CanonicalAlias {
    return {
      id: row.id,
      variant: row.variant,
      variantKey: row.variant_key,
      canonical: row.canonical,
      updatedAt: row.updated_at,
    };
  }

  public listCanonicalAuthors(): CanonicalAlias[] {
    const rows = this.db
      .prepare(
        `SELECT id, variant, variant_key, canonical, updated_at
         FROM canonical_authors
         ORDER BY canonical COLLATE NOCASE ASC, variant COLLATE NOCASE ASC`
      )
      .all() as AliasRow[];
    return rows.map((r) => this.mapAliasRow(r));
  }

  public upsertCanonicalAuthor(variant: string, canonical: string): CanonicalAlias {
    const cleanVariant = variant.trim();
    const cleanCanonical = canonical.trim();
    const variantKey = normalizeLookupKey(cleanVariant);

    if (!cleanVariant || !cleanCanonical || !variantKey) {
      throw new Error('La variante y el nombre canónico del autor son obligatorios.');
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO canonical_authors (variant, variant_key, canonical, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(variant_key) DO UPDATE SET
           variant = excluded.variant,
           canonical = excluded.canonical,
           updated_at = excluded.updated_at`
      )
      .run(cleanVariant, variantKey, cleanCanonical, now);

    const row = this.db
      .prepare(
        `SELECT id, variant, variant_key, canonical, updated_at
         FROM canonical_authors
         WHERE variant_key = ?`
      )
      .get(variantKey) as AliasRow;

    return this.mapAliasRow(row);
  }

  public resolveCanonicalAuthor(author: string): string | null {
    const key = normalizeLookupKey(author);
    if (!key) return null;

    const exact = this.db
      .prepare(`SELECT canonical FROM canonical_authors WHERE variant_key = ?`)
      .get(key) as { canonical: string } | undefined;

    if (exact) return exact.canonical;

    // Also match if input already matches a stored canonical value with different punctuation/casing
    const all = this.db
      .prepare(`SELECT DISTINCT canonical FROM canonical_authors`)
      .all() as Array<{ canonical: string }>;

    for (const row of all) {
      if (normalizeLookupKey(row.canonical) === key) {
        return row.canonical;
      }
    }
    return null;
  }

  public deleteCanonicalAuthor(id: number): boolean {
    const info = this.db.prepare(`DELETE FROM canonical_authors WHERE id = ?`).run(id);
    return info.changes > 0;
  }

  public listCanonicalSeries(): CanonicalAlias[] {
    const rows = this.db
      .prepare(
        `SELECT id, variant, variant_key, canonical, updated_at
         FROM canonical_series
         ORDER BY canonical COLLATE NOCASE ASC, variant COLLATE NOCASE ASC`
      )
      .all() as AliasRow[];
    return rows.map((r) => this.mapAliasRow(r));
  }

  public upsertCanonicalSeries(variant: string, canonical: string): CanonicalAlias {
    const cleanVariant = variant.trim();
    const cleanCanonical = canonical.trim();
    const variantKey = normalizeLookupKey(cleanVariant);

    if (!cleanVariant || !cleanCanonical || !variantKey) {
      throw new Error('La variante y el nombre canónico de la serie son obligatorios.');
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO canonical_series (variant, variant_key, canonical, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(variant_key) DO UPDATE SET
           variant = excluded.variant,
           canonical = excluded.canonical,
           updated_at = excluded.updated_at`
      )
      .run(cleanVariant, variantKey, cleanCanonical, now);

    const row = this.db
      .prepare(
        `SELECT id, variant, variant_key, canonical, updated_at
         FROM canonical_series
         WHERE variant_key = ?`
      )
      .get(variantKey) as AliasRow;

    return this.mapAliasRow(row);
  }

  public resolveCanonicalSeries(series: string): string | null {
    const key = normalizeLookupKey(series);
    if (!key) return null;

    const exact = this.db
      .prepare(`SELECT canonical FROM canonical_series WHERE variant_key = ?`)
      .get(key) as { canonical: string } | undefined;

    if (exact) return exact.canonical;

    const all = this.db
      .prepare(`SELECT DISTINCT canonical FROM canonical_series`)
      .all() as Array<{ canonical: string }>;

    for (const row of all) {
      if (normalizeLookupKey(row.canonical) === key) {
        return row.canonical;
      }
    }
    return null;
  }

  public deleteCanonicalSeries(id: number): boolean {
    const info = this.db.prepare(`DELETE FROM canonical_series WHERE id = ?`).run(id);
    return info.changes > 0;
  }

  public close(): void {
    this.db.close();
  }
}

export function createUserDataDatabase(userDataDir: string): EpubPrepDatabase {
  const dbPath = path.join(userDataDir, 'epub-prep.sqlite');
  const defaultBackupDir = path.join(userDataDir, 'backups');
  return new EpubPrepDatabase({ dbPath, defaultBackupDir });
}
