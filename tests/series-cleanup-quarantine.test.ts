import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { AiChatService } from '../electron/ai/chatService.ts';
import { DuplicateQuarantineStore } from '../electron/ai/duplicatesStore.ts';
import { executeLibraryToolCalls } from '../electron/ai/libraryTools.ts';
import { AiSecretStore } from '../electron/ai/secretStore.ts';
import {
  analyzeSeriesCleanup,
  executeSeriesCleanupOnDisk,
} from '../electron/ai/seriesCleanupEngine.ts';
import { readEpubFile } from '../electron/epub/reader.ts';
import { exportApprovedBatch } from '../electron/epub/writer.ts';
import {
  buildSagaDuplicatesDirName,
  safeMoveFile,
  sanitizeWindowsSegment,
} from '../electron/utils/safeFileOps.ts';
import { analyzeDuplicateBooks } from '../src/lib/duplicateDetector.ts';
import type { AppSettings, BookDraft, EpubBook } from '../src/types/epub.ts';

const TEST_BASE_SETTINGS: AppSettings = {
  nasIngestPath: '',
  backupDir: '',
  transferMode: 'copy',
  renameTemplate: '{author} - {series_part}{title}.epub',
  watchDownloadsEnabled: false,
  watchDownloadsDir: '',
  autoNormalizeDetected: false,
  preferredLanguage: 'es',
  theme: 'light',
};

function makeBook(overrides: Partial<EpubBook> & { id: string; title: string }): EpubBook {
  const fileName = overrides.fileName ?? `${overrides.title}.epub`;
  return {
    id: overrides.id,
    filePath: overrides.filePath ?? path.join(os.tmpdir(), fileName),
    fileName,
    fileSizeBytes: overrides.fileSizeBytes ?? 680_000,
    opfPath: 'OEBPS/content.opf',
    epubVersion: '3.0',
    title: overrides.title,
    authors: overrides.authors ?? ['George R. R. Martin'],
    authorDisplay: overrides.authorDisplay ?? 'George R. R. Martin',
    series: overrides.series ?? 'Canción de hielo y fuego',
    seriesIndex: overrides.seriesIndex ?? null,
    seriesSource: overrides.seriesSource ?? 'epub2',
    description: overrides.description ?? 'Una sinopsis extensa de la obra completa para verificar metadatos.',
    publisher: overrides.publisher ?? 'Gigamesh',
    date: overrides.date ?? '1996',
    isbn: overrides.isbn ?? '9788496208964',
    language: overrides.language ?? 'es',
    cover:
      overrides.cover !== undefined
        ? overrides.cover
        : {
            dataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
            mimeType: 'image/jpeg',
            width: 1000,
            height: 1500,
            sizeBytes: 185_000,
            sizeKb: 185,
            href: 'images/cover.jpg',
          },
    warnings: overrides.warnings ?? [],
  };
}

function makeDraft(book: EpubBook, overrides: Partial<BookDraft> = {}): BookDraft {
  return {
    bookId: book.id,
    title: overrides.title ?? book.title,
    author: overrides.author ?? book.authorDisplay,
    series: overrides.series ?? book.series ?? '',
    seriesIndex: overrides.seriesIndex ?? book.seriesIndex ?? '',
    description: overrides.description ?? book.description,
    publisher: overrides.publisher ?? book.publisher,
    date: overrides.date ?? book.date,
    isbn: overrides.isbn ?? book.isbn,
    language: overrides.language ?? book.language,
    selectedCover: overrides.selectedCover ?? null,
    approved: overrides.approved ?? false,
  };
}

