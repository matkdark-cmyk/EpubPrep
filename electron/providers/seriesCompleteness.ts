import { searchAppleBooks, type FetchLike } from './appleBooks.ts';
import { searchGoogleBooks } from './googleBooks.ts';
import { searchOpenLibrary } from './openLibrary.ts';
import { isBlockedByAntiEnglishRule } from '../normalizer/rules.ts';
import type {
  MissingBookItem,
  SeriesCompletenessRequest,
  SeriesCompletenessResult,
  SeriesOwnedBookInput,
} from '../../src/types/epub.ts';

const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const WIKIDATA_SPARQL = 'https://query.wikidata.org/sparql';
const USER_AGENT = 'EpubPrep/0.1 (Windows Desktop EPUB Manager; https://github.com/matkdark-cmyk/EpubPrep)';

interface CatalogEntry {
  key: string;
  seriesIndex: string | null;
  numericIndex: number | null;
  title: string;
  originalTitle?: string;
  author: string;
  publishYear: number | null;
  description: string;
  coverUrl: string | null;
  source: 'wikidata' | 'openLibrary' | 'googleBooks' | 'gap';
  reason: string;
}

function normalizeFlexText(value: string): string {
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

function tokenDiceSimilarity(a: string, b: string): number {
  const normA = stripLeadingArticles(normalizeFlexText(a));
  const normB = stripLeadingArticles(normalizeFlexText(b));
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const setA = new Set(normA.split(' ').filter((w) => w.length > 1));
  const setB = new Set(normB.split(' ').filter((w) => w.length > 1));
  if (setA.size === 0 || setB.size === 0) return 0;

  let overlap = 0;
  for (const token of setA) {
    if (setB.has(token)) overlap += 1;
  }
  return (2 * overlap) / (setA.size + setB.size);
}

export function parseIndexNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(',', '.').replace(/^#/, '');
  if (!cleaned) return null;
  const match = cleaned.match(/^\d+(?:\.\d+)?$/);
  if (match) {
    const val = Number.parseFloat(cleaned);
    return Number.isFinite(val) ? val : null;
  }
  const inner = cleaned.match(/\d+(?:\.\d+)?/);
  if (inner) {
    const val = Number.parseFloat(inner[0]);
    return Number.isFinite(val) ? val : null;
  }
  return null;
}

/**
 * Checks whether a catalog entry matches any book already loaded in the user's saga block,
 * preventing false positives across accents, casing, subtitles, and ES/EN title variants.
 */
export function isCatalogBookOwned(
  candidate: { title: string; originalTitle?: string; seriesIndex: string | null },
  ownedBooks: SeriesOwnedBookInput[],
  seriesName: string
): boolean {
  const candNum = parseIndexNumber(candidate.seriesIndex);
  const seriesNorm = normalizeFlexText(seriesName);

  const stripSeriesPrefix = (title: string): string => {
    const norm = normalizeFlexText(title);
    if (seriesNorm && norm.startsWith(seriesNorm) && norm.length > seriesNorm.length + 3) {
      return norm.slice(seriesNorm.length).trim();
    }
    return norm;
  };

  const candVariants = [candidate.title, candidate.originalTitle]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map((v) => stripLeadingArticles(stripSeriesPrefix(v)));

  for (const owned of ownedBooks) {
    const ownedNum = parseIndexNumber(owned.seriesIndex);
    if (candNum !== null && ownedNum !== null && Math.abs(candNum - ownedNum) < 0.001) {
      return true;
    }

    const ownedNorm = stripLeadingArticles(stripSeriesPrefix(owned.title));
    if (!ownedNorm) continue;

    for (const candNorm of candVariants) {
      if (!candNorm) continue;
      if (candNorm === ownedNorm) return true;
      if (
        candNorm.length >= 6 &&
        ownedNorm.length >= 6 &&
        (candNorm.includes(ownedNorm) || ownedNorm.includes(candNorm))
      ) {
        return true;
      }
      if (tokenDiceSimilarity(candNorm, ownedNorm) >= 0.72) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Detects numeric gaps locally (e.g. owned indices 1, 2, 4 -> volume 3 is missing)
 * even when offline or when external catalogs do not list the series.
 */
export function detectLocalNumericGaps(
  seriesName: string,
  primaryAuthor: string,
  ownedBooks: SeriesOwnedBookInput[]
): CatalogEntry[] {
  const integerIndices = new Set<number>();
  for (const book of ownedBooks) {
    const num = parseIndexNumber(book.seriesIndex);
    if (num !== null && Number.isInteger(num) && num >= 1 && num <= 100) {
      integerIndices.add(num);
    }
  }

  if (integerIndices.size === 0) return [];
  const maxIndex = Math.max(...Array.from(integerIndices));
  if (maxIndex < 2) return [];

  const gaps: CatalogEntry[] = [];
  const upperBound = Math.min(maxIndex, 40);
  for (let i = 1; i <= upperBound; i += 1) {
    if (!integerIndices.has(i)) {
      gaps.push({
        key: `gap:${i}`,
        seriesIndex: String(i),
        numericIndex: i,
        title: `${seriesName} — Tomo ${i}`,
        author: primaryAuthor,
        publishYear: null,
        description: '',
        coverUrl: null,
        source: 'gap',
        reason: `Hueco numérico detectado entre los tomos cargados (falta el n.º ${i})`,
      });
    }
  }
  return gaps;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  fetchFn: FetchLike,
  timeoutMs: number,
  extraHeaders?: Record<string, string>
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        ...extraHeaders,
      },
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface WikidataSearchJson {
  search?: Array<{ id?: string; label?: string; description?: string }>;
}

interface WikidataClaim {
  mainsnak?: {
    datavalue?: {
      value?: unknown;
    };
  };
  qualifiers?: Record<string, Array<{ datavalue?: { value?: unknown } }>>;
}

interface WikidataEntity {
  id: string;
  labels?: Record<string, { value: string }>;
  descriptions?: Record<string, { value: string }>;
  claims?: Record<string, WikidataClaim[]>;
}

interface WikidataEntitiesJson {
  entities?: Record<string, WikidataEntity>;
}

interface WikidataSparqlJson {
  results?: {
    bindings?: Array<{
      book?: { value?: string };
      bookLabelEs?: { value?: string };
      bookLabelEn?: { value?: string };
      bookDescEs?: { value?: string };
      ordinal?: { value?: string };
      pubDate?: { value?: string };
      authorLabel?: { value?: string };
    }>;
  };
}

function getClaimEntityIds(entity: WikidataEntity | undefined, prop: string): string[] {
  const claims = entity?.claims?.[prop];
  if (!Array.isArray(claims)) return [];
  const ids: string[] = [];
  for (const claim of claims) {
    const val = claim.mainsnak?.datavalue?.value as { id?: string } | undefined;
    if (val?.id) ids.push(val.id);
  }
  return ids;
}

function parseWikidataYear(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = raw.match(/[+-]?(\d{4})/);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  return Number.isFinite(year) && year >= 1400 && year <= 2100 ? year : null;
}

async function resolveWikidataSeriesQid(
  seriesName: string,
  ownedBooks: SeriesOwnedBookInput[],
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<string | null> {
  // Strategy 1: Search directly for the series entity in Spanish (fallback English)
  for (const lang of ['es', 'en']) {
    const searchUrl =
      `${WIKIDATA_API}?action=wbsearchentities&format=json&language=${lang}&uselang=${lang}&type=item&limit=5` +
      `&search=${encodeURIComponent(seriesName)}`;
    const payload = await fetchJsonWithTimeout<WikidataSearchJson>(searchUrl, fetchFn, timeoutMs);
    const items = payload?.search ?? [];
    if (items.length === 0) continue;

    // Prefer items explicitly described as book/novel series/trilogy/saga
    const prioritized = [...items].sort((a, b) => {
      const scoreDesc = (desc = '') =>
        /(?:serie|saga|trilog|tetralog|novela|libro|book series|novel series|trilogy|series of)/i.test(
          desc
        )
          ? 2
          : /(?:pel[íi]cula|film|videojuego|video game|anime|television)/i.test(desc)
            ? -3
            : 0;
      return scoreDesc(b.description) - scoreDesc(a.description);
    });

    const candidateIds = prioritized
      .map((i) => i.id)
      .filter((id): id is string => Boolean(id))
      .slice(0, 4);

    if (candidateIds.length > 0) {
      const entitiesUrl =
        `${WIKIDATA_API}?action=wbgetentities&format=json&props=labels|descriptions|claims&languages=es|en` +
        `&ids=${encodeURIComponent(candidateIds.join('|'))}`;
      const entitiesData = await fetchJsonWithTimeout<WikidataEntitiesJson>(
        entitiesUrl,
        fetchFn,
        timeoutMs
      );
      for (const id of candidateIds) {
        const entity = entitiesData?.entities?.[id];
        if (!entity) continue;
        const p31 = getClaimEntityIds(entity, 'P31');
        // Exclude films/games
        if (p31.some((t) => ['Q11424', 'Q7889', 'Q5398426', 'Q24856'].includes(t))) {
          continue;
        }
        // Check if this entity itself has P179 (in case search returned book #1, e.g., "Los juegos del hambre")
        const parentSeries = getClaimEntityIds(entity, 'P179');
        const hasParts = getClaimEntityIds(entity, 'P527');
        const isSeriesType = p31.some((t) =>
          ['Q277759', 'Q1667921', 'Q7725310', 'Q589', 'Q14406742'].includes(t)
        );
        if (isSeriesType || hasParts.length >= 2) {
          return id;
        }
        if (parentSeries.length > 0) {
          return parentSeries[0];
        }
      }
    }
  }

  // Strategy 2: Inspect up to 2 owned books on Wikidata to extract their exact P179 series QID
  for (const owned of ownedBooks.slice(0, 2)) {
    const searchUrl =
      `${WIKIDATA_API}?action=wbsearchentities&format=json&language=es&uselang=es&type=item&limit=4` +
      `&search=${encodeURIComponent(owned.title)}`;
    const payload = await fetchJsonWithTimeout<WikidataSearchJson>(searchUrl, fetchFn, timeoutMs);
    const ids = (payload?.search ?? [])
      .map((item) => item.id)
      .filter((id): id is string => Boolean(id))
      .slice(0, 3);
    if (ids.length === 0) continue;

    const entitiesUrl =
      `${WIKIDATA_API}?action=wbgetentities&format=json&props=claims&languages=es|en` +
      `&ids=${encodeURIComponent(ids.join('|'))}`;
    const entitiesData = await fetchJsonWithTimeout<WikidataEntitiesJson>(
      entitiesUrl,
      fetchFn,
      timeoutMs
    );
    for (const id of ids) {
      const entity = entitiesData?.entities?.[id];
      const p179 = getClaimEntityIds(entity, 'P179');
      if (p179.length > 0) {
        return p179[0];
      }
    }
  }

  return null;
}

async function fetchWikidataSeriesCatalog(
  seriesName: string,
  primaryAuthor: string,
  ownedBooks: SeriesOwnedBookInput[],
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<CatalogEntry[]> {
  const seriesQid = await resolveWikidataSeriesQid(seriesName, ownedBooks, fetchFn, timeoutMs);
  if (!seriesQid) return [];

  // Primary query: SPARQL for all works with P179 = seriesQid (+ optional P1545 ordinal, P577 date, P50 author)
  const sparql = `
SELECT DISTINCT ?book ?bookLabelEs ?bookLabelEn ?bookDescEs ?ordinal ?pubDate ?authorLabel WHERE {
  ?book p:P179 ?stmt .
  ?stmt ps:P179 wd:${seriesQid} .
  FILTER NOT EXISTS { ?book wdt:P31 wd:Q11424 }
  FILTER NOT EXISTS { ?book wdt:P31 wd:Q7889 }
  FILTER NOT EXISTS { ?book wdt:P31 wd:Q5398426 }
  OPTIONAL { ?stmt pq:P1545 ?ordinal . }
  OPTIONAL { ?book wdt:P577 ?pubDate . }
  OPTIONAL { ?book wdt:P50 ?author . ?author rdfs:label ?authorLabel . FILTER(LANG(?authorLabel) = "es" || LANG(?authorLabel) = "en") }
  OPTIONAL { ?book rdfs:label ?bookLabelEs . FILTER(LANG(?bookLabelEs) = "es") }
  OPTIONAL { ?book rdfs:label ?bookLabelEn . FILTER(LANG(?bookLabelEn) = "en") }
  OPTIONAL { ?book schema:description ?bookDescEs . FILTER(LANG(?bookDescEs) = "es") }
}
LIMIT 40`.trim();

  const sparqlUrl = `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(sparql)}`;
  const sparqlData = await fetchJsonWithTimeout<WikidataSparqlJson>(
    sparqlUrl,
    fetchFn,
    timeoutMs,
    { Accept: 'application/sparql-results+json' }
  );

  const byQid = new Map<string, CatalogEntry>();

  for (const row of sparqlData?.results?.bindings ?? []) {
    const uri = row.book?.value ?? '';
    const qid = uri.split('/').pop() ?? uri;
    if (!qid) continue;

    const esTitle = row.bookLabelEs?.value?.trim() || '';
    const enTitle = row.bookLabelEn?.value?.trim() || '';
    const title = esTitle || enTitle;
    if (!title || /^Q\d+$/.test(title)) continue;

    const ordinal = row.ordinal?.value?.trim() || null;
    const numericIndex = parseIndexNumber(ordinal);
    const year = parseWikidataYear(row.pubDate?.value);
    const author = row.authorLabel?.value?.trim() || primaryAuthor;
    const desc = row.bookDescEs?.value?.trim() || '';

    const existing = byQid.get(qid);
    if (!existing) {
      byQid.set(qid, {
        key: `wd:${qid}`,
        seriesIndex: ordinal,
        numericIndex,
        title,
        originalTitle: enTitle && enTitle !== title ? enTitle : undefined,
        author,
        publishYear: year,
        description: desc,
        coverUrl: null,
        source: 'wikidata',
        reason: ordinal
          ? `Detectado en Wikidata (tomo ${ordinal} de la serie)`
          : 'Detectado en el catálogo de Wikidata para esta saga',
      });
    } else {
      if (year !== null && (existing.publishYear === null || year < existing.publishYear)) {
        existing.publishYear = year;
      }
      if (!existing.seriesIndex && ordinal) {
        existing.seriesIndex = ordinal;
        existing.numericIndex = numericIndex;
      }
      if (!existing.description && desc) {
        existing.description = desc;
      }
    }
  }

  // Fallback if SPARQL returned empty: inspect P527 ("has part(s)") directly on series entity
  if (byQid.size === 0) {
    const seriesEntityUrl =
      `${WIKIDATA_API}?action=wbgetentities&format=json&props=claims&ids=${encodeURIComponent(seriesQid)}`;
    const seriesEntityData = await fetchJsonWithTimeout<WikidataEntitiesJson>(
      seriesEntityUrl,
      fetchFn,
      timeoutMs
    );
    const partIds = getClaimEntityIds(seriesEntityData?.entities?.[seriesQid], 'P527').slice(0, 30);
    if (partIds.length > 0) {
      const partsUrl =
        `${WIKIDATA_API}?action=wbgetentities&format=json&props=labels|descriptions|claims&languages=es|en` +
        `&ids=${encodeURIComponent(partIds.join('|'))}`;
      const partsData = await fetchJsonWithTimeout<WikidataEntitiesJson>(
        partsUrl,
        fetchFn,
        timeoutMs
      );

      partIds.forEach((qid, idx) => {
        const entity = partsData?.entities?.[qid];
        if (!entity) return;
        const esLabel = entity.labels?.es?.value?.trim() || '';
        const enLabel = entity.labels?.en?.value?.trim() || '';
        const title = esLabel || enLabel;
        if (!title) return;

        let ordinal: string | null = null;
        for (const claim of entity.claims?.P179 ?? []) {
          const val = claim.qualifiers?.P1545?.[0]?.datavalue?.value;
          if (typeof val === 'string' && val.trim()) {
            ordinal = val.trim();
            break;
          }
        }
        const pubRaw = (
          entity.claims?.P577?.[0]?.mainsnak?.datavalue?.value as { time?: string } | undefined
        )?.time;

        byQid.set(qid, {
          key: `wd:${qid}`,
          seriesIndex: ordinal ?? String(idx + 1),
          numericIndex: parseIndexNumber(ordinal) ?? idx + 1,
          title,
          originalTitle: enLabel && enLabel !== title ? enLabel : undefined,
          author: primaryAuthor,
          publishYear: parseWikidataYear(pubRaw),
          description: entity.descriptions?.es?.value?.trim() || '',
          coverUrl: null,
          source: 'wikidata',
          reason: ordinal
            ? `Detectado en Wikidata (tomo ${ordinal} de la serie)`
            : 'Detectado como parte de la serie en Wikidata (P527)',
        });
      });
    }
  }

  return Array.from(byQid.values());
}

async function fetchSecondaryCatalogEntries(
  seriesName: string,
  primaryAuthor: string,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<{ entries: CatalogEntry[]; consulted: string[] }> {
  const consulted: string[] = [];
  const entries: CatalogEntry[] = [];

  const [olRes, gbRes] = await Promise.all([
    searchOpenLibrary(
      { title: seriesName, author: primaryAuthor },
      { fetchFn, timeoutMs }
    ),
    searchGoogleBooks(
      { title: seriesName, author: primaryAuthor },
      { fetchFn, timeoutMs }
    ),
  ]);

  if (olRes.status.ok) consulted.push('Open Library');
  if (gbRes.status.ok) consulted.push('Google Books');

  const seriesNorm = normalizeFlexText(seriesName);
  const authorNorm = normalizeFlexText(primaryAuthor);

  for (const match of [...gbRes.matches, ...olRes.matches]) {
    const combinedText = `${match.title} ${match.subtitle ?? ''}`;
    const combinedNorm = normalizeFlexText(combinedText);
    const matchAuthorNorm = normalizeFlexText(match.authors.join(' '));

    // Only accept candidates that clearly belong to the same author & reference the series
    if (authorNorm && matchAuthorNorm && !matchAuthorNorm.includes(authorNorm.split(' ').slice(-1)[0])) {
      continue;
    }

    const indexMatch = combinedText.match(
      /(?:libro|tomo|vol\.?|volumen|parte|book|#|\b)\s*(\d{1,2}(?:[.,]\d)?)\b/i
    );
    const seriesIndex = indexMatch ? indexMatch[1].replace(',', '.') : null;
    if (!seriesIndex && !combinedNorm.includes(seriesNorm)) {
      continue;
    }

    const cleanTitle = match.title.trim();
    if (!cleanTitle || normalizeFlexText(cleanTitle) === seriesNorm) continue;

    entries.push({
      key: `${match.provider}:${normalizeFlexText(cleanTitle)}`,
      seriesIndex,
      numericIndex: parseIndexNumber(seriesIndex),
      title: cleanTitle,
      author: match.authors[0] || primaryAuthor,
      publishYear: match.firstPublishYear ?? null,
      description: match.description || '',
      coverUrl: match.coverUrl,
      source: match.provider === 'googleBooks' ? 'googleBooks' : 'openLibrary',
      reason: `Detectado en ${match.provider === 'googleBooks' ? 'Google Books' : 'Open Library'}`,
    });
  }

  return { entries, consulted };
}

async function enrichMissingBookCard(
  entry: CatalogEntry,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<MissingBookItem> {
  let title = entry.title;
  let description = entry.description;
  let coverUrl = entry.coverUrl;
  let publishYear = entry.publishYear;

  const isBareGap = entry.source === 'gap';
  const queryTitle = isBareGap
    ? `${entry.title.replace(/\s*—\s*Tomo\s*/i, ' ')}`
    : entry.title;

  if (!coverUrl || !description || description.length < 40 || !publishYear) {
    const [appleRes, googleRes, olRes] = await Promise.all([
      searchAppleBooks({ title: queryTitle, author: entry.author }, { fetchFn, timeoutMs }),
      searchGoogleBooks({ title: queryTitle, author: entry.author }, { fetchFn, timeoutMs }),
      searchOpenLibrary({ title: queryTitle, author: entry.author }, { fetchFn, timeoutMs }),
    ]);

    const bestApple = appleRes.matches[0];
    const bestGoogle = googleRes.matches[0];
    const bestOl = olRes.matches[0];

    // Prefer Apple Books HD (1000x1500), then Google Books, then Open Library
    coverUrl =
      coverUrl ||
      bestApple?.coverUrl ||
      bestGoogle?.coverUrl ||
      bestOl?.coverUrl ||
      null;

    // Upgrade bare gap title if a high-confidence Spanish book title is found
    if (isBareGap) {
      const candidateTitle = bestApple?.title || bestGoogle?.title;
      if (candidateTitle && candidateTitle.length >= 3) {
        title = candidateTitle;
      }
    }

    // Brief synopsis in Spanish (never overwrite Spanish with English)
    const candidateDescs = [
      bestApple?.description ? { text: bestApple.description, lang: bestApple.language } : null,
      bestGoogle?.description ? { text: bestGoogle.description, lang: bestGoogle.language } : null,
    ].filter((d): d is { text: string; lang: string } => Boolean(d && d.text.length >= 30));

    for (const cand of candidateDescs) {
      const guard = isBlockedByAntiEnglishRule({
        currentText: description || title,
        currentDeclaredLang: 'es',
        candidateText: cand.text,
        candidateDeclaredLang: cand.lang,
      });
      if (!guard.blocked) {
        description = cand.text;
        break;
      }
    }

    if (!publishYear) {
      publishYear =
        bestOl?.firstPublishYear ??
        bestGoogle?.firstPublishYear ??
        parseWikidataYear(bestApple?.date) ??
        null;
    }
  }

  const trimmedDescription =
    description.length > 260 ? `${description.slice(0, 257).trim()}…` : description;

  return {
    id: entry.key,
    seriesName: entry.source === 'gap' ? entry.title.split(' — ')[0] : '',
    seriesIndex: entry.seriesIndex,
    title,
    originalTitle: entry.originalTitle,
    author: entry.author,
    publishYear,
    description: trimmedDescription,
    coverUrl,
    source: entry.source,
    reason: entry.reason,
  };
}

/**
 * Detects missing volumes in a saga block by combining:
 * 1) Wikidata complete series catalog (P179 + P1545 + P577, ES with EN fallback)
 * 2) Open Library + Google Books supplemental catalog
 * 3) Local numeric gap detection (e.g. owned 1, 2, 4 -> 3 is missing even offline)
 */
export async function detectMissingSeriesBooks(
  request: SeriesCompletenessRequest,
  options: { fetchFn?: FetchLike; timeoutMs?: number; skipEnrichment?: boolean } = {}
): Promise<SeriesCompletenessResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const seriesName = request.seriesName.trim();
  const primaryAuthor =
    request.authors.find((a) => a.trim().length > 0)?.trim() ||
    request.ownedBooks.find((b) => b.author.trim().length > 0)?.author.trim() ||
    '';

  const sourcesConsulted: string[] = [];

  // 1. Wikidata catalog + 2. Secondary catalogs (Open Library / Google Books) in parallel
  const [wikidataEntries, secondary] = await Promise.all([
    fetchWikidataSeriesCatalog(seriesName, primaryAuthor, request.ownedBooks, fetchFn, timeoutMs),
    fetchSecondaryCatalogEntries(seriesName, primaryAuthor, fetchFn, timeoutMs),
  ]);

  if (wikidataEntries.length > 0) {
    sourcesConsulted.push('Wikidata');
  }
  for (const label of secondary.consulted) {
    if (!sourcesConsulted.includes(label)) sourcesConsulted.push(label);
  }

  // Merge external entries cleanly (Wikidata takes precedence)
  const mergedCatalog: CatalogEntry[] = [...wikidataEntries];
  for (const sec of secondary.entries) {
    const alreadyInCatalog = mergedCatalog.some((existing) => {
      if (
        existing.numericIndex !== null &&
        sec.numericIndex !== null &&
        Math.abs(existing.numericIndex - sec.numericIndex) < 0.001
      ) {
        return true;
      }
      return tokenDiceSimilarity(existing.title, sec.title) >= 0.72;
    });
    if (!alreadyInCatalog) {
      mergedCatalog.push(sec);
    }
  }

  // 3. Always add local numeric gaps (1, 2, 4 -> 3) if not already represented in catalog
  const localGaps = detectLocalNumericGaps(seriesName, primaryAuthor, request.ownedBooks);
  if (localGaps.length > 0) {
    sourcesConsulted.push('Huecos numéricos locales');
  }
  for (const gap of localGaps) {
    const representedInCatalog = mergedCatalog.some(
      (item) =>
        item.numericIndex !== null &&
        gap.numericIndex !== null &&
        Math.abs(item.numericIndex - gap.numericIndex) < 0.001
    );
    if (!representedInCatalog) {
      mergedCatalog.push(gap);
    }
  }

  // Filter out books already owned without false positives
  const missingEntries = mergedCatalog
    .filter((entry) => !isCatalogBookOwned(entry, request.ownedBooks, seriesName))
    .sort((a, b) => {
      if (a.numericIndex !== null && b.numericIndex !== null && a.numericIndex !== b.numericIndex) {
        return a.numericIndex - b.numericIndex;
      }
      if (a.numericIndex !== null && b.numericIndex === null) return -1;
      if (a.numericIndex === null && b.numericIndex !== null) return 1;
      if (a.publishYear !== null && b.publishYear !== null && a.publishYear !== b.publishYear) {
        return a.publishYear - b.publishYear;
      }
      return a.title.localeCompare(b.title, 'es');
    });

  // Enrich up to 12 missing books with Spanish synopsis & HD cover
  const enrichedMissing: MissingBookItem[] = [];
  for (const entry of missingEntries.slice(0, 12)) {
    const card = options.skipEnrichment
      ? {
          id: entry.key,
          seriesName,
          seriesIndex: entry.seriesIndex,
          title: entry.title,
          originalTitle: entry.originalTitle,
          author: entry.author,
          publishYear: entry.publishYear,
          description: entry.description,
          coverUrl: entry.coverUrl,
          source: entry.source,
          reason: entry.reason,
        }
      : {
          ...(await enrichMissingBookCard(entry, fetchFn, timeoutMs)),
          seriesName,
        };
    enrichedMissing.push(card);
  }

  const totalKnownBooks = Math.max(
    request.ownedBooks.length + enrichedMissing.length,
    mergedCatalog.length
  );

  let note: string | undefined;
  if (mergedCatalog.length === 0) {
    note =
      'No se encontró un catálogo externo completo para esta saga ni huecos numéricos en los índices actuales.';
  } else if (enrichedMissing.length === 0) {
    note = 'No faltan tomos según el catálogo consultado y la numeración de tus archivos.';
  }

  return {
    seriesName,
    totalKnownBooks,
    ownedCount: request.ownedBooks.length,
    missingBooks: enrichedMissing,
    sourcesConsulted,
    checkedAt: new Date().toISOString(),
    note,
  };
}
