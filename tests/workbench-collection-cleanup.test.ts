import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scanLocalLibrary } from '../electron/ai/catalogAndLocalScanner.ts';
import { AiChatService } from '../electron/ai/chatService.ts';
import {
  clearCompletedFromWorkbench,
  executeLibraryToolCalls,
  PersistentCollectionStore,
  previewWorkbenchCleanup,
} from '../electron/ai/libraryTools.ts';
import { PersonaManager } from '../electron/ai/personaManager.ts';
import { parseStructuredToolFallback } from '../electron/ai/providerAdapter.ts';
import { AiSecretStore } from '../electron/ai/secretStore.ts';
import {
  createInitialDraft,
  isBookEditedInWorkbench,
  markDraftExportedToNas,
} from '../src/lib/reviewHelpers.ts';
import { buildProactiveWorkbenchCleanupQuestion } from '../src/lib/workbenchCleanup.ts';
import type { BookDraft, EpubBook } from '../src/types/epub.ts';

function makeFixtureBook(overrides: Partial<EpubBook> & { id: string; title: string }): EpubBook {
  const fileName = overrides.fileName ?? `${overrides.id}.epub`;
  return {
    id: overrides.id,
    filePath: overrides.filePath ?? `/tmp/${fileName}`,
    fileName,
    fileSizeBytes: overrides.fileSizeBytes ?? 280_000,
    opfPath: 'OEBPS/content.opf',
    epubVersion: '3.0',
    title: overrides.title,
    authors: overrides.authors ?? ['Brandon Sanderson'],
    authorDisplay: overrides.authorDisplay ?? 'Brandon Sanderson',
    series: overrides.series ?? 'El Archivo de las Tormentas',
    seriesIndex: overrides.seriesIndex ?? '1',
    seriesSource: overrides.seriesSource ?? 'epub3',
    description: overrides.description ?? 'Sinopsis completa en español.',
    publisher: overrides.publisher ?? 'Nova',
    date: overrides.date ?? '2015',
    isbn: overrides.isbn ?? '9788466657662',
    language: overrides.language ?? 'es',
    cover: overrides.cover ?? null,
    warnings: overrides.warnings ?? [],
  };
}

