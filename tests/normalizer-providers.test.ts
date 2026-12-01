import assert from 'node:assert/strict';
import test from 'node:test';
import { EpubPrepDatabase } from '../electron/db/sqlite.ts';
import {
  buildBookNormalizationProposal,
  cleanJunkTags,
  detectLanguage,
  extractSeriesFromText,
  isBlockedByAntiEnglishRule,
  normalizeAndSearchBook,
  normalizeAuthorInitials,
} from '../electron/normalizer/rules.ts';
import { upscaleAppleArtworkUrl, type FetchLike } from '../electron/providers/appleBooks.ts';
import { queryAllProviders } from '../electron/providers/index.ts';
import type { EpubBook } from '../src/types/epub.ts';

function makeBook(overrides: Partial<EpubBook> = {}): EpubBook {
  return {
    id: 'book-1',
    filePath: '/biblioteca/libro.epub',
    fileName: 'libro.epub',
    fileSizeBytes: 512000,
    opfPath: 'OEBPS/content.opf',
    epubVersion: '3.0',
    title: 'El despertar',
    authors: ['E.L. James'],
    authorDisplay: 'E.L. James',
    series: null,
    seriesIndex: null,
    seriesSource: null,
    description: '',
    publisher: '',
    date: '',
    isbn: '',
    language: 'es',
    cover: null,
    warnings: [],
    ...overrides,
  };
}

test('normaliza espacios dobles, etiquetas basura e iniciales inconsistentes de autor', () => {
  assert.equal(normalizeAuthorInitials('E.L.  James'), 'E. L. James');
  assert.equal(normalizeAuthorInitials('J.R.R.Tolkien'), 'J. R. R. Tolkien');
  assert.equal(normalizeAuthorInitials('L.M. Montgomery'), 'L. M. Montgomery');
  assert.equal(normalizeAuthorInitials('BRANDON   SANDERSON'), 'Brandon Sanderson');
  assert.equal(
    cleanJunkTags('El_nombre_del_viento [Lectulandia] (ePub) r1.2.epub'),
    'El nombre del viento'
  );
});

test('extrae serie e índice desde patrones de título y nombre de archivo', () => {
  const bracketed = extractSeriesFromText('La promesa [Club Astarea 02] [Lectulandia]');
  assert.equal(bracketed.cleanTitle, 'La promesa');
  assert.equal(bracketed.series, 'Club Astarea');
  assert.equal(bracketed.seriesIndex, '2');

  const tomo = extractSeriesFromText('El héroe de las eras - Nacidos de la Bruma Tomo 3');
  assert.equal(tomo.cleanTitle, 'El héroe de las eras');
  assert.equal(tomo.series, 'Nacidos de la Bruma');
  assert.equal(tomo.seriesIndex, '3');

  const hash = extractSeriesFromText('Fundación e Imperio #4');
  assert.equal(hash.cleanTitle, 'Fundación e Imperio');
  assert.equal(hash.seriesIndex, '4');

  const filename3 = extractSeriesFromText('Patrick Rothfuss - Crónica del Asesino de Reyes 01 - El nombre del viento.epub');
  assert.equal(filename3.series, 'Crónica del Asesino de Reyes');
  assert.equal(filename3.seriesIndex, '1');
  assert.equal(filename3.cleanTitle, 'El nombre del viento');
});

