import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { EpubPrepDatabase } from '../electron/db/sqlite.ts';
import { buildBookNormalizationProposal } from '../electron/normalizer/rules.ts';
import type { FetchLike } from '../electron/providers/appleBooks.ts';
import { searchWikidata } from '../electron/providers/wikidata.ts';
import { DownloadsWatcher } from '../electron/watcher/downloadsWatcher.ts';
import { createInitialDraft } from '../src/lib/reviewHelpers.ts';
import {
  autoOrganizeBooksAndDrafts,
  detectDuplicateBooks,
  groupAndOrderBooks,
  renumberBlockByCurrentOrder,
  unifyBlockSeriesName,
} from '../src/lib/seriesGrouping.ts';
import type {
  BookDraft,
  BookNormalizationProposal,
  EpubBook,
  WatcherDetectedPayload,
} from '../src/types/epub.ts';

function makeMockBook(overrides: Partial<EpubBook> & { id: string; title: string; fileName: string }): EpubBook {
  return {
    id: overrides.id,
    filePath: overrides.filePath ?? `/tmp/${overrides.fileName}`,
    fileName: overrides.fileName,
    fileSizeBytes: overrides.fileSizeBytes ?? 120_000,
    opfPath: 'OEBPS/content.opf',
    epubVersion: '3.0',
    title: overrides.title,
    authors: overrides.authors ?? ['Autor Prueba'],
    authorDisplay: overrides.authorDisplay ?? 'Autor Prueba',
    series: overrides.series ?? null,
    seriesIndex: overrides.seriesIndex ?? null,
    seriesSource: overrides.series ? 'epub3' : null,
    description: overrides.description ?? '',
    publisher: overrides.publisher ?? '',
    date: overrides.date ?? '',
    isbn: overrides.isbn ?? '',
    language: overrides.language ?? 'es',
    cover: overrides.cover ?? null,
    warnings: overrides.warnings ?? [],
  };
}

