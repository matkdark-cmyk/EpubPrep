import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EpubPrepDatabase } from '../electron/db/sqlite.ts';
import { testDirectoryAccessPath } from '../electron/utils/fsCheck.ts';
import {
  acceptAllProposalsForBook,
  applyBulkAuthorAndSeries,
  applySelectedCover,
  assignSequentialSeriesIndices,
  countModifiedFields,
  createInitialDraft,
  formatRenamePreview,
  reorderBooksList,
  revertFieldToOriginal,
} from '../src/lib/reviewHelpers.ts';
import type { BookDraft, BookNormalizationProposal, EpubBook } from '../src/types/epub.ts';

function makeBook(id: string, title: string, fileName: string, author = 'Autor Inicial'): EpubBook {
  return {
    id,
    filePath: `/libros/${fileName}`,
    fileName,
    fileSizeBytes: 300000,
    opfPath: 'OEBPS/content.opf',
    epubVersion: '3.0',
    title,
    authors: [author],
    authorDisplay: author,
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
}

test('edición en bloque aplica Autor y Serie solo a seleccionados y conserva los demás intactos', () => {
  const b1 = makeBook('1', 'El imperio final', '01_imperio.epub', 'B. Sanderson');
  const b2 = makeBook('2', 'El pozo de la ascensión', '02_pozo.epub', 'B. Sanderson');
  const b3 = makeBook('3', 'Dune', 'dune.epub', 'Frank Herbert');

  const drafts: Record<string, BookDraft> = {
    '1': createInitialDraft(b1),
    '2': createInitialDraft(b2),
    '3': createInitialDraft(b3),
  };

  const updated = applyBulkAuthorAndSeries(drafts, new Set(['1', '2']), {
    author: 'Brandon Sanderson',
    series: 'Nacidos de la Bruma',
  });

  assert.equal(updated['1'].author, 'Brandon Sanderson');
  assert.equal(updated['1'].series, 'Nacidos de la Bruma');
  assert.equal(updated['2'].author, 'Brandon Sanderson');
  assert.equal(updated['2'].series, 'Nacidos de la Bruma');
  assert.equal(updated['3'].author, 'Frank Herbert');
  assert.equal(updated['3'].series, '');
});

test('numeración secuencial ordena por arrastre, título o archivo y asigna 1, 2, 3…', () => {
  const b1 = makeBook('a', 'Tercera parte', 'c_tomo3.epub');
  const b2 = makeBook('b', 'Primera parte', 'a_tomo1.epub');
  const b3 = makeBook('c', 'Segunda parte', 'b_tomo2.epub');
  const books = [b1, b2, b3];
  const drafts: Record<string, BookDraft> = {
    a: createInitialDraft(b1),
    b: createInitialDraft(b2),
    c: createInitialDraft(b3),
  };

  // By fileName
  const byFile = assignSequentialSeriesIndices(books, drafts, new Set(['a', 'b', 'c']), {
    sortBy: 'fileName',
    startAt: 1,
  });
  assert.deepEqual(
    byFile.orderedBooks.map((b) => b.id),
    ['b', 'c', 'a']
  );
  assert.equal(byFile.draftsById['b'].seriesIndex, '1');
  assert.equal(byFile.draftsById['c'].seriesIndex, '2');
  assert.equal(byFile.draftsById['a'].seriesIndex, '3');

  // Manual drag reorder + current order numbering starting at 10
  const reordered = reorderBooksList(byFile.orderedBooks, 'a', 'b');
  assert.deepEqual(
    reordered.map((b) => b.id),
    ['a', 'b', 'c']
  );
  const byCurrent = assignSequentialSeriesIndices(reordered, byFile.draftsById, new Set(['a', 'b']), {
    sortBy: 'current',
    startAt: 10,
  });
  assert.equal(byCurrent.draftsById['a'].seriesIndex, '10');
  assert.equal(byCurrent.draftsById['b'].seriesIndex, '11');
  assert.equal(byCurrent.draftsById['c'].seriesIndex, '2');
});

test('aceptar propuestas, cambiar portada en estado UI, revertir campos y vista previa de renombrado', () => {
  const book = makeBook('1', 'Ana de Avonlea [Ana la de Tejas Verdes 02]', 'ana02.epub', 'L.M. Montgomery');
  let draft = createInitialDraft(book);

  const proposal: BookNormalizationProposal = {
    bookId: '1',
    cleanedTitle: 'Ana de Avonlea',
    cleanedAuthor: 'Lucy Maud Montgomery',
    detectedSeries: 'Ana de las Tejas Verdes',
    detectedSeriesIndex: '2',
    currentTitleLanguage: 'es',
    currentDescriptionLanguage: 'unknown',
    suggestions: [
      {
        field: 'title',
        currentValue: book.title,
        proposedValue: 'Ana de Avonlea',
        source: 'normalizer',
        reason: 'Limpieza de título',
      },
      {
        field: 'author',
        currentValue: book.authorDisplay,
        proposedValue: 'Lucy Maud Montgomery',
        source: 'sqlite',
        reason: 'Diccionario SQLite',
      },
      {
        field: 'series',
        currentValue: '',
        proposedValue: 'Ana de las Tejas Verdes',
        source: 'sqlite',
        reason: 'Diccionario SQLite',
      },
      {
        field: 'seriesIndex',
        currentValue: '',
        proposedValue: '2',
        source: 'normalizer',
        reason: 'Índice detectado',
      },
    ],
    blockedNotes: [],
    coverCandidates: [],
    providerStatuses: [],
    appliedCanonicalAuthor: true,
    appliedCanonicalSeries: true,
  };

  draft = acceptAllProposalsForBook(draft, proposal);
  assert.equal(countModifiedFields(book, draft), 4);

  draft = applySelectedCover(draft, {
    source: 'appleBooks',
    label: 'Apple Books HD',
    previewUrl: 'https://example.com/1000x1500bb.jpg',
    remoteUrl: 'https://example.com/1000x1500bb.jpg',
    width: 1000,
    height: 1500,
  });
  assert.equal(countModifiedFields(book, draft), 5);

  draft = revertFieldToOriginal(book, draft, 'title');
  assert.equal(draft.title, book.title);
  assert.equal(countModifiedFields(book, draft), 4);

  const preview = formatRenamePreview('{author} - {series_part}{title}.epub', {
    author: 'Lucy Maud Montgomery',
    series: 'Ana de las Tejas Verdes',
    seriesIndex: '2',
    title: 'Ana: de Avonlea?',
  });
  assert.equal(preview, 'Lucy Maud Montgomery - Ana de las Tejas Verdes 02 - Ana de Avonlea.epub');
});

test('SQLite elimina alias canónicos y fsCheck valida acceso real a carpetas', async () => {
  const db = new EpubPrepDatabase({ dbPath: ':memory:' });
  try {
    const a = db.upsertCanonicalAuthor('E.L. James', 'E. L. James');
    const s = db.upsertCanonicalSeries('Saga X', 'Serie X');

    assert.equal(db.deleteCanonicalAuthor(a.id), true);
    assert.equal(db.listCanonicalAuthors().length, 0);

    assert.equal(db.deleteCanonicalSeries(s.id), true);
    assert.equal(db.listCanonicalSeries().length, 0);
  } finally {
    db.close();
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-access-'));
  try {
    const okResult = await testDirectoryAccessPath(tmpDir);
    assert.equal(okResult.ok, true);
    assert.equal(okResult.exists, true);
    assert.equal(okResult.writable, true);

    const missingResult = await testDirectoryAccessPath(path.join(tmpDir, 'no-existe'));
    assert.equal(missingResult.ok, false);
    assert.equal(missingResult.exists, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
