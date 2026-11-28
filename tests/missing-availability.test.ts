import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import {
  DEFAULT_SEARCH_SOURCES,
  EpubPrepDatabase,
  KOBO_STORE_SOURCE_ID,
} from '../electron/db/sqlite.ts';
import {
  clearAvailabilityCache,
  findBookAvailability,
  parseKoboSearchHtml,
} from '../electron/providers/availabilityFinder.ts';
import {
  detectLocalNumericGaps,
  detectMissingSeriesBooks,
  isCatalogBookOwned,
} from '../electron/providers/seriesCompleteness.ts';
import type { SearchSourceConfig } from '../src/types/epub.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

test('detecta huecos numéricos locales (1, 2, 4 -> falta tomo 3) sin falsos positivos en cruce flexible', async () => {
  const owned = [
    { bookId: '1', title: 'Los juegos del hambre', author: 'Suzanne Collins', seriesIndex: '1' },
    { bookId: '2', title: 'En llamas', author: 'Suzanne Collins', seriesIndex: '2' },
    {
      bookId: '4',
      title: 'Balada de pájaros cantores y serpientes',
      author: 'Suzanne Collins',
      seriesIndex: '4',
    },
  ];

  // Flexible matching checks: accents, casing, articles, ES/EN originalTitle
  assert.equal(
    isCatalogBookOwned(
      { title: 'LOS JUEGOS DEL HAMBRE', originalTitle: 'The Hunger Games', seriesIndex: null },
      owned,
      'Los juegos del hambre'
    ),
    true
  );
  assert.equal(
    isCatalogBookOwned(
      { title: 'Balada de pajaros cantores y serpientes', seriesIndex: null },
      owned,
      'Los juegos del hambre'
    ),
    true
  );
  assert.equal(
    isCatalogBookOwned(
      { title: 'Sinsajo', originalTitle: 'Mockingjay', seriesIndex: '3' },
      owned,
      'Los juegos del hambre'
    ),
    false
  );

  const localGaps = detectLocalNumericGaps('Los juegos del hambre', 'Suzanne Collins', owned);
  assert.equal(localGaps.length, 1);
  assert.equal(localGaps[0].seriesIndex, '3');

  // Offline / failing network still flags the missing volume #3 via local gap detection
  const offlineFetch: typeof fetch = async () => new Response('offline', { status: 503 });
  const result = await detectMissingSeriesBooks(
    {
      seriesName: 'Los juegos del hambre',
      authors: ['Suzanne Collins'],
      ownedBooks: owned,
    },
    { fetchFn: offlineFetch, skipEnrichment: true }
  );

  assert.equal(result.missingBooks.length, 1);
  assert.equal(result.missingBooks[0].seriesIndex, '3');
  assert.equal(result.missingBooks[0].source, 'gap');
});

