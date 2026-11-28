import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { EpubPrepDatabase } from '../electron/db/sqlite.ts';
import { DownloadsWatcher } from '../electron/watcher/downloadsWatcher.ts';
import { createInitialDraft } from '../src/lib/reviewHelpers.ts';
import {
  autoOrganizeBooksAndDrafts,
  groupAndOrderBooks,
} from '../src/lib/seriesGrouping.ts';
import type { BookDraft, EpubBook, WatcherDetectedPayload } from '../src/types/epub.ts';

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
    description: '',
    publisher: '',
    date: '',
    isbn: '',
    language: 'es',
    cover: null,
    warnings: [],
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