async function createMinimalEpub(targetPath: string, title: string, author: string): Promise<void> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:test-${Date.now()}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>${author}</dc:creator>
    <dc:language>es</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`
  );
  zip.file('OEBPS/chapter1.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hola</p></body></html>');
  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  await fs.writeFile(targetPath, buf);
}

test('separa mezclas de El Señor de los Anillos y Harry Potter en bloques distintos ordenados por tomo automáticamente', () => {
  const lotr3 = makeMockBook({
    id: 'lotr-3',
    title: 'El retorno del rey',
    fileName: 'El Señor de los Anillos 03 - El retorno del rey.epub',
    authorDisplay: 'J. R. R. Tolkien',
    authors: ['J. R. R. Tolkien'],
  });
  const hp2 = makeMockBook({
    id: 'hp-2',
    title: 'Harry Potter 2 - La cámara secreta',
    fileName: 'Harry Potter 02 - La camara secreta.epub',
    authorDisplay: 'J. K. Rowling',
    authors: ['J. K. Rowling'],
  });
  const lotr1 = makeMockBook({
    id: 'lotr-1',
    title: 'La Comunidad del Anillo',
    fileName: 'El Señor de los Anillos 01 - La Comunidad del Anillo.epub',
    authorDisplay: 'J. R. R. Tolkien',
    authors: ['J. R. R. Tolkien'],
    series: 'El Señor de los Anillos',
    seriesIndex: '1',
  });
  const hp1 = makeMockBook({
    id: 'hp-1',
    title: 'La piedra filosofal [Harry Potter #1]',
    fileName: 'La piedra filosofal.epub',
    authorDisplay: 'J. K. Rowling',
    authors: ['J. K. Rowling'],
  });
  const lotr2 = makeMockBook({
    id: 'lotr-2',
    title: 'Las dos torres',
    fileName: 'El Señor de los Anillos 2 - Las dos torres.epub',
    authorDisplay: 'J. R. R. Tolkien',
    authors: ['J. R. R. Tolkien'],
  });
  const standalone = makeMockBook({
    id: 'indie-1',
    title: 'Pedro Páramo',
    fileName: 'Pedro Paramo - Juan Rulfo.epub',
    authorDisplay: 'Juan Rulfo',
    authors: ['Juan Rulfo'],
  });

  const mixed = [lotr3, hp2, lotr1, standalone, hp1, lotr2];
  const initialDrafts: Record<string, BookDraft> = {};
  for (const b of mixed) {
    initialDrafts[b.id] = createInitialDraft(b);
  }

  const organized = autoOrganizeBooksAndDrafts(mixed, initialDrafts);
  assert.equal(organized.sagaCount, 2);
  assert.equal(organized.draftsById['lotr-3'].series, 'El Señor de los Anillos');
  assert.equal(organized.draftsById['lotr-3'].seriesIndex, '3');
  assert.equal(organized.draftsById['hp-1'].series, 'Harry Potter');
  assert.equal(organized.draftsById['hp-1'].seriesIndex, '1');

  const blocks = groupAndOrderBooks(organized.orderedBooks, organized.draftsById);
  assert.equal(blocks.length, 3);

  assert.equal(blocks[0].kind, 'saga');
  assert.equal(blocks[0].title, 'El Señor de los Anillos');
  assert.deepEqual(
    blocks[0].books.map((b) => b.id),
    ['lotr-1', 'lotr-2', 'lotr-3']
  );
  assert.match(blocks[0].autoOrderedLabel, /Ordenado automáticamente/i);

  assert.equal(blocks[1].kind, 'saga');
  assert.equal(blocks[1].title, 'Harry Potter');
  assert.deepEqual(
    blocks[1].books.map((b) => b.id),
    ['hp-1', 'hp-2']
  );
  assert.match(blocks[1].autoOrderedLabel, /Ordenado automáticamente/i);

  assert.equal(blocks[2].kind, 'standalone');
  assert.deepEqual(
    blocks[2].books.map((b) => b.id),
    ['indie-1']
  );
});

test('SQLite persiste ajustes del vigilante de Descargas y el historial de Mi colección con modificaciones y fechas', () => {
  const db = new EpubPrepDatabase({
    dbPath: ':memory:',
    defaultBackupDir: '/tmp/backups',
    defaultDownloadsDir: '/tmp/downloads',
  });

  try {
    const initial = db.getSettings();
    assert.equal(initial.watchDownloadsEnabled, true);
    assert.equal(initial.watchDownloadsDir, '/tmp/downloads');
    assert.equal(initial.autoNormalizeDetected, true);

    const updated = db.saveSettings({
      watchDownloadsEnabled: false,
      watchDownloadsDir: '/tmp/custom-downloads',
      autoNormalizeDetected: false,
    });
    assert.equal(updated.watchDownloadsEnabled, false);
    assert.equal(updated.watchDownloadsDir, '/tmp/custom-downloads');
    assert.equal(updated.autoNormalizeDetected, false);

    const saved = db.addCollectionRecord({
      sourcePath: '/tmp/downloads/el-retorno.epub',
      outputFileName: 'J. R. R. Tolkien - El Señor de los Anillos 03 - El retorno del rey.epub',
      destinationPath: '\\\\192.168.31.13\\docker\\calibre-web-automated\\ingest\\J. R. R. Tolkien - El Señor de los Anillos 03 - El retorno del rey.epub',
      title: 'El retorno del rey',
      author: 'J. R. R. Tolkien',
      series: 'El Señor de los Anillos',
      seriesIndex: '3',
      isbn: '9788445073742',
      publisher: 'Minotauro',
      language: 'es',
      coverDataUrl: 'data:image/jpeg;base64,AAAA',
      modifiedAt: '2026-11-28T10:15:00.000Z',
      sentToNasAt: '2026-11-28T10:15:02.000Z',
      transferMode: 'copy',
      backupPath: '/tmp/backups/el-retorno.epub',
      sizeBytes: 420_000,
      modifications: [
        { field: 'Autor', before: 'Tolkien, J.R.R.', after: 'J. R. R. Tolkien' },
        { field: 'Portada', before: 'Sin portada', after: '1000 × 1500 (Apple Books)' },
      ],
    });

    assert.ok(saved.id > 0);
    assert.equal(saved.series, 'El Señor de los Anillos');
    assert.equal(saved.modifications.length, 2);
    assert.equal(saved.modifications[0].after, 'J. R. R. Tolkien');

    const listed = db.listCollectionRecords();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].coverDataUrl, 'data:image/jpeg;base64,AAAA');
    assert.equal(listed[0].sentToNasAt, '2026-11-28T10:15:02.000Z');

    assert.equal(db.deleteCollectionRecord(saved.id), true);
    assert.equal(db.listCollectionRecords().length, 0);
  } finally {
    db.close();
  }
});

test('DownloadsWatcher ignora archivos antiguos y detecta automáticamente nuevos .epub descargados una sola vez', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-watch-'));
  const oldEpub = path.join(tempDir, 'viejo.epub');
  const newEpub = path.join(tempDir, 'Harry Potter 1 - La piedra filosofal.epub');
  await createMinimalEpub(oldEpub, 'Libro Antiguo', 'Autor Antiguo');

  const detectedPayloads: WatcherDetectedPayload[] = [];
  const watcher = new DownloadsWatcher({
    enabled: true,
    dir: tempDir,
    pollIntervalMs: 150,
    stabilityCheckMs: 100,
    onDetected: (payload) => {
      detectedPayloads.push(payload);
    },
  });

  try {
    watcher.start();

    // Write a brand-new EPUB after watcher has started
    await createMinimalEpub(newEpub, 'La piedra filosofal', 'J. K. Rowling');

    const deadline = Date.now() + 5000;
    while (detectedPayloads.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
    }

    assert.equal(detectedPayloads.length, 1);
    assert.equal(detectedPayloads[0].books.length, 1);
    assert.equal(detectedPayloads[0].books[0].title, 'La piedra filosofal');
    assert.equal(detectedPayloads[0].books[0].fileName, path.basename(newEpub));
  } finally {
    watcher.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Los juegos del hambre sin series_index NUNCA inventa 1,2,3 alfabético, avisa "Orden sin confirmar", unifica mayúsculas y detecta duplicado entre bloques', () => {
  const amanecer = makeMockBook({
    id: 'hg-amanecer',
    title: 'Amanecer en la cosecha',
    fileName: 'Amanecer en la cosecha - Suzanne Collins.epub',
    authors: ['Suzanne Collins'],
    authorDisplay: 'Suzanne Collins',
    series: 'Los Juegos Del Hambre',
    seriesIndex: null,
    date: '2025-03-18',
    fileSizeBytes: 610_000,
  });
  const balada = makeMockBook({
    id: 'hg-balada',
    title: 'Balada de pájaros cantores y serpientes',
    fileName: 'Balada de pajaros cantores y serpientes - Suzanne Collins.epub',
    authors: ['Suzanne Collins'],
    authorDisplay: 'Suzanne Collins',
    series: 'Los juegos del hambre',
    seriesIndex: null,
    date: '2020-05-19',
    fileSizeBytes: 580_000,
  });
  const ljdhMain = makeMockBook({
    id: 'hg-1',
    title: 'Los juegos del hambre',
    fileName: 'Los juegos del hambre - Suzanne Collins.epub',
    authors: ['Suzanne Collins'],
    authorDisplay: 'Suzanne Collins',
    series: 'Los Juegos Del Hambre',
    seriesIndex: null,
    date: '2008-09-14',
    fileSizeBytes: 540_000,
    cover: {
      href: 'cover.jpg',
      mimeType: 'image/jpeg',
      width: 600,
      height: 900,
      sizeBytes: 95_000,
      sizeKb: 92.8,
      dataUrl: 'data:image/jpeg;base64,AAAA',
    },
  });
  const enLlamas = makeMockBook({
    id: 'hg-2',
    title: 'En llamas',
    fileName: 'En llamas - Suzanne Collins.epub',
    authors: ['Suzanne Collins'],
    authorDisplay: 'Suzanne Collins',
    series: 'Los juegos del hambre',
    seriesIndex: null,
    date: '2009-09-01',
    fileSizeBytes: 525_000,
  });
  const sinsajo = makeMockBook({
    id: 'hg-3',
    title: 'Sinsajo',
    fileName: 'Sinsajo - Suzanne Collins.epub',
    authors: ['Suzanne Collins'],
    authorDisplay: 'Suzanne Collins',
    series: 'Los juegos del hambre',
    seriesIndex: null,
    date: '2010-08-24',
    fileSizeBytes: 550_000,
  });
  // Duplicate copy in a completely different block ("Ditritos") without cover and smaller size
  const ljdhDuplicate = makeMockBook({
    id: 'hg-dup-ditritos',
    title: 'Los Juegos Del Hambre',
    fileName: 'Los Juegos Del Hambre [copia].epub',
    authors: ['Suzanne Collins'],
    authorDisplay: 'Suzanne Collins',
    series: 'Ditritos',
    seriesIndex: null,
    fileSizeBytes: 312_000,
    cover: null,
  });

  // Deliberately pass in non-alphabetical, unsorted order to prove alphabetical sorting NEVER happens
  const inputOrder = [sinsajo, amanecer, ljdhMain, balada, enLlamas, ljdhDuplicate];
  const drafts: Record<string, BookDraft> = {};
  for (const b of inputOrder) {
    drafts[b.id] = createInitialDraft(b);
  }

  const organized = autoOrganizeBooksAndDrafts(inputOrder, drafts);
  assert.equal(organized.sagaCount, 2);
  assert.equal(organized.unconfirmedSagaCount, 2);

  // 1. NEVER invent 1, 2, 3 alphabetically on unindexed books
  for (const id of ['hg-amanecer', 'hg-balada', 'hg-1', 'hg-2', 'hg-3']) {
    assert.equal(organized.draftsById[id].seriesIndex, '');
  }

  const blocks = groupAndOrderBooks(organized.orderedBooks, organized.draftsById);
  const hgBlock = blocks.find((b) => b.id === 'saga:los juegos del hambre');
  assert.ok(hgBlock, 'Debe existir el bloque unificado de Los juegos del hambre');

  // 2. Must NOT be marked "Ordenado automáticamente · Listo para revisión final"
  assert.equal(hgBlock.orderStatus, 'unconfirmed');
  assert.equal(hgBlock.isAutoOrdered, false);
  assert.equal(hgBlock.autoOrderedLabel, 'Orden sin confirmar — revisar índices');

  // 3. Must preserve original input order (NOT alphabetical Amanecer -> Balada -> En llamas -> Los juegos -> Sinsajo)
  assert.deepEqual(
    hgBlock.books.map((b) => b.id),
    ['hg-3', 'hg-amanecer', 'hg-1', 'hg-balada', 'hg-2']
  );

  // 4. Detects inconsistent capitalization ("Los Juegos Del Hambre" vs "Los juegos del hambre") and unifies cleanly
  assert.equal(hgBlock.hasInconsistentSeriesCasing, true);
  assert.equal(hgBlock.title, 'Los juegos del hambre');
  const unifiedDrafts = unifyBlockSeriesName(
    organized.draftsById,
    hgBlock.books.map((b) => b.id),
    hgBlock.title
  );
  for (const b of hgBlock.books) {
    assert.equal(unifiedDrafts[b.id].series, 'Los juegos del hambre');
  }

  // 5. Priority 3: Sorting by first publication year suggests 2008 -> 2009 -> 2010 -> 2020 -> 2025 without auto-confirming
  const byPubYearBlocks = groupAndOrderBooks(organized.orderedBooks, unifiedDrafts, {}, {
    [hgBlock.id]: 'publishYear',
  });
  const hgPubYearBlock = byPubYearBlocks.find((b) => b.id === hgBlock.id)!;
  assert.deepEqual(
    hgPubYearBlock.books.map((b) => b.id),
    ['hg-1', 'hg-2', 'hg-3', 'hg-balada', 'hg-amanecer']
  );
  assert.equal(hgPubYearBlock.orderStatus, 'publishYearSuggested');
  assert.equal(hgPubYearBlock.isAutoOrdered, false);
  assert.match(hgPubYearBlock.autoOrderedLabel, /Orden sin confirmar/i);

  // 6. Custom prequel renumbering in manual chronological order ("0.1, 0.5, 1, 2, 3") confirms the block
  const chronoIds = ['hg-balada', 'hg-amanecer', 'hg-1', 'hg-2', 'hg-3'];
  const renumberedDrafts = renumberBlockByCurrentOrder(chronoIds, unifiedDrafts, {
    customIndices: ['0.1', '0.5', '1', '2', '3'],
  });
  assert.equal(renumberedDrafts['hg-balada'].seriesIndex, '0.1');
  assert.equal(renumberedDrafts['hg-amanecer'].seriesIndex, '0.5');
  assert.equal(renumberedDrafts['hg-1'].seriesIndex, '1');
  assert.equal(renumberedDrafts['hg-2'].seriesIndex, '2');
  assert.equal(renumberedDrafts['hg-3'].seriesIndex, '3');

  const confirmedBlocks = groupAndOrderBooks(organized.orderedBooks, renumberedDrafts);
  const hgConfirmed = confirmedBlocks.find((b) => b.id === hgBlock.id)!;
  assert.equal(hgConfirmed.orderStatus, 'confirmed');
  assert.equal(hgConfirmed.autoOrderedLabel, 'Ordenado automáticamente · Listo para revisión final');
  assert.deepEqual(
    hgConfirmed.books.map((b) => b.id),
    ['hg-balada', 'hg-amanecer', 'hg-1', 'hg-2', 'hg-3']
  );

  // 7. Global cross-block duplicate detection flags BOTH copies of "Los juegos del hambre" (Ditritos vs Los juegos del hambre)
  const duplicates = detectDuplicateBooks(organized.orderedBooks, unifiedDrafts);
  assert.ok(duplicates['hg-1'], 'Debe marcar la copia principal como posible duplicado');
  assert.ok(duplicates['hg-dup-ditritos'], 'Debe marcar la copia en Ditritos como posible duplicado');
  assert.equal(duplicates['hg-1'].coverSummary, '600 × 900');
  assert.equal(duplicates['hg-dup-ditritos'].coverSummary, 'Sin portada');
  assert.deepEqual(duplicates['hg-1'].otherBlocks, ['Ditritos']);
  assert.deepEqual(duplicates['hg-dup-ditritos'].otherBlocks, ['Los juegos del hambre']);
  assert.equal(duplicates['hg-2'], undefined);
});

test('Wikidata (P179 + P1545) y Open Library (first_publish_year) resuelven orden real de saga con prioridad jerárquica', async () => {
  const mockWikidataFetch: FetchLike = async (url) => {
    if (url.includes('action=wbsearchentities')) {
      return new Response(
        JSON.stringify({
          search: [
            {
              id: 'Q217229',
              label: 'En llamas',
              description: 'novela de Suzanne Collins',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('action=wbgetentities') && url.includes('ids=Q217229')) {
      return new Response(
        JSON.stringify({
          entities: {
            Q217229: {
              id: 'Q217229',
              labels: { es: { value: 'En llamas' } },
              descriptions: { es: { value: 'novela de ciencia ficción de Suzanne Collins' } },
              claims: {
                P31: [{ mainsnak: { datavalue: { value: { id: 'Q7725634' } } } }],
                P50: [{ mainsnak: { datavalue: { value: { id: 'Q228624' } } } }],
                P179: [
                  {
                    mainsnak: { datavalue: { value: { id: 'Q11679' } } },
                    qualifiers: {
                      P1545: [{ datavalue: { value: '2' } }],
                    },
                  },
                ],
                P577: [{ mainsnak: { datavalue: { value: { time: '+2009-09-01T00:00:00Z' } } } }],
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Referenced labels for P179 (series) and P50 (author)
    if (url.includes('action=wbgetentities')) {
      return new Response(
        JSON.stringify({
          entities: {
            Q11679: { id: 'Q11679', labels: { es: { value: 'Los juegos del hambre' } } },
            Q228624: { id: 'Q228624', labels: { es: { value: 'Suzanne Collins' } } },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('{}', { status: 404 });
  };

  const wdRes = await searchWikidata(
    { title: 'En llamas', author: 'Suzanne Collins' },
    { fetchFn: mockWikidataFetch, timeoutMs: 3000 }
  );

  assert.equal(wdRes.status.ok, true);
  assert.equal(wdRes.matches.length, 1);
  assert.equal(wdRes.matches[0].series, 'Los juegos del hambre');
  assert.equal(wdRes.matches[0].seriesIndex, '2');
  assert.equal(wdRes.matches[0].firstPublishYear, 2009);

  const bookWithoutIndex = makeMockBook({
    id: 'hg-wd-2',
    title: 'En llamas',
    fileName: 'En llamas - Suzanne Collins.epub',
    authors: ['Suzanne Collins'],
    authorDisplay: 'Suzanne Collins',
    series: null,
    seriesIndex: null,
  });

  const proposal: BookNormalizationProposal = buildBookNormalizationProposal(bookWithoutIndex, {
    providerMatches: [
      ...wdRes.matches,
      {
        provider: 'openLibrary',
        title: 'En llamas',
        authors: ['Suzanne Collins'],
        description: '',
        publisher: 'Molino',
        date: '2009',
        firstPublishYear: 2009,
        isbn: '9788427202139',
        language: 'es',
        categories: [],
        coverUrl: null,
        coverWidth: null,
        coverHeight: null,
        score: 80,
      },
    ],
  });

  assert.equal(proposal.detectedSeries, 'Los juegos del hambre');
  assert.equal(proposal.detectedSeriesIndex, '2');
  assert.equal(proposal.seriesOrderSource, 'wikidata');
  assert.equal(proposal.firstPublishYear, 2009);
  const indexSuggestion = proposal.suggestions.find((s) => s.field === 'seriesIndex');
  assert.equal(indexSuggestion?.proposedValue, '2');
  assert.equal(indexSuggestion?.source, 'wikidata');
});

