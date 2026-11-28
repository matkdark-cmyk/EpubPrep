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
