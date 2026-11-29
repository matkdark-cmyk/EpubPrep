import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AiChatService } from '../electron/ai/chatService.ts';
import {
  PersonaManager,
  matchesTriggerPhrase,
  normalizeTriggerPhrase,
} from '../electron/ai/personaManager.ts';
import {
  completeWithAiProvider,
  isAiProviderConfigured,
  isOpenCodeEndpoint,
  OPENCODE_DIAGNOSTIC_SESSION_ID,
  OPENCODE_USER_AGENT,
  parseStructuredToolFallback,
  testAiProviderConnection,
} from '../electron/ai/providerAdapter.ts';
import { AiSecretStore, type DecryptedAiConfig } from '../electron/ai/secretStore.ts';
import {
  autoOptimizeBooksBatch,
  cleanSpanishBookTitle,
  scoreCoverCandidate,
  selectBestCoverForBook,
} from '../electron/normalizer/autoOptimizer.ts';
import type {
  BookDraft,
  BookNormalizationProposal,
  EpubBook,
  ProviderCoverCandidate,
} from '../src/types/epub.ts';

function makeBook(overrides: Partial<EpubBook> & { id: string; title: string }): EpubBook {
  const { id, title, ...rest } = overrides;
  return {
    id,
    filePath: `/tmp/${id}.epub`,
    fileName: `${id}.epub`,
    fileSizeBytes: 450_000,
    opfPath: 'OEBPS/content.opf',
    epubVersion: '3.0',
    title,
    authors: ['Suzanne Collins'],
    authorDisplay: 'Suzanne Collins',
    series: 'Los juegos del hambre',
    seriesIndex: null,
    seriesSource: null,
    description: '',
    publisher: '',
    date: '',
    isbn: '',
    language: 'es',
    cover: null,
    warnings: [],
    ...rest,
  };
}

