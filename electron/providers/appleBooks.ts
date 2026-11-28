import type { ProviderBookMatch, ProviderSearchStatus } from '../../src/types/epub.ts';

export interface ProviderQueryInput {
  title: string;
  author: string;
  isbn?: string;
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
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
      .filter((m) => m.title.length > 0)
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
