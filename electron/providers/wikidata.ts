import type { ProviderBookMatch } from '../../src/types/epub.ts';
import {
  isVerifiedAuthorAndTitleMatch,
  type FetchLike,
  type ProviderQueryInput,
  type ProviderSearchResponse,
} from './appleBooks.ts';

interface WikidataSearchItem {
  id: string;
  label?: string;
  description?: string;
  match?: { text?: string };
}

interface WikidataSearchPayload {
  search?: WikidataSearchItem[];
}

interface WikidataSnak {
  snaktype?: string;
  datavalue?: {
    type?: string;
    value?: unknown;
  };
}

interface WikidataClaim {
  mainsnak?: WikidataSnak;
  qualifiers?: Record<string, WikidataSnak[]>;
}

interface WikidataEntity {
  id: string;
  labels?: Record<string, { value?: string }>;
  descriptions?: Record<string, { value?: string }>;
  claims?: Record<string, WikidataClaim[]>;
}

interface WikidataEntitiesPayload {
  entities?: Record<string, WikidataEntity>;
}

// Wikidata Q-IDs for literary/book entity types (P31)
const LITERARY_TYPE_IDS = new Set([
  'Q7725634', // literary work
  'Q8261', // novel
  'Q47461344', // written work
  'Q571', // book
  'Q1667921', // novel series / work
  'Q25379', // play
  'Q49084', // short story
  'Q149537', // novella
  'Q21198342', // manga/comic volume
  'Q3331189', // version, edition or translation
]);