test('detecta libros faltantes de una saga usando Wikidata (P179 + P1545 + P577) y enriquece portada y sinopsis en español', async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);

    if (url.includes('wikidata.org/w/api.php') && url.includes('action=wbsearchentities')) {
      return jsonResponse({
        search: [
          {
            id: 'Q11679',
            label: 'Los juegos del hambre',
            description: 'trilogía de novelas de ciencia ficción de Suzanne Collins',
          },
        ],
      });
    }

    if (url.includes('wikidata.org/w/api.php') && url.includes('action=wbgetentities')) {
      return jsonResponse({
        entities: {
          Q11679: {
            id: 'Q11679',
            labels: { es: { value: 'Los juegos del hambre' } },
            claims: {
              P31: [{ mainsnak: { datavalue: { value: { id: 'Q277759' } } } }],
            },
          },
        },
      });
    }

    if (url.includes('query.wikidata.org/sparql')) {
      return jsonResponse({
        results: {
          bindings: [
            {
              book: { value: 'http://www.wikidata.org/entity/Q101' },
              bookLabelEs: { value: 'Los juegos del hambre' },
              bookLabelEn: { value: 'The Hunger Games' },
              ordinal: { value: '1' },
              pubDate: { value: '2008-09-14T00:00:00Z' },
              authorLabel: { value: 'Suzanne Collins' },
            },
            {
              book: { value: 'http://www.wikidata.org/entity/Q102' },
              bookLabelEs: { value: 'En llamas' },
              bookLabelEn: { value: 'Catching Fire' },
              ordinal: { value: '2' },
              pubDate: { value: '2009-09-01T00:00:00Z' },
              authorLabel: { value: 'Suzanne Collins' },
            },
            {
              book: { value: 'http://www.wikidata.org/entity/Q103' },
              bookLabelEs: { value: 'Sinsajo' },
              bookLabelEn: { value: 'Mockingjay' },
              ordinal: { value: '3' },
              pubDate: { value: '2010-08-24T00:00:00Z' },
              authorLabel: { value: 'Suzanne Collins' },
            },
          ],
        },
      });
    }

    if (url.includes('itunes.apple.com/search')) {
      return jsonResponse({
        resultCount: 1,
        results: [
          {
            trackName: 'Sinsajo',
            artistName: 'Suzanne Collins',
            description:
              'Katniss Everdeen ha sobrevivido de nuevo a los juegos y ahora lidera la rebelión de los distritos contra el Capitolio.',
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/sinsajo/100x100bb.jpg',
            releaseDate: '2010-08-24T00:00:00Z',
          },
        ],
      });
    }

    if (url.includes('googleapis.com/books/v1/volumes')) {
      return jsonResponse({ items: [] });
    }

    if (url.includes('openlibrary.org/search.json')) {
      return jsonResponse({ docs: [] });
    }

    return new Response('not found', { status: 404 });
  };

  const result = await detectMissingSeriesBooks(
    {
      seriesName: 'Los juegos del hambre',
      authors: ['Suzanne Collins'],
      ownedBooks: [
        { bookId: '1', title: 'Los juegos del hambre', author: 'Suzanne Collins', seriesIndex: '1' },
        { bookId: '2', title: 'En llamas', author: 'Suzanne Collins', seriesIndex: '2' },
      ],
    },
    { fetchFn: mockFetch }
  );

  assert.equal(result.ownedCount, 2);
  assert.equal(result.totalKnownBooks, 3);
  assert.equal(result.missingBooks.length, 1);
  assert.equal(result.missingBooks[0].title, 'Sinsajo');
  assert.equal(result.missingBooks[0].seriesIndex, '3');
  assert.equal(result.missingBooks[0].publishYear, 2010);
  assert.equal(result.missingBooks[0].source, 'wikidata');
  assert.ok(result.missingBooks[0].description.includes('Katniss Everdeen'));
  assert.ok(result.missingBooks[0].coverUrl?.includes('1000x1500bb'));
});

