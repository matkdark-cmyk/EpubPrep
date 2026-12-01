import type { ProviderBookMatch } from '../../src/types/epub.ts';
import {
  isVerifiedAuthorAndTitleMatch,
  sanitizeProviderMatchForLanguage,
  type FetchLike,
  type ProviderQueryInput,
  type ProviderSearchResponse,
} from './appleBooks.ts';

interface GoogleIndustryIdentifier {
  type?: string;
  identifier?: string;
}

interface GoogleVolumeInfo {
  title?: string;
  subtitle?: string;
  authors?: string[];
  publisher?: string;
  publishedDate?: string;
  description?: string;
  industryIdentifiers?: GoogleIndustryIdentifier[];
  categories?: string[];
  language?: string;
  imageLinks?: {
    extraLarge?: string;
    large?: string;
    medium?: string;
    thumbnail?: string;
    smallThumbnail?: string;
  };
}

interface GoogleBooksPayload {
  items?: Array<{ volumeInfo?: GoogleVolumeInfo }>;
}

function pickBestIsbn(identifiers: GoogleIndustryIdentifier[] | undefined): string {
  if (!Array.isArray(identifiers)) return '';
  const isbn13 = identifiers.find((id) => id.type === 'ISBN_13' && id.identifier)?.identifier;
  if (isbn13) return isbn13.trim();
  const isbn10 = identifiers.find((id) => id.type === 'ISBN_10' && id.identifier)?.identifier;
  return isbn10 ? isbn10.trim() : '';
}

