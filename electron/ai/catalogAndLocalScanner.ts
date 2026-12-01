import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  CatalogSourceItem,
  LocalLibraryAccessConfig,
  LocalLibraryMatchItem,
  ScanLocalLibraryResult,
  SearchCatalogSourcesResult,
  SearchSourceConfig,
} from '../../src/types/epub.ts';
import { DEFAULT_SEARCH_SOURCES, KOBO_STORE_SOURCE_ID } from '../db/sqlite.ts';
import { searchAppleBooks, type FetchLike } from '../providers/appleBooks.ts';
import { findBookAvailability } from '../providers/availabilityFinder.ts';
import { searchGoogleBooks } from '../providers/googleBooks.ts';
import { searchOpenLibrary } from '../providers/openLibrary.ts';
import { parseIndexNumber } from '../providers/seriesCompleteness.ts';
import { validateSafeHttpsUrl } from './urlSafety.ts';
import type { PersistentCollectionStore } from './workbenchCollectionStore.ts';

const DEFAULT_PROVIDER_TIMEOUT_MS = 6000;
const DEFAULT_MAX_RESULTS = 15;
const MAX_SCAN_DEPTH = 8;
const MAX_SCAN_ENTRIES = 15_000;
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const WIKIDATA_SPARQL = 'https://query.wikidata.org/sparql';
const WIKIDATA_UA = 'EpubPrep/1.0 (Desktop EPUB Catalog Tool)';

const SKIP_DIR_NAMES = new Set([
  '.git',
  '.trash',
  '$recycle.bin',
  'system volume information',
  'node_modules',
  '@eadir',
  '#recycle',
]);

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingArticles(value: string): string {
  return value.replace(/^(?:el|la|los|las|un|una|unos|unas|the|a|an)\s+/i, '').trim();
}

function significantTokens(value: string): string[] {
  const stopWords = new Set([
    'el',
    'la',
    'los',
    'las',
    'de',
    'del',
    'al',
    'un',
    'una',
    'y',
    'en',
    'por',
    'para',
    'con',
    'the',
    'of',
    'and',
    'in',
    'to',
    'saga',
    'serie',
    'trilogia',
    'libros',
    'epub',
  ]);
  return normalizeText(value)
    .split(' ')
    .filter((token) => token.length >= 2 && !stopWords.has(token));
}

function tokenOverlapScore(query: string, candidate: string): number {
  const qNorm = stripLeadingArticles(normalizeText(query));
  const cNorm = stripLeadingArticles(normalizeText(candidate));
  if (!qNorm || !cNorm) return 0;
  if (cNorm === qNorm) return 1;
  if (qNorm.length >= 4 && (cNorm.includes(qNorm) || qNorm.includes(cNorm))) return 0.9;

  const qTokens = significantTokens(query);
  const cTokens = new Set(significantTokens(candidate));
  if (qTokens.length === 0 || cTokens.size === 0) return 0;

  let matched = 0;
  for (const token of qTokens) {
    if (cTokens.has(token)) matched += 1;
  }
  return matched / qTokens.length;
}

function sanitizeHttps(url: string | null | undefined): string | null {
  if (!url) return null;
  const check = validateSafeHttpsUrl(url);
  return check.ok ? check.url : null;
}

function extractYearFromDate(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = raw.match(/\b(1[4-9]\d{2}|20\d{2})\b/);
  return match ? Number.parseInt(match[1], 10) : null;
}

function formatResolution(width: number | null | undefined, height: number | null | undefined): string | null {
  if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) {
    return `${Math.round(width)}×${Math.round(height)}`;
  }
  return null;
}

