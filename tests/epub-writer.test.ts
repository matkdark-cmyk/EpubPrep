import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import sharp from 'sharp';
import { readEpubFile } from '../electron/epub/reader.ts';
import {
  buildSafeOutputFileName,
  createSafeBackup,
  exportApprovedBatch,
  processAndExportSingleBook,
  verifyMimetypeFirstAndStored,
} from '../electron/epub/writer.ts';
import type { AppSettings, BookDraft, ExportProgressEvent } from '../src/types/epub.ts';

async function createSampleImage(width: number, height: number, format: 'png' | 'jpeg'): Promise<Buffer> {
  const img = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: format === 'png' ? { r: 31, g: 78, b: 67 } : { r: 120, g: 53, b: 15 },
    },
  });
  return format === 'png' ? img.png().toBuffer() : img.jpeg({ quality: 85 }).toBuffer();
}

async function createTestEpubOnDisk(filePath: string): Promise<void> {
  const oldCoverPng = await createSampleImage(400, 600, 'png');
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
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier id="BookId">urn:uuid:12345678-1234-1234-1234-1234567890ab</dc:identifier>
    <dc:title>El despertar [Club Astarea 02]</dc:title>
    <dc:creator>L.M. Montgomery</dc:creator>
    <dc:language>es</dc:language>
    <meta name="calibre:series" content="Serie Vieja Duplicada" />
    <meta name="calibre:series_index" content="99" />
    <meta property="belongs-to-collection" id="old-col">Otra Serie Vieja</meta>
    <meta refines="#old-col" property="collection-type">series</meta>
    <meta refines="#old-col" property="group-position">88</meta>
    <meta name="cover" content="cover-image-item" />
  </metadata>
  <manifest>
    <item id="cover-image-item" href="images/cover.png" media-type="image/png" properties="cover-image" />
    <item id="cover-page" href="text/cover.xhtml" media-type="application/xhtml+xml" />
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml" />
  </manifest>
  <spine>
    <itemref idref="cover-page" />
    <itemref idref="ch1" />
  </spine>
</package>`
  );
  zip.file('OEBPS/images/cover.png', oldCoverPng);
  zip.file(
    'OEBPS/text/cover.xhtml',
    '<html><body><img src="../images/cover.png" alt="Portada"/></body></html>'
  );
  zip.file('OEBPS/text/ch1.xhtml', '<html><body><p>Capítulo 1 intacto.</p></body></html>');

  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  await fs.writeFile(filePath, buf);
}

test('ciclo completo: respalda, inyecta EPUB 2 + EPUB 3 sin duplicados, optimiza portada con sharp, valida mimetype STORE y copia verificada al destino', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-writer-'));
  try {
    const sourceDir = path.join(root, 'origen');
    const backupDir = path.join(root, 'respaldos');
    const nasDir = path.join(root, 'nas-ingest');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.mkdir(nasDir, { recursive: true });

    const sourceEpub = path.join(sourceDir, 'libro-original.epub');
    await createTestEpubOnDisk(sourceEpub);
    const originalBytes = await fs.readFile(sourceEpub);

    // High-res 2400x3600 PNG cover to verify proportional resize to max 1200x1800 JPEG
    const bigCoverPath = path.join(root, 'portada-hd.png');
    await fs.writeFile(bigCoverPath, await createSampleImage(2400, 3600, 'png'));

    const book = await readEpubFile(sourceEpub);
    const draft: BookDraft = {
      bookId: book.id,
      title: 'El despertar: edición especial?',
      author: 'Lucy Maud Montgomery',
      series: 'Club Astarea',
      seriesIndex: '2',
      description: 'Una sinopsis en español completamente verificada.',
      publisher: 'Editorial Clásica',
      date: '2024-03-10',
      isbn: '9788412345678',
      language: 'es',
      selectedCover: {
        source: 'local',
        label: 'Imagen local (portada-hd.png)',
        previewUrl: '',
        localPath: bigCoverPath,
        width: 2400,
        height: 3600,
      },
      approved: true,
    };

    const settings: AppSettings = {
      nasIngestPath: nasDir,
      backupDir,
      transferMode: 'copy',
      renameTemplate: '{author} - {series_part}{title}.epub',
      preferredLanguage: 'es',
      theme: 'light',
      watchDownloadsEnabled: false,
      watchDownloadsDir: '',
      autoNormalizeDetected: false,
    };

    const stages: string[] = [];
    const result = await processAndExportSingleBook(
      { book, draft },
      {
        settings,
        onStage: (stage) => stages.push(stage),
      }
    );

    assert.equal(result.ok, true, result.error);
    assert.deepEqual(stages, ['backup', 'packaging', 'validating', 'transferring', 'done']);
    assert.equal(
      result.outputFileName,
      'Lucy Maud Montgomery - Club Astarea 02 - El despertar edición especial.epub'
    );
    assert.ok(result.backupPath);
    assert.ok(result.destinationPath);

    // 1. Original file untouched & backup exact byte copy
    const sourceAfter = await fs.readFile(sourceEpub);
    const backupBytes = await fs.readFile(result.backupPath);
    assert.deepEqual(sourceAfter, originalBytes);
    assert.deepEqual(backupBytes, originalBytes);

    // Second backup of same filename must never overwrite existing backup
    const secondBackup = await createSafeBackup(sourceEpub, backupDir);
    assert.notEqual(secondBackup, result.backupPath);

    // 2. Verify exported EPUB binary mimetype is FIRST entry and UNCOMPRESSED (STORE=0)
    const exportedBytes = await fs.readFile(result.destinationPath);
    assert.equal(exportedBytes.byteLength, result.sizeBytes);
    verifyMimetypeFirstAndStored(exportedBytes);

    // 3. Re-read exported EPUB with reader.ts to confirm all metadata & sharp JPEG cover
    const reloaded = await readEpubFile(result.destinationPath);
    assert.equal(reloaded.title, 'El despertar: edición especial?');
    assert.equal(reloaded.authorDisplay, 'Lucy Maud Montgomery');
    assert.equal(reloaded.series, 'Club Astarea');
    assert.equal(reloaded.seriesIndex, '2');
    assert.equal(reloaded.seriesSource, 'both');
    assert.equal(reloaded.description, 'Una sinopsis en español completamente verificada.');
    assert.equal(reloaded.publisher, 'Editorial Clásica');
    assert.equal(reloaded.date, '2024-03-10');
    assert.equal(reloaded.isbn, '9788412345678');
    assert.equal(reloaded.language, 'es');
    assert.ok(reloaded.cover);
    assert.equal(reloaded.cover.mimeType, 'image/jpeg');
    assert.equal(reloaded.cover.width, 1200);
    assert.equal(reloaded.cover.height, 1800);

    // 4. Confirm old duplicate series tags were purged, spine intact, and cover.xhtml updated to .jpg
    const outZip = await JSZip.loadAsync(exportedBytes);
    const outOpf = await outZip.file('OEBPS/content.opf')!.async('string');
    assert.equal(outOpf.includes('Serie Vieja Duplicada'), false);
    assert.equal(outOpf.includes('Otra Serie Vieja'), false);
    assert.equal(outOpf.includes('calibre:series'), true);
    assert.equal(outOpf.includes('belongs-to-collection'), true);
    assert.equal(outOpf.includes('group-position'), true);
    assert.equal(outOpf.includes('<itemref idref="ch1" />'), true);

    const coverXhtml = await outZip.file('OEBPS/text/cover.xhtml')!.async('string');
    assert.equal(coverXhtml.includes('cover.jpg'), true);
    const ch1 = await outZip.file('OEBPS/text/ch1.xhtml')!.async('string');
    assert.equal(ch1.includes('Capítulo 1 intacto.'), true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('modo move elimina el origen solo tras respaldar y verificar destino, y la tanda aísla fallos por archivo', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-batch-'));
  try {
    const sourceDir = path.join(root, 'origen');
    const backupDir = path.join(root, 'respaldos');
    const nasDir = path.join(root, 'nas-ingest');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.mkdir(nasDir, { recursive: true });

    const validPath = path.join(sourceDir, 'valido.epub');
    await createTestEpubOnDisk(validPath);
    const validBook = await readEpubFile(validPath);

    const missingBook = {
      ...validBook,
      id: 'missing-id',
      filePath: path.join(sourceDir, 'no-existe.epub'),
      fileName: 'no-existe.epub',
    };

    const standaloneDraft: BookDraft = {
      bookId: validBook.id,
      title: 'Dune',
      author: 'Frank Herbert',
      series: '',
      seriesIndex: '',
      description: 'Arrakis es un planeta desértico.',
      publisher: 'Debolsillo',
      date: '2021',
      isbn: '',
      language: 'es',
      selectedCover: null,
      approved: true,
    };

    assert.equal(
      buildSafeOutputFileName('{author} - {series_part}{title}.epub', standaloneDraft),
      'Frank Herbert - Dune.epub'
    );

    const events: ExportProgressEvent[] = [];
    const summary = await exportApprovedBatch(
      [
        { book: validBook, draft: standaloneDraft },
        { book: missingBook, draft: { ...standaloneDraft, bookId: missingBook.id } },
      ],
      {
        settings: {
          nasIngestPath: nasDir,
          backupDir,
          transferMode: 'move',
          renameTemplate: '{author} - {series_part}{title}.epub',
          preferredLanguage: 'es',
          theme: 'light',
          watchDownloadsEnabled: false,
          watchDownloadsDir: '',
          autoNormalizeDetected: false,
        },
        onProgress: (ev) => events.push(ev),
      }
    );

    assert.equal(summary.total, 2);
    assert.equal(summary.succeeded, 1);
    assert.equal(summary.failed, 1);
    assert.ok(events.length >= 5);

    const okRes = summary.results[0];
    const errRes = summary.results[1];
    assert.equal(okRes.ok, true);
    assert.equal(okRes.removedSource, true);
    assert.equal(errRes.ok, false);

    // Original moved file removed, backup preserved, destination verified with series cleared
    await assert.rejects(() => fs.access(validPath));
    assert.ok(okRes.backupPath);
    await fs.access(okRes.backupPath);
    assert.ok(okRes.destinationPath);
    const reloaded = await readEpubFile(okRes.destinationPath);
    assert.equal(reloaded.series, null);
    assert.equal(reloaded.title, 'Dune');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('PROMPT 9A: sanitización total de content.opf (0 rastros calibre:14/kobo/uuid/refines huérfanos, BookId urn:uuid regenerado, serie dual + calibre:title_sort + file-as y rescate de sinopsis en español desde Text/sinopsis.xhtml)', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-prompt9a-'));
  try {
    const sourceDir = path.join(root, 'origen');
    const backupDir = path.join(root, 'respaldos');
    const nasDir = path.join(root, 'nas-ingest');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.mkdir(nasDir, { recursive: true });

    const coverJpg = await createSampleImage(1000, 1500, 'jpeg');
    const mapImage = await createSampleImage(300, 300, 'png');
    const oldUuid = '11111111-2222-3333-4444-555555555555';
    const duplicateUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    const dirtyZip = new JSZip();
    dirtyZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    dirtyZip.file(
      'META-INF/container.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
    );
    dirtyZip.file(
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uuid_id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" xmlns:calibre="http://calibre.kovidgoyal.net/2009/metadata">
    <dc:identifier id="BookId">urn:uuid:${oldUuid}</dc:identifier>
    <dc:identifier id="uuid_id" opf:scheme="uuid">urn:uuid:${duplicateUuid}</dc:identifier>
    <dc:identifier opf:scheme="calibre" id="calibre_id">calibre:14</dc:identifier>
    <dc:identifier opf:scheme="KOBO">kobo:9988776655</dc:identifier>
    <dc:identifier opf:scheme="GOOGLE">google:xyz123456</dc:identifier>
    <dc:identifier opf:scheme="AMAZON">amazon:B00FAKE123</dc:identifier>
    <dc:identifier opf:scheme="GOODREADS">goodreads:44556677</dc:identifier>
    <dc:identifier opf:scheme="MOBI-ASIN">mobi-asin:B00MOBI999</dc:identifier>
    <dc:title id="dirty-title">El camino de los reyes [El Archivo de las Tormentas 01]</dc:title>
    <meta refines="#dirty-title" property="title-type">main</meta>
    <meta refines="#dirty-title" property="file-as">Camino de los reyes, El</meta>
    <dc:creator id="dirty-author" opf:role="aut" opf:file-as="Sanderson, Brandon">Brandon Sanderson</dc:creator>
    <dc:contributor opf:role="bkp" id="bkp-calibre">calibre (7.6.0) [https://calibre-ebook.com]</dc:contributor>
    <meta refines="#bkp-calibre" property="role">bkp</meta>
    <meta refines="#orphaned-ghost-id" property="role" scheme="marc:relators">aut</meta>
    <dc:language>es</dc:language>
    <dc:description>&lt;p&gt;In a world of stone and storms, ancient tempests sweep across the rocky landscape while knights fight for survival and power in an epic English blurb.&lt;/p&gt;</dc:description>
    <meta name="calibre:timestamp" content="2020-05-14T18:22:11+00:00" />
    <meta name="calibre:series" content="Saga Sucia Vieja" />
    <meta name="calibre:series_index" content="99.0" />
    <meta name="calibre:title_sort" content="Orden Sucio Viejo" />
    <meta name="calibre:author_link_map" content="{&quot;Brandon Sanderson&quot;: &quot;&quot;}" />
    <meta property="belongs-to-collection" id="old-col">Colección Sucia Vieja</meta>
    <meta refines="#old-col" property="collection-type">series</meta>
    <meta refines="#old-col" property="group-position">88</meta>
    <meta name="cover" content="cover-img" />
  </metadata>
  <manifest>
    <item id="cover-img" href="Images/cover.jpg" media-type="image/jpeg" properties="cover-image" />
    <item id="map-img" href="Images/map.png" media-type="image/png" />
    <item id="css-main" href="Styles/stylesheet.css" media-type="text/css" />
    <item id="sinopsis-page" href="Text/sinopsis.xhtml" media-type="application/xhtml+xml" />
    <item id="ch1-page" href="Text/capitulo01.xhtml" media-type="application/xhtml+xml" />
  </manifest>
  <spine>
    <itemref idref="sinopsis-page" />
    <itemref idref="ch1-page" />
  </spine>
  <guide>
    <reference type="cover" title="Portada" href="Images/cover.jpg" />
    <reference type="text" title="Inicio" href="Text/capitulo01.xhtml" />
  </guide>
</package>`
    );

    const spanishInternalSynopsis =
      'En Roshar, un mundo de piedra y tormentas, extrañas tempestades de increíble potencia barren el rocoso territorio de tal manera que han dado forma a una nueva civilización.\n\nHan pasado siglos desde la caída de los diez órdenes consagrados conocidos como los Caballeros Radiantes, pero sus espadas y armaduras místicas permanecen.';

    dirtyZip.file(
      'OEBPS/Text/sinopsis.xhtml',
      `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>Sinopsis</title>
  <link href="../Styles/stylesheet.css" rel="stylesheet" type="text/css" />
</head>
<body>
  <h1 class="sinopsis-header">Sinopsis</h1>
  <p>En Roshar, un mundo de piedra y tormentas, extrañas tempestades de increíble potencia barren el rocoso territorio de tal manera que han dado forma a una nueva civilización.</p>
  <p>Han pasado siglos desde la caída de los diez órdenes consagrados conocidos como los Caballeros Radiantes, pero sus espadas y armaduras místicas permanecen.</p>
</body>
</html>`
    );
    dirtyZip.file(
      'OEBPS/Text/capitulo01.xhtml',
      '<html><body><p>Szeth-hijo-hijo-Vallano, Sinverdad de Shinovar, vestía de blanco el día que iba a matar a un rey.</p></body></html>'
    );
    dirtyZip.file('OEBPS/Styles/stylesheet.css', 'body { font-family: serif; margin: 0; }');
    dirtyZip.file('OEBPS/Images/cover.jpg', coverJpg);
    dirtyZip.file('OEBPS/Images/map.png', mapImage);

    const dirtyEpubPath = path.join(sourceDir, 'camino-sucio.epub');
    await fs.writeFile(dirtyEpubPath, await dirtyZip.generateAsync({ type: 'nodebuffer' }));

    // 1. Verify readEpubFile automatically rejects the English dc:description on a Spanish book and rescues Text/sinopsis.xhtml
    const loadedBook = await readEpubFile(dirtyEpubPath);
    assert.equal(loadedBook.description, spanishInternalSynopsis);
    assert.equal(loadedBook.isbn, ''); // kobo:9988776655 must not be mistaken for an ISBN

    // 2. Export even if draft.description accidentally still carries the English blurb
    const draft: BookDraft = {
      bookId: loadedBook.id,
      title: 'El camino de los reyes',
      author: 'Brandon Sanderson',
      series: 'El Archivo de las Tormentas',
      seriesIndex: '1',
      description:
        'In a world of stone and storms, ancient tempests sweep across the rocky landscape while knights fight for survival and power in an epic English blurb.',
      publisher: 'Nova',
      date: '2010',
      isbn: '9788466657662',
      language: 'es',
      selectedCover: null,
      approved: true,
    };

    const settings: AppSettings = {
      nasIngestPath: nasDir,
      backupDir,
      transferMode: 'copy',
      renameTemplate: '{author} - {series_part}{title}.epub',
      preferredLanguage: 'es',
      theme: 'light',
      watchDownloadsEnabled: false,
      watchDownloadsDir: '',
      autoNormalizeDetected: false,
    };

    const exportRes = await processAndExportSingleBook({ book: loadedBook, draft }, { settings });
    assert.equal(exportRes.ok, true, exportRes.error);
    assert.ok(exportRes.destinationPath);

    const outBuffer = await fs.readFile(exportRes.destinationPath);
    const outZip = await JSZip.loadAsync(outBuffer);
    const outOpf = await outZip.file('OEBPS/content.opf')!.async('string');

    // 3. Verify 0 old Calibre / external / orphaned traces in content.opf
    assert.equal(outOpf.includes('calibre:14'), false);
    assert.equal(outOpf.includes('calibre_id'), false);
    assert.equal(outOpf.includes('uuid_id'), false);
    assert.equal(outOpf.includes(oldUuid), false);
    assert.equal(outOpf.includes(duplicateUuid), false);
    assert.equal(outOpf.includes('kobo:'), false);
    assert.equal(outOpf.includes('google:'), false);
    assert.equal(outOpf.includes('amazon:'), false);
    assert.equal(outOpf.includes('goodreads:'), false);
    assert.equal(outOpf.includes('mobi-asin:'), false);
    assert.equal(outOpf.includes('calibre:timestamp'), false);
    assert.equal(outOpf.includes('calibre:author_link_map'), false);
    assert.equal(outOpf.includes('calibre-ebook.com'), false);
    assert.equal(outOpf.includes('bkp-calibre'), false);
    assert.equal(outOpf.includes('orphaned-ghost-id'), false);
    assert.equal(outOpf.includes('Saga Sucia Vieja'), false);
    assert.equal(outOpf.includes('Colección Sucia Vieja'), false);
    assert.equal(outOpf.includes('Orden Sucio Viejo'), false);
    assert.equal(outOpf.includes('dirty-title'), false);

    // 4. Verify fresh urn:uuid in BookId and package unique-identifier="BookId"
    assert.match(outOpf, /<package\b[^>]*\bunique-identifier="BookId"/);
    const bookIdMatch = outOpf.match(
      /<dc:identifier id="BookId">urn:uuid:([0-9a-f-]{36})<\/dc:identifier>/i
    );
    assert.ok(bookIdMatch, 'Debe generar un urn:uuid limpio en BookId');
    assert.notEqual(bookIdMatch[1], oldUuid);
    assert.notEqual(bookIdMatch[1], duplicateUuid);

    // 5. Verify dual series (EPUB 2 + EPUB 3) + deterministic calibre:title_sort & #epubprep-title file-as with 2-digit index (01)
    assert.equal(
      outOpf.includes('<dc:title id="epubprep-title">El camino de los reyes</dc:title>'),
      true
    );
    assert.equal(
      outOpf.includes(
        '<meta name="calibre:title_sort" content="El Archivo de las Tormentas 01 - El camino de los reyes" />'
      ),
      true
    );
    assert.equal(
      outOpf.includes(
        '<meta refines="#epubprep-title" property="file-as">El Archivo de las Tormentas 01 - El camino de los reyes</meta>'
      ),
      true
    );
    assert.equal(
      outOpf.includes('<meta name="calibre:series" content="El Archivo de las Tormentas" />'),
      true
    );
    assert.equal(outOpf.includes('<meta name="calibre:series_index" content="1" />'), true);
    assert.equal(
      outOpf.includes(
        '<meta property="belongs-to-collection" id="series-id">El Archivo de las Tormentas</meta>'
      ),
      true
    );
    assert.equal(
      outOpf.includes('<meta refines="#series-id" property="collection-type">series</meta>'),
      true
    );
    assert.equal(
      outOpf.includes('<meta refines="#series-id" property="group-position">1</meta>'),
      true
    );

    // 6. Verify rescued Spanish synopsis in exported EPUB and intact manifest, spine, guide, Text/*, Styles/*, Images/*, and cover
    const reloaded = await readEpubFile(exportRes.destinationPath);
    assert.equal(reloaded.description, spanishInternalSynopsis);
    assert.equal(reloaded.series, 'El Archivo de las Tormentas');
    assert.equal(reloaded.seriesIndex, '1');
    assert.equal(reloaded.seriesSource, 'both');
    assert.ok(reloaded.cover);
    assert.equal(reloaded.cover.width, 1000);
    assert.equal(reloaded.cover.height, 1500);

    assert.equal(outOpf.includes('<guide>'), true);
    assert.equal(outOpf.includes('<itemref idref="ch1-page" />'), true);
    assert.ok(outZip.file('OEBPS/Text/capitulo01.xhtml'));
    assert.ok(outZip.file('OEBPS/Text/sinopsis.xhtml'));
    assert.ok(outZip.file('OEBPS/Styles/stylesheet.css'));
    assert.ok(outZip.file('OEBPS/Images/map.png'));
    assert.ok(outZip.file('OEBPS/Images/cover.jpg'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
