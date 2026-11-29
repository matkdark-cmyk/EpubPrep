import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { AiChatService } from '../electron/ai/chatService.ts';
import {
  LIBRARY_TOOL_DEFINITIONS,
  scanLocalLibrary,
  searchCatalogSources,
} from '../electron/ai/libraryTools.ts';
import { LocalLibraryAccessStore } from '../electron/ai/localLibraryStore.ts';
import { AiSecretStore } from '../electron/ai/secretStore.ts';
import { validateSafeHttpsUrl } from '../electron/ai/urlSafety.ts';
import { DEFAULT_SEARCH_SOURCES } from '../electron/db/sqlite.ts';
import type { FetchLike } from '../electron/providers/appleBooks.ts';
import type { SearchSourceConfig } from '../src/types/epub.ts';

function makeSources(overrides?: Partial<Record<string, boolean>>): SearchSourceConfig[] {
  return DEFAULT_SEARCH_SOURCES.map((src) => ({
    ...src,
    enabled: overrides && src.id in overrides ? Boolean(overrides[src.id]) : src.enabled,
    updatedAt: '2026-11-28T00:00:00.000Z',
  }));
}

test('search_catalog_sources respects enabled/disabled Settings sources and isolates per-provider timeouts', async () => {
  const calledUrls: string[] = [];

  // Enable Kobo Store (#1), Apple Books (#2), Open Library (#11); DISABLE Google Play Books & others
  const sources = makeSources({
    'kobo-store': true,
    'apple-books': true,
    'google-play-books': false,
    'buscalibre-cl': false,
    'amazon-kindle': false,
    'internet-archive': false,
    'open-library': true,
    'project-gutenberg': false,
  });

  const mockFetch: FetchLike = async (url, init) => {
    calledUrls.push(url);

    // Open Library hangs until AbortController times it out
    if (url.includes('openlibrary.org')) {
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        };
        if (init?.signal?.aborted) {
          onAbort();
          return;
        }
        init?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }

    // Kobo Store returns a valid JSON-LD item
    if (url.includes('kobo.com')) {
      const html = `
        <html><body>
          <script type="application/ld+json">
            {
              "@type": "Book",
              "name": "El nombre del viento",
              "author": { "name": "Patrick Rothfuss" },
              "url": "https://www.kobo.com/ww/es/ebook/el-nombre-del-viento",
              "offers": { "price": "9.99", "priceCurrency": "EUR" }
            }
          </script>
        </body></html>
      `;
      return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    // Apple Books returns Spanish catalog entries with HD artwork
    if (url.includes('itunes.apple.com')) {
      return new Response(
        JSON.stringify({
          resultCount: 2,
          results: [
            {
              trackName: 'El nombre del viento',
              artistName: 'Patrick Rothfuss',
              releaseDate: '2007-03-27T00:00:00Z',
              artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg',
            },
            {
              trackName: 'El temor de un hombre sabio',
              artistName: 'Patrick Rothfuss',
              releaseDate: '2011-03-01T00:00:00Z',
              artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({}), { status: 404 });
  };

  const result = await searchCatalogSources(
    { query: 'El nombre del viento', type: 'title', maxResults: 10 },
    {
      searchSources: sources,
      fetchFn: mockFetch,
      timeoutMs: 200,
      includeWikidata: false,
    }
  );

  // Disabled Google Books must NEVER be called
  assert.ok(
    !calledUrls.some((u) => u.includes('googleapis.com')),
    'Disabled source Google Books must never be requested'
  );
  assert.ok(result.skippedDisabledSources.includes('Google Play Books'));

  // Open Library timed out gracefully without breaking Kobo Store or Apple Books
  assert.ok(result.timedOutSources.includes('Open Library'));
  assert.ok(result.sourcesConsulted.includes('Kobo Store'));
  assert.ok(result.sourcesConsulted.includes('Apple Books'));
  assert.ok(result.items.length >= 2);

  // Kobo Store (#1 priority) wins the clickable https:// URL on the matching book
  const firstBook = result.items.find((i) => i.title === 'El nombre del viento');
  assert.ok(firstBook);
  assert.equal(firstBook?.referenceUrl, 'https://www.kobo.com/ww/es/ebook/el-nombre-del-viento');
  assert.equal(firstBook?.coverResolution, '1000×1500');
});

test('scan_local_library enforces strict permission gate across unset, denied, ask_every_time, one-time approval, and granted_always (folder + read-only SQLite)', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-local-lib-'));
  const libDir = path.join(tempRoot, 'books');
  const sagaDir = path.join(libDir, 'Patrick Rothfuss', 'Cronica del Asesino de Reyes');
  fs.mkdirSync(sagaDir, { recursive: true });
  fs.writeFileSync(path.join(sagaDir, '01 - El nombre del viento.epub'), 'placeholder');
  fs.writeFileSync(path.join(sagaDir, '02 - El temor de un hombre sabio.epub'), 'placeholder');

  // Create a Calibre-like SQLite metadata.db to verify dual read-only SQLite support
  const calibreDbPath = path.join(tempRoot, 'metadata.db');
  const db = new Database(calibreDbPath);
  db.exec(`
    CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, series_index REAL, path TEXT);
    CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE books_authors_link (book INTEGER, author INTEGER);
    CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE books_series_link (book INTEGER, series INTEGER);
    INSERT INTO authors (id, name) VALUES (1, 'Patrick Rothfuss');
    INSERT INTO series (id, name) VALUES (1, 'Crónica del Asesino de Reyes');
    INSERT INTO books (id, title, series_index, path) VALUES (1, 'El nombre del viento', 1, 'Patrick Rothfuss/El nombre del viento');
    INSERT INTO books_authors_link (book, author) VALUES (1, 1);
    INSERT INTO books_series_link (book, series) VALUES (1, 1);
  `);
  db.close();

  try {
    // 1. Empty directory -> needs_directory (zero disk access)
    const noDir = scanLocalLibrary(
      { query: 'Crónica del Asesino de Reyes' },
      {
        config: { libraryPath: '', pathKind: null, permission: 'unset', updatedAt: '' },
      }
    );
    assert.equal(noDir.status, 'needs_directory');
    assert.equal(noDir.matches.length, 0);

    // 2. unset, denied, ask_every_time WITHOUT UI-validated oneTimeApproved -> BLOCKED (needs_permission)
    // Even if LLM passed oneTimeApproved: true in tool params, main-process gate MUST block it!
    for (const perm of ['unset', 'denied', 'ask_every_time'] as const) {
      const blocked = scanLocalLibrary(
        { query: 'El nombre del viento', oneTimeApproved: true },
        {
          config: {
            libraryPath: libDir,
            pathKind: 'directory',
            permission: perm,
            updatedAt: '',
          },
          userValidatedOneTimeApproval: false,
        }
      );
      assert.equal(blocked.status, 'needs_permission', `Permission "${perm}" must block disk read`);
      assert.equal(blocked.matches.length, 0);
    }

    // 3. ask_every_time WITH UI-validated one-time approval -> executes read-only scan once
    const onceRes = scanLocalLibrary(
      { query: 'Crónica del Asesino de Reyes', author: 'Patrick Rothfuss' },
      {
        config: {
          libraryPath: libDir,
          pathKind: 'directory',
          permission: 'ask_every_time',
          updatedAt: '',
        },
        userValidatedOneTimeApproval: true,
      }
    );
    assert.equal(onceRes.status, 'ok');
    assert.equal(onceRes.available, true);
    assert.equal(onceRes.matches.length, 2);

    // 4. granted_always on folder -> executes automatically without one-time flag
    const alwaysFolderRes = scanLocalLibrary(
      { query: 'El nombre del viento' },
      {
        config: {
          libraryPath: libDir,
          pathKind: 'directory',
          permission: 'granted_always',
          updatedAt: '',
        },
      }
    );
    assert.equal(alwaysFolderRes.status, 'ok');
    assert.equal(alwaysFolderRes.matches.length, 1);

    // 5. granted_always on SQLite metadata.db -> opens strictly readonly: true and finds match
    const alwaysDbRes = scanLocalLibrary(
      { query: 'Crónica del Asesino de Reyes', author: 'Patrick Rothfuss' },
      {
        config: {
          libraryPath: calibreDbPath,
          pathKind: 'sqlite',
          permission: 'granted_always',
          updatedAt: '',
        },
      }
    );
    assert.equal(alwaysDbRes.status, 'ok');
    assert.equal(alwaysDbRes.pathKind, 'sqlite');
    assert.equal(alwaysDbRes.matches.length, 1);
    assert.equal(alwaysDbRes.matches[0].title, 'El nombre del viento');
    assert.equal(alwaysDbRes.matches[0].seriesIndex, '1');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('LocalLibraryAccessStore persists exclusively in userData, starts clean, handles unavailable paths, and source has zero hardcoded personal paths', () => {
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-userdata-'));
  try {
    const store = new LocalLibraryAccessStore({ userDataDir: tempUserData });

    // Fresh install starts empty with permission = 'unset'
    const initial = store.getConfig();
    assert.equal(initial.libraryPath, '');
    assert.equal(initial.pathKind, null);
    assert.equal(initial.permission, 'unset');

    // Saves strictly inside userDataDir
    const disconnectedPath = path.join(tempUserData, 'missing-disconnected-nas-folder');
    const saved = store.saveConfig({
      libraryPath: disconnectedPath,
      permission: 'granted_always',
    });
    assert.equal(saved.libraryPath, disconnectedPath);
    assert.equal(saved.permission, 'granted_always');
    assert.ok(fs.existsSync(store.getConfigFilePath()));
    assert.ok(store.getConfigFilePath().startsWith(tempUserData));

    // Disconnected / non-existent folder returns clean unavailable without throwing
    const unavailable = scanLocalLibrary(
      { query: 'Dune' },
      { config: store.getConfig() }
    );
    assert.equal(unavailable.status, 'unavailable');
    assert.equal(unavailable.available, false);

    // Revoke and forget clears path & permission cleanly
    const revoked = store.revokeAndForget();
    assert.equal(revoked.libraryPath, '');
    assert.equal(revoked.permission, 'unset');
    assert.equal(store.getConfig().libraryPath, '');

    // Verify Prompt 6 modules contain zero hardcoded personal paths or private NAS IPs
    const filesToAudit = [
      'electron/ai/localLibraryStore.ts',
      'electron/ai/catalogAndLocalScanner.ts',
      'electron/ai/urlSafety.ts',
      'electron/ai/libraryTools.ts',
      'electron/ai/chatService.ts',
    ];
    for (const rel of filesToAudit) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.ok(
        !/192\.168\.\d+\.\d+|C:\\Users\\/i.test(content),
        `Found hardcoded personal path or private IP in ${rel}`
      );
    }
  } finally {
    fs.rmSync(tempUserData, { recursive: true, force: true });
  }
});

test('Both tools run end-to-end with 0 books on the table and validateSafeHttpsUrl strictly enforces https:// before shell.openExternal', async () => {
  // 1. Strict https:// validation before shell.openExternal
  assert.equal(validateSafeHttpsUrl('https://www.kobo.com/ww/es/ebook/dune').ok, true);
  assert.equal(validateSafeHttpsUrl('http://www.kobo.com/ww/es/ebook/dune').ok, false);
  assert.equal(validateSafeHttpsUrl('javascript:alert(1)').ok, false);
  assert.equal(validateSafeHttpsUrl('file:///C:/Windows/System32/calc.exe').ok, false);
  assert.equal(validateSafeHttpsUrl('data:text/html,<script>alert(1)</script>').ok, false);
  assert.equal(validateSafeHttpsUrl('https://user:pass@example.com/book').ok, false);

  // Confirm both new tools are exposed in LIBRARY_TOOL_DEFINITIONS (used for both native tools & JSON fallback)
  const toolNames = LIBRARY_TOOL_DEFINITIONS.map((t) => t.name);
  assert.ok(toolNames.includes('search_catalog_sources'));
  assert.ok(toolNames.includes('scan_local_library'));

  // 2. End-to-end AiChatService with 0 books loaded on the editing table
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-zero-table-'));
  const userDataDir = path.join(tempRoot, 'userdata');
  const libDir = path.join(tempRoot, 'library');
  fs.mkdirSync(libDir, { recursive: true });
  fs.writeFileSync(path.join(libDir, 'Los juegos del hambre #1 - Los juegos del hambre.epub'), 'x');

  try {
    const secretStore = new AiSecretStore({ userDataDir });
    secretStore.saveSettings({
      provider: 'openai_compatible',
      baseUrl: 'https://mock-ai.local/v1',
      model: 'mock-model',
      apiKey: 'mock-token',
      assistantName: 'Nova',
    });
    const localStore = new LocalLibraryAccessStore({ userDataDir });

    const enabledSources = makeSources({
      'kobo-store': false,
      'apple-books': true,
      'google-play-books': false,
      'buscalibre-cl': false,
      'amazon-kindle': false,
      'internet-archive': false,
      'open-library': false,
      'project-gutenberg': false,
    });

    let llmCallIndex = 0;
    const progressEvents: string[] = [];

    const mockFetch: FetchLike = async (url) => {
      if (url.includes('mock-ai.local')) {
        llmCallIndex += 1;
        // Odd calls return tool_calls for both search_catalog_sources and scan_local_library; even calls synthesize reply
        if (llmCallIndex % 2 === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: '',
                    tool_calls: [
                      {
                        id: 'tc_1',
                        type: 'function',
                        function: {
                          name: 'search_catalog_sources',
                          arguments: JSON.stringify({
                            query: 'Los juegos del hambre',
                            type: 'title',
                            maxResults: 5,
                          }),
                        },
                      },
                      {
                        id: 'tc_2',
                        type: 'function',
                        function: {
                          name: 'scan_local_library',
                          arguments: JSON.stringify({
                            query: 'Los juegos del hambre',
                            author: 'Suzanne Collins',
                          }),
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
                  content: 'Aquí tienes el listado actualizado de la saga.',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('itunes.apple.com')) {
        return new Response(
          JSON.stringify({
            resultCount: 2,
            results: [
              {
                trackName: 'Los juegos del hambre',
                artistName: 'Suzanne Collins',
                releaseDate: '2008-09-14T00:00:00Z',
                artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg',
              },
              {
                trackName: 'En llamas',
                artistName: 'Suzanne Collins',
                releaseDate: '2009-09-01T00:00:00Z',
                artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('{}', { status: 404 });
    };

    const service = new AiChatService({
      secretStore,
      localLibraryStore: localStore,
      getSearchSources: () => enabledSources,
      adapterOptions: { fetchFn: mockFetch },
      providerTimeoutMs: 1000,
    });

    // Turn 1: 0 books in table, no directory configured yet -> returns online catalog + needs_directory card
    const turn1 = await service.handleChatMessage(
      {
        message: '¿Qué libros me faltan de Los juegos del hambre?',
        books: [],
        draftsById: {},
        proposalsById: {},
        libraryContext: [],
      },
      { onToolProgress: (msg) => progressEvents.push(msg) }
    );

    assert.ok(progressEvents.length >= 2, 'Should emit live progress indicators while running tools');
    assert.equal(turn1.libraryAccessPrompt?.kind, 'needs_directory');
    assert.equal(turn1.catalogResults?.length, 2);

    // User picks folder and approves one-time read (keeping ask_every_time policy)
    localStore.saveConfig({ libraryPath: libDir, permission: 'ask_every_time' });

    const turn2 = await service.handleChatMessage({
      message: '¿Qué libros me faltan de Los juegos del hambre?',
      oneTimeLibraryApproval: true,
      books: [],
      draftsById: {},
      proposalsById: {},
      libraryContext: [],
    });

    assert.equal(turn2.libraryAccessPrompt, undefined, 'No permission card needed once approved');
    assert.equal(turn2.catalogResults?.length, 2);
    const ownedBook = turn2.catalogResults?.find((b) => b.title === 'Los juegos del hambre');
    const missingBook = turn2.catalogResults?.find((b) => b.title === 'En llamas');
    assert.equal(ownedBook?.ownedInLibrary, true);
    assert.equal(missingBook?.ownedInLibrary, false);
    assert.ok(missingBook?.referenceUrl?.startsWith('https://'));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