test('regla estricta anti-inglés impide sobrescribir títulos o sinopsis en español con inglés', () => {
  assert.equal(detectLanguage('Una historia sobre la vida y el tiempo en la ciudad.'), 'es');
  assert.equal(detectLanguage('A dark story about the young king and his secret empire.'), 'en');

  const titleGuard = isBlockedByAntiEnglishRule({
    currentText: 'El nombre del viento',
    currentDeclaredLang: 'es',
    candidateText: 'The Name of the Wind',
    candidateDeclaredLang: 'en',
  });
  assert.equal(titleGuard.blocked, true);

  const synopsisGuard = isBlockedByAntiEnglishRule({
    currentText: 'Viajé, amé, perdí, confié y me traicionaron en un mundo de magia.',
    currentDeclaredLang: 'es',
    candidateText:
      'The story of a young musician who grows to be the most notorious wizard his world has ever seen.',
    candidateDeclaredLang: 'en',
  });
  assert.equal(synopsisGuard.blocked, true);

  const book = makeBook({
    title: 'El nombre del viento',
    authors: ['Patrick Rothfuss'],
    authorDisplay: 'Patrick Rothfuss',
    description: 'Una novela sobre la música, el secreto y la vida de Kvothe.',
    language: 'es',
  });

  const proposal = buildBookNormalizationProposal(book, {
    providerMatches: [
      {
        provider: 'googleBooks',
        title: 'The Name of the Wind',
        authors: ['Patrick Rothfuss'],
        description:
          'This is the riveting first-person narrative of Kvothe, a young man who grows to be the most notorious wizard in the world.',
        publisher: 'DAW Books',
        date: '2007',
        isbn: '9780756404079',
        language: 'en',
        categories: ['Fantasy'],
        coverUrl: 'https://example.com/en-cover.jpg',
        coverWidth: null,
        coverHeight: null,
        score: 90,
      },
    ],
  });

  // Neither title nor description may be overwritten with English
  assert.equal(proposal.suggestions.some((s) => s.field === 'title'), false);
  assert.equal(proposal.suggestions.some((s) => s.field === 'description'), false);
  assert.ok(proposal.blockedNotes.length >= 1);
});

test('aplica diccionario canónico SQLite y escala portadas HD de Apple Books', () => {
  const scaled = upscaleAppleArtworkUrl(
    'https://is1-ssl.mzstatic.com/image/thumb/Publication/v4/aa/bb/cover.jpg/100x100bb.jpg'
  );
  assert.equal(
    scaled.url,
    'https://is1-ssl.mzstatic.com/image/thumb/Publication/v4/aa/bb/cover.jpg/1000x1500bb.jpg'
  );
  assert.equal(scaled.width, 1000);
  assert.equal(scaled.height, 1500);

  const db = new EpubPrepDatabase({ dbPath: ':memory:' });
  try {
    db.upsertCanonicalAuthor('L.M. Montgomery', 'Lucy Maud Montgomery');
    db.upsertCanonicalSeries('Ana la de Tejas Verdes', 'Ana de las Tejas Verdes');

    const book = makeBook({
      title: 'Ana de Avonlea [Ana la de Tejas Verdes 02] [ePubLibre]',
      authors: ['L.M. Montgomery'],
      authorDisplay: 'L.M. Montgomery',
    });

    const proposal = buildBookNormalizationProposal(book, { db });

    const titleProp = proposal.suggestions.find((s) => s.field === 'title');
    const authorProp = proposal.suggestions.find((s) => s.field === 'author');
    const seriesProp = proposal.suggestions.find((s) => s.field === 'series');
    const indexProp = proposal.suggestions.find((s) => s.field === 'seriesIndex');

    assert.equal(titleProp?.proposedValue, 'Ana de Avonlea');
    assert.equal(authorProp?.proposedValue, 'Lucy Maud Montgomery');
    assert.equal(authorProp?.source, 'sqlite');
    assert.equal(seriesProp?.proposedValue, 'Ana de las Tejas Verdes');
    assert.equal(seriesProp?.source, 'sqlite');
    assert.equal(indexProp?.proposedValue, '2');
    assert.equal(proposal.appliedCanonicalAuthor, true);
    assert.equal(proposal.appliedCanonicalSeries, true);
  } finally {
    db.close();
  }
});