test('Prompt 8A.1: strict classification in preview_workbench_cleanup separates completed (isEdited && exportedToNas) from remaining books', async () => {
  const bCompleted1 = makeFixtureBook({
    id: 'storm-1',
    title: 'El camino de los reyes (Ed. sucia)',
    series: 'Archivo Tormentas',
    seriesIndex: '1',
  });
  const bCompleted2 = makeFixtureBook({
    id: 'storm-2',
    title: 'Palabras radiantes',
    series: 'El Archivo de las Tormentas',
    seriesIndex: '2',
  });
  const bEditedNotExported = makeFixtureBook({
    id: 'storm-3',
    title: 'Juramentada',
    series: 'El Archivo de las Tormentas',
    seriesIndex: '3',
  });
  const bUntouchedInProgress = makeFixtureBook({
    id: 'storm-4',
    title: 'El ritmo de la guerra',
    series: 'El Archivo de las Tormentas',
    seriesIndex: '4',
  });
  const bNotEditedEvenWithExportFlag = makeFixtureBook({
    id: 'storm-5',
    title: 'Viento y verdad',
    series: 'El Archivo de las Tormentas',
    seriesIndex: '5',
  });

  const books = [
    bCompleted1,
    bCompleted2,
    bEditedNotExported,
    bUntouchedInProgress,
    bNotEditedEvenWithExportFlag,
  ];

  // Draft 1: edited metadata + exportedToNas = true via markDraftExportedToNas
  const d1 = markDraftExportedToNas(
    {
      ...createInitialDraft(bCompleted1),
      title: 'El camino de los reyes',
      series: 'El Archivo de las Tormentas',
      seriesIndex: '1',
    },
    '2026-11-30T10:15:00.000Z'
  );

  // Draft 2: explicitly isEdited = true and exportedToNas = true
  const d2: BookDraft = {
    ...createInitialDraft(bCompleted2),
    isEdited: true,
    exportedToNas: true,
    exportedAt: '2026-11-30T10:16:00.000Z',
  };

  // Draft 3: edited in workbench (isEdited = true), but NOT yet exported to NAS
  const d3: BookDraft = {
    ...createInitialDraft(bEditedNotExported),
    description: 'Sinopsis corregida y revisada en la mesa.',
    isEdited: true,
    exportedToNas: false,
  };

  // Draft 4: untouched in workbench (isEdited = false, exportedToNas = false)
  const d4: BookDraft = createInitialDraft(bUntouchedInProgress);

  // Draft 5: edge case where isEdited is explicitly false even if exportedToNas was set
  const d5: BookDraft = {
    ...createInitialDraft(bNotEditedEvenWithExportFlag),
    isEdited: false,
    exportedToNas: true,
  };

  const draftsById: Record<string, BookDraft> = {
    [bCompleted1.id]: d1,
    [bCompleted2.id]: d2,
    [bEditedNotExported.id]: d3,
    [bUntouchedInProgress.id]: d4,
    [bNotEditedEvenWithExportFlag.id]: d5,
  };

  assert.equal(isBookEditedInWorkbench(bCompleted1, d1), true);
  assert.equal(isBookEditedInWorkbench(bCompleted2, d2), true);
  assert.equal(isBookEditedInWorkbench(bEditedNotExported, d3), true);
  assert.equal(isBookEditedInWorkbench(bUntouchedInProgress, d4), false);
  assert.equal(isBookEditedInWorkbench(bNotEditedEvenWithExportFlag, d5), false);

  const plan = previewWorkbenchCleanup({
    books,
    draftsById,
  });

  // Salen de la mesa: ONLY storm-1 and storm-2 (where isEdited === true && exportedToNas === true)
  assert.deepEqual(
    plan.completedToClear.map((item) => item.bookId),
    ['storm-1', 'storm-2']
  );
  assert.equal(plan.completedToClear[0].isEdited, true);
  assert.equal(plan.completedToClear[0].exportedToNas, true);
  assert.equal(plan.completedToClear[0].exportedAt, '2026-11-30T10:15:00.000Z');

  // Se quedan en la mesa: storm-3 (editado pero pendiente de exportar), storm-4 (en edición), storm-5 (no editado)
  assert.deepEqual(
    plan.remainingOnWorkbench.map((item) => item.bookId),
    ['storm-3', 'storm-4', 'storm-5']
  );

  // Also test via executeLibraryToolCalls('preview_workbench_cleanup')
  const toolExec = await executeLibraryToolCalls(
    [{ id: 'tc-preview-1', name: 'preview_workbench_cleanup', arguments: {} }],
    {
      books,
      draftsById,
      proposalsById: {},
      defaultDestinationPath: '/nas/ingest',
    }
  );
  assert.ok(toolExec.workbenchCleanupPlan);
  assert.equal(toolExec.pendingConfirmation?.toolName, 'preview_workbench_cleanup');
  assert.deepEqual(
    toolExec.workbenchCleanupPlan?.completedToClear.map((item) => item.bookId),
    ['storm-1', 'storm-2']
  );
  assert.deepEqual(
    toolExec.workbenchCleanupPlan?.remainingOnWorkbench.map((item) => item.bookId),
    ['storm-3', 'storm-4', 'storm-5']
  );
});

