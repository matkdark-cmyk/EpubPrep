import { detectSynopsisLanguage, isSpanishLanguageTag } from '../epub/reader.ts';
import type { ProviderBookMatch, ProviderSearchStatus } from '../../src/types/epub.ts';

export interface ProviderQueryInput {
  title: string;
  author: string;
  isbn?: string;
  language?: string;
}

export interface ProviderSearchResponse {
  status: ProviderSearchStatus;
  matches: ProviderBookMatch[];
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface AppleEbookItem {
  trackName?: string;
  artistName?: string;
  description?: string;
  releaseDate?: string;
  genres?: string[];
  artworkUrl100?: string;
  artworkUrl60?: string;
}

interface AppleSearchPayload {
  resultCount?: number;
  results?: AppleEbookItem[];
}

const TITLE_MATCH_STOPWORDS = new Set([
  'el',
  'la',
  'los',
  'las',
  'un',
  'una',
  'unos',
  'unas',
  'de',
  'del',
  'al',
  'en',
  'con',
  'por',
  'para',
  'sin',
  'sobre',
  'entre',
  'the',
  'and',
  'for',
  'from',
  'with',
  'into',
]);

const PLACEHOLDER_AUTHORS = new Set([
  'autor desconocido',
  'desconocido',
  'unknown',
  'unknown author',
  'anonimo',
  'anónimo',
  'varios autores',
  'vv aa',
  'vvaa',
]);

function stripHtml(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function upscaleAppleArtworkUrl(url: string | undefined): {
  url: string | null;
  width: number | null;
  height: number | null;
} {
  if (!url || typeof url !== 'string') {
    return { url: null, width: null, height: null };
  }
  const httpsUrl = url.replace(/^http:\/\//i, 'https://');
  if (/\/\d+x\d+bb\.(jpg|jpeg|png|webp)$/i.test(httpsUrl)) {
    return {
      url: httpsUrl.replace(/\/\d+x\d+bb\.(jpg|jpeg|png|webp)$/i, '/1000x1500bb.jpg'),
      width: 1000,
      height: 1500,
    };
  }
  return { url: httpsUrl, width: null, height: null };
}

function normalizeToken(value: string): string {
  return value
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractCoreTitle(value: string): string {
  const withoutBrackets = value.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
  const parts = withoutBrackets.split(/\s*(?::|—|–|\s-\s)\s*/);
  const first = (parts[0] ?? '').trim();
  const normalizedFirst = normalizeToken(first);
  return normalizedFirst.length >= 3 ? normalizedFirst : normalizeToken(withoutBrackets);
}

function containsWholePhrase(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  const paddedHaystack = ` ${haystack} `;
  const paddedNeedle = ` ${needle} `;
  return paddedHaystack.includes(paddedNeedle);
}

export function isVerifiedAuthorAndTitleMatch(
  query: { title: string; author: string },
  candidate: { title: string; subtitle?: string; authors: string[] }
): boolean {
  const qFull = normalizeToken(query.title);
  const qCore = extractCoreTitle(query.title);
  const cTitleOnly = normalizeToken(candidate.title);
  const cCore = extractCoreTitle(candidate.title);
  const cFull = normalizeToken([candidate.title, candidate.subtitle].filter(Boolean).join(' '));

  if (!qFull || !cTitleOnly) {
    return false;
  }

  let titleMatches = false;
  if (
    cTitleOnly === qFull ||
    cCore === qCore ||
    cFull === qFull ||
    cTitleOnly === qCore ||
    cCore === qFull
  ) {
    titleMatches = true;
  } else if (
    qCore.length >= 4 &&
    cCore.length >= 4 &&
    (containsWholePhrase(cTitleOnly, qCore) ||
      containsWholePhrase(qFull, cCore) ||
      containsWholePhrase(cCore, qCore))
  ) {
    const qCoreWords = qCore.split(' ').filter(Boolean);
    const cCoreWords = cCore.split(' ').filter(Boolean);
    const minLen = Math.min(qCoreWords.length, cCoreWords.length);
    const maxLen = Math.max(qCoreWords.length, cCoreWords.length);
    if (minLen >= 2 || minLen / Math.max(1, maxLen) >= 0.5) {
      titleMatches = true;
    }
  }

  if (!titleMatches) {
    const qSigWords = qCore
      .split(' ')
      .filter((w) => w.length > 2 && !TITLE_MATCH_STOPWORDS.has(w));
    const cSigWords = cCore
      .split(' ')
      .filter((w) => w.length > 2 && !TITLE_MATCH_STOPWORDS.has(w));

    if (qSigWords.length > 0 && cSigWords.length > 0) {
      const cWordSet = new Set(cFull.split(' ').filter(Boolean));
      const qWordSet = new Set(qFull.split(' ').filter(Boolean));
      const qOverlap = qSigWords.filter((w) => cWordSet.has(w)).length / qSigWords.length;
      const cOverlap = cSigWords.filter((w) => qWordSet.has(w)).length / cSigWords.length;
      if (qOverlap >= 0.7 && cOverlap >= 0.6) {
        titleMatches = true;
      }
    }
  }

  if (!titleMatches) {
    return false;
  }

  const qAuthor = normalizeToken(query.author);
  if (!qAuthor || PLACEHOLDER_AUTHORS.has(qAuthor)) {
    return true;
  }

  const cAuthor = normalizeToken((candidate.authors ?? []).join(' '));
  if (!cAuthor) {
    return false;
  }

  if (containsWholePhrase(cAuthor, qAuthor) || containsWholePhrase(qAuthor, cAuthor)) {
    return true;
  }

  const qTokens = qAuthor.split(' ').filter(Boolean);
  const cTokens = cAuthor.split(' ').filter(Boolean);
  const cTokenSet = new Set(cTokens);
  const qSurnames = qTokens.filter((t) => t.length >= 3);
  if (qSurnames.length === 0) {
    return false;
  }

  const primarySurname = qSurnames.at(-1)!;
  const surnameMatches =
    cTokenSet.has(primarySurname) ||
    (qSurnames.length >= 2 && qSurnames.slice(-2).some((s) => cTokenSet.has(s)));

  if (!surnameMatches) {
    return false;
  }

  if (qTokens.length >= 2 && cTokens.length >= 2) {
    const qFirst = qTokens[0];
    const cFirst = cTokens[0];
    const firstCompatible =
      qFirst === cFirst ||
      (qFirst.length === 1 && cFirst.startsWith(qFirst)) ||
      (cFirst.length === 1 && qFirst.startsWith(cFirst)) ||
      cTokenSet.has(qFirst) ||
      qTokens.includes(cFirst);
    if (!firstCompatible) {
      return false;
    }
  }

  return true;
}

export function sanitizeProviderMatchForLanguage(
  match: ProviderBookMatch,
  preferredLanguage: string = 'es'
): ProviderBookMatch {
  if (!isSpanishLanguageTag(preferredLanguage)) {
    return match;
  }
  const desc = (match.description ?? '').trim();
  if (!desc) {
    return match;
  }
  const matchLang = (match.language ?? '').trim().toLowerCase();
  const detectedDescLang = detectSynopsisLanguage(desc);
  if (detectedDescLang === 'en' || (matchLang.startsWith('en') && detectedDescLang !== 'es')) {
    return {
      ...match,
      description: '',
    };
  }
  return match;
}

function computeRelevance(query: ProviderQueryInput, title: string, author: string): number {
  const qTitle = normalizeToken(query.title);
  const cTitle = normalizeToken(title);
  const qAuthor = normalizeToken(query.author);
  const cAuthor = normalizeToken(author);

  let score = 0;
  if (qTitle && cTitle) {
    if (cTitle === qTitle) score += 60;
    else if (cTitle.includes(qTitle) || qTitle.includes(cTitle)) score += 42;
    else {
      const qWords = qTitle.split(' ').filter((w) => w.length > 2);
      const overlap = qWords.filter((w) => cTitle.includes(w)).length;
      if (qWords.length > 0) score += Math.round((overlap / qWords.length) * 35);
    }
  }
  if (qAuthor && cAuthor) {
    const qLast = qAuthor.split(' ').at(-1) ?? '';
    if (cAuthor === qAuthor) score += 35;
    else if (qLast.length > 2 && cAuthor.includes(qLast)) score += 25;
  }
  return score;
}

export async function searchAppleBooks(
  query: ProviderQueryInput,
  options?: { timeoutMs?: number; fetchFn?: FetchLike }
): Promise<ProviderSearchResponse> {
  const term = [query.title, query.author].filter(Boolean).join(' ').trim();
  if (!term) {
    return {
      status: { provider: 'appleBooks', ok: true, count: 0 },
      matches: [],
    };
  }

  const timeoutMs = options?.timeoutMs ?? 6000;
  const fetchFn = options?.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const params = new URLSearchParams({
      term,
      entity: 'ebook',
      lang: 'es_es',
      country: 'es',
      limit: '6',
    });
    const url = `https://itunes.apple.com/search?${params.toString()}`;
    const response = await fetchFn(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'EpubPrep/0.2 (+desktop)',
      },
    });

    if (response.status === 429) {
      return {
        status: { provider: 'appleBooks', ok: false, count: 0, error: 'Límite de peticiones alcanzado (429)' },
        matches: [],
      };
    }

    if (!response.ok) {
      return {
        status: { provider: 'appleBooks', ok: false, count: 0, error: `HTTP ${response.status}` },
        matches: [],
      };
    }

    const payload = (await response.json()) as AppleSearchPayload;
    const results = Array.isArray(payload.results) ? payload.results : [];
    const targetLang = query.language ?? 'es';

    const matches: ProviderBookMatch[] = results
      .map((item) => {
        const title = (item.trackName ?? '').trim();
        const author = (item.artistName ?? '').trim();
        const artwork = upscaleAppleArtworkUrl(item.artworkUrl100 ?? item.artworkUrl60);
        const date = item.releaseDate ? item.releaseDate.slice(0, 10) : '';
        return {
          provider: 'appleBooks' as const,
          title,
          authors: author ? [author] : [],
          description: item.description ? stripHtml(item.description) : '',
          publisher: '',
          date,
          isbn: '',
          language: 'es',
          categories: Array.isArray(item.genres) ? item.genres.filter(Boolean) : [],
          coverUrl: artwork.url,
          coverWidth: artwork.width,
          coverHeight: artwork.height,
          score: computeRelevance(query, title, author),
        };
      })
      .filter(
        (m) =>
          m.title.length > 0 &&
          (query.title.trim() && query.author.trim()
            ? isVerifiedAuthorAndTitleMatch(query, m)
            : true)
      )
      .map((m) => sanitizeProviderMatchForLanguage(m, targetLang))
      .sort((a, b) => b.score - a.score);

    return {
      status: { provider: 'appleBooks', ok: true, count: matches.length },
      matches,
    };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    return {
      status: {
        provider: 'appleBooks',
        ok: false,
        count: 0,
        error: isAbort ? 'Tiempo de espera agotado' : error instanceof Error ? error.message : 'Error de red',
      },
      matches: [],
    };
  } finally {
    clearTimeout(timer);
  }
}