async function createMinimalEpubFile(
  filePath: string,
  options: { title: string; includeChapter: boolean }
): Promise<void> {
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
    <dc:identifier id="uid">urn:uuid:test-${options.title}</dc:identifier>
    <dc:title>${options.title}</dc:title>
    <dc:creator>George R. R. Martin</dc:creator>
    <dc:language>es</dc:language>
  </metadata>
  <manifest>
    ${options.includeChapter ? '<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>' : ''}
  </manifest>
  <spine>
    ${options.includeChapter ? '<itemref idref="ch1"/>' : ''}
  </spine>
</package>`
  );
  if (options.includeChapter) {
    zip.file(
      'OEBPS/ch1.xhtml',
      `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${options.title}</title></head><body><p>Capítulo 1</p></body></html>`
    );
  }
  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  await fs.writeFile(filePath, buf);
}

test('1. Detección inteligente de duplicados por edición, protección de portada >=950px, copias dañadas y tomos partidos', () => {
  const bestCopy = makeBook({
    id: 'got-best',
    title: 'Juego de tronos [Edición Ilustrada]',
    fileName: 'Juego de tronos [Edición Ilustrada].epub',
    series: 'Canción de hielo y fuego',
    seriesIndex: '1',
    language: 'es',
    fileSizeBytes: 1_250_000,
    cover: {
      dataUrl: 'data:image/jpeg;base64,/9j/best',
      mimeType: 'image/jpeg',
      width: 1050,
      height: 1580,
      sizeBytes: 240_000,
      sizeKb: 240,
      href: 'images/cover.jpg',
    },
  });

  const pocketEdition = makeBook({
    id: 'got-pocket',
    title: 'Juego de Tronos (Edición Bolsillo - DeBolsillo)',
    fileName: 'Juego de Tronos (DeBolsillo).epub',
    series: 'Canción de hielo y fuego',
    seriesIndex: '1',
    language: 'es',
    fileSizeBytes: 620_000,
    cover: {
      dataUrl: 'data:image/jpeg;base64,/9j/small',
      mimeType: 'image/jpeg',
      width: 420,
      height: 630,
      sizeBytes: 42_000,
      sizeKb: 42,
      href: 'images/cover.jpg',
    },
  });

  const englishEdition = makeBook({
    id: 'got-en',
    title: 'A Game of Thrones',
    fileName: 'A Game of Thrones (Bantam).epub',
    series: 'A Song of Ice and Fire',
    seriesIndex: '1',
    language: 'en',
    fileSizeBytes: 980_000,
    cover: {
      dataUrl: 'data:image/jpeg;base64,/9j/en',
      mimeType: 'image/jpeg',
      width: 1000,
      height: 1500,
      sizeBytes: 210_000,
      sizeKb: 210,
      href: 'images/cover.jpg',
    },
  });

  const wrongTomoEdition = makeBook({
    id: 'got-wrong-tomo',
    title: 'Canción de Hielo y Fuego 1 - Tomo 5',
    fileName: 'Cancion de Hielo y Fuego 1 - Tomo 5.epub',
    series: 'Canción de hielo y fuego',
    seriesIndex: '5',
    language: 'es',
    fileSizeBytes: 510_000,
    cover: null,
  });

  const damagedCopy = makeBook({
    id: 'got-damaged',
    title: 'Juego de tronos',
    fileName: 'Juego de tronos (roto).epub',
    series: 'Canción de hielo y fuego',
    seriesIndex: '1',
    language: 'es',
    fileSizeBytes: 6_200,
    cover: null,
    warnings: ['Sin capítulos válidos en el EPUB'],
  });

  // Legitimate split volumes MUST NOT be collapsed as duplicates
  const splitPart1 = makeBook({
    id: 'asos-p1',
    title: 'Tormenta de espadas I',
    fileName: 'Tormenta de espadas I.epub',
    series: 'Canción de hielo y fuego',
    seriesIndex: '3',
    language: 'es',
  });
  const splitPart2 = makeBook({
    id: 'asos-p2',
    title: 'Tormenta de espadas II',
    fileName: 'Tormenta de espadas II.epub',
    series: 'Canción de hielo y fuego',
    seriesIndex: '3',
    language: 'es',
  });

  const books = [
    pocketEdition,
    englishEdition,
    damagedCopy,
    wrongTomoEdition,
    bestCopy,
    splitPart1,
    splitPart2,
  ];
  const draftsById: Record<string, BookDraft> = Object.fromEntries(
    books.map((b) => [b.id, makeDraft(b)])
  );

  const report = analyzeDuplicateBooks(books, draftsById, {});

  assert.equal(report.groups.length, 1, 'Las 5 ediciones de Juego de tronos deben formar 1 solo grupo');
  const gotGroup = report.groups[0];
  assert.equal(
    gotGroup.recommendedKeep.id,
    'got-best',
    'Debe conservar la edición en español con portada original >=950 px'
  );
  assert.equal(gotGroup.keepQuality.protectsHighResOriginal, true);

  const discardedIds = new Set(gotGroup.recommendedDiscards.map((d) => d.book.id));
  assert.deepEqual(
    discardedIds,
    new Set(['got-pocket', 'got-en', 'got-wrong-tomo', 'got-damaged'])
  );

  const damagedEntry = gotGroup.recommendedDiscards.find((d) => d.book.id === 'got-damaged');
  assert.ok(damagedEntry, 'La copia dañada debe aparecer en descartes');
  assert.equal(damagedEntry.isDamaged, true);

  // Split volumes must remain preserved & emit a review warning
  assert.equal(discardedIds.has('asos-p1'), false);
  assert.equal(discardedIds.has('asos-p2'), false);
  assert.ok(
    report.splitVolumeWarnings.length >= 1,
    'Debe emitir advertencia de tomos partidos legítimos (Parte I y II)'
  );
});

test('2. Lector EPUB cierra descriptores, detecta EPUB sin capítulos y permite mover inmediatamente sin bloqueo', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-reader-lock-'));
  const quarantineDir = path.join(tmpDir, 'cuarentena');
  try {
    const validPath = path.join(tmpDir, 'valido.epub');
    const emptyChaptersPath = path.join(tmpDir, 'sin-capitulos.epub');

    await createMinimalEpubFile(validPath, { title: 'Libro Válido', includeChapter: true });
    await createMinimalEpubFile(emptyChaptersPath, {
      title: 'Libro Sin Capítulos',
      includeChapter: false,
    });

    const validBook = await readEpubFile(validPath);
    const brokenBook = await readEpubFile(emptyChaptersPath);

    assert.equal(
      validBook.warnings.some((w) => /sin capítulos válidos/i.test(w)),
      false
    );
    assert.equal(
      brokenBook.warnings.some((w) => /sin capítulos válidos/i.test(w)),
      true
    );

    // Move immediately after readEpubFile to confirm no dangling descriptor
    const moveRes = await safeMoveFile(emptyChaptersPath, quarantineDir);
    assert.equal(fsSync.existsSync(emptyChaptersPath), false);
    assert.equal(fsSync.existsSync(moveRes.destinationPath), true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('3. Modo Carpeta: sanitiza nombre Windows, evita colisiones con (2)/(3), soporta EXDEV entre discos y reintenta EBUSY', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-folder-mode-'));
  try {
    const srcDir = path.join(tmpDir, 'origen');
    const baseDir = path.join(tmpDir, 'DuplicadosBase');
    await fs.mkdir(srcDir, { recursive: true });

    const dirtySagaName = 'Saga: Fuego/Hielo? *Vol*';
    assert.equal(sanitizeWindowsSegment(dirtySagaName), 'Saga Fuego Hielo Vol');
    const expectedFolderName = buildSagaDuplicatesDirName(dirtySagaName);
    assert.equal(expectedFolderName, 'Saga Fuego Hielo Vol duplicados');

    // Pre-create an existing file with the same name inside the destination folder to test collision suffixes
    const sagaDestDir = path.join(baseDir, expectedFolderName);
    await fs.mkdir(sagaDestDir, { recursive: true });
    const existingDest = path.join(sagaDestDir, 'Juego de tronos.epub');
    await fs.writeFile(existingDest, 'EXISTING-CONTENT-DO-NOT-OVERWRITE');

    const dup1 = path.join(srcDir, 'Juego de tronos.epub');
    const dup2 = path.join(tmpDir, 'Juego de tronos.epub');
    const dupExdev = path.join(srcDir, 'A Game of Thrones.epub');
    await fs.writeFile(dup1, 'DUP-1-PAYLOAD-BYTES');
    await fs.writeFile(dup2, 'DUP-2-PAYLOAD-BYTES');
    await fs.writeFile(dupExdev, 'EXDEV-CROSS-DRIVE-BYTES-123456');

    // Simulate EBUSY twice before succeeding on rename
    let ebusyCalls = 0;
    const ebusyResult = await executeSeriesCleanupOnDisk(
      {
        planId: 'plan-folder-1',
        confirmedByUser: true,
        seriesName: dirtySagaName,
        destinationMode: 'folder',
        baseDir,
        keepBookIds: ['keep-1'],
        discardBooks: [
          { bookId: 'd1', filePath: dup1, fileName: 'Juego de tronos.epub' },
          { bookId: 'd2', filePath: dup2, fileName: 'Juego de tronos.epub' },
        ],
      },
      {
        moveOptions: {
          retryDelayMs: 5,
          renameFn: async (src, dest) => {
            if (ebusyCalls < 2) {
              ebusyCalls += 1;
              const err = Object.assign(new Error('resource busy'), { code: 'EBUSY' });
              throw err;
            }
            await fs.rename(src, dest);
          },
        },
      }
    );

    assert.equal(ebusyResult.ok, true);
    assert.equal(ebusyCalls, 2);
    assert.equal(ebusyResult.targetFolderPath, sagaDestDir);
    assert.equal(ebusyResult.movedFiles.length, 2);

    // Original existing file must remain intact; moved files get (2) and (3)
    assert.equal(await fs.readFile(existingDest, 'utf8'), 'EXISTING-CONTENT-DO-NOT-OVERWRITE');
    const dest2 = path.join(sagaDestDir, 'Juego de tronos (2).epub');
    const dest3 = path.join(sagaDestDir, 'Juego de tronos (3).epub');
    assert.equal(await fs.readFile(dest2, 'utf8'), 'DUP-1-PAYLOAD-BYTES');
    assert.equal(await fs.readFile(dest3, 'utf8'), 'DUP-2-PAYLOAD-BYTES');
    assert.equal(fsSync.existsSync(dup1), false);
    assert.equal(fsSync.existsSync(dup2), false);

    // Simulate EXDEV cross-drive move
    const exdevResult = await executeSeriesCleanupOnDisk(
      {
        planId: 'plan-folder-exdev',
        confirmedByUser: true,
        seriesName: dirtySagaName,
        destinationMode: 'folder',
        baseDir,
        keepBookIds: ['keep-1'],
        discardBooks: [
          { bookId: 'd-exdev', filePath: dupExdev, fileName: 'A Game of Thrones.epub' },
        ],
      },
      {
        moveOptions: {
          retryDelayMs: 5,
          renameFn: async () => {
            const err = Object.assign(new Error('cross-device link not permitted'), {
              code: 'EXDEV',
            });
            throw err;
          },
        },
      }
    );

    assert.equal(exdevResult.ok, true);
    assert.equal(exdevResult.movedFiles.length, 1);
    assert.equal(exdevResult.movedFiles[0].usedCrossDeviceFallback, true);
    assert.equal(fsSync.existsSync(dupExdev), false);
    const movedExdevPath = exdevResult.movedFiles[0].destinationPath!;
    assert.equal(await fs.readFile(movedExdevPath, 'utf8'), 'EXDEV-CROSS-DRIVE-BYTES-123456');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('4. Modo Papelera: usa shell.trashItem y jamás ejecuta borrado directo (fs.unlink)', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-trash-mode-'));
  try {
    const fileA = path.join(tmpDir, 'duplicado-a.epub');
    const fileB = path.join(tmpDir, 'duplicado-b.epub');
    await fs.writeFile(fileA, 'TRASH-A');
    await fs.writeFile(fileB, 'TRASH-B');

    const trashedPaths: string[] = [];
    const result = await executeSeriesCleanupOnDisk(
      {
        planId: 'plan-trash-1',
        confirmedByUser: true,
        seriesName: 'Canción de hielo y fuego',
        destinationMode: 'trash',
        keepBookIds: ['keep-1'],
        discardBooks: [
          { bookId: 'da', filePath: fileA, fileName: 'duplicado-a.epub' },
          { bookId: 'db', filePath: fileB, fileName: 'duplicado-b.epub' },
        ],
      },
      {
        trashItemFn: async (targetPath) => {
          trashedPaths.push(targetPath);
        },
      }
    );

    assert.equal(result.ok, true);
    assert.equal(result.destinationMode, 'trash');
    assert.equal(result.discardedCount, 2);
    assert.deepEqual(trashedPaths, [path.resolve(fileA), path.resolve(fileB)]);
    assert.equal(
      result.movedFiles.every((f) => f.action === 'sent_to_trash'),
      true
    );
    // Because the mock trashItemFn did not unlink the files, verifying they still exist proves fs.unlink was NEVER called
    assert.equal(fsSync.existsSync(fileA), true);
    assert.equal(fsSync.existsSync(fileB), true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('5. Compuerta de confirmación, ejecución conversacional ("sí") y exclusión estricta del NAS', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-confirm-nas-'));
  try {
    const userDataDir = path.join(tmpDir, 'userData');
    const sourceDir = path.join(tmpDir, 'books');
    const dupBaseDir = path.join(tmpDir, 'cuarentena');
    const nasDir = path.join(tmpDir, 'nas-ingest');
    const backupDir = path.join(tmpDir, 'backups');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.mkdir(nasDir, { recursive: true });
    await fs.mkdir(backupDir, { recursive: true });

    const keepFile = path.join(sourceDir, 'Juego de tronos.epub');
    const dupFile = path.join(sourceDir, 'A Game of Thrones.epub');
    await createMinimalEpubFile(keepFile, { title: 'Juego de tronos', includeChapter: true });
    await createMinimalEpubFile(dupFile, { title: 'A Game of Thrones', includeChapter: true });

    const keepBook = makeBook({
      id: 'b-keep',
      title: 'Juego de tronos',
      fileName: 'Juego de tronos.epub',
      filePath: keepFile,
      series: 'Canción de hielo y fuego',
      seriesIndex: '1',
      language: 'es',
      cover: {
        dataUrl: 'data:image/jpeg;base64,/9j/keep',
        mimeType: 'image/jpeg',
        width: 1000,
        height: 1500,
        sizeBytes: 220_000,
        sizeKb: 220,
        href: 'images/cover.jpg',
      },
    });
    const dupBook = makeBook({
      id: 'b-dup',
      title: 'A Game of Thrones',
      fileName: 'A Game of Thrones.epub',
      filePath: dupFile,
      series: 'A Song of Ice and Fire',
      seriesIndex: '1',
      language: 'en',
      cover: null,
    });

    const draftsById: Record<string, BookDraft> = {
      'b-keep': makeDraft(keepBook, { approved: true }),
      'b-dup': makeDraft(dupBook, { approved: true }),
    };

    // 5a. Direct execution without confirmedByUser MUST be blocked
    const blockedExec = await executeSeriesCleanupOnDisk({
      planId: 'plan-unconfirmed',
      confirmedByUser: false,
      seriesName: 'Canción de hielo y fuego',
      destinationMode: 'folder',
      baseDir: dupBaseDir,
      keepBookIds: ['b-keep'],
      discardBooks: [{ bookId: 'b-dup', filePath: dupFile, fileName: 'A Game of Thrones.epub' }],
    });
    assert.equal(blockedExec.ok, false);
    assert.equal(blockedExec.error, 'CONFIRMATION_REQUIRED');
    assert.equal(fsSync.existsSync(dupFile), true);

    // 5b. analyzeSeriesCleanup is strictly read-only
    const quarantineStore = new DuplicateQuarantineStore({ userDataDir });
    quarantineStore.saveConfig({ mode: 'folder', baseDir: dupBaseDir });

    const plan = await analyzeSeriesCleanup({
      seriesName: 'Juego de Tronos',
      books: [keepBook, dupBook],
      draftsById,
      proposalsById: {},
      quarantineConfig: quarantineStore.getConfig(),
    });
    assert.equal(plan.keepItems.length, 1);
    assert.equal(plan.keepItems[0].bookId, 'b-keep');
    assert.equal(plan.discardItems.length, 1);
    assert.equal(plan.discardItems[0].bookId, 'b-dup');
    assert.equal(fsSync.existsSync(dupFile), true, 'analyzeSeriesCleanup no debe tocar disco');

    // 5c. Conversational 1-step flow in AiChatService: propose -> user replies "sí" -> executes cleanup
    const secretStore = new AiSecretStore({ userDataDir });
    secretStore.saveSettings({
      provider: 'openai_compatible',
      baseUrl: 'https://example.invalid/v1',
      model: 'mock-model',
      apiKey: 'mock-key',
    });

    let llmCalls = 0;
    const chatService = new AiChatService({
      secretStore,
      duplicateQuarantineStore: quarantineStore,
      executeCleanupOnDisk: (req) => executeSeriesCleanupOnDisk(req),
      adapterOptions: {
        fetchFn: async () => {
          llmCalls += 1;
          if (llmCalls === 1) {
            return new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: '',
                      tool_calls: [
                        {
                          id: 'tc-analyze-1',
                          type: 'function',
                          function: {
                            name: 'analyze_series_cleanup',
                            arguments: JSON.stringify({ seriesName: 'Juego de Tronos' }),
                          },
                        },
                      ],
                    },
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content:
                      'Revisé la saga Canción de hielo y fuego. ¿Quieres mover los duplicados y ordenar la saga en su orden correspondiente?',
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      },
    });

    const turn1 = await chatService.handleChatMessage({
      message: 'Ordéname la saga de Juego de Tronos y quita los duplicados',
      books: [keepBook, dupBook],
      draftsById,
      proposalsById: {},
      libraryContext: [],
    });

    assert.ok(turn1.pendingConfirmation?.payload.cleanupPlan);
    assert.equal(fsSync.existsSync(dupFile), true, 'Antes de confirmar no debe mover archivos');

    // Turn 2: User confirms via chat ("sí")
    const turn2 = await chatService.handleChatMessage({
      message: 'sí',
      books: [keepBook, dupBook],
      draftsById,
      proposalsById: {},
      libraryContext: [],
    });

    assert.equal(turn2.isError, undefined);
    assert.equal(turn2.actions.length, 1);
    assert.equal(turn2.actions[0].toolName, 'execute_series_cleanup');
    assert.deepEqual(turn2.actions[0].discardedBookIds, ['b-dup']);
    assert.equal(fsSync.existsSync(dupFile), false, 'Tras confirmar con "sí", el duplicado se movió');

    const movedDupPath = turn2.actions[0].cleanupResult?.movedFiles[0]?.destinationPath;
    assert.ok(movedDupPath && fsSync.existsSync(movedDupPath));

    // 5d. prepare_nas_export must exclude discarded IDs and files inside duplicatesBaseDir
    const dupInQuarantineBook = makeBook({
      id: 'b-in-quarantine',
      title: 'A Game of Thrones',
      fileName: path.basename(movedDupPath),
      filePath: movedDupPath,
    });
    const prepOutcome = await executeLibraryToolCalls(
      [
        {
          id: 'tc-nas',
          name: 'prepare_nas_export',
          arguments: { bookIds: ['b-keep', 'b-dup', 'b-in-quarantine'] },
        },
      ],
      {
        books: [keepBook, dupBook, dupInQuarantineBook],
        draftsById: {
          ...draftsById,
          'b-in-quarantine': makeDraft(dupInQuarantineBook, { approved: true }),
        },
        proposalsById: {},
        defaultDestinationPath: nasDir,
        discardedBookIds: ['b-dup'],
        duplicateQuarantineConfig: quarantineStore.getConfig(),
      }
    );

    assert.deepEqual(prepOutcome.pendingConfirmation?.payload.bookIds, ['b-keep']);

    // 5e. exportApprovedBatch must block both discarded IDs and any file residing inside duplicatesBaseDir
    const batchResult = await exportApprovedBatch(
      [
        { book: keepBook, draft: makeDraft(keepBook, { approved: true }) },
        { book: dupInQuarantineBook, draft: makeDraft(dupInQuarantineBook, { approved: true }) },
      ],
      {
        settings: {
          ...TEST_BASE_SETTINGS,
          nasIngestPath: nasDir,
          backupDir,
          transferMode: 'copy',
        },
        duplicatesBaseDir: dupBaseDir,
        excludedBookIds: ['b-dup'],
      }
    );

    assert.equal(batchResult.succeeded, 1);
    assert.equal(batchResult.failed, 1);
    const keepExport = batchResult.results.find((r) => r.bookId === 'b-keep');
    const blockedExport = batchResult.results.find((r) => r.bookId === 'b-in-quarantine');
    assert.equal(keepExport?.ok, true);
    assert.equal(blockedExport?.ok, false);
    assert.match(blockedExport?.error ?? '', /duplicado|carpeta de duplicados/i);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('6. Privacidad estricta: configuración local vacía por defecto en userData y cero rutas personales en código', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-privacy-dup-'));
  try {
    const store = new DuplicateQuarantineStore({ userDataDir: tmpDir });
    const initial = store.getConfig();
    assert.equal(initial.mode, 'folder');
    assert.equal(initial.baseDir, '');
    assert.equal(initial.updatedAt, '');
    assert.ok(store.getConfigFilePath().startsWith(tmpDir));

    // Scan new source modules for hardcoded personal Windows/macOS paths or local LAN IPs
    const filesToAudit = [
      'electron/ai/duplicatesStore.ts',
      'electron/ai/seriesCleanupEngine.ts',
      'electron/utils/safeFileOps.ts',
      'src/lib/duplicateDetector.ts',
    ];
    const forbiddenPatterns = [
      /[A-Z]:\\Users\\/i,
      /\/Users\/[a-z0-9._-]+\//i,
      /\b192\.168\.\d+\.\d+\b/,
      /\b10\.\d+\.\d+\.\d+\b/,
    ];

    for (const relPath of filesToAudit) {
      const content = await fs.readFile(path.resolve(relPath), 'utf8');
      for (const pattern of forbiddenPatterns) {
        assert.equal(
          pattern.test(content),
          false,
          `No debe haber rutas personales ni IPs hardcodeadas en ${relPath}`
        );
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
