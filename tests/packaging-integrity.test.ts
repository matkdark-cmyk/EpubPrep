import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanupOrphanedTempFiles } from '../electron/epub/writer.ts';
import {
  clearJustUpdatedFlag,
  loadWorkspaceSession,
  markPendingUpdateRestart,
  saveWorkspaceSession,
} from '../electron/updater/sessionStore.ts';
import type { WorkspaceSessionSnapshot } from '../src/types/epub.ts';

test('limpieza de archivos temporales elimina epubprep-*.epub sin tocar archivos ajenos', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-clean-test-'));
  try {
    const tempA = path.join(dir, 'epubprep-1111.epub');
    const tempB = path.join(dir, 'epubprep-2222.epub');
    const unrelated = path.join(dir, 'mi-novela.epub');

    await fs.writeFile(tempA, 'tmp-a');
    await fs.writeFile(tempB, 'tmp-b');
    await fs.writeFile(unrelated, 'keep-me');

    const removed = await cleanupOrphanedTempFiles(dir, 0);
    assert.equal(removed, 2);

    const remaining = await fs.readdir(dir);
    assert.deepEqual(remaining, ['mi-novela.epub']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('electron-builder.yml configura asarUnpack para better-sqlite3/sharp, GitHub Releases (matkdark-cmyk/EpubPrep) y Windows NSIS + Portable', async () => {
  const yml = await fs.readFile(path.resolve('electron-builder.yml'), 'utf8');

  assert.match(yml, /asar:\s*true/);
  assert.match(yml, /provider:\s*github/);
  assert.match(yml, /owner:\s*matkdark-cmyk/);
  assert.match(yml, /repo:\s*EpubPrep/);
  assert.match(yml, /node_modules\/better-sqlite3\/\*\*\/\*/);
  assert.match(yml, /node_modules\/sharp\/\*\*\/\*/);
  assert.match(yml, /node_modules\/@img\/\*\*\/\*/);
  assert.match(yml, /\*\*\/\*\.node/);
  assert.match(yml, /\*\*\/\*\.dll/);
  assert.match(yml, /target:\s*nsis/);
  assert.match(yml, /target:\s*portable/);
  assert.match(yml, /language:\s*"3082"/);
});

test('workflow de GitHub Actions compila nativamente en windows-latest y publica actualizaciones en Releases', async () => {
  const workflow = await fs.readFile(
    path.resolve('.github/workflows/release-windows.yml'),
    'utf8'
  );

  assert.match(workflow, /runs-on:\s*windows-latest/);
  assert.match(workflow, /contents:\s*write/);
  assert.match(workflow, /branches:\s*\n\s*-\s*main/);
  assert.match(workflow, /npm run typecheck/);
  assert.match(workflow, /npm run test/);
  assert.match(workflow, /electron-builder --win --x64 --config electron-builder\.yml --publish always/);
  assert.match(workflow, /GH_TOKEN:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/);
});

test('los íconos de aplicación build/icon.ico y build/icon.png existen con firmas binarias válidas', async () => {
  const icoPath = path.resolve('build/icon.ico');
  const pngPath = path.resolve('build/icon.png');

  const [icoBuf, pngBuf] = await Promise.all([fs.readFile(icoPath), fs.readFile(pngPath)]);

  assert.equal(icoBuf.readUInt16LE(0), 0);
  assert.equal(icoBuf.readUInt16LE(2), 1);
  assert.ok(icoBuf.readUInt16LE(4) >= 5, 'El .ico debe incluir múltiples resoluciones');

  assert.equal(pngBuf[0], 0x89);
  assert.equal(pngBuf[1], 0x50);
  assert.equal(pngBuf[2], 0x4e);
  assert.equal(pngBuf[3], 0x47);
});

test('sesión de trabajo sobrevive actualización y reinicio sin pérdida de datos y detecta nueva versión', async () => {
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-session-test-'));
  try {
    const snapshot: WorkspaceSessionSnapshot = {
      version: '0.1.0',
      savedAt: '2026-11-28T11:00:00.000Z',
      bookPaths: ['C:\\Libros\\ana-01.epub', 'C:\\Libros\\ana-02.epub'],
      draftsByPath: {
        'C:\\Libros\\ana-01.epub': {
          bookId: 'book-1',
          title: 'Ana de las Tejas Verdes',
          author: 'Lucy Maud Montgomery',
          series: 'Ana de las Tejas Verdes',
          seriesIndex: '1',
          description: 'Novela clásica en español.',
          publisher: 'Editorial',
          date: '2020',
          isbn: '9788400000001',
          language: 'es',
          selectedCover: null,
          approved: true,
        },
      },
      proposalsByPath: {},
      selectedPaths: ['C:\\Libros\\ana-01.epub'],
      searchQuery: 'Tejas Verdes',
    };

    await saveWorkspaceSession(userDataDir, snapshot);
    await markPendingUpdateRestart(userDataDir, '0.1.0');

    // Simula el reinicio en la versión recién instalada 0.1.2
    const restored = await loadWorkspaceSession(userDataDir, '0.1.2');
    assert.equal(restored.currentVersion, '0.1.2');
    assert.equal(restored.justUpdatedFromVersion, '0.1.0');
    assert.ok(restored.snapshot);
    assert.deepEqual(restored.snapshot.bookPaths, ['C:\\Libros\\ana-01.epub', 'C:\\Libros\\ana-02.epub']);
    assert.equal(restored.snapshot.draftsByPath['C:\\Libros\\ana-01.epub']?.approved, true);
    assert.equal(restored.snapshot.draftsByPath['C:\\Libros\\ana-01.epub']?.series, 'Ana de las Tejas Verdes');
    assert.deepEqual(restored.snapshot.selectedPaths, ['C:\\Libros\\ana-01.epub']);
    assert.equal(restored.snapshot.searchQuery, 'Tejas Verdes');

    // Tras confirmar la notificación, se limpia la bandera y queda guardada la nueva versión
    await clearJustUpdatedFlag(userDataDir, '0.1.2');
    const secondBoot = await loadWorkspaceSession(userDataDir, '0.1.2');
    assert.equal(secondBoot.justUpdatedFromVersion, null);
    assert.equal(secondBoot.snapshot?.version, '0.1.2');
    assert.equal(secondBoot.snapshot?.bookPaths.length, 2);
  } finally {
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
