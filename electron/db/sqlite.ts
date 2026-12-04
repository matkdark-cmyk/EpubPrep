import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  AppSettings,
  CanonicalAlias,
  CollectionModification,
  CollectionRecord,
  CollectionViewMode,
  SearchSourceCategory,
  SearchSourceConfig,
  SearchSourceEngine,
  SourceOpenMode,
  ThemePreference,
  TransferMode,
} from '../../src/types/epub.ts';

export const DEFAULT_NAS_INGEST_PATH =
  '\\\\192.168.31.13\\docker\\calibre-web-automated\\ingest';

export const DEFAULT_RENAME_TEMPLATE = '{author} - {series_part}{title}.epub';

export const KOBO_STORE_SOURCE_ID = 'kobo-store';

export const DEFAULT_SEARCH_SOURCES: Array<Omit<SearchSourceConfig, 'updatedAt'>> = [
  {
    id: KOBO_STORE_SOURCE_ID,
    name: 'Kobo Store',
    category: 'store',
    engine: 'html_scrape',
    baseUrl: 'https://www.kobo.com/ww/es',
    searchUrlTemplate: 'https://www.kobo.com/ww/es/search?query={query}',
    enabled: true,
    sortOrder: 1,
    openMode: 'embedded',
    isOfficialKobo: true,
  },
  {
    id: 'apple-books',
    name: 'Apple Books',
    category: 'store',
    engine: 'apple_api',
    baseUrl: 'https://books.apple.com',
    searchUrlTemplate: 'https://books.apple.com/search?term={query}',
    enabled: true,
    sortOrder: 2,
    openMode: 'external',
  },
  {
    id: 'google-play-books',
    name: 'Google Play Books',
    category: 'store',
    engine: 'google_api',
    baseUrl: 'https://play.google.com/store/books',
    searchUrlTemplate: 'https://play.google.com/store/search?q={query}&c=books',
    enabled: true,
    sortOrder: 3,
    openMode: 'external',
  },
  {
    id: 'buscalibre-cl',
    name: 'Buscalibre Chile',
    category: 'store',
    engine: 'manual_search',
    baseUrl: 'https://www.buscalibre.cl',
    searchUrlTemplate: 'https://www.buscalibre.cl/libros/search?q={query}',
    enabled: true,
    sortOrder: 4,
    openMode: 'external',
  },
  {
    id: 'amazon-kindle',
    name: 'Amazon',
    category: 'store',
    engine: 'manual_search',
    baseUrl: 'https://www.amazon.com',
    searchUrlTemplate: 'https://www.amazon.com/s?k={query}&i=digital-text',
    enabled: true,
    sortOrder: 5,
    openMode: 'external',
  },
  {
    id: 'internet-archive',
    name: 'Internet Archive',
    category: 'repository',
    engine: 'archive_api',
    baseUrl: 'https://archive.org/details/texts',
    searchUrlTemplate: 'https://archive.org/advancedsearch.php?q={query}&output=json',
    enabled: true,
    sortOrder: 10,
    openMode: 'external',
  },
  {
    id: 'open-library',
    name: 'Open Library',
    category: 'repository',
    engine: 'openlibrary_api',
    baseUrl: 'https://openlibrary.org',
    searchUrlTemplate: 'https://openlibrary.org/search.json?q={query}',
    enabled: true,
    sortOrder: 11,
    openMode: 'external',
  },
  {
    id: 'project-gutenberg',
    name: 'Proyecto Gutenberg',
    category: 'repository',
    engine: 'gutendex_api',
    baseUrl: 'https://www.gutenberg.org',
    searchUrlTemplate: 'https://gutendex.com/books/?search={query}',
    enabled: true,
    sortOrder: 12,
    openMode: 'external',
  },
];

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
  defaultDownloadsDir?: string;
}

export interface NewCollectionRecordInput {
  sourcePath: string;
  outputFileName: string;
  destinationPath: string;
  title: string;
  author: string;
  series: string | null;
  seriesIndex: string | null;
  isbn: string;
  publisher: string;
  language: string;
  coverDataUrl: string | null;
  modifiedAt: string;
  sentToNasAt: string;
  transferMode: TransferMode;
  backupPath: string;
  sizeBytes: number;
  modifications: CollectionModification[];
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

interface CollectionRow {
  id: number;
  source_path: string;
  output_file_name: string;
  destination_path: string;
  title: string;
  author: string;
  series: string | null;
  series_index: string | null;
  isbn: string;
  publisher: string;
  language: string;
  cover_data_url: string | null;
  modified_at: string;
  sent_to_nas_at: string;
  transfer_mode: string;
  backup_path: string;
  size_bytes: number;
  modifications_json: string;
}

interface SearchSourceRow {
  id: string;
  name: string;
  category: string;
  engine: string;
  base_url: string;
  search_url_template: string;
  enabled: number;
  sort_order: number;
  open_mode: string;
  updated_at: string;
}

export class EpubPrepDatabase {
  private readonly db: Database.Database;
  private readonly defaultBackupDir: string;
  private readonly defaultDownloadsDir: string;