function normalizeToken(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getEntityLabel(entity: WikidataEntity | undefined): string {
  if (!entity?.labels) return '';
  return (
    entity.labels.es?.value?.trim() ||
    entity.labels.en?.value?.trim() ||
    Object.values(entity.labels)[0]?.value?.trim() ||
    ''
  );
}

function extractEntityIdFromSnak(snak: WikidataSnak | undefined): string | null {
  const val = snak?.datavalue?.value;
  if (val && typeof val === 'object' && 'id' in val) {
    const id = (val as { id?: unknown }).id;
    return typeof id === 'string' ? id : null;
  }
  return null;
}

function extractStringFromSnak(snak: WikidataSnak | undefined): string | null {
  const val = snak?.datavalue?.value;
  if (typeof val === 'string' && val.trim()) {
    return val.trim();
  }
  return null;
}

function extractEarliestYearFromP577(claims: WikidataClaim[] | undefined): number | null {
  if (!Array.isArray(claims)) return null;
  let earliest: number | null = null;
  for (const claim of claims) {
    const val = claim.mainsnak?.datavalue?.value;
    if (val && typeof val === 'object' && 'time' in val) {
      const timeStr = String((val as { time?: unknown }).time ?? '');
      const match = timeStr.match(/[+-]?(\d{4})/);
      if (match) {
        const year = Number.parseInt(match[1], 10);
        if (Number.isFinite(year) && year >= 1400 && year <= 2100) {
          if (earliest === null || year < earliest) {
            earliest = year;
          }
        }
      }
    }
  }
  return earliest;
}

function normalizeSeriesOrdinal(rawOrdinal: string | null, description: string): string | null {
  if (rawOrdinal) {
    const cleaned = rawOrdinal.trim().replace(',', '.').replace(/^#/, '');
    const numericMatch = cleaned.match(/^0*(\d+(?:\.\d+)?)$/);
    if (numericMatch) {
      const num = Number(numericMatch[1]);
      if (Number.isFinite(num)) {
        return Number.isInteger(num) ? String(num) : String(num);
      }
    }
    if (cleaned) return cleaned;
  }

  // If Wikidata description explicitly states prequel without P1545 ordinal, suggest 0.5
  if (/\b(?:precuela|prequel)\b/i.test(description)) {
    return '0.5';
  }
  return null;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  fetchFn: FetchLike,
  signal: AbortSignal
): Promise<{ status: number; data: T | null }> {
  const response = await fetchFn(url, {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
      'User-Agent': 'EpubPrep/0.2 (+desktop; https://github.com/matkdark-cmyk/EpubPrep)',
    },
  });
  if (!response.ok) {
    return { status: response.status, data: null };
  }
  const data = (await response.json()) as T;
  return { status: response.status, data };
}

/**
 * Queries Wikidata for a book by title (+ optional author) to extract:
 * - P179 (part of the series) + qualifier P1545 (series ordinal)
 * - P577 (first publication date / year)
 * - P50 (author verification)
 */
export async function searchWikidata(
  query: ProviderQueryInput,
  options?: { timeoutMs?: number; fetchFn?: FetchLike }
): Promise<ProviderSearchResponse> {
  const cleanTitle = query.title.trim();
  if (!cleanTitle) {
    return {
      status: { provider: 'wikidata', ok: true, count: 0 },
      matches: [],
    };
  }

  const timeoutMs = options?.timeoutMs ?? 6000;
  const fetchFn = options?.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // 1. Search candidate entities in Spanish first, then English if empty
    const buildSearchUrl = (lang: 'es' | 'en') => {
      const params = new URLSearchParams({
        action: 'wbsearchentities',
        search: cleanTitle,
        language: lang,
        uselang: 'es',
        type: 'item',
        limit: '5',
        format: 'json',
      });
      return `https://www.wikidata.org/w/api.php?${params.toString()}`;
    };

    let searchRes = await fetchJsonWithTimeout<WikidataSearchPayload>(
      buildSearchUrl('es'),
      fetchFn,
      controller.signal
    );

    if (searchRes.status === 429) {
      return {
        status: {
          provider: 'wikidata',
          ok: false,
          count: 0,
          error: 'Límite de peticiones en Wikidata (429)',
        },
        matches: [],
      };
    }

    if (!searchRes.data) {
      return {
        status: {
          provider: 'wikidata',
          ok: false,
          count: 0,
          error: `HTTP ${searchRes.status}`,
        },
        matches: [],
      };
    }

    let candidates = Array.isArray(searchRes.data.search) ? searchRes.data.search : [];
    if (candidates.length === 0) {
      searchRes = await fetchJsonWithTimeout<WikidataSearchPayload>(
        buildSearchUrl('en'),
        fetchFn,
        controller.signal
      );
      candidates = Array.isArray(searchRes.data?.search) ? searchRes.data.search : [];
    }

    const candidateIds = candidates.map((c) => c.id).filter(Boolean).slice(0, 5);
    if (candidateIds.length === 0) {
      return {
        status: { provider: 'wikidata', ok: true, count: 0 },
        matches: [],
      };
    }

    // 2. Fetch full claims (P31, P50, P179 + P1545, P577) for candidate items
    const entitiesParams = new URLSearchParams({
      action: 'wbgetentities',
      ids: candidateIds.join('|'),
      props: 'labels|descriptions|claims',
      languages: 'es|en',
      format: 'json',
    });
    const entitiesRes = await fetchJsonWithTimeout<WikidataEntitiesPayload>(
      `https://www.wikidata.org/w/api.php?${entitiesParams.toString()}`,
      fetchFn,
      controller.signal
    );

    const entitiesMap = entitiesRes.data?.entities ?? {};

    // Collect referenced Q-IDs for series (P179) and authors (P50) so we can resolve labels in 1 batch call
    const refIds = new Set<string>();
    for (const id of candidateIds) {
      const entity = entitiesMap[id];
      if (!entity?.claims) continue;
      for (const claim of entity.claims.P179 ?? []) {
        const seriesId = extractEntityIdFromSnak(claim.mainsnak);
        if (seriesId) refIds.add(seriesId);
      }
      for (const claim of entity.claims.P50 ?? []) {
        const authorId = extractEntityIdFromSnak(claim.mainsnak);
        if (authorId) refIds.add(authorId);
      }
    }

    let refEntities: Record<string, WikidataEntity> = {};
    if (refIds.size > 0) {
      const refParams = new URLSearchParams({
        action: 'wbgetentities',
        ids: Array.from(refIds).slice(0, 30).join('|'),
        props: 'labels',
        languages: 'es|en',
        format: 'json',
      });
      const refRes = await fetchJsonWithTimeout<WikidataEntitiesPayload>(
        `https://www.wikidata.org/w/api.php?${refParams.toString()}`,
        fetchFn,
        controller.signal
      );
      refEntities = refRes.data?.entities ?? {};
    }

    const qTitle = normalizeToken(cleanTitle);
    const qAuthor = normalizeToken(query.author);
    const qAuthorLast = qAuthor.split(' ').at(-1) ?? '';

    const matches: ProviderBookMatch[] = [];

    for (const id of candidateIds) {
      const entity = entitiesMap[id];
      if (!entity) continue;

      const label = getEntityLabel(entity);
      if (!label) continue;
      const descriptionEs = entity.descriptions?.es?.value ?? '';
      const descriptionEn = entity.descriptions?.en?.value ?? '';
      const combinedDesc = `${descriptionEs} ${descriptionEn}`.trim();

      // Check P31 (instance of) to prefer literary works over films/video games/songs
      const p31Ids = (entity.claims?.P31 ?? [])
        .map((c) => extractEntityIdFromSnak(c.mainsnak))
        .filter((x): x is string => Boolean(x));
      const isLiterary =
        p31Ids.some((qid) => LITERARY_TYPE_IDS.has(qid)) ||
        /\b(?:novela|libro|obra literaria|novel|book)\b/i.test(combinedDesc);
      const isNonBookMedia =
        /\b(?:pel[ií]cula|film|movie|videojuego|video game|canc[ií][oó]n|song|serie de televisi[oó]n|television series)\b/i.test(
          combinedDesc
        ) && !isLiterary;
      if (isNonBookMedia) continue;

      // Resolve authors (P50)
      const authorNames = (entity.claims?.P50 ?? [])
        .map((c) => extractEntityIdFromSnak(c.mainsnak))
        .filter((x): x is string => Boolean(x))
        .map((aid) => getEntityLabel(refEntities[aid]))
        .filter(Boolean);

      // Score match relevance
      let score = 0;
      const cTitle = normalizeToken(label);
      if (cTitle === qTitle) score += 55;
      else if (cTitle.includes(qTitle) || qTitle.includes(cTitle)) score += 36;
      else {
        const words = qTitle.split(' ').filter((w) => w.length > 2);
        const overlap = words.filter((w) => cTitle.includes(w)).length;
        if (words.length > 0) score += Math.round((overlap / words.length) * 28);
      }

      if (qAuthor && authorNames.length > 0) {
        const cAuthors = normalizeToken(authorNames.join(' '));
        if (cAuthors.includes(qAuthor)) {
          score += 40;
        } else if (qAuthorLast.length > 2 && cAuthors.includes(qAuthorLast)) {
          score += 28;
        } else {
          // Different author -> heavily penalize to prevent false series assignment
          score -= 40;
        }
      }

      if (isLiterary) score += 18;

      // Extract series (P179) and series ordinal qualifier (P1545)
      let seriesName: string | null = null;
      let seriesIndex: string | null = null;
      for (const claim of entity.claims?.P179 ?? []) {
        const seriesId = extractEntityIdFromSnak(claim.mainsnak);
        const resolvedSeries = seriesId ? getEntityLabel(refEntities[seriesId]) : '';
        const ordinalRaw = extractStringFromSnak(claim.qualifiers?.P1545?.[0]);
        const normalizedOrd = normalizeSeriesOrdinal(ordinalRaw, combinedDesc);
        if (resolvedSeries || normalizedOrd) {
          seriesName = resolvedSeries || seriesName;
          seriesIndex = normalizedOrd ?? seriesIndex;
          if (seriesName && seriesIndex) break;
        }
      }

      const firstPublishYear = extractEarliestYearFromP577(entity.claims?.P577);

      if (seriesName && seriesIndex) score += 15;
      if (firstPublishYear !== null) score += 6;

      const verifiedMatch = isVerifiedAuthorAndTitleMatch(query, {
        title: label,
        authors: authorNames,
      });

      // Require minimum confidence, verified author+title match, and at least one useful ordering metadata field
      if (verifiedMatch && score >= 45 && (seriesName || seriesIndex || firstPublishYear !== null)) {
        matches.push({
          provider: 'wikidata',
          title: label,
          authors: authorNames,
          description: '',
          publisher: '',
          date: firstPublishYear !== null ? String(firstPublishYear) : '',
          firstPublishYear,
          series: seriesName,
          seriesIndex,
          isbn: '',
          language: entity.labels?.es?.value ? 'es' : 'en',
          categories: [],
          coverUrl: null,
          coverWidth: null,
          coverHeight: null,
          score,
        });
      }
    }

    matches.sort((a, b) => b.score - a.score);

    return {
      status: { provider: 'wikidata', ok: true, count: matches.length },
      matches,
    };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    return {
      status: {
        provider: 'wikidata',
        ok: false,
        count: 0,
        error: isAbort
          ? 'Tiempo de espera agotado'
          : error instanceof Error
            ? error.message
            : 'Error de red',
      },
      matches: [],
    };
  } finally {
    clearTimeout(timer);
  }
}