function makeDraft(book: EpubBook, overrides: Partial<BookDraft> = {}): BookDraft {
  return {
    bookId: book.id,
    title: book.title,
    author: book.authorDisplay,
    series: book.series ?? '',
    seriesIndex: book.seriesIndex ?? '',
    description: book.description,
    publisher: book.publisher,
    date: book.date,
    isbn: book.isbn,
    language: book.language || 'es',
    approved: false,
    selectedCover: null,
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<ProviderCoverCandidate>): ProviderCoverCandidate {
  return {
    provider: 'appleBooks',
    label: 'Apple Books HD',
    url: 'https://example.com/cover.jpg',
    width: 1000,
    height: 1500,
    ...overrides,
  };
}

function makeProposal(
  bookId: string,
  candidates: ProviderCoverCandidate[]
): BookNormalizationProposal {
  return {
    bookId,
    cleanedTitle: '',
    cleanedAuthor: '',
    detectedSeries: null,
    detectedSeriesIndex: null,
    currentTitleLanguage: 'es',
    currentDescriptionLanguage: 'es',
    suggestions: [],
    blockedNotes: [],
    coverCandidates: candidates,
    providerStatuses: [],
    appliedCanonicalAuthor: false,
    appliedCanonicalSeries: false,
  };
}

test('scoreCoverCandidate & selectBestCoverForBook upgrade low-res covers and enforce anti-degradation', () => {
  const lowResOriginal = scoreCoverCandidate({
    source: 'original',
    width: 300,
    height: 450,
    sizeBytes: 18_000,
  });
  const appleHd = scoreCoverCandidate({
    source: 'appleBooks',
    width: 1000,
    height: 1500,
    sizeBytes: 180_000,
  });
  const squareBadRatio = scoreCoverCandidate({
    source: 'googleBooks',
    width: 1200,
    height: 1200,
    sizeBytes: 220_000,
  });

  assert.ok(appleHd.score > lowResOriginal.score + 20, 'Apple Books HD should beat 300x450 original');
  assert.ok(appleHd.score > squareBadRatio.score, 'Vertical book cover should beat square cover');

  // Case A: Low-res original upgraded to Apple Books HD
  const bookLow = makeBook({
    id: 'b-low',
    title: 'Los Juegos Del Hambre',
    cover: {
      href: 'cover.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 18_000,
      sizeKb: 18,
      width: 300,
      height: 450,
      dataUrl: 'data:image/jpeg;base64,AAA',
    },
  });
  const upgrade = selectBestCoverForBook(
    bookLow,
    makeDraft(bookLow),
    makeProposal(bookLow.id, [
      makeCandidate({ provider: 'appleBooks', width: 1000, height: 1500 }),
    ])
  );
  assert.equal(upgrade.shouldReplace, true, 'Should replace low-res original with HD candidate');
  assert.equal(upgrade.selectedCover?.source, 'appleBooks');

  // Case B: Anti-degradation rule — original >= 950px with good ratio must NOT be replaced by smaller or square cover
  const bookHd = makeBook({
    id: 'b-hd',
    title: 'En llamas',
    cover: {
      href: 'cover.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 190_000,
      sizeKb: 190,
      width: 1000,
      height: 1500,
      dataUrl: 'data:image/jpeg;base64,BBB',
    },
  });
  const keepOriginal = selectBestCoverForBook(
    bookHd,
    makeDraft(bookHd),
    makeProposal(bookHd.id, [
      makeCandidate({ provider: 'appleBooks', width: 700, height: 1050 }),
      makeCandidate({ provider: 'googleBooks', width: 1200, height: 1200 }),
    ])
  );
  assert.equal(
    keepOriginal.shouldReplace,
    false,
    'Original >= 950px with good proportion must NEVER be degraded by smaller or square candidates'
  );
});

test('cleanSpanishBookTitle & autoOptimizeBooksBatch clean titles and NEVER invent alphabetical series indices', async () => {
  assert.equal(cleanSpanishBookTitle('Los Juegos Del Hambre'), 'Los juegos del hambre');
  assert.equal(
    cleanSpanishBookTitle('Harry Potter Y La Piedra Filosofal'),
    'Harry Potter y la piedra filosofal'
  );

  // Three books in a saga with NO verified indices and NO publish dates
  const b1 = makeBook({ id: 'u1', title: 'Amanecer En La Cosecha', series: 'Los juegos del hambre' });
  const b2 = makeBook({
    id: 'u2',
    title: 'Balada De Pájaros Cantores',
    series: 'Los juegos del hambre',
  });
  const b3 = makeBook({ id: 'u3', title: 'Los Juegos Del Hambre', series: 'Los juegos del hambre' });

  const drafts = {
    u1: makeDraft(b1),
    u2: makeDraft(b2),
    u3: makeDraft(b3),
  };

  const result = await autoOptimizeBooksBatch({
    books: [b1, b2, b3],
    draftsById: drafts,
    proposalsById: {},
    scope: 'all',
    useAiIfConfigured: false,
  });

  // Spanish title capitalization cleaned
  assert.equal(result.updatedDraftsById.u3.title, 'Los juegos del hambre');
  // Indices MUST remain empty (never fabricated alphabetically as 1, 2, 3)
  assert.equal(result.updatedDraftsById.u1.seriesIndex, '');
  assert.equal(result.updatedDraftsById.u2.seriesIndex, '');
  assert.equal(result.updatedDraftsById.u3.seriesIndex, '');
  assert.equal(result.stats.orderedCount, 0);
});

test('PersonaManager switches deterministically on secret phrase ignoring case, accents, and punctuation', () => {
  const manager = new PersonaManager();
  const cfg = {
    assistantName: 'Atlas',
    wakeAssistantPhrase: 'abrete sesamo',
    returnLibraryPhrase: 'vuelve a la biblioteca',
  };

  assert.equal(manager.getMode(), 'librarian');
  assert.equal(normalizeTriggerPhrase('¡Ábrete, SÉSAMO!'), 'abrete sesamo');
  assert.ok(matchesTriggerPhrase('Oye, ¡ábrete sésamo! por favor', cfg.wakeAssistantPhrase));

  // Normal librarian question keeps mode in 'librarian'
  const normal = manager.evaluateMessage('¿Cuántos libros tengo cargados?', cfg);
  assert.equal(normal.mode, 'librarian');
  assert.equal(normal.modeChanged, false);

  // Trigger phrase switches deterministically to 'assistant'
  const wake = manager.evaluateMessage('¡Ábrete, SÉSAMO!', cfg);
  assert.equal(wake.mode, 'assistant');
  assert.equal(wake.modeChanged, true);
  assert.ok(wake.transitionReply?.includes('Atlas'));

  // Follow-up messages stay in 'assistant' mode
  const followup = manager.evaluateMessage('Ayúdame a planificar mi semana', cfg);
  assert.equal(followup.mode, 'assistant');
  assert.equal(followup.modeChanged, false);

  // Return phrase switches back to 'librarian'
  const back = manager.evaluateMessage('¡Vuelve a la biblioteca, por favor!', cfg);
  assert.equal(back.mode, 'librarian');
  assert.equal(back.modeChanged, true);
});

test('AiSecretStore encrypts API key and wake phrase on disk and never exposes raw secrets in AiSettingsView', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-ai-store-'));
  try {
    const store = new AiSecretStore({ userDataDir: tempDir });
    const fakeKey = 'test-provider-credential-99887766';
    const fakePhrase = 'clave secreta de prueba';

    const view = store.saveSettings({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      apiKey: fakeKey,
      assistantName: 'Orión',
      wakeAssistantPhrase: fakePhrase,
      returnLibraryPhrase: 'regresa al catalogo',
      proactiveSuggestionsEnabled: true,
    });

    // View sent to renderer must NOT contain raw secrets
    const serializedView = JSON.stringify(view);
    assert.equal(view.hasApiKey, true);
    assert.equal(view.hasWakeAssistantPhrase, true);
    assert.ok(!serializedView.includes(fakeKey), 'AiSettingsView must never expose raw API key');
    assert.ok(
      !serializedView.includes(fakePhrase),
      'AiSettingsView must never expose raw secret phrase'
    );

    // Raw file on disk must NOT contain plaintext secrets
    const rawFile = fs.readFileSync(path.join(tempDir, 'ai-config.json'), 'utf8');
    assert.ok(!rawFile.includes(fakeKey), 'Disk file must store API key encrypted, not plaintext');
    assert.ok(
      !rawFile.includes(fakePhrase),
      'Disk file must store wake phrase encrypted, not plaintext'
    );

    // Main-process decryption recovers exact values
    const decrypted = store.getDecryptedConfig();
    assert.equal(decrypted.apiKey, fakeKey);
    assert.equal(decrypted.wakeAssistantPhrase, fakePhrase);
    assert.equal(decrypted.assistantName, 'Orión');
    assert.equal(decrypted.returnLibraryPhrase, 'regresa al catalogo');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('AiChatService & providerAdapter handle mocked tool calls, mandatory confirmation cards, and no-API-key mode', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-ai-chat-'));
  try {
    const store = new AiSecretStore({ userDataDir: tempDir });
    const book1 = makeBook({ id: 'dup-1', title: 'Los juegos del hambre', fileSizeBytes: 600_000 });
    const book2 = makeBook({ id: 'dup-2', title: 'Los juegos del hambre', fileSizeBytes: 280_000 });
    const drafts = { 'dup-1': makeDraft(book1), 'dup-2': makeDraft(book2) };

    // 1. Works gracefully without API key configured
    const serviceNoKey = new AiChatService({ secretStore: store });
    const noKeyRes = await serviceNoKey.handleChatMessage({
      message: 'Ordena mis libros',
      books: [book1, book2],
      draftsById: drafts,
      proposalsById: {},
      libraryContext: [],
    });
    assert.equal(noKeyRes.mode, 'librarian');
    assert.ok(noKeyRes.reply.includes('Ajustes'));

    // 2. Configure OpenAI-compatible mocked provider + secret wake phrase
    store.saveSettings({
      provider: 'openai_compatible',
      baseUrl: 'https://mock-provider.local/v1',
      model: 'mock-model',
      apiKey: 'mock-test-token',
      assistantName: 'Luna',
      wakeAssistantPhrase: 'modo libre',
    });

    // Structured JSON fallback parser check
    const parsedFallback = parseStructuredToolFallback(
      '{"reply":"Preparo el descarte","tool_calls":[{"name":"discard_duplicates","arguments":{"strategy":"keep_best_quality"}}]}'
    );
    assert.ok(parsedFallback);
    assert.equal(parsedFallback?.toolCalls[0]?.name, 'discard_duplicates');

    // Mock fetch returning native OpenAI tool call for discard_duplicates (must require confirmation!)
    const serviceMockedOpenAi = new AiChatService({
      secretStore: store,
      adapterOptions: {
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: 'He encontrado una copia duplicada de menor calidad.',
                    tool_calls: [
                      {
                        id: 'call_1',
                        type: 'function',
                        function: {
                          name: 'discard_duplicates',
                          arguments: JSON.stringify({
                            strategy: 'keep_best_quality',
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      },
    });

    const dupRes = await serviceMockedOpenAi.handleChatMessage({
      message: 'Descarta duplicados',
      books: [book1, book2],
      draftsById: drafts,
      proposalsById: {},
      libraryContext: [],
    });
    assert.equal(dupRes.actions.length, 0, 'discard_duplicates must NEVER execute silently');
    assert.ok(dupRes.pendingConfirmation, 'discard_duplicates must emit confirmation card');
    assert.equal(dupRes.pendingConfirmation?.toolName, 'discard_duplicates');
    assert.equal(dupRes.pendingConfirmation?.status, 'pending');
    assert.deepEqual(dupRes.pendingConfirmation?.payload.discardBookIds, ['dup-2']);

    // 3. Mock Gemini runner for prepare_nas_export (must also require confirmation!)
    store.saveSettings({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      apiKey: 'mock-gemini-token',
    });

    const geminiCfg: DecryptedAiConfig = store.getDecryptedConfig();
    assert.equal(isAiProviderConfigured(geminiCfg), true);

    const directGemini = await completeWithAiProvider(
      geminiCfg,
      {
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Hola' }],
      },
      {
        geminiRunner: async () => ({
          text: 'Respuesta simulada de Gemini',
          toolCalls: [],
        }),
      }
    );
    assert.equal(directGemini.text, 'Respuesta simulada de Gemini');

    const serviceMockedGemini = new AiChatService({
      secretStore: store,
      adapterOptions: {
        geminiRunner: async () => ({
          text: 'Listo para exportar al NAS cuando confirmes.',
          toolCalls: [
            {
              id: 'gem_call_1',
              name: 'prepare_nas_export',
              arguments: { bookIds: ['dup-1'] },
            },
          ],
        }),
      },
    });

    const nasRes = await serviceMockedGemini.handleChatMessage({
      message: 'Prepara el envío al NAS',
      books: [book1],
      draftsById: { 'dup-1': makeDraft(book1) },
      proposalsById: {},
      libraryContext: [],
      defaultDestinationPath: '\\\\NAS\\ingest',
    });
    assert.equal(nasRes.actions.length, 0, 'prepare_nas_export must NOT run without confirmation');
    assert.equal(nasRes.pendingConfirmation?.toolName, 'prepare_nas_export');
    assert.equal(nasRes.pendingConfirmation?.status, 'pending');
    assert.deepEqual(nasRes.pendingConfirmation?.payload.bookIds, ['dup-1']);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Public repository security check: zero hardcoded API keys or secret phrases in source files', () => {
  const dirsToScan = ['electron/ai', 'electron/normalizer', 'src/hooks', 'src/components'];
  const forbiddenPatterns = [
    /\bsk-[A-Za-z0-9_-]{20,}\b/,
    /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
    /\bAIza[0-9A-Za-z_-]{25,}\b/,
  ];

  for (const relDir of dirsToScan) {
    const absDir = path.resolve(process.cwd(), relDir);
    if (!fs.existsSync(absDir)) continue;
    for (const file of fs.readdirSync(absDir)) {
      if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
      const content = fs.readFileSync(path.join(absDir, file), 'utf8');
      for (const pattern of forbiddenPatterns) {
        assert.ok(
          !pattern.test(content),
          `Found potential hardcoded secret matching ${pattern} in ${relDir}/${file}`
        );
      }
    }
  }
});

test('OpenCode endpoints automatically receive User-Agent epubprep/1.0 and stable/diagnostic x-opencode-session headers', async () => {
  assert.equal(isOpenCodeEndpoint('https://opencode.ai/inference/go/openai/v1'), true);
  assert.equal(isOpenCodeEndpoint('https://api.opencode.ai/v1'), true);
  assert.equal(isOpenCodeEndpoint('https://api.openai.com/v1'), false);
  assert.equal(isOpenCodeEndpoint('http://localhost:11434/v1'), false);

  const capturedHeaders: Array<Record<string, string>> = [];
  const mockFetch = async (_url: string, init?: RequestInit) => {
    capturedHeaders.push({ ...((init?.headers ?? {}) as Record<string, string>) });
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'OK' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const openCodeConfig: DecryptedAiConfig = {
    provider: 'openai_compatible',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    model: 'kimi-k3',
    apiKey: 'mock-opencode-key',
    assistantName: 'Nova',
    wakeAssistantPhrase: '',
    returnLibraryPhrase: 'vuelve a la biblioteca',
    proactiveSuggestionsEnabled: true,
    encryptionBackend: 'safeStorage',
    updatedAt: '',
  };

  // 1. Chat completion with explicit session UUID sends exact User-Agent & x-opencode-session
  const sessionUuid = '11111111-2222-4333-8444-555555555555';
  await completeWithAiProvider(
    openCodeConfig,
    {
      systemPrompt: 'Test',
      messages: [{ role: 'user', content: 'Hola' }],
      sessionId: sessionUuid,
    },
    { fetchFn: mockFetch }
  );
  assert.equal(capturedHeaders[0]['User-Agent'], OPENCODE_USER_AGENT);
  assert.equal(capturedHeaders[0]['User-Agent'], 'epubprep/1.0');
  assert.equal(capturedHeaders[0]['x-opencode-session'], sessionUuid);

  // 2. Diagnostic connection test sends fixed OPENCODE_DIAGNOSTIC_SESSION_ID
  const pingRes = await testAiProviderConnection(openCodeConfig, { fetchFn: mockFetch });
  assert.equal(pingRes.ok, true);
  assert.equal(capturedHeaders[1]['User-Agent'], 'epubprep/1.0');
  assert.equal(capturedHeaders[1]['x-opencode-session'], OPENCODE_DIAGNOSTIC_SESSION_ID);

  // 3. Non-OpenCode OpenAI-compatible provider does NOT receive x-opencode-session
  await completeWithAiProvider(
    { ...openCodeConfig, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    {
      systemPrompt: 'Test',
      messages: [{ role: 'user', content: 'Hola' }],
      sessionId: sessionUuid,
    },
    { fetchFn: mockFetch }
  );
  assert.equal(capturedHeaders[2]['x-opencode-session'], undefined);
  assert.equal(capturedHeaders[2]['User-Agent'], undefined);
});