test('Prompt 8A.2: clear_completed_from_workbench is strictly blocked when confirmed !== true and persists to userData + integrates with scan_local_library when confirmed === true', async () => {
  const tempUserData = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-p8a-userdata-'));
  try {
    const collectionStore = new PersistentCollectionStore({ userDataDir: tempUserData });

    const b1 = makeFixtureBook({
      id: 'lotr-1',
      title: 'La Comunidad del Anillo (RAW)',
      authorDisplay: 'J. R. R. Tolkien',
      authors: ['J. R. R. Tolkien'],
      series: 'El Señor de los Anillos',
      seriesIndex: '1',
      isbn: '9788445000663',
    });
    const b2 = makeFixtureBook({
      id: 'lotr-2',
      title: 'Las Dos Torres',
      authorDisplay: 'J. R. R. Tolkien',
      authors: ['J. R. R. Tolkien'],
      series: 'El Señor de los Anillos',
      seriesIndex: '2',
    });

    const draftsById: Record<string, BookDraft> = {
      [b1.id]: markDraftExportedToNas(
        {
          ...createInitialDraft(b1),
          title: 'La Comunidad del Anillo',
          author: 'J. R. R. Tolkien',
          series: 'El Señor de los Anillos',
          seriesIndex: '1',
          publisher: 'Minotauro',
        },
        '2026-11-30T11:30:00.000Z'
      ),
      [b2.id]: {
        ...createInitialDraft(b2),
        title: 'Las Dos Torres (Edición Revisada)',
        isEdited: true,
        exportedToNas: false,
      },
    };

    // 1. Calling clearCompletedFromWorkbench with confirmed: false MUST be blocked
    const blockedResult = clearCompletedFromWorkbench({
      confirmed: false,
      books: [b1, b2],
      draftsById,
      collectionStore,
    });
    assert.equal(blockedResult.ok, false);
    assert.equal(blockedResult.error, 'CONFIRMATION_REQUIRED');
    assert.equal(blockedResult.clearedCount, 0);
    assert.deepEqual(blockedResult.clearedBookIds, []);
    assert.equal(collectionStore.listEntries().length, 0);

    // Also verify executeLibraryToolCalls blocks when confirmed is false
    const blockedToolCall = await executeLibraryToolCalls(
      [{ id: 'tc-clear-false', name: 'clear_completed_from_workbench', arguments: { confirmed: false } }],
      {
        books: [b1, b2],
        draftsById,
        proposalsById: {},
        defaultDestinationPath: '/nas/ingest',
        collectionStore,
      }
    );
    assert.equal(blockedToolCall.workbenchCleanupExecutedResult?.ok, false);
    assert.equal(blockedToolCall.workbenchCleanupExecutedResult?.error, 'CONFIRMATION_REQUIRED');
    assert.equal(collectionStore.listEntries().length, 0);

    // 2. Calling clear_completed_from_workbench with confirmed: true saves to userData and clears only lotr-1
    const confirmedToolCall = await executeLibraryToolCalls(
      [{ id: 'tc-clear-true', name: 'clear_completed_from_workbench', arguments: { confirmed: true } }],
      {
        books: [b1, b2],
        draftsById,
        proposalsById: {},
        defaultDestinationPath: '/nas/ingest',
        collectionStore,
      }
    );

    assert.equal(confirmedToolCall.workbenchCleanupExecutedResult?.ok, true);
    assert.deepEqual(confirmedToolCall.workbenchCleanupExecutedResult?.clearedBookIds, ['lotr-1']);
    assert.deepEqual(confirmedToolCall.workbenchCleanupExecutedResult?.remainingBookIds, ['lotr-2']);

    // Verify persistent userData JSON registry on disk
    const reloadedStore = new PersistentCollectionStore({ userDataDir: tempUserData });
    const persistedEntries = reloadedStore.listEntries();
    assert.equal(persistedEntries.length, 1);
    const entry = persistedEntries[0];
    assert.equal(entry.edited, true);
    assert.equal(entry.inNas, true);
    assert.equal(entry.title, 'La Comunidad del Anillo');
    assert.equal(entry.author, 'J. R. R. Tolkien');
    assert.equal(entry.series, 'El Señor de los Anillos');
    assert.equal(entry.seriesIndex, '1');
    assert.equal(entry.publisher, 'Minotauro');
    assert.equal(entry.isbn, '9788445000663');
    assert.equal(entry.exportedAt, '2026-11-30T11:30:00.000Z');

    // 3. Verify integration with scan_local_library even after lotr-1 is no longer on the workbench
    // and even if no external directory is configured!
    const scanResult = scanLocalLibrary(
      {
        query: 'Comunidad del Anillo',
        author: 'Tolkien',
      },
      {
        config: {
          libraryPath: '',
          pathKind: null,
          permission: 'unset',
          updatedAt: '',
        },
        collectionStore: reloadedStore,
      }
    );

    assert.equal(scanResult.status, 'ok');
    assert.ok(scanResult.matches.length >= 1);
    const registryMatch = scanResult.matches.find((m) => m.sourceKind === 'collection_registry');
    assert.ok(registryMatch, 'Expected scan_local_library to return the persistent userData collection match');
    assert.equal(registryMatch.title, 'La Comunidad del Anillo');
    assert.equal(registryMatch.edited, true);
    assert.equal(registryMatch.inNas, true);
    assert.equal(registryMatch.series, 'El Señor de los Anillos');
    assert.equal(registryMatch.seriesIndex, '1');
  } finally {
    await fs.rm(tempUserData, { recursive: true, force: true });
  }
});

