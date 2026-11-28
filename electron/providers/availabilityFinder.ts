import * as cheerio from 'cheerio';
import { KOBO_STORE_SOURCE_ID } from '../db/sqlite.ts';
import { upscaleAppleArtworkUrl, type FetchLike } from './appleBooks.ts';
import type {
  AvailabilityMatch,
  AvailabilityQueryInput,
  BookAvailabilityResult,
  SearchSourceConfig,
} from '../../src/types/epub.ts';

const DEFAULT_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const STANDARD_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CachedAvailability {
  expiresAt: number;
  result: BookAvailabilityResult;
}

const availabilityCache = new Map<string, CachedAvailability>();

export function clearAvailabilityCache(): void {
  availabilityCache.clear();
}

function normalizeMatchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreTitleAuthorMatch(
  candidateTitle: string,
  candidateAuthor: string,
  queryTitle: string,
  queryAuthor: string
): number {
  const cTitle = normalizeMatchText(candidateTitle);
  const qTitle = normalizeMatchText(queryTitle);
  const cAuthor = normalizeMatchText(candidateAuthor);
  const qAuthor = normalizeMatchText(queryAuthor);

  if (!cTitle || !qTitle) return 0;

  let score = 0;
  if (cTitle === qTitle) {
    score += 75;
  } else if (cTitle.includes(qTitle) || qTitle.includes(cTitle)) {
    score += 55;
  } else {
    const qTokens = new Set(qTitle.split(' ').filter((w) => w.length > 1));
    const cTokens = new Set(cTitle.split(' ').filter((w) => w.length > 1));
    let overlap = 0;
    for (const token of qTokens) {
      if (cTokens.has(token)) overlap += 1;
    }
    if (qTokens.size > 0) {
      score += Math.round((overlap / qTokens.size) * 48);
    }
  }

  if (qAuthor && cAuthor) {
    const surname = qAuthor.split(' ').filter((w) => w.length > 2).pop() ?? '';
    if (cAuthor.includes(qAuthor) || qAuthor.includes(cAuthor)) {
      score += 25;
    } else if (surname && cAuthor.includes(surname)) {
      score += 18;
    }
  }

  return score;
}

function buildPrefilledSearchUrl(source: SearchSourceConfig, query: string): string {
  const encoded = encodeURIComponent(query.trim());
  if (source.searchUrlTemplate.includes('{query}')) {
    return source.searchUrlTemplate.replace(/\{query\}/g, encoded);
  }
  const base = source.baseUrl.replace(/\/+$/, '');
  return `${base}/?s=${encoded}`;
}

function resolveAbsoluteUrl(href: string | undefined, baseUrl: string): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('javascript:') || trimmed.startsWith('#')) return null;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

function formatCurrencyPrice(amount: unknown, currency: unknown): string | null {
  if (typeof amount !== 'number' && typeof amount !== 'string') return null;
  const num = typeof amount === 'number' ? amount : Number.parseFloat(amount.replace(',', '.'));
  if (!Number.isFinite(num)) return typeof amount === 'string' && amount.trim() ? amount.trim() : null;

  const curr = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  if (curr === 'EUR') return `${num.toFixed(2).replace('.', ',')} €`;
  if (curr === 'USD') return `US$${num.toFixed(2)}`;
  if (curr === 'CLP') return `$${Math.round(num).toLocaleString('es-CL')} CLP`;
  return curr ? `${num.toFixed(2)} ${curr}` : `$${num.toFixed(2)}`;
}