test('SQLite migra de forma segura search_sources sin sort_order/open_mode y fija Kobo Store en posición 1', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-sources-test-'));
  const dbPath = path.join(tmpDir, 'epubprep.db');

  try {
    // Simulate a legacy database where search_sources existed without sort_order or open_mode
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE search_sources (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        engine TEXT NOT NULL,
        base_url TEXT NOT NULL,
        search_url_template TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      INSERT INTO search_sources (id, name, category, engine, base_url, search_url_template, enabled, updated_at)
      VALUES ('kobo-store', 'Kobo Store', 'store', 'manual_search', 'https://www.kobo.com/es/es', 'https://www.kobo.com/es/es/search?query={query}', 1, '2025-01-01T00:00:00.000Z');
      INSERT INTO search_sources (id, name, category, engine, base_url, search_url_template, enabled, updated_at)
      VALUES ('apple-books', 'Apple Books', 'store', 'apple_api', 'https://books.apple.com', 'https://books.apple.com/search?term={query}', 1, '2025-01-01T00:00:00.000Z');
    `);
    legacy.close();

    // Opening EpubPrepDatabase must migrate safely without losing custom region URL
    const db = new EpubPrepDatabase({ dbPath });
    try {
      const sources = db.listSearchSources();
      assert.ok(sources.length >= DEFAULT_SEARCH_SOURCES.length);

      const stores = sources.filter((s) => s.category === 'store');
      assert.equal(stores[0].id, KOBO_STORE_SOURCE_ID);
      assert.equal(stores[0].sortOrder, 1);
      assert.equal(stores[0].isOfficialKobo, true);
      assert.equal(stores[0].engine, 'html_scrape');
      assert.equal(stores[0].searchUrlTemplate, 'https://www.kobo.com/es/es/search?query={query}');

      // Attempting to move Kobo Store to sortOrder 99 still keeps it pinned at sortOrder = 1
      const updatedKobo = db.upsertSearchSource({
        id: KOBO_STORE_SOURCE_ID,
        name: 'Kobo Store',
        category: 'store',
        engine: 'html_scrape',
        baseUrl: 'https://www.kobo.com/es/es',
        searchUrlTemplate: 'https://www.kobo.com/es/es/search?query={query}',
        enabled: true,
        sortOrder: 99,
        openMode: 'external',
      });
      assert.equal(updatedKobo.sortOrder, 1);
      assert.equal(updatedKobo.openMode, 'external');

      // Kobo Store cannot be deleted
      assert.equal(db.deleteSearchSource(KOBO_STORE_SOURCE_ID), false);

      // Custom repository persists and can be deleted cleanly
      const custom = db.upsertSearchSource({
        id: 'mi-biblioteca-local',
        name: 'Mi Biblioteca Digital',
        category: 'repository',
        engine: 'html_scrape',
        baseUrl: 'https://biblioteca.ejemplo.org',
        searchUrlTemplate: 'https://biblioteca.ejemplo.org/buscar?q={query}',
        enabled: true,
        sortOrder: 20,
        openMode: 'external',
      });
      assert.equal(custom.id, 'mi-biblioteca-local');
      assert.ok(db.listSearchSources().some((s) => s.id === 'mi-biblioteca-local'));
      assert.equal(db.deleteSearchSource('mi-biblioteca-local'), true);
      assert.ok(!db.listSearchSources().some((s) => s.id === 'mi-biblioteca-local'));
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Kobo Store extrae título, precio y URL directa del HTML (DOM/JSON-LD) y degrada sin error ante bloqueo Cloudflare', async () => {
  clearAvailabilityCache();

  const koboFixtureHtml = `
    <!doctype html>
    <html lang="es">
      <head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "ItemList",
            "itemListElement": [
              {
                "@type": "ListItem",
                "position": 1,
                "item": {
                  "@type": "Book",
                  "name": "Sinsajo (Los juegos del hambre 3)",
                  "author": { "@type": "Person", "name": "Suzanne Collins" },
                  "url": "https://www.kobo.com/ww/es/ebook/sinsajo-los-juegos-del-hambre-3",
                  "offers": {
                    "@type": "Offer",
                    "price": "8.99",
                    "priceCurrency": "USD"
                  }
                }
              }
            ]
          }
        </script>
      </head>
      <body>
        <article class="item-wrapper">
          <p class="title product-field">
            <a href="/ww/es/ebook/sinsajo-los-juegos-del-hambre-3">Sinsajo (Los juegos del hambre 3)</a>
          </p>
          <p class="contributor-name">Suzanne Collins</p>
          <p class="price">US$8.99</p>
        </article>
      </body>
    </html>
  `;

  const parsed = parseKoboSearchHtml(
    koboFixtureHtml,
    'Sinsajo',
    'Suzanne Collins',
    'https://www.kobo.com/ww/es'
  );
  assert.ok(parsed);
  assert.equal(parsed.title, 'Sinsajo (Los juegos del hambre 3)');
  assert.equal(parsed.price, 'US$8.99');
  assert.equal(parsed.url, 'https://www.kobo.com/ww/es/ebook/sinsajo-los-juegos-del-hambre-3');

  const koboSource: SearchSourceConfig = {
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
    updatedAt: '',
  };

  // Case 1: Successful Kobo Store HTML scrape
  const okFetch: typeof fetch = async () => htmlResponse(koboFixtureHtml, 200);
  const okResult = await findBookAvailability(
    { title: 'Sinsajo', author: 'Suzanne Collins', forceRefresh: true },
    [koboSource],
    { fetchFn: okFetch }
  );

  assert.equal(okResult.stores.length, 1);
  assert.equal(okResult.stores[0].sourceId, KOBO_STORE_SOURCE_ID);
  assert.equal(okResult.stores[0].isOfficialKobo, true);
  assert.equal(okResult.stores[0].badgeLabel, 'Tienda oficial Kobo');
  assert.equal(okResult.stores[0].ctaLabel, 'Comprar en Kobo');
  assert.equal(okResult.stores[0].status, 'found');
  assert.equal(okResult.stores[0].price, 'US$8.99');
  assert.equal(okResult.stores[0].openMode, 'embedded');
  assert.equal(
    okResult.stores[0].url,
    'https://www.kobo.com/ww/es/ebook/sinsajo-los-juegos-del-hambre-3'
  );

  // Case 2: Cloudflare / HTTP 403 block degrades cleanly to manual_search without throwing
  const blockedFetch: typeof fetch = async () =>
    htmlResponse('<html><title>Just a moment...</title><body>cf-browser-verification</body></html>', 403);

  const fallbackResult = await findBookAvailability(
    { title: 'Sinsajo', author: 'Suzanne Collins', forceRefresh: true },
    [koboSource],
    { fetchFn: blockedFetch }
  );

  assert.equal(fallbackResult.stores.length, 1);
  assert.equal(fallbackResult.stores[0].isOfficialKobo, true);
  assert.equal(fallbackResult.stores[0].badgeLabel, 'Tienda oficial Kobo');
  assert.equal(fallbackResult.stores[0].ctaLabel, 'Comprar en Kobo');
  assert.equal(fallbackResult.stores[0].status, 'manual_search');
  assert.equal(fallbackResult.stores[0].openMode, 'embedded');
  assert.ok(fallbackResult.stores[0].url.startsWith('https://www.kobo.com/ww/es/search?query='));
});

test('findBookAvailability mantiene Kobo Store en posición 1 y consulta tiendas y repositorios en paralelo con caché', async () => {
  clearAvailabilityCache();

  const sources: SearchSourceConfig[] = [
    // Intentionally pass Apple Books before Kobo Store to verify sorting pins Kobo #1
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
      updatedAt: '',
    },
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
      updatedAt: '',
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
      updatedAt: '',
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
      updatedAt: '',
    },
    {
      id: 'custom-catalog',
      name: 'Catálogo Personal',
      category: 'repository',
      engine: 'html_scrape',
      baseUrl: 'https://catalogo.ejemplo.org',
      searchUrlTemplate: 'https://catalogo.ejemplo.org/search?q={query}',
      enabled: true,
      sortOrder: 15,
      openMode: 'external',
      updatedAt: '',
    },
  ];

  let fetchCalls = 0;
  const mockFetch: typeof fetch = async (input) => {
    fetchCalls += 1;
    const url = String(input);

    if (url.includes('kobo.com')) {
      return htmlResponse(
        `<article class="item-wrapper">
          <a class="title" href="/ww/es/ebook/el-imperio-final">El Imperio Final</a>
          <span class="contributor-name">Brandon Sanderson</span>
          <span class="price">9,99 €</span>
        </article>`
      );
    }

    if (url.includes('itunes.apple.com/search')) {
      return jsonResponse({
        resultCount: 1,
        results: [
          {
            trackName: 'El Imperio Final',
            artistName: 'Brandon Sanderson',
            formattedPrice: '9,99 €',
            trackViewUrl: 'https://books.apple.com/es/book/el-imperio-final/id123456',
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/mistborn/100x100bb.jpg',
          },
        ],
      });
    }

    if (url.includes('googleapis.com/books/v1/volumes')) {
      return jsonResponse({
        items: [
          {
            volumeInfo: {
              title: 'El Imperio Final (Nacidos de la Bruma 1)',
              authors: ['Brandon Sanderson'],
              infoLink: 'https://play.google.com/store/books/details?id=mistborn1',
            },
            saleInfo: {
              buyLink: 'https://play.google.com/store/books/details?id=mistborn1&rdid=book-mistborn1',
              retailPrice: { amount: 10.49, currencyCode: 'EUR' },
            },
          },
        ],
      });
    }

    if (url.includes('archive.org/advancedsearch.php')) {
      return jsonResponse({
        response: {
          docs: [
            {
              identifier: 'el-imperio-final-sanderson',
              title: 'El Imperio Final',
              creator: 'Brandon Sanderson',
              format: ['EPUB', 'PDF'],
            },
          ],
        },
      });
    }

    if (url.includes('catalogo.ejemplo.org')) {
      return htmlResponse(`
        <div class="book-card">
          <a href="/libros/el-imperio-final">El Imperio Final — Brandon Sanderson</a>
        </div>
      `);
    }

    return new Response('not found', { status: 404 });
  };

  const first = await findBookAvailability(
    { title: 'El Imperio Final', author: 'Brandon Sanderson' },
    sources,
    { fetchFn: mockFetch }
  );

  assert.equal(first.fromCache, false);
  assert.equal(first.stores.length, 3);
  assert.equal(first.stores[0].sourceId, KOBO_STORE_SOURCE_ID);
  assert.equal(first.stores[0].isOfficialKobo, true);
  assert.equal(first.stores[0].status, 'found');
  assert.equal(first.stores[1].sourceId, 'apple-books');
  assert.equal(first.stores[1].status, 'found');
  assert.equal(first.stores[1].price, '9,99 €');
  assert.equal(first.stores[2].sourceId, 'google-play-books');
  assert.equal(first.stores[2].status, 'found');
  assert.ok(first.stores[2].url.includes('play.google.com'));

  assert.equal(first.repositories.length, 2);
  const archive = first.repositories.find((r) => r.sourceId === 'internet-archive');
  assert.ok(archive);
  assert.equal(archive.status, 'found');
  assert.equal(archive.url, 'https://archive.org/details/el-imperio-final-sanderson');

  const customRepo = first.repositories.find((r) => r.sourceId === 'custom-catalog');
  assert.ok(customRepo);
  assert.equal(customRepo.status, 'found');
  assert.equal(customRepo.url, 'https://catalogo.ejemplo.org/libros/el-imperio-final');

  const callsAfterFirst = fetchCalls;
  const cached = await findBookAvailability(
    { title: 'El Imperio Final', author: 'Brandon Sanderson' },
    sources,
    { fetchFn: mockFetch }
  );
  assert.equal(cached.fromCache, true);
  assert.equal(fetchCalls, callsAfterFirst);
});
