import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_NAS_INGEST_PATH,
  DEFAULT_RENAME_TEMPLATE,
  EpubPrepDatabase,
  createUserDataDatabase,
} from '../electron/db/sqlite.ts';

test('inicializa SQLite con ajustes por defecto y persiste cambios de configuración', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epubprep-db-'));
  try {
    const db = createUserDataDatabase(tmpDir);
    const initial = db.getSettings();

    assert.equal(initial.nasIngestPath, DEFAULT_NAS_INGEST_PATH);
    assert.equal(initial.transferMode, 'copy');
    assert.equal(initial.renameTemplate, DEFAULT_RENAME_TEMPLATE);
    assert.equal(initial.preferredLanguage, 'es');
    assert.equal(initial.theme, 'light');
    assert.equal(initial.backupDir, path.join(tmpDir, 'backups'));

    const updated = db.saveSettings({
      nasIngestPath: '\\\\192.168.31.13\\docker\\calibre-web-automated\\ingest-test',
      transferMode: 'move',
      theme: 'dark',
    });

    assert.equal(updated.nasIngestPath, '\\\\192.168.31.13\\docker\\calibre-web-automated\\ingest-test');
    assert.equal(updated.transferMode, 'move');
    assert.equal(updated.theme, 'dark');
    db.close();

    // Reopen from disk to confirm real persistence
    const reopened = createUserDataDatabase(tmpDir);
    const persisted = reopened.getSettings();
    assert.equal(persisted.transferMode, 'move');
    assert.equal(persisted.theme, 'dark');
    assert.equal(persisted.nasIngestPath, '\\\\192.168.31.13\\docker\\calibre-web-automated\\ingest-test');
    reopened.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('guarda, actualiza y resuelve alias canónicos de autores y series tolerando puntuación e iniciales', () => {
  const db = new EpubPrepDatabase({ dbPath: ':memory:' });
  try {
    const authorAlias = db.upsertCanonicalAuthor('L.M. Montgomery', 'Lucy Maud Montgomery');
    assert.equal(authorAlias.canonical, 'Lucy Maud Montgomery');

    // Matches variant with or without spaces after periods / different casing
    assert.equal(db.resolveCanonicalAuthor('L.M. Montgomery'), 'Lucy Maud Montgomery');
    assert.equal(db.resolveCanonicalAuthor('L. M. Montgomery'), 'Lucy Maud Montgomery');
    assert.equal(db.resolveCanonicalAuthor('l.m. montgomery'), 'Lucy Maud Montgomery');

    // Upsert updates existing variant cleanly without duplicating rows
    db.upsertCanonicalAuthor('L. M. Montgomery', 'Lucy Maud Montgomery');
    assert.equal(db.listCanonicalAuthors().length, 1);

    const seriesAlias = db.upsertCanonicalSeries(
      'Ana la de Tejas Verdes',
      'Ana de las Tejas Verdes'
    );
    assert.equal(seriesAlias.canonical, 'Ana de las Tejas Verdes');
    assert.equal(db.resolveCanonicalSeries('ana la de tejas verdes'), 'Ana de las Tejas Verdes');
    assert.equal(db.listCanonicalSeries().length, 1);
  } finally {
    db.close();
  }
});
