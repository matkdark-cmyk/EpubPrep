import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { AiChatService, parseChatToolFallback } from '../electron/ai/chatService.ts';
import {
  executeLibraryToolCalls,
  LIBRARY_TOOL_DEFINITIONS,
} from '../electron/ai/libraryTools.ts';
import { LocalLibraryAccessStore } from '../electron/ai/localLibraryStore.ts';
import { AiSecretStore } from '../electron/ai/secretStore.ts';
import {
  MAX_EXCERPT_CHARS,
  readEpubInternals,
} from '../electron/epub/epubInternalReader.ts';
import type { FetchLike } from '../electron/providers/appleBooks.ts';
import type { BookDraft, EpubBook } from '../src/types/epub.ts';

async function createTestEpub(
  filePath: string,
  options?: { longChapterRepeats?: number }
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
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Archivo Desconocido 01</dc:title>
    <dc:creator>Autor Misterioso</dc:creator>
    <dc:language>es</dc:language>
    <dc:identifier id="BookId">urn:uuid:11111111-2222-3333-4444-555555555555</dc:identifier>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="portadilla" href="Text/portadilla.xhtml" media-type="application/xhtml+xml"/>
    <item id="sinopsis" href="Text/sinopsis.xhtml" media-type="application/xhtml+xml"/>
    <item id="info" href="Text/info.xhtml" media-type="application/xhtml+xml"/>
    <item id="cap1" href="Text/cap01.xhtml" media-type="application/xhtml+xml"/>
    <item id="cap2" href="Text/cap02.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="portadilla"/>
    <itemref idref="sinopsis"/>
    <itemref idref="info"/>
    <itemref idref="cap1"/>
    <itemref idref="cap2"/>
  </spine>
</package>`
  );

  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np-1" playOrder="1">
      <navLabel><text>Prólogo: La torre de ceniza</text></navLabel>
      <content src="Text/cap01.xhtml"/>
    </navPoint>
    <navPoint id="np-2" playOrder="2">
      <navLabel><text>Capítulo 1: El mapa estelar</text></navLabel>
      <content src="Text/cap02.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`
  );

  zip.file(
    'OEBPS/Text/portadilla.xhtml',
    `<html><head><title>Portadilla</title></head><body><h1>Las Crónicas del Alba</h1><p>Tomo I &mdash; Edición revisada</p></body></html>`
  );

  zip.file(
    'OEBPS/Text/sinopsis.xhtml',
    `<html><head><title>Sinopsis</title><style>p { color: red; }</style></head><body>
      <h2>Sinopsis</h2>
      <p>En un archipi&eacute;lago cubierto de niebla, una cart&oacute;grafa descubre la ruta perdida hacia la ciudad sumergida.</p>
    </body></html>`
  );

  zip.file(
    'OEBPS/Text/info.xhtml',
    `<html><body><p>Primera edici&oacute;n digital: 2024. Editorial del Sur.</p></body></html>`
  );

  const repeatCount = options?.longChapterRepeats ?? 2;
  const paragraph =
    '<p>La br&uacute;jula gir&oacute; lentamente mientras el velero cruzaba el estrecho silencioso bajo un cielo repleto de constelaciones antiguas y faros apagados.</p>';
  const chapter1Body = Array.from({ length: repeatCount }, () => paragraph).join('\n');
  const chapter2Body = Array.from({ length: repeatCount }, () => paragraph).join('\n');

  zip.file(
    'OEBPS/Text/cap01.xhtml',
    `<html><head><script>console.log("ignore")</script></head><body><h1>Pr&oacute;logo: La torre de ceniza</h1>${chapter1Body}</body></html>`
  );
  zip.file(
    'OEBPS/Text/cap02.xhtml',
    `<html><body><h1>Cap&iacute;tulo 1: El mapa estelar</h1>${chapter2Body}</body></html>`
  );

  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  fs.writeFileSync(filePath, buf);
}