function inferSeriesIndexFromFilename(rawName: string): string | null {
  const withoutExt = rawName.replace(/\.epub$/i, '').trim();
  const patterns = [
    /#\s*(\d+(?:\.\d+)?)\b/,
    /\b(?:tomo|vol(?:umen)?|libro|book|parte|n[°º]?)\s*(\d+(?:\.\d+)?)\b/i,
    /(?:^|[\s\-–_])0?(\d{1,2}(?:\.\d+)?)\s*[-–._]\s*[a-zA-ZáéíóúñÁÉÍÓÚÑ]/,
  ];
  for (const pattern of patterns) {
    const match = withoutExt.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

async function runWithTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<{ timedOut: boolean; value?: T }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error('PROVIDER_TIMEOUT'));
    }, timeoutMs);
  });

  try {
    const value = await Promise.race([task(controller.signal), timeoutPromise]);
    return { timedOut: false, value };
  } catch (error) {
    if (
      timedOut ||
      (error instanceof Error &&
        (error.message === 'PROVIDER_TIMEOUT' || error.name === 'AbortError'))
    ) {
      return { timedOut: true };
    }
    return { timedOut: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchWikidataSeriesCatalog(
  seriesQuery: string,
  fetchFn: FetchLike,
  signal: AbortSignal
): Promise<CatalogSourceItem[]> {
  let seriesEntityId: string | null = null;

  for (const lang of ['es', 'en']) {
    const params = new URLSearchParams({
      action: 'wbsearchentities',
      search: seriesQuery,
      language: lang,
      uselang: 'es',
      format: 'json',
      limit: '5',
      type: 'item',
    });
    const res = await fetchFn(`${WIKIDATA_API}?${params.toString()}`, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json', 'User-Agent': WIKIDATA_UA },
    });
    if (!res.ok) continue;
    const data = (await res.json()) as {
      search?: Array<{ id?: string; description?: string; label?: string }>;
    };
    const items = Array.isArray(data.search) ? data.search : [];
    const preferred =
      items.find((it) =>
        /serie|saga|trilog|novela|book series|novel series|literary/i.test(it.description ?? '')
      ) ?? items[0];
    if (preferred?.id && /^Q\d+$/.test(preferred.id)) {
      seriesEntityId = preferred.id;
      break;
    }
  }

  if (!seriesEntityId) return [];

  const sparql = `
    SELECT DISTINCT ?book ?bookLabelEs ?bookLabelEn ?ordinal ?pubDate ?authorLabel WHERE {
      ?book p:P179 ?stmt .
      ?stmt ps:P179 wd:${seriesEntityId} .
      OPTIONAL { ?stmt pq:P1545 ?ordinal . }
      OPTIONAL { ?book wdt:P577 ?pubDate . }
      OPTIONAL {
        ?book wdt:P50 ?author .
        ?author rdfs:label ?authorLabel .
        FILTER(LANG(?authorLabel) = "es" || LANG(?authorLabel) = "en")
      }
      OPTIONAL { ?book rdfs:label ?bookLabelEs . FILTER(LANG(?bookLabelEs) = "es") }
      OPTIONAL { ?book rdfs:label ?bookLabelEn . FILTER(LANG(?bookLabelEn) = "en") }
    }
    LIMIT 40
  `;

  const sparqlUrl = `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(sparql)}`;
  const sparqlRes = await fetchFn(sparqlUrl, {
    method: 'GET',
    signal,
    headers: { Accept: 'application/sparql-results+json', 'User-Agent': WIKIDATA_UA },
  });
  if (!sparqlRes.ok) return [];

  const payload = (await sparqlRes.json()) as {
    results?: {
      bindings?: Array<{
        book?: { value?: string };
        bookLabelEs?: { value?: string };
        bookLabelEn?: { value?: string };
        ordinal?: { value?: string };
        pubDate?: { value?: string };
        authorLabel?: { value?: string };
      }>;
    };
  };

  const bindings = payload.results?.bindings ?? [];
  const byEntity = new Map<string, CatalogSourceItem>();

  for (const row of bindings) {
    const entityUri = row.book?.value ?? '';
    const title = (row.bookLabelEs?.value || row.bookLabelEn?.value || '').trim();
    if (!title || /^Q\d+$/.test(title)) continue;
    const key = entityUri || normalizeText(title);
    const ordinal = row.ordinal?.value?.trim() || null;
    const year = extractYearFromDate(row.pubDate?.value);
    const author = (row.authorLabel?.value ?? '').trim();
    const refUrl = sanitizeHttps(entityUri.replace(/^http:\/\//i, 'https://'));

    const existing = byEntity.get(key);
    if (!existing) {
      byEntity.set(key, {
        title,
        author,
        series: seriesQuery,
        seriesIndex: ordinal,
        publishYear: year,
        coverResolution: null,
        source: 'Wikidata',
        referenceUrl: refUrl,
      });
    } else {
      if (!existing.seriesIndex && ordinal) existing.seriesIndex = ordinal;
      if (!existing.publishYear && year) existing.publishYear = year;
      if (!existing.author && author) existing.author = author;
    }
  }

  return Array.from(byEntity.values());
}

export interface SearchCatalogSourcesParams {
  query: string;
  type: 'series' | 'author' | 'title';
  maxResults?: number;
}

export interface SearchCatalogSourcesOptions {
  searchSources?: SearchSourceConfig[];
  fetchFn?: FetchLike;
  timeoutMs?: number;
  includeWikidata?: boolean;
}

/**
 * Read-only external catalog lookup reusing the exact search sources configured in
 * Settings -> Fuentes de búsqueda, respecting enabled/disabled toggles, sortOrder priority
 * (including Kobo Store first), and per-provider timeouts.
 */
export async function searchCatalogSources(
  params: SearchCatalogSourcesParams,
  options: SearchCatalogSourcesOptions = {}
): Promise<SearchCatalogSourcesResult> {
  const query = params.query.trim();
  const type: 'series' | 'author' | 'title' =
    params.type === 'author' || params.type === 'title' ? params.type : 'series';
  const maxResults = Math.max(1, Math.min(30, Math.round(params.maxResults ?? DEFAULT_MAX_RESULTS)));
  const timeoutMs = Math.max(150, options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS);
  const fetchFn = options.fetchFn ?? fetch;

  if (!query) {
    return {
      query: '',
      type,
      sourcesConsulted: [],
      skippedDisabledSources: [],
      timedOutSources: [],
      items: [],
    };
  }

  const configuredSources: SearchSourceConfig[] = (
    options.searchSources ??
    DEFAULT_SEARCH_SOURCES.map((s) => ({ ...s, updatedAt: '' }))
  )
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const enabledSources = configuredSources.filter((s) => s.enabled);
  const skippedDisabledSources = configuredSources.filter((s) => !s.enabled).map((s) => s.name);

  const sourcesConsulted: string[] = [];
  const timedOutSources: string[] = [];
  const priorityBySourceName = new Map<string, number>();

  const wikidataExplicitlyDisabled = configuredSources.some(
    (s) => !s.enabled && /wikidata/i.test(`${s.id} ${s.name}`)
  );
  const shouldQueryWikidata =
    options.includeWikidata !== false && !wikidataExplicitlyDisabled && type === 'series';

  type ProviderBatch = {
    sourceName: string;
    priority: number;
    timedOut: boolean;
    items: CatalogSourceItem[];
  };

  const tasks: Array<Promise<ProviderBatch>> = [];

  if (shouldQueryWikidata) {
    priorityBySourceName.set('Wikidata', 50);
    tasks.push(
      runWithTimeout(
        (signal) => fetchWikidataSeriesCatalog(query, fetchFn, signal),
        timeoutMs
      ).then((res) => ({
        sourceName: 'Wikidata',
        priority: 50,
        timedOut: res.timedOut,
        items: res.value ?? [],
      }))
    );
  }

  for (const source of enabledSources) {
    priorityBySourceName.set(source.name, source.sortOrder);

    if (source.engine === 'apple_api') {
      tasks.push(
        runWithTimeout(async (signal) => {
          const boundFetch: FetchLike = (url, init) => fetchFn(url, { ...init, signal });
          const res = await searchAppleBooks(
            {
              title: type === 'author' ? '' : query,
              author: type === 'author' ? query : '',
            },
            { timeoutMs, fetchFn: boundFetch }
          );
          if (!res.status.ok && /tiempo de espera/i.test(res.status.error ?? '')) {
            throw new Error('PROVIDER_TIMEOUT');
          }
          return res.matches.map((m): CatalogSourceItem => {
            const searchUrl = source.searchUrlTemplate.includes('{query}')
              ? source.searchUrlTemplate.replace(/\{query\}/g, encodeURIComponent(m.title))
              : `https://books.apple.com/search?term=${encodeURIComponent(m.title)}`;
            return {
              title: m.title,
              author: m.authors.join(', '),
              series: type === 'series' ? query : null,
              seriesIndex: inferSeriesIndexFromFilename(m.title),
              publishYear: extractYearFromDate(m.date),
              coverResolution: formatResolution(m.coverWidth, m.coverHeight),
              source: source.name,
              referenceUrl: sanitizeHttps(searchUrl),
            };
          });
        }, timeoutMs).then((res) => ({
          sourceName: source.name,
          priority: source.sortOrder,
          timedOut: res.timedOut,
          items: res.value ?? [],
        }))
      );
      continue;
    }

    if (source.engine === 'google_api') {
      tasks.push(
        runWithTimeout(async (signal) => {
          const boundFetch: FetchLike = (url, init) => fetchFn(url, { ...init, signal });
          const res = await searchGoogleBooks(
            {
              title: type === 'author' ? '' : query,
              author: type === 'author' ? query : '',
            },
            { timeoutMs, fetchFn: boundFetch }
          );
          if (!res.status.ok && /tiempo de espera/i.test(res.status.error ?? '')) {
            throw new Error('PROVIDER_TIMEOUT');
          }
          return res.matches.map((m): CatalogSourceItem => {
            const searchUrl = source.searchUrlTemplate.includes('{query}')
              ? source.searchUrlTemplate.replace(/\{query\}/g, encodeURIComponent(m.title))
              : `https://play.google.com/store/search?q=${encodeURIComponent(m.title)}&c=books`;
            return {
              title: m.title,
              author: m.authors.join(', '),
              series: type === 'series' ? query : null,
              seriesIndex: inferSeriesIndexFromFilename(m.title),
              publishYear: m.firstPublishYear ?? extractYearFromDate(m.date),
              coverResolution:
                formatResolution(m.coverWidth, m.coverHeight) ?? (m.coverUrl ? 'Disponible' : null),
              source: source.name,
              referenceUrl: sanitizeHttps(searchUrl),
            };
          });
        }, timeoutMs).then((res) => ({
          sourceName: source.name,
          priority: source.sortOrder,
          timedOut: res.timedOut,
          items: res.value ?? [],
        }))
      );
      continue;
    }

    if (source.engine === 'openlibrary_api') {
      tasks.push(
        runWithTimeout(async (signal) => {
          const boundFetch: FetchLike = (url, init) => fetchFn(url, { ...init, signal });
          const res = await searchOpenLibrary(
            {
              title: type === 'author' ? '' : query,
              author: type === 'author' ? query : '',
            },
            { timeoutMs, fetchFn: boundFetch }
          );
          if (!res.status.ok && /tiempo de espera/i.test(res.status.error ?? '')) {
            throw new Error('PROVIDER_TIMEOUT');
          }
          return res.matches.map((m): CatalogSourceItem => {
            const searchUrl = `https://openlibrary.org/search?q=${encodeURIComponent(m.title)}`;
            return {
              title: m.title,
              author: m.authors.join(', '),
              series: type === 'series' ? query : null,
              seriesIndex: inferSeriesIndexFromFilename(m.title),
              publishYear: m.firstPublishYear ?? extractYearFromDate(m.date),
              coverResolution: m.coverUrl ? 'Open Library L' : null,
              source: source.name,
              referenceUrl: sanitizeHttps(searchUrl),
            };
          });
        }, timeoutMs).then((res) => ({
          sourceName: source.name,
          priority: source.sortOrder,
          timedOut: res.timedOut,
          items: res.value ?? [],
        }))
      );
      continue;
    }

    if (
      source.id === KOBO_STORE_SOURCE_ID ||
      source.engine === 'html_scrape' ||
      source.engine === 'archive_api' ||
      source.engine === 'gutendex_api'
    ) {
      tasks.push(
        runWithTimeout(async (signal) => {
          const boundFetch: FetchLike = (url, init) => fetchFn(url, { ...init, signal });
          const avail = await findBookAvailability(
            {
              title: query,
              author: type === 'author' ? query : '',
              series: type === 'series' ? query : undefined,
              forceRefresh: true,
            },
            [source],
            { fetchFn: boundFetch, timeoutMs }
          );
          const allMatches = [...avail.stores, ...avail.repositories];
          if (allMatches.some((m) => m.status === 'error' && /tiempo de espera|abort/i.test(m.note ?? ''))) {
            throw new Error('PROVIDER_TIMEOUT');
          }
          return allMatches
            .filter((m) => m.status === 'found' || (m.status === 'manual_search' && source.id === KOBO_STORE_SOURCE_ID))
            .map((m): CatalogSourceItem => ({
              title: m.matchedTitle || query,
              author: m.matchedAuthor || (type === 'author' ? query : ''),
              series: type === 'series' ? query : null,
              seriesIndex: inferSeriesIndexFromFilename(m.matchedTitle || ''),
              publishYear: null,
              coverResolution: m.coverUrl ? 'Disponible' : null,
              source: source.name,
              referenceUrl: sanitizeHttps(m.url),
            }));
        }, timeoutMs).then((res) => ({
          sourceName: source.name,
          priority: source.sortOrder,
          timedOut: res.timedOut,
          items: res.value ?? [],
        }))
      );
    }
  }

  const settled = await Promise.all(tasks);

  // Merge and deduplicate while preserving sortOrder priority for reference URLs and official order from Wikidata
  const merged: Array<CatalogSourceItem & { _priority: number }> = [];

  for (const batch of settled) {
    if (batch.timedOut) {
      if (!timedOutSources.includes(batch.sourceName)) {
        timedOutSources.push(batch.sourceName);
      }
      continue;
    }
    if (!sourcesConsulted.includes(batch.sourceName)) {
      sourcesConsulted.push(batch.sourceName);
    }

    for (const item of batch.items) {
      const cleanTitle = item.title.trim();
      if (!cleanTitle) continue;
      const itemNum = parseIndexNumber(item.seriesIndex);

      const existing = merged.find((prev) => {
        const prevNum = parseIndexNumber(prev.seriesIndex);
        if (type === 'series' && itemNum !== null && prevNum !== null && Math.abs(itemNum - prevNum) < 0.001) {
          return true;
        }
        return tokenOverlapScore(prev.title, cleanTitle) >= 0.82;
      });

      if (!existing) {
        merged.push({ ...item, title: cleanTitle, _priority: batch.priority });
      } else {
        if (!existing.seriesIndex && item.seriesIndex) existing.seriesIndex = item.seriesIndex;
        if (!existing.publishYear && item.publishYear) existing.publishYear = item.publishYear;
        if (!existing.author && item.author) existing.author = item.author;
        if (!existing.coverResolution && item.coverResolution) {
          existing.coverResolution = item.coverResolution;
        }
        // Higher-priority enabled source (lower sortOrder, e.g. Kobo Store = 1) wins the clickable reference URL
        if (item.referenceUrl && (!existing.referenceUrl || batch.priority < existing._priority)) {
          existing.referenceUrl = item.referenceUrl;
          existing.source = item.source;
          existing._priority = batch.priority;
        }
      }
    }
  }

  // Enrich items that still have no direct store URL with a safe https:// search link from the #1 enabled store
  const topEnabledStore = enabledSources.find((s) => s.category === 'store');
  for (const item of merged) {
    if (!item.referenceUrl && topEnabledStore?.searchUrlTemplate.includes('{query}')) {
      const built = topEnabledStore.searchUrlTemplate.replace(
        /\{query\}/g,
        encodeURIComponent([item.title, item.author].filter(Boolean).join(' '))
      );
      item.referenceUrl = sanitizeHttps(built);
    }
  }

  merged.sort((a, b) => {
    const numA = parseIndexNumber(a.seriesIndex);
    const numB = parseIndexNumber(b.seriesIndex);
    if (type === 'series') {
      if (numA !== null && numB !== null && numA !== numB) return numA - numB;
      if (numA !== null && numB === null) return -1;
      if (numA === null && numB !== null) return 1;
      if (a.publishYear !== null && b.publishYear !== null && a.publishYear !== b.publishYear) {
        return a.publishYear - b.publishYear;
      }
    }
    if (a._priority !== b._priority) return a._priority - b._priority;
    return a.title.localeCompare(b.title, 'es');
  });

  const finalItems: CatalogSourceItem[] = merged.slice(0, maxResults).map((entry) => ({
    title: entry.title,
    author: entry.author,
    series: entry.series,
    seriesIndex: entry.seriesIndex,
    publishYear: entry.publishYear,
    coverResolution: entry.coverResolution,
    source: entry.source,
    referenceUrl: sanitizeHttps(entry.referenceUrl),
  }));

  return {
    query,
    type,
    sourcesConsulted,
    skippedDisabledSources,
    timedOutSources,
    items: finalItems,
  };
}

export interface ScanLocalLibraryParams {
  query: string;
  author?: string;
  oneTimeApproved?: boolean;
}

export interface ScanLocalLibraryOptions {
  config: LocalLibraryAccessConfig;
  /**
   * Security boundary: MUST only be true when explicitly triggered by the user clicking
   * "Permitir solo esta vez" in the UI confirmation card. Never set from LLM tool arguments.
   */
  userValidatedOneTimeApproval?: boolean;
  /**
   * Optional persistent userData collection registry (`edited: true, inNas: true`).
   * Lets Nova know which books were already edited in EpubPrep and exported to the NAS
   * even after they were cleared from the active workbench session.
   */
  collectionStore?: PersistentCollectionStore;
  maxDepth?: number;
  maxEntries?: number;
}

function mergeLocalMatchesWithCollection(
  diskMatches: LocalLibraryMatchItem[],
  collectionMatches: LocalLibraryMatchItem[]
): LocalLibraryMatchItem[] {
  if (collectionMatches.length === 0) return diskMatches;
  if (diskMatches.length === 0) return collectionMatches;

  const merged: LocalLibraryMatchItem[] = [...collectionMatches];
  for (const diskItem of diskMatches) {
    const diskNum = parseIndexNumber(diskItem.seriesIndex ?? null);
    const alreadyCovered = merged.some((colItem) => {
      const colNum = parseIndexNumber(colItem.seriesIndex ?? null);
      if (diskNum !== null && colNum !== null && Math.abs(diskNum - colNum) < 0.001) {
        return true;
      }
      return tokenOverlapScore(colItem.title, diskItem.title) >= 0.8;
    });
    if (!alreadyCovered) {
      merged.push(diskItem);
    }
  }
  return merged.slice(0, 80);
}

function matchesLocalTarget(haystack: string, query: string, author?: string): boolean {
  const normHay = normalizeText(haystack);
  if (!normHay) return false;

  const qScore = tokenOverlapScore(query, haystack);
  if (qScore >= 0.6) return true;

  if (author && author.trim()) {
    const authorTokens = significantTokens(author);
    const surname = authorTokens.at(-1) ?? '';
    if (surname.length >= 3 && normHay.includes(surname)) {
      if (qScore >= 0.35 || tokenOverlapScore(author, haystack) >= 0.65) {
        return true;
      }
    }
  }
  return false;
}

function scanSqliteIndexReadOnly(
  dbPath: string,
  query: string,
  author?: string
): { matches: LocalLibraryMatchItem[]; totalScanned: number } {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tableRows.map((t) => t.name.toLowerCase()));
    const matches: LocalLibraryMatchItem[] = [];
    let totalScanned = 0;

    // 1. Calibre metadata.db schema (strictly read-only SELECT)
    if (tableNames.has('books')) {
      const bookCols = (
        db.prepare('PRAGMA table_info(books)').all() as Array<{ name: string }>
      ).map((c) => c.name.toLowerCase());
      const hasTitle = bookCols.includes('title');
      if (hasTitle) {
        const hasSeriesIndex = bookCols.includes('series_index');
        const hasPath = bookCols.includes('path');
        const hasAuthorSort = bookCols.includes('author_sort');
        const hasAuthorsJoin =
          tableNames.has('authors') && tableNames.has('books_authors_link');
        const hasSeriesJoin =
          tableNames.has('series') && tableNames.has('books_series_link');

        const sql = `
          SELECT
            b.title AS title,
            ${hasSeriesIndex ? 'b.series_index' : 'NULL'} AS series_index,
            ${hasPath ? 'b.path' : "''"} AS rel_path,
            ${
              hasAuthorsJoin
                ? "(SELECT GROUP_CONCAT(a.name, ', ') FROM books_authors_link bal JOIN authors a ON a.id = bal.author WHERE bal.book = b.id)"
                : hasAuthorSort
                  ? 'b.author_sort'
                  : "''"
            } AS author_name,
            ${
              hasSeriesJoin
                ? '(SELECT s.name FROM books_series_link bsl JOIN series s ON s.id = bsl.series WHERE bsl.book = b.id LIMIT 1)'
                : 'NULL'
            } AS series_name
          FROM books b
          LIMIT 25000
        `;

        const rows = db.prepare(sql).all() as Array<{
          title?: string;
          series_index?: number | string | null;
          rel_path?: string;
          author_name?: string;
          series_name?: string | null;
        }>;
        totalScanned = rows.length;

        for (const row of rows) {
          const title = (row.title ?? '').trim();
          const rowAuthor = (row.author_name ?? '').trim();
          const rowSeries = (row.series_name ?? '').trim() || null;
          const combined = [title, rowSeries ?? '', rowAuthor, row.rel_path ?? ''].join(' ');
          if (matchesLocalTarget(combined, query, author)) {
            const idxStr =
              row.series_index !== null && row.series_index !== undefined && row.series_index !== ''
                ? String(row.series_index)
                : null;
            matches.push({
              title: title || (row.rel_path ?? 'Sin título'),
              author: rowAuthor || undefined,
              series: rowSeries,
              seriesIndex: idxStr,
              sourceKind: 'sqlite',
              label: rowSeries
                ? `${title} (${rowSeries}${idxStr ? ` #${idxStr}` : ''})`
                : title,
            });
          }
        }
        return { matches: matches.slice(0, 80), totalScanned };
      }
    }

    // 2. Generic local SQLite file/book index (strictly read-only)
    for (const table of tableRows.slice(0, 10)) {
      const safeTableName = table.name.replace(/"/g, '""');
      const cols = (
        db.prepare(`PRAGMA table_info("${safeTableName}")`).all() as Array<{ name: string }>
      ).map((c) => c.name);
      const lowerCols = cols.map((c) => c.toLowerCase());
      const titleCol =
        cols[
          lowerCols.findIndex((c) =>
            ['title', 'titulo', 'name', 'filename', 'file_name', 'path'].includes(c)
          )
        ];
      if (!titleCol) continue;

      const authorCol = cols[lowerCols.findIndex((c) => ['author', 'autor', 'authors'].includes(c))];
      const seriesCol = cols[lowerCols.findIndex((c) => ['series', 'serie', 'saga'].includes(c))];
      const indexCol =
        cols[lowerCols.findIndex((c) => ['series_index', 'indice', 'volume', 'tomo'].includes(c))];

      const selectParts = [
        `"${titleCol.replace(/"/g, '""')}" AS title_val`,
        authorCol ? `"${authorCol.replace(/"/g, '""')}" AS author_val` : "'' AS author_val",
        seriesCol ? `"${seriesCol.replace(/"/g, '""')}" AS series_val` : 'NULL AS series_val',
        indexCol ? `"${indexCol.replace(/"/g, '""')}" AS index_val` : 'NULL AS index_val',
      ];
      const rows = db
        .prepare(`SELECT ${selectParts.join(', ')} FROM "${safeTableName}" LIMIT 20000`)
        .all() as Array<{
        title_val?: unknown;
        author_val?: unknown;
        series_val?: unknown;
        index_val?: unknown;
      }>;
      totalScanned += rows.length;

      for (const row of rows) {
        const title = String(row.title_val ?? '').trim();
        const rowAuthor = String(row.author_val ?? '').trim();
        const rowSeries = row.series_val ? String(row.series_val).trim() : null;
        const rowIndex = row.index_val !== null && row.index_val !== undefined ? String(row.index_val).trim() : null;
        if (!title) continue;
        const combined = [title, rowSeries ?? '', rowAuthor].join(' ');
        if (matchesLocalTarget(combined, query, author)) {
          matches.push({
            title: path.basename(title).replace(/\.epub$/i, ''),
            author: rowAuthor || undefined,
            series: rowSeries,
            seriesIndex: rowIndex || inferSeriesIndexFromFilename(title),
            sourceKind: 'sqlite',
            label: title,
          });
        }
      }
      if (matches.length >= 80) break;
    }

    return { matches: matches.slice(0, 80), totalScanned };
  } finally {
    db.close();
  }
}

function scanDirectoryReadOnly(
  rootDir: string,
  query: string,
  author: string | undefined,
  maxDepth: number,
  maxEntries: number
): { matches: LocalLibraryMatchItem[]; totalScanned: number } {
  const matches: LocalLibraryMatchItem[] = [];
  let totalScanned = 0;

  const walk = (currentDir: string, relPrefix: string, depth: number): void => {
    if (depth > maxDepth || totalScanned >= maxEntries) return;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (totalScanned >= maxEntries) break;
      totalScanned += 1;

      const name = entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(name.toLowerCase())) continue;
        const relPath = relPrefix ? `${relPrefix}/${name}` : name;

        // Walk child directory first; record folder match if it matches query and no epubs inside matched directly
        const beforeCount = matches.length;
        walk(path.join(currentDir, name), relPath, depth + 1);
        if (matches.length === beforeCount && matchesLocalTarget(relPath, query, author)) {
          matches.push({
            title: name,
            seriesIndex: inferSeriesIndexFromFilename(name),
            sourceKind: 'folder',
            label: relPath,
          });
        }
      } else if (entry.isFile() && name.toLowerCase().endsWith('.epub')) {
        const relPath = relPrefix ? `${relPrefix}/${name}` : name;
        const cleanTitle = name.replace(/\.epub$/i, '').trim();
        if (matchesLocalTarget(relPath, query, author)) {
          matches.push({
            title: cleanTitle,
            seriesIndex: inferSeriesIndexFromFilename(name),
            sourceKind: 'epub',
            label: relPath,
          });
        }
      }
    }
  };

  walk(rootDir, '', 0);
  return { matches: matches.slice(0, 80), totalScanned };
}