function normalizeGoogleCoverUrl(imageLinks: GoogleVolumeInfo['imageLinks']): string | null {
  if (!imageLinks) return null;
  const raw =
    imageLinks.extraLarge ??
    imageLinks.large ??
    imageLinks.medium ??
    imageLinks.thumbnail ??
    imageLinks.smallThumbnail;
  if (!raw) return null;

  return raw
    .replace(/^http:\/\//i, 'https://')
    .replace(/&edge=curl/gi, '')
    .replace(/&zoom=1\b/gi, '&zoom=2');
}

function normalizeToken(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreVolume(query: ProviderQueryInput, info: GoogleVolumeInfo): number {
  let score = 0;
  const qIsbn = (query.isbn ?? '').replace(/[-\s]/g, '');
  const cIsbn = pickBestIsbn(info.industryIdentifiers).replace(/[-\s]/g, '');
  if (qIsbn && cIsbn && qIsbn === cIsbn) {
    score += 100;
  }

  const qTitle = normalizeToken(query.title);
  const cTitle = normalizeToken(info.title ?? '');
  if (qTitle && cTitle) {
    if (cTitle === qTitle) score += 55;
    else if (cTitle.includes(qTitle) || qTitle.includes(cTitle)) score += 38;
    else {
      const words = qTitle.split(' ').filter((w) => w.length > 2);
      const overlap = words.filter((w) => cTitle.includes(w)).length;
      if (words.length > 0) score += Math.round((overlap / words.length) * 30);
    }
  }

  const qAuthor = normalizeToken(query.author);
  const cAuthors = normalizeToken((info.authors ?? []).join(' '));
  if (qAuthor && cAuthors) {
    const qLast = qAuthor.split(' ').at(-1) ?? '';
    if (cAuthors.includes(qAuthor)) score += 30;
    else if (qLast.length > 2 && cAuthors.includes(qLast)) score += 20;
  }

  if (info.language?.toLowerCase().startsWith('es')) score += 15;
  if (info.description && info.description.length > 100) score += 10;

  return score;
}

function mapAndFilterVolumes(
  items: Array<{ volumeInfo?: GoogleVolumeInfo }>,
  query: ProviderQueryInput
): ProviderBookMatch[] {
  const targetLang = query.language ?? 'es';
  return items
    .map((entry) => entry.volumeInfo)
    .filter((info): info is GoogleVolumeInfo => Boolean(info?.title))
    .map((info) => {
      const rawDate = (info.publishedDate ?? '').trim();
      const yearMatch = rawDate.match(/\b(1[4-9]\d{2}|20\d{2})\b/);
      return {
        provider: 'googleBooks' as const,
        title: (info.title ?? '').trim(),
        subtitle: (info.subtitle ?? '').trim(),
        authors: Array.isArray(info.authors) ? info.authors.map((a) => a.trim()).filter(Boolean) : [],
        description: (info.description ?? '').trim(),
        publisher: (info.publisher ?? '').trim(),
        date: rawDate,
        firstPublishYear: yearMatch ? Number.parseInt(yearMatch[1], 10) : null,
        isbn: pickBestIsbn(info.industryIdentifiers),
        language: (info.language ?? '').trim().toLowerCase(),
        categories: Array.isArray(info.categories) ? info.categories.filter(Boolean) : [],
        coverUrl: normalizeGoogleCoverUrl(info.imageLinks),
        coverWidth: null,
        coverHeight: null,
        score: scoreVolume(query, info),
      };
    })
    .filter((match) =>
      query.title.trim() && query.author.trim()
        ? isVerifiedAuthorAndTitleMatch(query, match)
        : true
    )
    .map((match) => sanitizeProviderMatchForLanguage(match, targetLang))
    .sort((a, b) => b.score - a.score);
}

export async function searchGoogleBooks(
  query: ProviderQueryInput,
  options?: { timeoutMs?: number; fetchFn?: FetchLike }
): Promise<ProviderSearchResponse> {
  const cleanIsbn = (query.isbn ?? '').replace(/[-\s]/g, '');
  const hasValidIsbn = /^(97[89]\d{10}|\d{9}[\dXx])$/.test(cleanIsbn);
  const titleAuthorParts: string[] = [];
  if (query.title.trim()) titleAuthorParts.push(`intitle:${query.title.trim()}`);
  if (query.author.trim()) titleAuthorParts.push(`inauthor:${query.author.trim()}`);
  const titleAuthorQ = titleAuthorParts.join(' ');

  const q = hasValidIsbn ? `isbn:${cleanIsbn}` : titleAuthorQ;

  if (!q) {
    return {
      status: { provider: 'googleBooks', ok: true, count: 0 },
      matches: [],
    };
  }

  const timeoutMs = options?.timeoutMs ?? 6000;
  const fetchFn = options?.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const runSearchQuery = async (searchQ: string): Promise<{ status: number; items: Array<{ volumeInfo?: GoogleVolumeInfo }> }> => {
    const params = new URLSearchParams({
      q: searchQ,
      langRestrict: 'es',
      printType: 'books',
      maxResults: '6',
    });
    const url = `https://www.googleapis.com/books/v1/volumes?${params.toString()}`;
    const response = await fetchFn(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'EpubPrep/0.2 (+desktop)',
      },
    });
    if (!response.ok) {
      return { status: response.status, items: [] };
    }
    const payload = (await response.json()) as GoogleBooksPayload;
    return {
      status: response.status,
      items: Array.isArray(payload.items) ? payload.items : [],
    };
  };

  try {
    const firstRes = await runSearchQuery(q);

    if (firstRes.status === 429) {
      return {
        status: {
          provider: 'googleBooks',
          ok: false,
          count: 0,
          error: 'Límite de cuota temporal en Google Books (429)',
        },
        matches: [],
      };
    }

    if (firstRes.status < 200 || firstRes.status >= 300) {
      return {
        status: { provider: 'googleBooks', ok: false, count: 0, error: `HTTP ${firstRes.status}` },
        matches: [],
      };
    }

    let matches = mapAndFilterVolumes(firstRes.items, query);

    // If an inherited ISBN yielded a false positive or 0 verified matches, fall back to title + author
    if (matches.length === 0 && hasValidIsbn && titleAuthorQ) {
      const fallbackRes = await runSearchQuery(titleAuthorQ);
      if (fallbackRes.status >= 200 && fallbackRes.status < 300) {
        matches = mapAndFilterVolumes(fallbackRes.items, query);
      }
    }

    return {
      status: { provider: 'googleBooks', ok: true, count: matches.length },
      matches,
    };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    return {
      status: {
        provider: 'googleBooks',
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