async function fetchWithTimeout(
  url: string,
  fetchFn: FetchLike,
  timeoutMs: number,
  accept: string
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      signal: controller.signal,
      headers: {
        Accept: accept,
        'Accept-Language': 'es-CL,es;q=0.9,en;q=0.7',
        'User-Agent': STANDARD_USER_AGENT,
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

function isBlockedHtmlChallenge(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    lower.includes('cf-browser-verification') ||
    lower.includes('challenge-platform') ||
    lower.includes('just a moment...') ||
    lower.includes('attention required! | cloudflare') ||
    lower.includes('enable javascript and cookies to continue') ||
    lower.includes('perimeterx') ||
    lower.includes('px-captcha')
  );
}

export interface ParsedHtmlBookMatch {
  title: string;
  author: string;
  price: string | null;
  coverUrl: string | null;
  url: string;
  score: number;
}

/**
 * Extracts best matching ebook card (title, author, price, cover, direct URL) from Kobo Store
 * search HTML using both structured JSON-LD and cheerio DOM selectors.
 */
export function parseKoboSearchHtml(
  html: string,
  queryTitle: string,
  queryAuthor: string,
  baseUrl: string
): ParsedHtmlBookMatch | null {
  if (!html || isBlockedHtmlChallenge(html)) return null;

  const $ = cheerio.load(html);
  const candidates: ParsedHtmlBookMatch[] = [];

  // 1. Parse JSON-LD structured data (ItemList / Book / Product / @graph)
  $('script[type="application/ld+json"]').each((_idx, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const nodes: Array<Record<string, unknown>> = [];

      const collect = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (const item of node) collect(item);
          return;
        }
        const rec = node as Record<string, unknown>;
        if (Array.isArray(rec['@graph'])) collect(rec['@graph']);
        if (Array.isArray(rec.itemListElement)) {
          for (const entry of rec.itemListElement) {
            if (entry && typeof entry === 'object') {
              const eRec = entry as Record<string, unknown>;
              collect(eRec.item ?? eRec);
            }
          }
        }
        const typeVal = String(rec['@type'] ?? '').toLowerCase();
        if (
          typeVal.includes('book') ||
          typeVal.includes('product') ||
          typeVal.includes('creativework')
        ) {
          nodes.push(rec);
        }
      };

      collect(parsed);

      for (const item of nodes) {
        const title = typeof item.name === 'string' ? item.name.trim() : '';
        const url = resolveAbsoluteUrl(
          typeof item.url === 'string' ? item.url : undefined,
          baseUrl
        );
        if (!title || !url) continue;

        let author = '';
        if (typeof item.author === 'string') {
          author = item.author.trim();
        } else if (item.author && typeof item.author === 'object') {
          const authObj = Array.isArray(item.author) ? item.author[0] : item.author;
          if (authObj && typeof authObj === 'object' && typeof (authObj as { name?: unknown }).name === 'string') {
            author = ((authObj as { name: string }).name).trim();
          }
        }

        const offersRaw = Array.isArray(item.offers) ? item.offers[0] : item.offers;
        const offers =
          offersRaw && typeof offersRaw === 'object'
            ? (offersRaw as { price?: unknown; priceCurrency?: unknown })
            : undefined;
        const price = offers ? formatCurrencyPrice(offers.price, offers.priceCurrency) : null;
        const coverUrl = resolveAbsoluteUrl(
          typeof item.image === 'string' ? item.image : undefined,
          baseUrl
        );

        const score = scoreTitleAuthorMatch(title, author, queryTitle, queryAuthor);
        if (score >= 30) {
          candidates.push({ title, author, price, coverUrl, url, score });
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  // 2. Parse Kobo Store HTML product cards via cheerio
  const cardSelectors = [
    '.item-wrapper',
    'li.result-item',
    '.result-items .item-detail',
    '[data-testid="search-result-item"]',
    '.book-card',
    'article.product-card',
  ];

  $(cardSelectors.join(', ')).each((_idx, el) => {
    const card = $(el);
    const titleAnchor = card
      .find(
        'h2.title a, .title.product-field a, .title a, a.title, a.product-title, [data-testid="title"] a, h2 a, h3 a'
      )
      .first();
    const title = titleAnchor.text().replace(/\s+/g, ' ').trim();
    const url = resolveAbsoluteUrl(titleAnchor.attr('href'), baseUrl);
    if (!title || !url) return;

    const author = card
      .find('.contributors .contributor-name, .contributor-name, .author a, .author, [data-testid="author"]')
      .first()
      .text()
      .replace(/^por\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();

    const priceText = card
      .find('.price-wrapper .price, .active-price .price, .product-price, .price, [data-testid="price"]')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();

    const coverUrl = resolveAbsoluteUrl(
      card.find('img.cover-image, img[data-src], img').first().attr('src') ||
        card.find('img[data-src]').first().attr('data-src'),
      baseUrl
    );

    const score = scoreTitleAuthorMatch(title, author, queryTitle, queryAuthor);
    if (score >= 30) {
      candidates.push({
        title,
        author,
        price: priceText || null,
        coverUrl,
        url,
        score: score + (priceText ? 5 : 0),
      });
    }
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

/**
 * Generic cheerio HTML parser for any custom catalog/store configured by the user in SQLite.
 */
export function parseGenericHtmlCatalog(
  html: string,
  queryTitle: string,
  queryAuthor: string,
  baseUrl: string
): ParsedHtmlBookMatch | null {
  if (!html || isBlockedHtmlChallenge(html)) return null;

  const $ = cheerio.load(html);
  const candidates: ParsedHtmlBookMatch[] = [];

  $('article, .card, .book-card, .result, .search-result, .item').each((_idx, el) => {
    const card = $(el);
    const primaryLink = card.find('h1 a, h2 a, h3 a, .title a, a[title]').first();
    const link = primaryLink.length > 0 ? primaryLink : card.find('a[href]').first();
    const title = (link.attr('title') || link.text()).replace(/\s+/g, ' ').trim();
    const url = resolveAbsoluteUrl(link.attr('href'), baseUrl);
    if (!title || !url) return;

    const author = card
      .find('.author, .sub-title, .meta-author')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();
    const price = card.find('.price').first().text().replace(/\s+/g, ' ').trim() || null;
    const coverUrl = resolveAbsoluteUrl(
      card.find('img').first().attr('src') || card.find('img').first().attr('data-src'),
      baseUrl
    );

    const score = scoreTitleAuthorMatch(title, author, queryTitle, queryAuthor);
    if (score >= 35) {
      candidates.push({ title, author, price, coverUrl, url, score });
    }
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

async function searchKoboStoreSource(
  source: SearchSourceConfig,
  query: AvailabilityQueryInput,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<AvailabilityMatch> {
  const searchTerm = [query.title, query.author].filter(Boolean).join(' ').trim();
  const fallbackSearchUrl = buildPrefilledSearchUrl(source, searchTerm);
  const baseFields = {
    sourceId: source.id,
    sourceName: source.name,
    category: 'store' as const,
    engine: source.engine,
    sortOrder: 1,
    openMode: source.openMode,
    isOfficialKobo: true,
    ctaLabel: 'Comprar en Kobo',
    badgeLabel: 'Tienda oficial Kobo',
  };

  if (source.engine === 'manual_search') {
    return {
      ...baseFields,
      status: 'manual_search',
      matchedTitle: query.title,
      matchedAuthor: query.author,
      price: null,
      url: fallbackSearchUrl,
      note: 'Abre Kobo Store con la búsqueda lista para comprar y sincronizar en tu Kobo.',
    };
  }

  try {
    const response = await fetchWithTimeout(
      fallbackSearchUrl,
      fetchFn,
      timeoutMs,
      'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8'
    );

    if (!response.ok) {
      return {
        ...baseFields,
        status: 'manual_search',
        matchedTitle: query.title,
        matchedAuthor: query.author,
        price: null,
        url: fallbackSearchUrl,
        note: 'Kobo Store protegió la consulta automática; abre la búsqueda directa en Kobo.',
      };
    }

    const html = await response.text();
    const parsed = parseKoboSearchHtml(html, query.title, query.author, source.baseUrl);
    if (parsed) {
      return {
        ...baseFields,
        status: 'found',
        matchedTitle: parsed.title,
        matchedAuthor: parsed.author || query.author,
        price: parsed.price,
        format: 'eBook Kobo (DRM)',
        coverUrl: parsed.coverUrl,
        url: parsed.url,
        note: parsed.price
          ? 'Ficha directa y precio obtenidos desde Kobo Store.'
          : 'Ficha directa localizada en Kobo Store.',
      };
    }

    return {
      ...baseFields,
      status: 'manual_search',
      matchedTitle: query.title,
      matchedAuthor: query.author,
      price: null,
      url: fallbackSearchUrl,
      note: 'Kobo Store requiere carga dinámica del navegador; abre la búsqueda prellenada.',
    };
  } catch {
    return {
      ...baseFields,
      status: 'manual_search',
      matchedTitle: query.title,
      matchedAuthor: query.author,
      price: null,
      url: fallbackSearchUrl,
      note: 'No se pudo leer el precio estático en Kobo Store; abre la búsqueda directa.',
    };
  }
}

async function searchAppleBooksStoreSource(
  source: SearchSourceConfig,
  query: AvailabilityQueryInput,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<AvailabilityMatch> {
  const searchTerm = [query.title, query.author].filter(Boolean).join(' ').trim();
  const fallbackUrl = buildPrefilledSearchUrl(source, searchTerm);
  const apiUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(searchTerm)}&media=ebook&entity=ebook&country=es&lang=es_es&limit=6`;

  try {
    const res = await fetchWithTimeout(apiUrl, fetchFn, timeoutMs, 'application/json');
    if (res.ok) {
      const json = (await res.json()) as {
        results?: Array<{
          trackName?: string;
          artistName?: string;
          formattedPrice?: string;
          price?: number;
          currency?: string;
          trackViewUrl?: string;
          artworkUrl100?: string;
        }>;
      };

      const scored = (json.results ?? [])
        .filter((item) => Boolean(item.trackName && item.trackViewUrl))
        .map((item) => ({
          item,
          score: scoreTitleAuthorMatch(
            item.trackName ?? '',
            item.artistName ?? '',
            query.title,
            query.author
          ),
        }))
        .sort((a, b) => b.score - a.score);

      const best = scored[0];
      if (best && best.score >= 30) {
        const art = best.item.artworkUrl100
          ? upscaleAppleArtworkUrl(best.item.artworkUrl100).url
          : null;
        return {
          sourceId: source.id,
          sourceName: source.name,
          category: 'store',
          engine: source.engine,
          sortOrder: source.sortOrder,
          openMode: source.openMode,
          isOfficialKobo: false,
          status: 'found',
          matchedTitle: best.item.trackName!,
          matchedAuthor: best.item.artistName || query.author,
          price:
            best.item.formattedPrice ||
            formatCurrencyPrice(best.item.price, best.item.currency),
          format: 'eBook Apple Books',
          coverUrl: art,
          url: best.item.trackViewUrl!,
          ctaLabel: 'Ver en Apple Books',
        };
      }
    }
  } catch {
    // Graceful fallback below
  }

  return {
    sourceId: source.id,
    sourceName: source.name,
    category: 'store',
    engine: source.engine,
    sortOrder: source.sortOrder,
    openMode: source.openMode,
    isOfficialKobo: false,
    status: 'manual_search',
    matchedTitle: query.title,
    matchedAuthor: query.author,
    url: fallbackUrl,
    ctaLabel: 'Buscar en Apple Books',
  };
}

async function searchGooglePlayStoreSource(
  source: SearchSourceConfig,
  query: AvailabilityQueryInput,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<AvailabilityMatch> {
  const searchTerm = [query.title, query.author].filter(Boolean).join(' ').trim();
  const fallbackUrl = buildPrefilledSearchUrl(source, searchTerm);
  const qParts = [`intitle:${query.title}`];
  if (query.author) qParts.push(`inauthor:${query.author}`);
  const apiUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(qParts.join(' '))}&langRestrict=es&maxResults=6`;

  try {
    const res = await fetchWithTimeout(apiUrl, fetchFn, timeoutMs, 'application/json');
    if (res.ok) {
      const json = (await res.json()) as {
        items?: Array<{
          volumeInfo?: {
            title?: string;
            authors?: string[];
            infoLink?: string;
            imageLinks?: { thumbnail?: string; smallThumbnail?: string };
          };
          saleInfo?: {
            buyLink?: string;
            retailPrice?: { amount?: number; currencyCode?: string };
            listPrice?: { amount?: number; currencyCode?: string };
          };
        }>;
      };

      const scored = (json.items ?? [])
        .filter((item) => Boolean(item.volumeInfo?.title && (item.saleInfo?.buyLink || item.volumeInfo?.infoLink)))
        .map((item) => ({
          item,
          score: scoreTitleAuthorMatch(
            item.volumeInfo?.title ?? '',
            (item.volumeInfo?.authors ?? []).join(' '),
            query.title,
            query.author
          ),
        }))
        .sort((a, b) => b.score - a.score);

      const best = scored[0];
      if (best && best.score >= 30) {
        const priceObj = best.item.saleInfo?.retailPrice ?? best.item.saleInfo?.listPrice;
        const thumb =
          best.item.volumeInfo?.imageLinks?.thumbnail ??
          best.item.volumeInfo?.imageLinks?.smallThumbnail ??
          null;
        return {
          sourceId: source.id,
          sourceName: source.name,
          category: 'store',
          engine: source.engine,
          sortOrder: source.sortOrder,
          openMode: source.openMode,
          isOfficialKobo: false,
          status: 'found',
          matchedTitle: best.item.volumeInfo!.title!,
          matchedAuthor: best.item.volumeInfo?.authors?.[0] || query.author,
          price: priceObj ? formatCurrencyPrice(priceObj.amount, priceObj.currencyCode) : null,
          format: best.item.saleInfo?.buyLink ? 'eBook Google Play' : 'Ficha Google Books',
          coverUrl: thumb ? thumb.replace(/^http:\/\//i, 'https://') : null,
          url: best.item.saleInfo?.buyLink ?? best.item.volumeInfo!.infoLink!,
          ctaLabel: best.item.saleInfo?.buyLink ? 'Ver en Google Play' : 'Ver ficha',
        };
      }
    }
  } catch {
    // Graceful fallback below
  }

  return {
    sourceId: source.id,
    sourceName: source.name,
    category: 'store',
    engine: source.engine,
    sortOrder: source.sortOrder,
    openMode: source.openMode,
    isOfficialKobo: false,
    status: 'manual_search',
    matchedTitle: query.title,
    matchedAuthor: query.author,
    url: fallbackUrl,
    ctaLabel: 'Buscar en Google Play',
  };
}

async function searchInternetArchiveSource(
  source: SearchSourceConfig,
  query: AvailabilityQueryInput,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<AvailabilityMatch> {
  const searchTerm = [query.title, query.author].filter(Boolean).join(' ').trim();
  const lucene = query.author
    ? `title:(${query.title}) AND creator:(${query.author}) AND mediatype:texts`
    : `title:(${query.title}) AND mediatype:texts`;
  const apiUrl =
    `https://archive.org/advancedsearch.php?q=${encodeURIComponent(lucene)}` +
    `&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=format&rows=8&output=json`;
  const fallbackUrl = `https://archive.org/details/texts?query=${encodeURIComponent(searchTerm)}`;

  try {
    const res = await fetchWithTimeout(apiUrl, fetchFn, timeoutMs, 'application/json');
    if (res.ok) {
      const json = (await res.json()) as {
        response?: {
          docs?: Array<{
            identifier?: string;
            title?: string;
            creator?: string | string[];
            format?: string | string[];
          }>;
        };
      };

      const docs = json.response?.docs ?? [];
      const scored = docs
        .filter((d) => Boolean(d.identifier && d.title))
        .map((doc) => {
          const authorText = Array.isArray(doc.creator)
            ? doc.creator.join(', ')
            : doc.creator ?? '';
          const formats = Array.isArray(doc.format)
            ? doc.format
            : doc.format
              ? [doc.format]
              : [];
          const hasEpub = formats.some((f) => /epub/i.test(f));
          const score =
            scoreTitleAuthorMatch(doc.title ?? '', authorText, query.title, query.author) +
            (hasEpub ? 10 : 0);
          return { doc, authorText, formats, score };
        })
        .sort((a, b) => b.score - a.score);

      const best = scored[0];
      if (best && best.score >= 30) {
        const preferredFormats = best.formats
          .filter((f) => /epub|pdf|daisy|text/i.test(f))
          .slice(0, 2);
        return {
          sourceId: source.id,
          sourceName: source.name,
          category: 'repository',
          engine: source.engine,
          sortOrder: source.sortOrder,
          openMode: source.openMode,
          isOfficialKobo: false,
          status: 'found',
          matchedTitle: best.doc.title!,
          matchedAuthor: best.authorText || query.author,
          format: preferredFormats.length > 0 ? preferredFormats.join(' / ') : 'Texto digital',
          coverUrl: `https://archive.org/services/img/${encodeURIComponent(best.doc.identifier!)}`,
          url: `https://archive.org/details/${encodeURIComponent(best.doc.identifier!)}`,
          ctaLabel: 'Abrir ficha en Archive',
        };
      }
    }
  } catch {
    // Graceful fallback below
  }

  return {
    sourceId: source.id,
    sourceName: source.name,
    category: 'repository',
    engine: source.engine,
    sortOrder: source.sortOrder,
    openMode: source.openMode,
    isOfficialKobo: false,
    status: 'manual_search',
    matchedTitle: query.title,
    matchedAuthor: query.author,
    url: fallbackUrl,
    ctaLabel: 'Buscar en Archive',
  };
}

async function searchOpenLibraryRepoSource(
  source: SearchSourceConfig,
  query: AvailabilityQueryInput,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<AvailabilityMatch> {
  const searchTerm = [query.title, query.author].filter(Boolean).join(' ').trim();
  const fallbackUrl = `https://openlibrary.org/search?q=${encodeURIComponent(searchTerm)}`;
  const apiUrl = `https://openlibrary.org/search.json?title=${encodeURIComponent(query.title)}${
    query.author ? `&author=${encodeURIComponent(query.author)}` : ''
  }&limit=6`;

  try {
    const res = await fetchWithTimeout(apiUrl, fetchFn, timeoutMs, 'application/json');
    if (res.ok) {
      const json = (await res.json()) as {
        docs?: Array<{
          key?: string;
          title?: string;
          author_name?: string[];
          cover_i?: number;
          ebook_access?: string;
        }>;
      };
      const scored = (json.docs ?? [])
        .filter((d) => Boolean(d.key && d.title))
        .map((doc) => ({
          doc,
          score: scoreTitleAuthorMatch(
            doc.title ?? '',
            (doc.author_name ?? []).join(' '),
            query.title,
            query.author
          ),
        }))
        .sort((a, b) => b.score - a.score);

      const best = scored[0];
      if (best && best.score >= 30) {
        return {
          sourceId: source.id,
          sourceName: source.name,
          category: 'repository',
          engine: source.engine,
          sortOrder: source.sortOrder,
          openMode: source.openMode,
          isOfficialKobo: false,
          status: 'found',
          matchedTitle: best.doc.title!,
          matchedAuthor: best.doc.author_name?.[0] || query.author,
          format:
            best.doc.ebook_access === 'public'
              ? 'Lectura pública'
              : best.doc.ebook_access === 'borrowable'
                ? 'Préstamo digital'
                : 'Ficha catálogo',
          coverUrl: best.doc.cover_i
            ? `https://covers.openlibrary.org/b/id/${best.doc.cover_i}-M.jpg`
            : null,
          url: `https://openlibrary.org${best.doc.key}`,
          ctaLabel: 'Abrir en Open Library',
        };
      }
    }
  } catch {
    // Graceful fallback below
  }

  return {
    sourceId: source.id,
    sourceName: source.name,
    category: 'repository',
    engine: source.engine,
    sortOrder: source.sortOrder,
    openMode: source.openMode,
    isOfficialKobo: false,
    status: 'manual_search',
    matchedTitle: query.title,
    matchedAuthor: query.author,
    url: fallbackUrl,
    ctaLabel: 'Buscar en Open Library',
  };
}

async function searchGutendexRepoSource(
  source: SearchSourceConfig,
  query: AvailabilityQueryInput,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<AvailabilityMatch> {
  const searchTerm = [query.title, query.author].filter(Boolean).join(' ').trim();
  const fallbackUrl = `https://www.gutenberg.org/ebooks/search/?query=${encodeURIComponent(searchTerm)}`;
  const apiUrl = `https://gutendex.com/books/?search=${encodeURIComponent(searchTerm)}`;

  try {
    const res = await fetchWithTimeout(apiUrl, fetchFn, timeoutMs, 'application/json');
    if (res.ok) {
      const json = (await res.json()) as {
        results?: Array<{
          id?: number;
          title?: string;
          authors?: Array<{ name?: string }>;
          formats?: Record<string, string>;
        }>;
      };
      const scored = (json.results ?? [])
        .filter((r) => Boolean(r.id && r.title))
        .map((book) => ({
          book,
          authorText: (book.authors ?? []).map((a) => a.name ?? '').join(', '),
          score: scoreTitleAuthorMatch(
            book.title ?? '',
            (book.authors ?? []).map((a) => a.name ?? '').join(' '),
            query.title,
            query.author
          ),
        }))
        .sort((a, b) => b.score - a.score);

      const best = scored[0];
      if (best && best.score >= 35) {
        const epubUrl =
          best.book.formats?.['application/epub+zip'] ??
          `https://www.gutenberg.org/ebooks/${best.book.id}`;
        const coverUrl = best.book.formats?.['image/jpeg'] ?? null;
        return {
          sourceId: source.id,
          sourceName: source.name,
          category: 'repository',
          engine: source.engine,
          sortOrder: source.sortOrder,
          openMode: source.openMode,
          isOfficialKobo: false,
          status: 'found',
          matchedTitle: best.book.title!,
          matchedAuthor: best.authorText || query.author,
          format: 'EPUB dominio público',
          coverUrl,
          url: epubUrl,
          ctaLabel: 'Abrir en Gutenberg',
        };
      }
    }
  } catch {
    // Graceful fallback below
  }

  return {
    sourceId: source.id,
    sourceName: source.name,
    category: 'repository',
    engine: source.engine,
    sortOrder: source.sortOrder,
    openMode: source.openMode,
    isOfficialKobo: false,
    status: 'manual_search',
    matchedTitle: query.title,
    matchedAuthor: query.author,
    url: fallbackUrl,
    ctaLabel: 'Buscar en Gutenberg',
  };
}

async function searchGenericHtmlSource(
  source: SearchSourceConfig,
  query: AvailabilityQueryInput,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<AvailabilityMatch> {
  const searchTerm = [query.title, query.author].filter(Boolean).join(' ').trim();
  const searchUrl = buildPrefilledSearchUrl(source, searchTerm);

  try {
    const res = await fetchWithTimeout(
      searchUrl,
      fetchFn,
      timeoutMs,
      'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8'
    );
    if (res.ok) {
      const html = await res.text();
      const parsed = parseGenericHtmlCatalog(html, query.title, query.author, source.baseUrl);
      if (parsed) {
        return {
          sourceId: source.id,
          sourceName: source.name,
          category: source.category,
          engine: source.engine,
          sortOrder: source.sortOrder,
          openMode: source.openMode,
          isOfficialKobo: false,
          status: 'found',
          matchedTitle: parsed.title,
          matchedAuthor: parsed.author || query.author,
          price: parsed.price,
          coverUrl: parsed.coverUrl,
          url: parsed.url,
          ctaLabel: `Abrir en ${source.name}`,
        };
      }
    }
  } catch {
    // Graceful fallback below
  }

  return {
    sourceId: source.id,
    sourceName: source.name,
    category: source.category,
    engine: source.engine,
    sortOrder: source.sortOrder,
    openMode: source.openMode,
    isOfficialKobo: false,
    status: 'manual_search',
    matchedTitle: query.title,
    matchedAuthor: query.author,
    url: searchUrl,
    ctaLabel: `Buscar en ${source.name}`,
  };
}

async function runSingleSource(
  source: SearchSourceConfig,
  query: AvailabilityQueryInput,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<AvailabilityMatch> {
  if (source.id === KOBO_STORE_SOURCE_ID || source.isOfficialKobo) {
    return searchKoboStoreSource(source, query, fetchFn, timeoutMs);
  }

  switch (source.engine) {
    case 'apple_api':
      return searchAppleBooksStoreSource(source, query, fetchFn, timeoutMs);
    case 'google_api':
      return searchGooglePlayStoreSource(source, query, fetchFn, timeoutMs);
    case 'archive_api':
      return searchInternetArchiveSource(source, query, fetchFn, timeoutMs);
    case 'openlibrary_api':
      return searchOpenLibraryRepoSource(source, query, fetchFn, timeoutMs);
    case 'gutendex_api':
      return searchGutendexRepoSource(source, query, fetchFn, timeoutMs);
    case 'html_scrape':
      return searchGenericHtmlSource(source, query, fetchFn, timeoutMs);
    case 'manual_search':
    default: {
      const searchTerm = [query.title, query.author].filter(Boolean).join(' ').trim();
      return {
        sourceId: source.id,
        sourceName: source.name,
        category: source.category,
        engine: source.engine,
        sortOrder: source.sortOrder,
        openMode: source.openMode,
        isOfficialKobo: false,
        status: 'manual_search',
        matchedTitle: query.title,
        matchedAuthor: query.author,
        url: buildPrefilledSearchUrl(source, searchTerm),
        ctaLabel: `Buscar en ${source.name}`,
      };
    }
  }
}

function sortMatchesByPriority(matches: AvailabilityMatch[]): AvailabilityMatch[] {
  return [...matches].sort((a, b) => {
    if (a.isOfficialKobo && !b.isOfficialKobo) return -1;
    if (!a.isOfficialKobo && b.isOfficialKobo) return 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.sourceName.localeCompare(b.sourceName, 'es');
  });
}

/**
 * Queries all enabled stores & configurable repositories in parallel with 8s timeout,
 * in-memory caching, and guaranteed Kobo Store priority #1 inside "Dónde comprar".
 */
export async function findBookAvailability(
  query: AvailabilityQueryInput,
  sources: SearchSourceConfig[],
  options: { fetchFn?: FetchLike; timeoutMs?: number } = {}
): Promise<BookAvailabilityResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const enabledSources = sources.filter((s) => s.enabled);

  const cacheKey = [
    normalizeMatchText(query.title),
    normalizeMatchText(query.author),
    enabledSources.map((s) => `${s.id}:${s.engine}:${s.sortOrder}:${s.searchUrlTemplate}:${s.openMode}`).join('|'),
  ].join('::');

  if (!query.forceRefresh) {
    const cached = availabilityCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        ...cached.result,
        fromCache: true,
      };
    }
  }

  const settled = await Promise.all(
    enabledSources.map((source) => runSingleSource(source, query, fetchFn, timeoutMs))
  );

  const stores = sortMatchesByPriority(settled.filter((m) => m.category === 'store'));
  const repositories = sortMatchesByPriority(settled.filter((m) => m.category === 'repository'));

  const result: BookAvailabilityResult = {
    queryTitle: query.title,
    queryAuthor: query.author,
    stores,
    repositories,
    searchedAt: new Date().toISOString(),
    fromCache: false,
  };

  availabilityCache.set(cacheKey, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    result,
  });

  return result;
}