/**
 * Strictly read-only local library / NAS / SQLite index scanner with mandatory
 * main-process permission gate. Never writes, moves, or deletes any files.
 */
export function scanLocalLibrary(
  params: ScanLocalLibraryParams,
  options: ScanLocalLibraryOptions
): ScanLocalLibraryResult {
  const query = params.query.trim();
  const author = params.author?.trim() || undefined;
  const { config } = options;
  const libraryPath = config.libraryPath.trim();
  const collectionMatches = options.collectionStore
    ? options.collectionStore.searchMatches(query, author)
    : [];

  // Gate 1: No local directory/index configured in userData -> NEVER touch disk
  if (!libraryPath) {
    if (collectionMatches.length > 0) {
      return {
        status: 'ok',
        available: true,
        permission: config.permission,
        pathConfigured: false,
        pathKind: null,
        query,
        author,
        matches: collectionMatches,
        totalScanned: collectionMatches.length,
        note: 'Coincidencias obtenidas de tu colección local en userData (libros ya editados y exportados al NAS).',
      };
    }
    return {
      status: 'needs_directory',
      available: false,
      permission: config.permission,
      pathConfigured: false,
      pathKind: null,
      query,
      author,
      matches: [],
      note: 'Aún no hay ninguna carpeta de biblioteca o índice SQLite (.db) configurado.',
    };
  }

  // Gate 2: Explicit permission gate in main process
  const hasAlwaysPermission = config.permission === 'granted_always';
  const hasValidatedOneTime = options.userValidatedOneTimeApproval === true;

  if (!hasAlwaysPermission && !hasValidatedOneTime) {
    return {
      status: 'needs_permission',
      available: false,
      permission: config.permission,
      pathConfigured: true,
      pathKind: config.pathKind,
      query,
      author,
      matches: collectionMatches,
      note: 'Se necesita tu autorización explícita de solo lectura antes de revisar tu biblioteca local.',
    };
  }

  // Gate 3: Safe read-only availability check (handles disconnected NAS/folder gracefully)
  let stat: fs.Stats;
  try {
    stat = fs.statSync(libraryPath);
  } catch {
    if (collectionMatches.length > 0) {
      return {
        status: 'ok',
        available: true,
        permission: config.permission,
        pathConfigured: true,
        pathKind: config.pathKind,
        query,
        author,
        matches: collectionMatches,
        totalScanned: collectionMatches.length,
        note: 'El NAS no está accesible en este momento, pero se encontraron libros ya editados y exportados en tu registro local de colección.',
      };
    }
    return {
      status: 'unavailable',
      available: false,
      permission: config.permission,
      pathConfigured: true,
      pathKind: config.pathKind,
      query,
      author,
      matches: [],
      note: 'La ruta configurada no existe o el NAS/unidad externa no está accesible en este momento.',
    };
  }

  try {
    if (stat.isFile()) {
      const ext = path.extname(libraryPath).toLowerCase();
      if (ext === '.db' || ext === '.sqlite' || ext === '.sqlite3') {
        const scanned = scanSqliteIndexReadOnly(libraryPath, query, author);
        return {
          status: 'ok',
          available: true,
          permission: config.permission,
          pathConfigured: true,
          pathKind: 'sqlite',
          query,
          author,
          matches: mergeLocalMatchesWithCollection(scanned.matches, collectionMatches),
          totalScanned: scanned.totalScanned + collectionMatches.length,
        };
      }
      return {
        status: 'unavailable',
        available: false,
        permission: config.permission,
        pathConfigured: true,
        pathKind: config.pathKind,
        query,
        author,
        matches: collectionMatches,
        note: 'El archivo seleccionado no es una carpeta ni una base SQLite compatible (.db / .sqlite).',
      };
    }

    if (stat.isDirectory()) {
      const scanned = scanDirectoryReadOnly(
        libraryPath,
        query,
        author,
        options.maxDepth ?? MAX_SCAN_DEPTH,
        options.maxEntries ?? MAX_SCAN_ENTRIES
      );
      return {
        status: 'ok',
        available: true,
        permission: config.permission,
        pathConfigured: true,
        pathKind: 'directory',
        query,
        author,
        matches: mergeLocalMatchesWithCollection(scanned.matches, collectionMatches),
        totalScanned: scanned.totalScanned + collectionMatches.length,
      };
    }
  } catch {
    return {
      status: 'unavailable',
      available: false,
      permission: config.permission,
      pathConfigured: true,
      pathKind: config.pathKind,
      query,
      author,
      matches: collectionMatches,
      note: 'No se pudo leer el directorio o índice configurado en modo solo lectura.',
    };
  }

  return {
    status: 'unavailable',
    available: false,
    permission: config.permission,
    pathConfigured: true,
    pathKind: config.pathKind,
    query,
    author,
    matches: collectionMatches,
    note: 'Ruta no accesible en este momento.',
  };
}