  constructor(options: DatabaseOptions) {
    if (options.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
    }

    this.defaultBackupDir =
      options.defaultBackupDir ??
      (options.dbPath === ':memory:'
        ? ''
        : path.join(path.dirname(options.dbPath), 'backups'));
    this.defaultDownloadsDir = options.defaultDownloadsDir ?? '';

    this.db = new Database(options.dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.initializeSchema();
    this.migrateSearchSourcesTable();
    this.seedDefaultSettings();
    this.seedDefaultSearchSources();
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

      CREATE TABLE IF NOT EXISTS collection_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_path TEXT NOT NULL,
        output_file_name TEXT NOT NULL,
        destination_path TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        series TEXT,
        series_index TEXT,
        isbn TEXT NOT NULL DEFAULT '',
        publisher TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT 'es',
        cover_data_url TEXT,
        modified_at TEXT NOT NULL,
        sent_to_nas_at TEXT NOT NULL,
        transfer_mode TEXT NOT NULL DEFAULT 'copy',
        backup_path TEXT NOT NULL DEFAULT '',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        modifications_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE INDEX IF NOT EXISTS idx_collection_history_sent_at
        ON collection_history(sent_to_nas_at DESC);

      CREATE TABLE IF NOT EXISTS search_sources (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'repository',
        engine TEXT NOT NULL DEFAULT 'manual_search',
        base_url TEXT NOT NULL,
        search_url_template TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 50,
        open_mode TEXT NOT NULL DEFAULT 'external',
        updated_at TEXT NOT NULL
      );
    `);
  }

  /**
   * Safe idempotent migration for pre-existing databases: adds sort_order / open_mode if missing
   * and ensures Kobo Store stays fixed at sort_order = 1 with html_scrape engine.
   */
  private migrateSearchSourcesTable(): void {
    const columns = this.db.pragma('table_info(search_sources)') as Array<{ name: string }>;
    const colNames = new Set(columns.map((c) => c.name));

    if (!colNames.has('sort_order')) {
      this.db.exec(`ALTER TABLE search_sources ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 50`);
    }
    if (!colNames.has('open_mode')) {
      this.db.exec(`ALTER TABLE search_sources ADD COLUMN open_mode TEXT NOT NULL DEFAULT 'external'`);
    }

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_search_sources_order
        ON search_sources(category, sort_order ASC);
    `);

    const now = new Date().toISOString();
    // Ensure Kobo Store priority = 1 & html_scrape engine on migrated DBs
    this.db
      .prepare(
        `UPDATE search_sources
         SET sort_order = 1,
             category = 'store',
             engine = CASE WHEN engine = 'manual_search' THEN 'html_scrape' ELSE engine END,
             updated_at = ?
         WHERE id = ?`
      )
      .run(now, KOBO_STORE_SOURCE_ID);

    // Ensure no other store claims sort_order <= 1
    this.db
      .prepare(
        `UPDATE search_sources
         SET sort_order = 2
         WHERE category = 'store' AND id != ? AND sort_order <= 1`
      )
      .run(KOBO_STORE_SOURCE_ID);
  }