test('los proveedores en paralelo no rompen la app ante fallos, 429 o respuestas vacías', async () => {
  const flakyFetch: FetchLike = async (url) => {
    if (url.includes('itunes.apple.com')) {
      return new Response(
        JSON.stringify({
          resultCount: 1,
          results: [
            {
              trackName: 'El imperio final',
              artistName: 'Brandon Sanderson',
              description: '<p>Durante mil años han caído las cenizas sobre el imperio.</p>',
              releaseDate: '2016-01-15T00:00:00Z',
              artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg',
              genres: ['Fantasía'],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('googleapis.com')) {
      // Simulate Google Books rate limit (429)
      return new Response('Too Many Requests', { status: 429 });
    }

    // Simulate Open Library network crash
    throw new Error('ECONNRESET');
  };

  const combined = await queryAllProviders(
    { title: 'El imperio final', author: 'Brandon Sanderson' },
    { fetchFn: flakyFetch, timeoutMs: 3000 }
  );

  assert.equal(combined.statuses.length, 4);
  assert.equal(combined.statuses.find((s) => s.provider === 'appleBooks')?.ok, true);
  assert.equal(combined.statuses.find((s) => s.provider === 'googleBooks')?.ok, false);
  assert.equal(combined.statuses.find((s) => s.provider === 'openLibrary')?.ok, false);
  assert.equal(combined.statuses.find((s) => s.provider === 'wikidata')?.ok, false);
  assert.equal(combined.matches.length, 1);

  const proposal = await normalizeAndSearchBook(
    makeBook({
      title: 'El imperio final',
      authors: ['Brandon Sanderson'],
      authorDisplay: 'Brandon Sanderson',
      description: '',
    }),
    { fetchFn: flakyFetch, timeoutMs: 3000 }
  );

  assert.equal(proposal.coverCandidates.length, 1);
  assert.equal(
    proposal.coverCandidates[0].url,
    'https://is1-ssl.mzstatic.com/image/thumb/x/1000x1500bb.jpg'
  );
  const descSuggestion = proposal.suggestions.find((s) => s.field === 'description');
  assert.equal(descSuggestion?.source, 'appleBooks');
  assert.ok(descSuggestion?.proposedValue.includes('cenizas'));
});

test('PROMPT 9A: proveedores externos exigen coincidencia combinada de autor + título normalizado y rechazan sinopsis en inglés cuando dc:language es es', async () => {
  const mockProviderFetch: FetchLike = async (url) => {
    if (url.includes('googleapis.com')) {
      return new Response(
        JSON.stringify({
          items: [
            // False positive 1: same title, different author -> must be rejected
            {
              volumeInfo: {
                title: 'El camino de los reyes',
                authors: ['Stephen King'],
                description:
                  'Una sinopsis falsa de otro autor completamente distinto que no debe aceptarse.',
                publisher: 'Editorial Falsa',
                publishedDate: '2015',
                language: 'es',
              },
            },
            // False positive 2: same author, completely different book title -> must be rejected
            {
              volumeInfo: {
                title: 'Elantris',
                authors: ['Brandon Sanderson'],
                description:
                  'La ciudad de Elantris fue antaño un lugar de gloria y poder mágico.',
                publisher: 'Nova',
                publishedDate: '2005',
                language: 'es',
              },
            },
            // Match 3: right author + right title, but English synopsis on a Spanish query -> synopsis must be stripped/rejected
            {
              volumeInfo: {
                title: 'El camino de los reyes',
                authors: ['Brandon Sanderson'],
                description:
                  'Roshar is a world of stone and storms. Uncanny tempests of incredible power sweep across the rocky terrain so frequently that they have shaped ecology and civilization.',
                publisher: 'Nova',
                publishedDate: '2010',
                language: 'en',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ results: [], docs: [], search: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const book = makeBook({
    title: 'El camino de los reyes',
    authors: ['Brandon Sanderson'],
    authorDisplay: 'Brandon Sanderson',
    description: '',
    language: 'es',
  });

  const proposal = await normalizeAndSearchBook(book, {
    fetchFn: mockProviderFetch,
    timeoutMs: 3000,
  });

  // False positives (Stephen King / Elantris) and English synopsis must NOT produce a description suggestion
  assert.equal(proposal.suggestions.some((s) => s.field === 'description'), false);
  // Editorial Falsa from Stephen King false positive must NOT be suggested
  const pubSuggestion = proposal.suggestions.find((s) => s.field === 'publisher');
  assert.notEqual(pubSuggestion?.proposedValue, 'Editorial Falsa');
});
