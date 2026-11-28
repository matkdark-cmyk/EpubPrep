import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import sharp from 'sharp';
import { parseEpubBuffer, readEpubFile, scanEpubPaths } from '../electron/epub/reader.ts';

async function createSampleImage(width: number, height: number, format: 'jpeg' | 'png'): Promise<Buffer> {
  const img = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: format === 'jpeg' ? { r: 30, g: 64, b: 175 } : { r: 15, g: 118, b: 110 },
    },
  });
  return format === 'jpeg' ? img.jpeg({ quality: 85 }).toBuffer() : img.png().toBuffer();
}

async function buildEpubBuffer(options: {
  opfPath?: string;
  opfXml: string;
  cover?: { path: string; data: Buffer };
}): Promise<Buffer> {
  const opfPath = options.opfPath ?? 'OEBPS/content.opf';
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );
  zip.file(opfPath, options.opfXml);
  if (options.cover) {
    zip.file(options.cover.path, options.cover.data);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('lee un EPUB 2 con calibre:series, metadatos completos y portada JPEG con dimensiones reales', async () => {
  const coverBytes = await createSampleImage(600, 900, 'jpeg');
  const opfXml = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>El nombre del viento</dc:title>
    <dc:creator opf:role="aut">Patrick Rothfuss</dc:creator>
    <dc:description>&lt;p&gt;Viajé, amé, perdí, confié y me traicionaron.&lt;/p&gt;</dc:description>
    <dc:publisher>Plaza &amp; Janés</dc:publisher>
    <dc:date opf:event="publication">2009-05-27</dc:date>
    <dc:identifier opf:scheme="ISBN">9788401337208</dc:identifier>
    <dc:language>es</dc:language>
    <meta name="calibre:series" content="Crónica del Asesino de Reyes" />
    <meta name="calibre:series_index" content="1" />
    <meta name="cover" content="cover-img" />
  </metadata>
  <manifest>
    <item id="cover-img" href="images/portada.jpg" media-type="image/jpeg" />
  </manifest>
  <spine />
</package>`;

  const buffer = await buildEpubBuffer({
    opfXml,
    cover: { path: 'OEBPS/images/portada.jpg', data: coverBytes },
  });

  const book = await parseEpubBuffer(buffer, {
    filePath: '/libros/el-nombre-del-viento.epub',
    fileName: 'el-nombre-del-viento.epub',
  });

  assert.equal(book.title, 'El nombre del viento');
  assert.deepEqual(book.authors, ['Patrick Rothfuss']);
  assert.equal(book.authorDisplay, 'Patrick Rothfuss');
  assert.equal(book.series, 'Crónica del Asesino de Reyes');
  assert.equal(book.seriesIndex, '1');
  assert.equal(book.seriesSource, 'epub2');
  assert.equal(book.description, 'Viajé, amé, perdí, confié y me traicionaron.');
  assert.equal(book.publisher, 'Plaza & Janés');
  assert.equal(book.date, '2009-05-27');
  assert.equal(book.isbn, '9788401337208');
  assert.equal(book.language, 'es');
  assert.ok(book.cover, 'Debe extraer la portada');
  assert.equal(book.cover.mimeType, 'image/jpeg');
  assert.equal(book.cover.width, 600);
  assert.equal(book.cover.height, 900);
  assert.ok(book.cover.sizeKb > 0);
  assert.ok(book.cover.dataUrl.startsWith('data:image/jpeg;base64,'));
});

test('lee un EPUB 3 con belongs-to-collection, group-position, roles refinados y portada PNG', async () => {
  const coverBytes = await createSampleImage(800, 1200, 'png');
  const opfXml = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title id="t1">El imperio final</dc:title>
    <meta refines="#t1" property="title-type">main</meta>
    <dc:title id="t2">Nacidos de la bruma</dc:title>
    <meta refines="#t2" property="title-type">subtitle</meta>
    <dc:creator id="c1">Brandon Sanderson</dc:creator>
    <meta refines="#c1" property="role">aut</meta>
    <dc:creator id="c2">Rafael Marín</dc:creator>
    <meta refines="#c2" property="role">trl</meta>
    <dc:language>es-ES</dc:language>
    <dc:publisher>Nova</dc:publisher>
    <dc:date>2016-01-15</dc:date>
    <dc:identifier id="uid">urn:isbn:9788466658898</dc:identifier>
    <dc:description>Durante mil años han caído cenizas del cielo.</dc:description>
    <meta property="belongs-to-collection" id="col1">Nacidos de la Bruma</meta>
    <meta refines="#col1" property="collection-type">series</meta>
    <meta refines="#col1" property="group-position">1</meta>
  </metadata>
  <manifest>
    <item id="img-cover" href="cover.png" media-type="image/png" properties="cover-image" />
  </manifest>
  <spine />
</package>`;

  const buffer = await buildEpubBuffer({
    opfPath: 'EPUB/package.opf',
    opfXml,
    cover: { path: 'EPUB/cover.png', data: coverBytes },
  });

  const book = await parseEpubBuffer(buffer, {
    filePath: '/libros/el-imperio-final.epub',
  });

  assert.equal(book.epubVersion, '3.0');
  assert.equal(book.title, 'El imperio final');
  assert.deepEqual(book.authors, ['Brandon Sanderson']);
  assert.equal(book.series, 'Nacidos de la Bruma');
  assert.equal(book.seriesIndex, '1');
  assert.equal(book.seriesSource, 'epub3');
  assert.equal(book.isbn, '9788466658898');
  assert.equal(book.language, 'es-ES');
  assert.ok(book.cover);
  assert.equal(book.cover.mimeType, 'image/png');
  assert.equal(book.cover.width, 800);
  assert.equal(book.cover.height, 1200);
});

test('maneja sin caídas un EPUB con metadatos incompletos y sin portada', async () => {
  const opfXml = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:language>es</dc:language>
  </metadata>
  <manifest />
  <spine />
</package>`;

  const buffer = await buildEpubBuffer({ opfXml });
  const book = await parseEpubBuffer(buffer, {
    filePath: '/libros/incompleto.epub',
  });

  assert.equal(book.title, '');
  assert.deepEqual(book.authors, []);
  assert.equal(book.series, null);
  assert.equal(book.seriesIndex, null);
  assert.equal(book.cover, null);
  assert.ok(book.warnings.length >= 2);
});

test('escanea recursivamente carpetas y aísla archivos EPUB dañados sin detener la tanda', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-test-'));
  try {
    const nestedDir = path.join(tempRoot, 'Saga', 'Subcarpeta');
    await fs.mkdir(nestedDir, { recursive: true });

    const coverBytes = await createSampleImage(500, 750, 'jpeg');
    const validOpf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>El pozo de la ascensión</dc:title>
    <dc:creator>Brandon Sanderson</dc:creator>
    <dc:language>es</dc:language>
    <meta name="calibre:series" content="Nacidos de la Bruma" />
    <meta name="calibre:series_index" content="2" />
    <meta property="belongs-to-collection" id="c1">Nacidos de la Bruma</meta>
    <meta refines="#c1" property="collection-type">series</meta>
    <meta refines="#c1" property="group-position">2</meta>
  </metadata>
  <manifest>
    <item id="cov" href="cover.jpg" media-type="image/jpeg" properties="cover-image" />
  </manifest>
  <spine />
</package>`;

    const validPath = path.join(nestedDir, 'pozo.epub');
    const corruptPath = path.join(tempRoot, 'dañado.epub');
    const ignoredTxt = path.join(tempRoot, 'notas.txt');

    await fs.writeFile(
      validPath,
      await buildEpubBuffer({
        opfXml: validOpf,
        cover: { path: 'OEBPS/cover.jpg', data: coverBytes },
      })
    );
    await fs.writeFile(corruptPath, Buffer.from('esto no es un archivo zip ni epub'));
    await fs.writeFile(ignoredTxt, 'archivo ignorado');

    const singleRead = await readEpubFile(validPath);
    assert.equal(singleRead.seriesSource, 'both');
    assert.equal(singleRead.cover?.width, 500);
    assert.equal(singleRead.cover?.height, 750);

    const scanResult = await scanEpubPaths([tempRoot]);
    assert.equal(scanResult.totalFound, 2);
    assert.equal(scanResult.books.length, 1);
    assert.equal(scanResult.errors.length, 1);
    assert.equal(scanResult.books[0].title, 'El pozo de la ascensión');
    assert.equal(scanResult.errors[0].fileName, 'dañado.epub');
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