/**
 * Cross-references external catalog items with read-only local library matches
 * (and optional books currently loaded on the editing table) without false positives.
 */
export function crossReferenceCatalogWithLocal(
  catalogItems: CatalogSourceItem[],
  localMatches: LocalLibraryMatchItem[],
  tableBooks: Array<{ title: string; series?: string | null; seriesIndex?: string | null }> = []
): CatalogSourceItem[] {
  const combinedLocal: Array<{
    title: string;
    seriesIndex: string | null;
    label: string;
  }> = [
    ...localMatches.map((m) => ({
      title: m.title,
      seriesIndex: m.seriesIndex ?? null,
      label: m.label,
    })),
    ...tableBooks.map((b) => ({
      title: b.title,
      seriesIndex: b.seriesIndex ?? null,
      label: `${b.title} (en mesa)`,
    })),
  ];

  return catalogItems.map((item) => {
    const itemNum = parseIndexNumber(item.seriesIndex);
    const seriesNorm = item.series ? normalizeText(item.series) : '';

    const stripSeries = (raw: string): string => {
      const norm = normalizeText(raw);
      if (seriesNorm && norm.startsWith(seriesNorm) && norm.length > seriesNorm.length + 3) {
        return norm.slice(seriesNorm.length).trim();
      }
      return norm;
    };

    const strippedItemTitle = stripLeadingArticles(stripSeries(item.title));

    const match = combinedLocal.find((local) => {
      const localNum = parseIndexNumber(local.seriesIndex);
      if (itemNum !== null && localNum !== null && Math.abs(itemNum - localNum) < 0.001) {
        return true;
      }

      const strippedLocalTitle = stripLeadingArticles(stripSeries(local.title));
      if (!strippedItemTitle || !strippedLocalTitle) return false;
      if (strippedItemTitle === strippedLocalTitle) return true;
      if (
        strippedItemTitle.length >= 6 &&
        strippedLocalTitle.length >= 6 &&
        (strippedItemTitle.includes(strippedLocalTitle) ||
          strippedLocalTitle.includes(strippedItemTitle))
      ) {
        return true;
      }
      return tokenOverlapScore(strippedItemTitle, strippedLocalTitle) >= 0.72;
    });

    return {
      ...item,
      ownedInLibrary: Boolean(match),
      matchedLocalEntry: match?.label ?? null,
    };
  });
}