  private seedDefaultSearchSources(): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO search_sources (
         id,
         name,
         category,
         engine,
         base_url,
         search_url_template,
         enabled,
         sort_order,
         open_mode,
         updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const tx = this.db.transaction(() => {
      for (const src of DEFAULT_SEARCH_SOURCES) {
        stmt.run(
          src.id,
          src.name,
          src.category,
          src.engine,
          src.baseUrl,
          src.searchUrlTemplate,
          src.enabled ? 1 : 0,
          src.sortOrder,
          src.openMode,
          now
        );
      }
    });
    tx();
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
      watch_downloads_enabled: 'true',
      watch_downloads_dir: this.defaultDownloadsDir,
      auto_normalize_detected: 'true',
      collection_view_mode: 'rows',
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

    // If an older DB had an empty watch_downloads_dir and we now know the OS Downloads dir, hydrate it once.
    if (this.defaultDownloadsDir) {
      this.db
        .prepare(
          `UPDATE settings SET value = ?, updated_at = ?
           WHERE key = 'watch_downloads_dir' AND TRIM(value) = ''`
        )
        .run(this.defaultDownloadsDir, now);
    }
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

    const watchDownloadsEnabled = map.get('watch_downloads_enabled') !== 'false';
    const watchDownloadsDir = map.get('watch_downloads_dir') ?? this.defaultDownloadsDir;
    const autoNormalizeDetected = map.get('auto_normalize_detected') !== 'false';
    const rawCollectionView = map.get('collection_view_mode');
    const collectionViewMode: CollectionViewMode =
      rawCollectionView === 'grid' || rawCollectionView === 'compact' ? rawCollectionView : 'rows';

    return {
      nasIngestPath: map.get('nas_ingest_path') ?? DEFAULT_NAS_INGEST_PATH,
      backupDir: map.get('backup_dir') ?? this.defaultBackupDir,
      transferMode,
      renameTemplate: map.get('rename_template') ?? DEFAULT_RENAME_TEMPLATE,
      preferredLanguage: map.get('preferred_language') ?? 'es',
      theme,
      watchDownloadsEnabled,
      watchDownloadsDir,
      autoNormalizeDetected,
      collectionViewMode,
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
    if (typeof partial.watchDownloadsEnabled === 'boolean') {
      updates.push(['watch_downloads_enabled', partial.watchDownloadsEnabled ? 'true' : 'false']);
    }
    if (typeof partial.watchDownloadsDir === 'string') {
      updates.push(['watch_downloads_dir', partial.watchDownloadsDir.trim()]);
    }
    if (typeof partial.autoNormalizeDetected === 'boolean') {
      updates.push(['auto_normalize_detected', partial.autoNormalizeDetected ? 'true' : 'false']);
    }
    if (
      partial.collectionViewMode === 'rows' ||
      partial.collectionViewMode === 'grid' ||
      partial.collectionViewMode === 'compact'
    ) {
      updates.push(['collection_view_mode', partial.collectionViewMode]);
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

  public getRawSetting(key: string): string | null {
    const row = this.db
      .prepare(`SELECT value FROM settings WHERE key = ?`)
      .get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  public setRawSetting(key: string, value: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, now);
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

  private mapCollectionRow(row: CollectionRow): CollectionRecord {
    let modifications: CollectionModification[] = [];
    try {
      const parsed = JSON.parse(row.modifications_json) as unknown;
      if (Array.isArray(parsed)) {
        modifications = parsed.filter(
          (item): item is CollectionModification =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as CollectionModification).field === 'string' &&
            typeof (item as CollectionModification).before === 'string' &&
            typeof (item as CollectionModification).after === 'string'
        );
      }
    } catch {
      modifications = [];
    }

    return {
      id: row.id,
      sourcePath: row.source_path,
      outputFileName: row.output_file_name,
      destinationPath: row.destination_path,
      title: row.title,
      author: row.author,
      series: row.series,
      seriesIndex: row.series_index,
      isbn: row.isbn,
      publisher: row.publisher,
      language: row.language,
      coverDataUrl: row.cover_data_url,
      modifiedAt: row.modified_at,
      sentToNasAt: row.sent_to_nas_at,
      transferMode: row.transfer_mode === 'move' ? 'move' : 'copy',
      backupPath: row.backup_path,
      sizeBytes: row.size_bytes,
      modifications,
    };
  }

  public addCollectionRecord(input: NewCollectionRecordInput): CollectionRecord {
    const stmt = this.db.prepare(
      `INSERT INTO collection_history (
         source_path,
         output_file_name,
         destination_path,
         title,
         author,
         series,
         series_index,
         isbn,
         publisher,
         language,
         cover_data_url,
         modified_at,
         sent_to_nas_at,
         transfer_mode,
         backup_path,
         size_bytes,
         modifications_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const info = stmt.run(
      input.sourcePath,
      input.outputFileName,
      input.destinationPath,
      input.title,
      input.author,
      input.series,
      input.seriesIndex,
      input.isbn,
      input.publisher,
      input.language,
      input.coverDataUrl,
      input.modifiedAt,
      input.sentToNasAt,
      input.transferMode,
      input.backupPath,
      input.sizeBytes,
      JSON.stringify(input.modifications)
    );

    const insertedId = Number(info.lastInsertRowid);
    const row = this.db
      .prepare(`SELECT * FROM collection_history WHERE id = ?`)
      .get(insertedId) as CollectionRow;

    return this.mapCollectionRow(row);
  }

  public listCollectionRecords(): CollectionRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM collection_history ORDER BY sent_to_nas_at DESC, id DESC`)
      .all() as CollectionRow[];
    return rows.map((row) => this.mapCollectionRow(row));
  }

  public deleteCollectionRecord(id: number): boolean {
    const info = this.db.prepare(`DELETE FROM collection_history WHERE id = ?`).run(id);
    return info.changes > 0;
  }

  private mapSearchSourceRow(row: SearchSourceRow): SearchSourceConfig {
    const category: SearchSourceCategory = row.category === 'store' ? 'store' : 'repository';
    const validEngines: SearchSourceEngine[] = [
      'html_scrape',
      'apple_api',
      'google_api',
      'archive_api',
      'openlibrary_api',
      'gutendex_api',
      'manual_search',
    ];
    const engine: SearchSourceEngine = validEngines.includes(row.engine as SearchSourceEngine)
      ? (row.engine as SearchSourceEngine)
      : 'manual_search';
    const openMode: SourceOpenMode = row.open_mode === 'embedded' ? 'embedded' : 'external';
    const isOfficialKobo = row.id === KOBO_STORE_SOURCE_ID;

    return {
      id: row.id,
      name: row.name,
      category,
      engine,
      baseUrl: row.base_url,
      searchUrlTemplate: row.search_url_template,
      enabled: row.enabled !== 0,
      sortOrder: isOfficialKobo ? 1 : row.sort_order,
      openMode,
      isOfficialKobo,
      updatedAt: row.updated_at,
    };
  }

  public listSearchSources(): SearchSourceConfig[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM search_sources
         ORDER BY
           CASE WHEN category = 'store' THEN 0 ELSE 1 END ASC,
           CASE WHEN id = ? THEN 0 ELSE 1 END ASC,
           sort_order ASC,
           name COLLATE NOCASE ASC`
      )
      .all(KOBO_STORE_SOURCE_ID) as SearchSourceRow[];

    return rows.map((r) => this.mapSearchSourceRow(r));
  }

  public upsertSearchSource(
    input: Omit<SearchSourceConfig, 'updatedAt'>
  ): SearchSourceConfig {
    const cleanId = input.id.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    const cleanName = input.name.trim();
    const cleanBaseUrl = input.baseUrl.trim();
    const cleanTemplate = input.searchUrlTemplate.trim();

    if (!cleanId || !cleanName || !cleanBaseUrl || !cleanTemplate) {
      throw new Error('Completa el identificador, nombre, URL base y plantilla de búsqueda.');
    }

    const isOfficialKobo = cleanId === KOBO_STORE_SOURCE_ID;
    const category: SearchSourceCategory = isOfficialKobo
      ? 'store'
      : input.category === 'store'
        ? 'store'
        : 'repository';
    const sortOrder = isOfficialKobo
      ? 1
      : Math.max(category === 'store' ? 2 : 10, Math.floor(Number(input.sortOrder) || 50));
    const openMode: SourceOpenMode = input.openMode === 'embedded' ? 'embedded' : 'external';
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO search_sources (
           id,
           name,
           category,
           engine,
           base_url,
           search_url_template,
           enabled,
           sort_order,
           open_mode,
           updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           category = excluded.category,
           engine = excluded.engine,
           base_url = excluded.base_url,
           search_url_template = excluded.search_url_template,
           enabled = excluded.enabled,
           sort_order = excluded.sort_order,
           open_mode = excluded.open_mode,
           updated_at = excluded.updated_at`
      )
      .run(
        cleanId,
        cleanName,
        category,
        input.engine,
        cleanBaseUrl,
        cleanTemplate,
        input.enabled ? 1 : 0,
        sortOrder,
        openMode,
        now
      );

    const row = this.db
      .prepare(`SELECT * FROM search_sources WHERE id = ?`)
      .get(cleanId) as SearchSourceRow;

    return this.mapSearchSourceRow(row);
  }

  public deleteSearchSource(id: string): boolean {
    if (id === KOBO_STORE_SOURCE_ID) {
      return false;
    }
    const info = this.db.prepare(`DELETE FROM search_sources WHERE id = ?`).run(id);
    return info.changes > 0;
  }

  public close(): void {
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // Ignore checkpoint errors for in-memory or already closing DBs
    }
    this.db.close();
  }
}

export function createUserDataDatabase(
  userDataDir: string,
  defaultDownloadsDir?: string
): EpubPrepDatabase {
  const dbPath = path.join(userDataDir, 'epub-prep.sqlite');
  const defaultBackupDir = path.join(userDataDir, 'backups');
  return new EpubPrepDatabase({ dbPath, defaultBackupDir, defaultDownloadsDir });
}
