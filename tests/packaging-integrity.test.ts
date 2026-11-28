import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanupOrphanedTempFiles } from '../electron/epub/writer.ts';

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

test('electron-builder.yml configura asarUnpack para better-sqlite3/sharp y destinos Windows NSIS español + Portable', async () => {
  const yml = await fs.readFile(path.resolve('electron-builder.yml'), 'utf8');

  assert.match(yml, /asar:\s*true/);
  assert.match(yml, /node_modules\/better-sqlite3\/\*\*\/\*/);
  assert.match(yml, /node_modules\/sharp\/\*\*\/\*/);
  assert.match(yml, /node_modules\/@img\/\*\*\/\*/);
  assert.match(yml, /\*\*\/\*\.node/);
  assert.match(yml, /\*\*\/\*\.dll/);
  assert.match(yml, /target:\s*nsis/);
  assert.match(yml, /target:\s*portable/);
  assert.match(yml, /language:\s*"3082"/);
});

test('los íconos de aplicación build/icon.ico y build/icon.png existen con firmas binarias válidas', async () => {
  const icoPath = path.resolve('build/icon.ico');
  const pngPath = path.resolve('build/icon.png');

  const [icoBuf, pngBuf] = await Promise.all([fs.readFile(icoPath), fs.readFile(pngPath)]);

  // Windows ICO header: 00 00 01 00
  assert.equal(icoBuf.readUInt16LE(0), 0);
  assert.equal(icoBuf.readUInt16LE(2), 1);
  assert.ok(icoBuf.readUInt16LE(4) >= 5, 'El .ico debe incluir múltiples resoluciones');

  // PNG magic header: 89 50 4E 47
  assert.equal(pngBuf[0], 0x89);
  assert.equal(pngBuf[1], 0x50);
  assert.equal(pngBuf[2], 0x4e);
  assert.equal(pngBuf[3], 0x47);
});
