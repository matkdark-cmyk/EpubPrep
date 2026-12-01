import type { ProviderBookMatch } from '../../src/types/epub.ts';
import {
  isVerifiedAuthorAndTitleMatch,
  type FetchLike,
  type ProviderQueryInput,
  type ProviderSearchResponse,
} from './appleBooks.ts';

interface OpenLibraryDoc {
  title?: string;
  author_name?: string[];
  publisher?: string[];
  first_publish_year?: number;
  isbn?: string[];
  language?: string[];
  subject?: string[];
  cover_i?: number;
}

interface OpenLibraryPayload {
  docs?: OpenLibraryDoc[];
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

function mapOpenLibraryLang(langs: string[] | undefined): string {
  if (!Array.isArray(langs) || langs.length === 0) return '';
  if (langs.some((l) => l.toLowerCase() === 'spa' || l.toLowerCase() === 'es')) return 'es';
  if (langs.some((l) => l.toLowerCase() === 'eng' || l.toLowerCase() === 'en')) return 'en';
  return langs[0].toLowerCase();
}

function pickIsbn(isbns: string[] | undefined): string {
  if (!Array.isArray(isbns)) return '';
  const isbn13 = isbns.find((i) => /^97[89]\d{10}$/.test(i.replace(/[-\s]/g, '')));
  if (isbn13) return isbn13;
  const isbn10 = isbns.find((i) => /^\d{9}[\dXx]$/.test(i.replace(/[-\s]/g, '')));
  return isbn10 ?? '';
}

function scoreDoc(query: ProviderQueryInput, doc: OpenLibraryDoc): number {
  let score = 0;
  const qTitle = normalizeToken(query.title);
  const cTitle = normalizeToken(doc.title ?? '');
  if (qTitle && cTitle) {
    if (cTitle === qTitle) score += 50;
    else if (cTitle.includes(qTitle) || qTitle.includes(cTitle)) score += 34;
    else {
      const words = qTitle.split(' ').filter((w) => w.length > 2);
      const overlap = words.filter((w) => cTitle.includes(w)).length;
      if (words.length > 0) score += Math.round((overlap / words.length) * 28);
    }
  }

  const qAuthor = normalizeToken(query.author);
  const cAuthor = normalizeToken((doc.author_name ?? []).join(' '));
  if (qAuthor && cAuthor) {
    const qLast = qAuthor.split(' ').at(-1) ?? '';
    if (cAuthor.includes(qAuthor)) score += 30;
    else if (qLast.length > 2 && cAuthor.includes(qLast)) score += 22;
  }

  if (mapOpenLibraryLang(doc.language) === 'es') score += 12;
  return score;
}

function mapAndFilterDocs(docs: OpenLibraryDoc[], query: ProviderQueryInput): ProviderBookMatch[] {
  return docs
    .filter((doc) => Boolean(doc.title))
    .map((doc) => ({
      provider: 'openLibrary' as const,
      title: (doc.title ?? '').trim(),
      authors: Array.isArray(doc.author_name) ? doc.author_name.map((a) => a.trim()).filter(Boolean) : [],
      description: '',
      publisher: Array.isArray(doc.publisher) && doc.publisher[0] ? doc.publisher[0].trim() : '',
      date: typeof doc.first_publish_year === 'number' ? String(doc.first_publish_year) : '',
      firstPublishYear: typeof doc.first_publish_year === 'number' ? doc.first_publish_year : null,
      isbn: pickIsbn(doc.isbn),
      language: mapOpenLibraryLang(doc.language),
      categories: Array.isArray(doc.subject) ? doc.subject.slice(0, 6) : [],
      coverUrl:
        typeof doc.cover_i === 'number' && doc.cover_i > 0
          ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`
          : null,
      coverWidth: null,
      coverHeight: null,
      score: scoreDoc(query, doc),
    }))
    .filter((match) =>
      query.title.trim() && query.author.trim()
        ? isVerifiedAuthorAndTitleMatch(query, match)
        : true
    )
    .sort((a, b) => b.score - a.score);
}

export async function searchOpenLibrary(
  query: ProviderQueryInput,
  options?: { timeoutMs?: number; fetchFn?: FetchLike }
): Promise<ProviderSearchResponse> {
  const cleanIsbn = (query.isbn ?? '').replace(/[-\s]/g, '');
  const hasValidIsbn = /^(97[89]\d{10}|\d{9}[\dXx])$/.test(cleanIsbn);
  const params = new URLSearchParams({
    limit: '6',
    fields: 'title,author_name,publisher,first_publish_year,isbn,language,subject,cover_i',
  });

  if (hasValidIsbn) {
    params.set('isbn', cleanIsbn);
  } else {
    if (query.title.trim()) params.set('title', query.title.trim());
    if (query.author.trim()) params.set('author', query.author.trim());
  }

  if (!params.has('isbn') && !params.has('title') && !params.has('author')) {
    return {
      status: { provider: 'openLibrary', ok: true, count: 0 },
      matches: [],
    };
  }

  const timeoutMs = options?.timeoutMs ?? 6000;
  const fetchFn = options?.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const runSearch = async (searchParams: URLSearchParams): Promise<{ status: number; docs: OpenLibraryDoc[] }> => {
    const url = `https://openlibrary.org/search.json?${searchParams.toString()}`;
    const response = await fetchFn(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'EpubPrep/0.2 (+desktop)',
      },
    });
    if (!response.ok) {
      return { status: response.status, docs: [] };
    }
    const payload = (await response.json()) as OpenLibraryPayload;
    return {
      status: response.status,
      docs: Array.isArray(payload.docs) ? payload.docs : [],
    };
  };

  try {
    const firstRes = await runSearch(params);

    if (firstRes.status === 429) {
      return {
        status: { provider: 'openLibrary', ok: false, count: 0, error: 'Límite de peticiones en Open Library (429)' },
        matches: [],
      };
    }

    if (firstRes.status < 200 || firstRes.status >= 300) {
      return {
        status: { provider: 'openLibrary', ok: false, count: 0, error: `HTTP ${firstRes.status}` },
        matches: [],
      };
    }

    let matches = mapAndFilterDocs(firstRes.docs, query);

    if (matches.length === 0 && hasValidIsbn && query.title.trim()) {
      const fallbackParams = new URLSearchParams({
        limit: '6',
        fields: 'title,author_name,publisher,first_publish_year,isbn,language,subject,cover_i',
        title: query.title.trim(),
      });
      if (query.author.trim()) fallbackParams.set('author', query.author.trim());
      const fallbackRes = await runSearch(fallbackParams);
      if (fallbackRes.status >= 200 && fallbackRes.status < 300) {
        matches = mapAndFilterDocs(fallbackRes.docs, query);
      }
    }

    return {
      status: { provider: 'openLibrary', ok: true, count: matches.length },
      matches,
    };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    return {
      status: {
        provider: 'openLibrary',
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