test('Prompt 8A.3: zero disk deletion guarantee — removing completed books from the workbench NEVER invokes fs.unlink, fs.rm, unlinkSync, or rmSync', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-p8a-zerodelete-'));
  const epubDir = path.join(tempRoot, 'epubs');
  const userDataDir = path.join(tempRoot, 'userData');
  await fs.mkdir(epubDir, { recursive: true });
  await fs.mkdir(userDataDir, { recursive: true });

  const file1 = path.join(epubDir, 'dune-1.epub');
  const file2 = path.join(epubDir, 'dune-2.epub');
  const payload1 = Buffer.from('EPUB-DUNE-1-ORIGINAL-BYTES-INTACT', 'utf8');
  const payload2 = Buffer.from('EPUB-DUNE-2-ORIGINAL-BYTES-INTACT', 'utf8');
  await fs.writeFile(file1, payload1);
  await fs.writeFile(file2, payload2);

  const b1 = makeFixtureBook({
    id: 'dune-1',
    filePath: file1,
    fileName: 'dune-1.epub',
    title: 'Dune',
    authorDisplay: 'Frank Herbert',
    series: 'Crónicas de Dune',
    seriesIndex: '1',
  });
  const b2 = makeFixtureBook({
    id: 'dune-2',
    filePath: file2,
    fileName: 'dune-2.epub',
    title: 'El mesías de Dune',
    authorDisplay: 'Frank Herbert',
    series: 'Crónicas de Dune',
    seriesIndex: '2',
  });

  const draftsById: Record<string, BookDraft> = {
    [b1.id]: markDraftExportedToNas(
      {
        ...createInitialDraft(b1),
        title: 'Dune (Edición Definitiva)',
      },
      '2026-11-30T12:00:00.000Z'
    ),
    [b2.id]: {
      ...createInitialDraft(b2),
      isEdited: true,
      exportedToNas: false,
    },
  };

  // Spy on all Node filesystem deletion primitives while running preview & clear
  let deleteCallCount = 0;
  const origUnlink = fs.unlink;
  const origRm = fs.rm;
  const origUnlinkSync = fsSync.unlinkSync;
  const origRmSync = fsSync.rmSync;

  (fs as unknown as { unlink: typeof fs.unlink }).unlink = (async (...args: Parameters<typeof fs.unlink>) => {
    deleteCallCount += 1;
    return origUnlink(...args);
  }) as typeof fs.unlink;
  (fs as unknown as { rm: typeof fs.rm }).rm = (async (...args: Parameters<typeof fs.rm>) => {
    deleteCallCount += 1;
    return origRm(...args);
  }) as typeof fs.rm;
  (fsSync as unknown as { unlinkSync: typeof fsSync.unlinkSync }).unlinkSync = ((
    ...args: Parameters<typeof fsSync.unlinkSync>
  ) => {
    deleteCallCount += 1;
    return origUnlinkSync(...args);
  }) as typeof fsSync.unlinkSync;
  (fsSync as unknown as { rmSync: typeof fsSync.rmSync }).rmSync = ((
    ...args: Parameters<typeof fsSync.rmSync>
  ) => {
    deleteCallCount += 1;
    return origRmSync(...args);
  }) as typeof fsSync.rmSync;

  try {
    const collectionStore = new PersistentCollectionStore({ userDataDir });

    const preview = previewWorkbenchCleanup({
      books: [b1, b2],
      draftsById,
    });
    assert.equal(preview.completedToClear.length, 1);
    assert.equal(preview.remainingOnWorkbench.length, 1);

    const clearResult = clearCompletedFromWorkbench({
      confirmed: true,
      books: [b1, b2],
      draftsById,
      collectionStore,
    });

    assert.equal(clearResult.ok, true);
    assert.deepEqual(clearResult.clearedBookIds, ['dune-1']);
    assert.deepEqual(clearResult.remainingBookIds, ['dune-2']);

    // Strictly 0 deletion calls
    assert.equal(deleteCallCount, 0, 'Expected 0 disk deletion calls during workbench cleanup');

    // Both files on disk must still exist and match byte-for-byte
    const diskBytes1 = await fs.readFile(file1);
    const diskBytes2 = await fs.readFile(file2);
    assert.deepEqual(diskBytes1, payload1);
    assert.deepEqual(diskBytes2, payload2);
  } finally {
    (fs as unknown as { unlink: typeof fs.unlink }).unlink = origUnlink;
    (fs as unknown as { rm: typeof fs.rm }).rm = origRm;
    (fsSync as unknown as { unlinkSync: typeof fsSync.unlinkSync }).unlinkSync = origUnlinkSync;
    (fsSync as unknown as { rmSync: typeof fsSync.rmSync }).rmSync = origRmSync;
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('Prompt 8B: proactive question format, direct chat trigger ("limpia la mesa y deja solo lo pendiente"), affirmative confirmation, and JSON fallback', async () => {
  const tempUserData = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-p8b-chat-'));
  try {
    // 1. Exact proactive question format for a completed saga/book
    assert.equal(
      buildProactiveWorkbenchCleanupQuestion('El Archivo de las Tormentas'),
      'Terminamos con El Archivo de las Tormentas y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?'
    );

    const bDone = makeFixtureBook({
      id: 'storm-1',
      title: 'El camino de los reyes (RAW)',
      series: 'El Archivo de las Tormentas',
      seriesIndex: '1',
    });
    const bPending = makeFixtureBook({
      id: 'mist-1',
      title: 'El Imperio Final',
      series: 'Nacidos de la Bruma',
      seriesIndex: '1',
    });

    const draftsById: Record<string, BookDraft> = {
      [bDone.id]: markDraftExportedToNas(
        {
          ...createInitialDraft(bDone),
          title: 'El camino de los reyes',
          series: 'El Archivo de las Tormentas',
          seriesIndex: '1',
        },
        '2026-11-30T15:00:00.000Z'
      ),
      [bPending.id]: {
        ...createInitialDraft(bPending),
        isEdited: true,
        exportedToNas: false,
      },
    };

    const plan = previewWorkbenchCleanup({
      books: [bDone, bPending],
      draftsById,
    });
    assert.equal(
      plan.confirmationQuestion,
      'Terminamos con El Archivo de las Tormentas y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?'
    );

    // 2. System prompt includes Rule 10 & JSON fallback for preview_workbench_cleanup
    const persona = new PersonaManager();
    const systemPrompt = persona.buildSystemPrompt(
      {
        assistantName: 'Nova',
        returnLibraryPhrase: 'vuelve a la biblioteca',
      },
      []
    );
    assert.ok(systemPrompt.includes('preview_workbench_cleanup'));
    assert.ok(
      systemPrompt.includes(
        'Terminamos con <Nombre de la saga/libro> y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?'
      )
    );

    // 3. JSON fallback parser recognizes preview_workbench_cleanup
    const parsedFallback = parseStructuredToolFallback(
      '{"reply":"Terminamos con El Archivo de las Tormentas y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?","tool_calls":[{"name":"preview_workbench_cleanup","arguments":{}}]}'
    );
    assert.ok(parsedFallback);
    assert.equal(parsedFallback.toolCalls.length, 1);
    assert.equal(parsedFallback.toolCalls[0].name, 'preview_workbench_cleanup');

    // 4. Direct chat request ("limpia la mesa y deja solo lo pendiente") & affirmative confirmation ("sí") in AiChatService
    const secretStore = new AiSecretStore({
      userDataDir: tempUserData,
    });
    secretStore.saveSettings({
      provider: 'openai_compatible',
      baseUrl: 'http://localhost:11434/v1',
      model: 'local-test',
      apiKey: 'test-key',
      assistantName: 'Nova',
    });
    const collectionStore = new PersistentCollectionStore({ userDataDir: tempUserData });
    const chatService = new AiChatService({
      secretStore,
      collectionStore,
      adapterOptions: {
        fetchFn: (async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      'Terminamos con El Archivo de las Tormentas y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?',
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )) as typeof fetch,
      },
    });

    const previewReply = await chatService.handleChatMessage({
      message: 'limpia la mesa y deja solo lo pendiente',
      books: [bDone, bPending],
      draftsById,
      proposalsById: {},
      libraryContext: [],
      defaultDestinationPath: '/nas/ingest',
    });

    assert.equal(previewReply.pendingConfirmation?.toolName, 'preview_workbench_cleanup');
    assert.deepEqual(
      previewReply.pendingConfirmation?.payload.workbenchCleanupPlan?.completedToClear.map(
        (c) => c.bookId
      ),
      ['storm-1']
    );
    assert.deepEqual(
      previewReply.pendingConfirmation?.payload.workbenchCleanupPlan?.remainingOnWorkbench.map(
        (r) => r.bookId
      ),
      ['mist-1']
    );

    // User replies "sí" -> executes clear_completed_from_workbench and persists to userData collection
    const confirmReply = await chatService.handleChatMessage({
      message: 'sí',
      hasPendingWorkbenchCleanup: true,
      books: [bDone, bPending],
      draftsById,
      proposalsById: {},
      libraryContext: [],
      defaultDestinationPath: '/nas/ingest',
    });

    assert.equal(confirmReply.actions.length, 1);
    assert.equal(confirmReply.actions[0].toolName, 'clear_completed_from_workbench');
    assert.deepEqual(confirmReply.actions[0].clearedCompletedBookIds, ['storm-1']);
    assert.equal(collectionStore.listEntries().length, 1);
    assert.equal(collectionStore.listEntries()[0].title, 'El camino de los reyes');
    assert.equal(collectionStore.listEntries()[0].inNas, true);
  } finally {
    await fs.rm(tempUserData, { recursive: true, force: true });
  }
});