function makeBookFixture(filePath: string): {
  book: EpubBook;
  draft: BookDraft;
} {
  const fileName = path.basename(filePath);
  const stat = fs.statSync(filePath);
  const book: EpubBook = {
    id: 'book-inspect-1',
    filePath,
    fileName,
    fileSizeBytes: stat.size,
    opfPath: 'OEBPS/content.opf',
    epubVersion: '2.0',
    title: 'Archivo Desconocido 01',
    authors: ['Autor Misterioso'],
    authorDisplay: 'Autor Misterioso',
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
  };

  const draft: BookDraft = {
    bookId: book.id,
    title: book.title,
    author: book.authorDisplay,
    series: '',
    seriesIndex: '',
    description: '',
    publisher: '',
    date: '',
    isbn: '',
    language: 'es',
    selectedCover: null,
    approved: false,
  };

  return { book, draft };
}

test('1. readEpubInternals extrae estructura (content.opf, TOC, sinopsis.xhtml, info.xhtml, portadilla.xhtml y capítulos) y libera descriptores', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-inspect-struct-'));
  const epubPath = path.join(tempRoot, 'cronicas-del-alba-01.epub');
  try {
    await createTestEpub(epubPath);

    const structural = await readEpubInternals(epubPath, 'structural');
    assert.equal(structural.mode, 'structural');
    assert.equal(structural.opfPath, 'OEBPS/content.opf');
    assert.match(structural.contentOpf, /<dc:title>Archivo Desconocido 01<\/dc:title>/);
    assert.equal(structural.tocSourcePath, 'OEBPS/toc.ncx');
    assert.deepEqual(structural.chapterTitles, [
      'Prólogo: La torre de ceniza',
      'Capítulo 1: El mapa estelar',
    ]);
    assert.match(structural.sinopsis, /archipiélago cubierto de niebla/i);
    assert.match(structural.sinopsis, /cartógrafa descubre la ruta perdida/i);
    assert.ok(!structural.sinopsis.includes('<'), 'Sinopsis no debe contener etiquetas HTML');
    assert.match(structural.info, /Editorial del Sur/i);
    assert.match(structural.portadilla, /Las Crónicas del Alba/i);

    // Verify file descriptor was released immediately (can rename/move without lock errors)
    const renamedPath = path.join(tempRoot, 'cronicas-del-alba-01-renamed.epub');
    fs.renameSync(epubPath, renamedPath);
    assert.ok(fs.existsSync(renamedPath));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('2. readEpubInternals en modo excerpt devuelve texto plano limpio sin HTML y respeta estrictamente el límite de 4500 caracteres', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-inspect-excerpt-'));
  const epubPath = path.join(tempRoot, 'novela-extensa.epub');
  try {
    await createTestEpub(epubPath, { longChapterRepeats: 45 });

    const excerpt = await readEpubInternals(epubPath, 'excerpt');
    assert.equal(excerpt.mode, 'excerpt');
    assert.equal(MAX_EXCERPT_CHARS, 4500);
    assert.ok(excerpt.excerptText.length > 1000, 'Debe extraer contenido real de capítulos');
    assert.ok(
      excerpt.excerptText.length <= MAX_EXCERPT_CHARS,
      `El extracto no puede superar ${MAX_EXCERPT_CHARS} caracteres (recibido: ${excerpt.excerptText.length})`
    );
    assert.equal(excerpt.charCount, excerpt.excerptText.length);
    assert.equal(excerpt.truncated, true);
    assert.ok(!excerpt.excerptText.includes('<p>'), 'No debe contener etiquetas HTML');
    assert.ok(!excerpt.excerptText.includes('console.log'), 'No debe incluir bloques <script>');
    assert.match(excerpt.excerptText, /brújula giró lentamente/i);
    assert.match(excerpt.sinopsis, /archipiélago cubierto de niebla/i);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('3. inspect_epub_content bloquea la lectura sin permiso activo y emite pendingConfirmation estructurada sin leer el disco', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-inspect-gate-'));
  const epubPath = path.join(tempRoot, 'libro-sin-metadatos.epub');
  try {
    await createTestEpub(epubPath);
    const { book, draft } = makeBookFixture(epubPath);

    assert.ok(
      LIBRARY_TOOL_DEFINITIONS.some((t) => t.name === 'inspect_epub_content'),
      'inspect_epub_content debe estar registrada en LIBRARY_TOOL_DEFINITIONS'
    );

    let readerCalls = 0;
    const spyReader: typeof readEpubInternals = (async (fp: string, m: 'structural' | 'excerpt') => {
      readerCalls += 1;
      return readEpubInternals(fp, m);
    }) as typeof readEpubInternals;

    for (const perm of ['unset', 'denied', 'ask_every_time'] as const) {
      const execOut = await executeLibraryToolCalls(
        [
          {
            id: `tc_${perm}`,
            name: 'inspect_epub_content',
            arguments: {
              bookIds: [book.id],
              mode: 'structural',
              reason: 'Verificar la sinopsis interna y lista de capítulos',
            },
          },
        ],
        {
          books: [book],
          draftsById: { [book.id]: draft },
          proposalsById: {},
          localLibraryConfig: {
            libraryPath: '',
            pathKind: null,
            permission: 'unset',
            epubInternalReadPermission: perm,
            updatedAt: '',
          },
          userValidatedOneTimeInternalReadApproval: false,
          readEpubInternalsFn: spyReader,
        }
      );

      assert.equal(readerCalls, 0, `Con permiso "${perm}" NO debe abrirse el archivo en disco`);
      assert.equal(execOut.epubInspectResult?.status, 'needs_permission');
      assert.ok(execOut.pendingConfirmation, `Con permiso "${perm}" debe emitirse pendingConfirmation`);
      assert.equal(execOut.pendingConfirmation?.toolName, 'inspect_epub_content');
      assert.equal(execOut.pendingConfirmation?.status, 'pending');
      assert.equal(execOut.pendingConfirmation?.payload.inspectMode, 'structural');
      assert.equal(execOut.pendingConfirmation?.payload.permissionScope, 'epub_internal_read');
      assert.deepEqual(execOut.pendingConfirmation?.payload.bookIds, [book.id]);
      assert.equal(execOut.pendingConfirmation?.payload.inspectFiles?.[0]?.fileName, book.fileName);
      assert.match(
        execOut.pendingConfirmation?.summary ?? '',
        /Verificar la sinopsis interna y lista de capítulos/i
      );
    }

    // With granted_always, executes immediately and populates readOnlyToolReports
    const grantedOut = await executeLibraryToolCalls(
      [
        {
          id: 'tc_granted',
          name: 'inspect_epub_content',
          arguments: { bookIds: [book.id], mode: 'structural' },
        },
      ],
      {
        books: [book],
        draftsById: { [book.id]: draft },
        proposalsById: {},
        localLibraryConfig: {
          libraryPath: '',
          pathKind: null,
          permission: 'unset',
          epubInternalReadPermission: 'granted_always',
          updatedAt: '',
        },
        readEpubInternalsFn: spyReader,
      }
    );

    assert.equal(readerCalls, 1);
    assert.equal(grantedOut.pendingConfirmation, undefined);
    assert.equal(grantedOut.epubInspectResult?.status, 'ok');
    assert.equal(grantedOut.readOnlyToolReports.length, 1);
    assert.equal(grantedOut.readOnlyToolReports[0]?.toolName, 'inspect_epub_content');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('4. Flujo completo en AiChatService con JSON fallback: bloquea -> pide pendingConfirmation -> usuario aprueba -> ejecuta inspect_epub_content y Nova continúa su respuesta', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-inspect-chat-'));
  const userDataDir = path.join(tempRoot, 'userdata');
  const epubPath = path.join(tempRoot, 'misterio-alba.epub');
  try {
    await createTestEpub(epubPath);
    const { book, draft } = makeBookFixture(epubPath);

    // Verify JSON fallback parser supports both standard tool_calls and single-tool JSON objects
    const fallbackSingle = parseChatToolFallback(
      '```json\n{"reply":"Revisaré el interior.","tool":"inspect_epub_content","arguments":{"bookIds":["book-inspect-1"],"mode":"excerpt"}}\n```'
    );
    assert.ok(fallbackSingle);
    assert.equal(fallbackSingle?.toolCalls[0]?.name, 'inspect_epub_content');
    assert.equal(fallbackSingle?.toolCalls[0]?.arguments.mode, 'excerpt');

    const secretStore = new AiSecretStore({ userDataDir });
    secretStore.saveSettings({
      provider: 'openai_compatible',
      baseUrl: 'https://mock-nova.local/v1',
      model: 'mock-json-fallback-model',
      apiKey: 'mock-secret-key',
      assistantName: 'Nova',
    });

    const localStore = new LocalLibraryAccessStore({ userDataDir });
    assert.equal(localStore.getEpubInternalReadPermission(), 'unset');

    let llmCallCount = 0;
    let synthesisPayloadReceived = '';

    const mockFetch: FetchLike = async (_url, init) => {
      llmCallCount += 1;
      const bodyStr = typeof init?.body === 'string' ? init.body : '';

      // Call 1: Model without native tool_calls emits JSON fallback requesting inspect_epub_content
      if (llmCallCount === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    reply: 'Necesito revisar la sinopsis y los capítulos internos de este archivo.',
                    tool_calls: [
                      {
                        name: 'inspect_epub_content',
                        arguments: {
                          bookIds: [book.id],
                          mode: 'structural',
                          reason: 'Rescatar la sinopsis real y verificar los capítulos',
                        },
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // Call 2: After user approves, Nova receives the extracted internal EPUB JSON and continues her answer
      synthesisPayloadReceived = bodyStr;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  'Revisé el interior de «misterio-alba.epub»: la sinopsis trata sobre una cartógrafa en un archipiélago cubierto de niebla, y contiene 2 capítulos («Prólogo: La torre de ceniza» y «Capítulo 1: El mapa estelar»).',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const service = new AiChatService({
      secretStore,
      localLibraryStore: localStore,
      adapterOptions: { fetchFn: mockFetch },
    });

    // Turn 1: Permission is 'unset' -> must emit structured pendingConfirmation (not an error)
    const turn1 = await service.handleChatMessage({
      message: '¿Cuál es la sinopsis real y qué capítulos trae este libro?',
      books: [book],
      draftsById: { [book.id]: draft },
      proposalsById: {},
      libraryContext: [],
    });

    assert.equal(turn1.isError, undefined);
    assert.ok(turn1.pendingConfirmation, 'Debe emitir pendingConfirmation en lugar de un error');
    assert.equal(turn1.pendingConfirmation?.toolName, 'inspect_epub_content');
    assert.equal(turn1.pendingConfirmation?.payload.inspectFiles?.[0]?.fileName, 'misterio-alba.epub');
    assert.ok(service.getPendingEpubInspectRequest(), 'Debe guardar la solicitud pendiente en sesión');
    assert.equal(llmCallCount, 1, 'No debe llamar a síntesis antes de que el usuario apruebe');

    // Turn 2: User approves once -> executes inspect_epub_content and Nova continues her answer
    const turn2 = await service.handleChatMessage({
      message: 'Sí, solo esta vez',
      books: [book],
      draftsById: { [book.id]: draft },
      proposalsById: {},
      libraryContext: [],
    });

    assert.equal(turn2.isError, undefined);
    assert.equal(service.getPendingEpubInspectRequest(), null);
    assert.equal(llmCallCount, 2, 'Tras aprobar, Nova debe sintetizar la continuación de su respuesta');
    assert.match(synthesisPayloadReceived, /archipiélago cubierto de niebla/i);
    assert.match(synthesisPayloadReceived, /La torre de ceniza/i);
    assert.match(turn2.reply, /cartógrafa/i);
    assert.match(turn2.reply, /El mapa estelar/i);
    // One-time approval must NOT elevate persistent store permission to granted_always
    assert.equal(localStore.getEpubInternalReadPermission(), 'unset');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
