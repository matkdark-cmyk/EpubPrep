import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { act, useState } from 'react';
import { Window } from 'happy-dom';
import { parseChatToolFallback } from '../electron/ai/chatService.ts';
import { MascotAssetStore } from '../electron/ai/mascotStore.ts';
import { AssistantCloud, LIBRARIAN_QUICK_QUESTIONS } from '../src/components/AssistantCloud.tsx';
import { AssistantMascot } from '../src/components/AssistantMascot.tsx';
import { useAssistant } from '../src/hooks/useAssistant.ts';
import { sanitizeAssistantReply } from '../src/lib/assistantSanitizer.ts';
import {
  DEFAULT_MASCOT_ASSETS,
  MASCOT_STATE_CATALOG,
  resolveMascotAsset,
  resolveMascotState,
} from '../src/lib/mascotState.ts';
import type { AiSettingsView, MascotState } from '../src/types/epub.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE_AI_SETTINGS: AiSettingsView = {
  provider: 'openai_compatible',
  baseUrl: 'https://opencode.ai/zen/v1',
  model: 'gpt-4o-mini',
  hasApiKey: true,
  assistantName: 'Nova',
  hasWakeAssistantPhrase: true,
  returnLibraryPhrase: 'vuelve a la biblioteca',
  proactiveSuggestionsEnabled: true,
  encryptionBackend: 'safeStorage',
  updatedAt: '2026-11-28T00:00:00.000Z',
};

async function setupDom() {
  const happyWindow = new Window({ url: 'http://localhost:3000/' });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    KeyboardEvent: globalThis.KeyboardEvent,
    MouseEvent: globalThis.MouseEvent,
    Event: globalThis.Event,
    HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
  };

  Object.assign(globalThis, {
    window: happyWindow,
    document: happyWindow.document,
    HTMLElement: happyWindow.HTMLElement,
    Node: happyWindow.Node,
    KeyboardEvent: happyWindow.KeyboardEvent,
    MouseEvent: happyWindow.MouseEvent,
    Event: happyWindow.Event,
    HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
  });

  const { createRoot } = await import('react-dom/client');
  const container = happyWindow.document.createElement('div');
  happyWindow.document.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);

  return {
    window: happyWindow,
    document: happyWindow.document,
    container,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      await happyWindow.happyDOM.close();
      Object.assign(globalThis, prev);
    },
  };
}

test('resolveMascotState enforces strict 7-state precedence and exporting_success auto-returns after 3 seconds', async (t) => {
  // 1. exporting_success beats everything
  assert.equal(
    resolveMascotState({
      isExportingSuccess: true,
      isThinking: true,
      hasError: true,
      isAiConnected: false,
      personaMode: 'assistant',
      hasUnreadProactiveSuggestions: true,
    }),
    'exporting_success'
  );

  // 2. thinking beats error, sleeping, personal_mode, proactive, sorting_books
  assert.equal(
    resolveMascotState({
      isExportingSuccess: false,
      isThinking: true,
      hasError: true,
      isAiConnected: false,
      personaMode: 'assistant',
      hasUnreadProactiveSuggestions: true,
    }),
    'thinking'
  );

  // 3. error_confused beats sleeping, personal_mode, proactive, sorting_books
  assert.equal(
    resolveMascotState({
      isExportingSuccess: false,
      isThinking: false,
      hasError: true,
      isAiConnected: false,
      personaMode: 'assistant',
      hasUnreadProactiveSuggestions: true,
    }),
    'error_confused'
  );

  // 4. sleeping beats personal_mode, proactive, sorting_books when AI is disconnected
  assert.equal(
    resolveMascotState({
      isExportingSuccess: false,
      isThinking: false,
      hasError: false,
      isAiConnected: false,
      personaMode: 'assistant',
      hasUnreadProactiveSuggestions: true,
    }),
    'sleeping'
  );

  // 5. personal_mode beats proactive & sorting_books when AI is connected
  assert.equal(
    resolveMascotState({
      isExportingSuccess: false,
      isThinking: false,
      hasError: false,
      isAiConnected: true,
      personaMode: 'assistant',
      hasUnreadProactiveSuggestions: true,
    }),
    'personal_mode'
  );

  // 6. proactive_idea beats sorting_books in librarian mode
  assert.equal(
    resolveMascotState({
      isExportingSuccess: false,
      isThinking: false,
      hasError: false,
      isAiConnected: true,
      personaMode: 'librarian',
      hasUnreadProactiveSuggestions: true,
    }),
    'proactive_idea'
  );

  // 7. sorting_books is default active librarian state
  assert.equal(
    resolveMascotState({
      isExportingSuccess: false,
      isThinking: false,
      hasError: false,
      isAiConnected: true,
      personaMode: 'librarian',
      hasUnreadProactiveSuggestions: false,
    }),
    'sorting_books'
  );

  // Verify 3-second automatic return from exporting_success inside useAssistant
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = await setupDom();
  try {
    let latestState: MascotState = 'sleeping';
    let triggerSuccess: ((ms?: number) => void) | null = null;

    function HookProbe() {
      const assistant = useAssistant({
        books: [],
        draftsById: {},
        proposalsById: {},
        blockSortModes: {},
        duplicatesById: {},
        missingCountsByBlockId: {},
        defaultDestinationPath: '',
        onApplyToolActions: () => {},
        onConfirmDiscardDuplicates: () => {},
        onConfirmPrepareNasExport: () => {},
      });
      latestState = assistant.mascotState;
      triggerSuccess = assistant.triggerExportSuccess;
      return <div data-state={assistant.mascotState} />;
    }

    await act(async () => {
      dom.root.render(<HookProbe />);
    });

    assert.equal(latestState, 'sleeping');

    await act(async () => {
      triggerSuccess?.();
    });
    assert.equal(latestState, 'exporting_success');

    // Before 3000ms it stays in exporting_success
    await act(async () => {
      t.mock.timers.tick(2500);
    });
    assert.equal(latestState, 'exporting_success');

    // At 3000ms it automatically reverts to underlying state ('sleeping')
    await act(async () => {
      t.mock.timers.tick(600);
    });
    assert.equal(latestState, 'sleeping');
  } finally {
    await dom.cleanup();
    t.mock.timers.reset();
  }
});

test('All 7 default .webp assets exist, fallback degrades cleanly without broken image, and userData overrides take priority', () => {
  const mascotDir = path.resolve(process.cwd(), 'src/assets/mascot');
  const expectedStates: MascotState[] = [
    'sleeping',
    'sorting_books',
    'thinking',
    'personal_mode',
    'proactive_idea',
    'exporting_success',
    'error_confused',
  ];

  assert.equal(MASCOT_STATE_CATALOG.length, 7);
  for (const state of expectedStates) {
    const filePath = path.join(mascotDir, `${state}.webp`);
    assert.ok(fs.existsSync(filePath), `Expected mascot asset ${state}.webp to exist`);
    assert.ok(
      DEFAULT_MASCOT_ASSETS[state].endsWith(`${state}.webp`),
      `DEFAULT_MASCOT_ASSETS.${state} should resolve to ${state}.webp`
    );
  }

  // Fallback chain: failed primary -> sorting_books.webp -> null (SVG fallback)
  const fallbackToSorting = resolveMascotAsset(
    'thinking',
    undefined,
    new Set([DEFAULT_MASCOT_ASSETS.thinking])
  );
  assert.equal(fallbackToSorting.src, DEFAULT_MASCOT_ASSETS.sorting_books);
  assert.equal(fallbackToSorting.isFallback, true);

  const fallbackToSvg = resolveMascotAsset(
    'thinking',
    undefined,
    new Set([DEFAULT_MASCOT_ASSETS.thinking, DEFAULT_MASCOT_ASSETS.sorting_books])
  );
  assert.equal(fallbackToSvg.src, null);
  assert.equal(fallbackToSvg.isFallback, true);

  // MascotAssetStore saves local overrides strictly inside userData and prioritizes them over defaults
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-mascot-userdata-'));
  const tempSrcFile = path.join(tempUserData, 'custom-worm.png');
  const badSrcFile = path.join(tempUserData, 'bad.txt');
  try {
    // Minimal 1x1 PNG bytes
    fs.writeFileSync(
      tempSrcFile,
      Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
        'hex'
      )
    );
    fs.writeFileSync(badSrcFile, 'not an image');

    const store = new MascotAssetStore({ userDataDir: tempUserData });
    const initial = store.getPreferences();
    assert.equal(initial.backgroundMode, 'transparent');
    assert.equal(initial.size, 'medium');
    assert.equal(initial.visible, true);

    assert.throws(() => store.setCustomOverride('sleeping', badSrcFile));

    const updated = store.setCustomOverride('sleeping', tempSrcFile);
    assert.ok(updated.customOverrides.sleeping?.dataUrl.startsWith('data:image/png;base64,'));

    const resolvedCustom = resolveMascotAsset('sleeping', updated.customOverrides);
    assert.equal(resolvedCustom.isCustom, true);
    assert.equal(resolvedCustom.src, updated.customOverrides.sleeping?.dataUrl);

    const reset = store.resetOverrides();
    assert.equal(reset.customOverrides.sleeping, undefined);
    const resolvedAfterReset = resolveMascotAsset('sleeping', reset.customOverrides);
    assert.equal(resolvedAfterReset.isCustom, false);
    assert.equal(resolvedAfterReset.src, DEFAULT_MASCOT_ASSETS.sleeping);
  } finally {
    fs.rmSync(tempUserData, { recursive: true, force: true });
  }
});

test('AssistantMascot + AssistantCloud open/close via mascot click and Escape, fire quick chips, and send manual textarea queries', async () => {
  const dom = await setupDom();
  const sentMessages: string[] = [];

  function InteractiveHarness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <AssistantCloud
          isOpen={open}
          mode="librarian"
          mascotState="sorting_books"
          mascotVisible={true}
          mascotSize="medium"
          aiSettings={BASE_AI_SETTINGS}
          isConfigured={true}
          messages={[
            {
              id: 'm1',
              role: 'assistant',
              content: 'Historial persistente de sesión',
              mode: 'librarian',
              timestamp: '2026-11-28T00:00:00.000Z',
            },
          ]}
          isThinking={false}
          lastError={null}
          proactiveSuggestions={[]}
          onSendMessage={(msg) => sentMessages.push(msg)}
          onRunAutoOptimize={() => {}}
          onConfirmAction={() => {}}
          onCancelAction={() => {}}
          onDismissError={() => {}}
          onResetChat={() => {}}
          onOpenAiSettings={() => {}}
          onClose={() => setOpen(false)}
        />
        <AssistantMascot
          state="sorting_books"
          assistantName="Nova"
          visible={true}
          backgroundMode="transparent"
          size="medium"
          isCloudOpen={open}
          proactiveCount={0}
          onToggleCloud={() => setOpen((prev) => !prev)}
        />
      </>
    );
  }

  try {
    await act(async () => {
      dom.root.render(<InteractiveHarness />);
    });

    // Initially closed
    assert.equal(dom.document.querySelector('[data-testid="assistant-cloud"]'), null);
    const mascotBtn = dom.document.querySelector(
      '[data-testid="assistant-mascot-button"]'
    ) as HTMLButtonElement | null;
    assert.ok(mascotBtn, 'Mascot button should be rendered');

    // Click mascot -> opens cloud
    await act(async () => {
      mascotBtn.click();
    });
    assert.ok(
      dom.document.querySelector('[data-testid="assistant-cloud"]'),
      'Cloud should open when clicking mascot'
    );

    // Click quick-question chip -> fires onSendMessage with exact librarian prompt
    const firstChip = dom.document.querySelector(
      `[data-testid="quick-chip-${LIBRARIAN_QUICK_QUESTIONS[0].id}"]`
    ) as HTMLButtonElement | null;
    assert.ok(firstChip, 'First librarian quick chip should render');
    await act(async () => {
      firstChip.click();
    });
    assert.equal(sentMessages[0], LIBRARIAN_QUICK_QUESTIONS[0].prompt);

    // Type manual query in bottom textarea and press Enter -> sends message
    const textarea = dom.document.querySelector(
      '[data-testid="assistant-cloud-input"]'
    ) as HTMLTextAreaElement | null;
    assert.ok(textarea, 'Bottom textarea should render');
    assert.equal(textarea.disabled, false);

    const nativeValueSetter = Object.getOwnPropertyDescriptor(
      dom.window.HTMLTextAreaElement.prototype,
      'value'
    )?.set;

    await act(async () => {
      nativeValueSetter?.call(textarea, 'Ordena Harry Potter en orden de publicación');
      textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }) as unknown as Event);
    });

    await act(async () => {
      textarea.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'Enter',
          shiftKey: false,
          bubbles: true,
        }) as unknown as Event
      );
    });
    assert.equal(sentMessages[1], 'Ordena Harry Potter en orden de publicación');

    // Press Escape -> closes cloud
    await act(async () => {
      dom.window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    assert.equal(
      dom.document.querySelector('[data-testid="assistant-cloud"]'),
      null,
      'Cloud should close on Escape'
    );

    // Reopen via mascot click -> session history is preserved
    await act(async () => {
      mascotBtn.click();
    });
    const cloudEl = dom.document.querySelector('[data-testid="assistant-cloud"]');
    assert.ok(cloudEl?.textContent?.includes('Historial persistente de sesión'));
  } finally {
    await dom.cleanup();
  }
});

test('Sleeping state renders cleanly with Zzz overlay, direct Settings CTA, local auto-optimize button, disabled input, and zero console errors', async () => {
  const dom = await setupDom();
  const consoleErrors: unknown[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    consoleErrors.push(args);
  };

  let openedSettings = false;
  let ranLocalOptimize = false;

  try {
    await act(async () => {
      dom.root.render(
        <>
          <AssistantCloud
            isOpen={true}
            mode="librarian"
            mascotState="sleeping"
            mascotVisible={true}
            mascotSize="medium"
            aiSettings={{ ...BASE_AI_SETTINGS, hasApiKey: false, assistantName: 'Lector' }}
            isConfigured={false}
            messages={[]}
            isThinking={false}
            lastError={null}
            proactiveSuggestions={[]}
            onSendMessage={() => {}}
            onRunAutoOptimize={() => {
              ranLocalOptimize = true;
            }}
            onConfirmAction={() => {}}
            onCancelAction={() => {}}
            onDismissError={() => {}}
            onResetChat={() => {}}
            onOpenAiSettings={() => {
              openedSettings = true;
            }}
            onClose={() => {}}
          />
          <AssistantMascot
            state="sleeping"
            assistantName="Lector"
            visible={true}
            backgroundMode="transparent"
            size="medium"
            isCloudOpen={true}
            proactiveCount={0}
            onToggleCloud={() => {}}
          />
        </>
      );
    });

    // Sleeping overlay Zzz + tooltip
    assert.ok(
      dom.document.querySelector('[data-testid="mascot-overlay-sleeping"]'),
      'Zzz overlay should render in sleeping state'
    );
    const mascotBtn = dom.document.querySelector(
      '[data-testid="assistant-mascot-button"]'
    ) as HTMLButtonElement | null;
    assert.ok(
      mascotBtn?.title.includes('Lector está durmiendo'),
      'Tooltip should mention assistant name sleeping'
    );

    // Status badge & sleeping panel
    const statusBadge = dom.document.querySelector('[data-testid="assistant-cloud-status"]');
    assert.equal(statusBadge?.textContent?.trim(), 'Durmiendo');
    assert.ok(dom.document.querySelector('[data-testid="assistant-sleeping-panel"]'));

    // Connect AI button & Local auto-optimize button work
    const connectBtn = dom.document.querySelector(
      '[data-testid="assistant-connect-ai-btn"]'
    ) as HTMLButtonElement | null;
    const localOptBtn = dom.document.querySelector(
      '[data-testid="assistant-local-optimize-btn"]'
    ) as HTMLButtonElement | null;
    assert.ok(connectBtn && localOptBtn);

    await act(async () => {
      connectBtn.click();
      localOptBtn.click();
    });
    assert.equal(openedSettings, true);
    assert.equal(ranLocalOptimize, true);

    // Textarea must be disabled while sleeping
    const textarea = dom.document.querySelector(
      '[data-testid="assistant-cloud-input"]'
    ) as HTMLTextAreaElement | null;
    assert.equal(textarea?.disabled, true);

    assert.equal(consoleErrors.length, 0, `Expected 0 console errors, got ${consoleErrors.length}`);
  } finally {
    console.error = origError;
    await dom.cleanup();
  }
});

test('SeriesCleanupConfirmationCard renders 15px interactive saga cleanup plan, supports swapping kept edition, destination toggle, confirmation, and Open Duplicates Folder button', async () => {
  const dom = await setupDom();
  let capturedConfirmOptions: {
    destinationMode: string;
    baseDir?: string;
    finalKeepIds: string[];
    finalDiscardIds: string[];
  } | null = null;
  let openedFolderPath = '';

  const samplePlan = {
    planId: 'plan-got-ui-1',
    seriesName: 'Canción de hielo y fuego',
    sagaFolderName: 'Canción de hielo y fuego duplicados',
    orderMode: 'publication' as const,
    keepItems: [
      {
        bookId: 'got-ed-1',
        fileName: 'Juego de tronos (Ilustrada).epub',
        filePath: '/tmp/Juego de tronos (Ilustrada).epub',
        originalTitle: 'Juego de tronos [Edición Ilustrada]',
        cleanTitle: 'Juego de tronos',
        author: 'George R. R. Martin',
        series: 'Canción de hielo y fuego',
        seriesIndex: '1',
        canonicalKey: 'juego de tronos',
        groupKey: 'grp-got-1',
        coverSummary: '1050 × 1580',
        fileSizeKb: 1200,
        qualityScore: 95,
      },
      {
        bookId: 'cok-ed-1',
        fileName: 'Choque de reyes.epub',
        filePath: '/tmp/Choque de reyes.epub',
        originalTitle: 'Choque de reyes',
        cleanTitle: 'Choque de reyes',
        author: 'George R. R. Martin',
        series: 'Canción de hielo y fuego',
        seriesIndex: '2',
        canonicalKey: 'choque de reyes',
        groupKey: null,
        coverSummary: '1000 × 1500',
        fileSizeKb: 980,
        qualityScore: 90,
      },
    ],
    discardItems: [
      {
        bookId: 'got-ed-2',
        fileName: 'Juego de tronos (Bolsillo).epub',
        filePath: '/tmp/Juego de tronos (Bolsillo).epub',
        title: 'Juego de tronos (Bolsillo)',
        author: 'George R. R. Martin',
        series: 'Canción de hielo y fuego',
        seriesIndex: '1',
        canonicalKey: 'juego de tronos',
        groupKey: 'grp-got-1',
        duplicateOfBookId: 'got-ed-1',
        duplicateOfTitle: 'Juego de tronos',
        reason: 'Edición duplicada con menor resolución de portada',
        isDamaged: false,
        coverSummary: '500 × 750',
        fileSizeKb: 550,
        qualityScore: 68,
      },
    ],
    splitVolumeWarnings: ['Se detectaron tomos partidos legítimos: Tormenta de espadas I y II.'],
    orderedBookIds: ['got-ed-1', 'cok-ed-1'],
    updatedDraftsById: {},
    suggestedDestinationMode: 'folder' as const,
    suggestedBaseDir: '/tmp/duplicados-base',
    confirmationQuestion: '¿Quieres mover los duplicados y ordenar la saga en su orden correspondiente?',
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  try {
    await act(async () => {
      dom.root.render(
        <AssistantCloud
          isOpen={true}
          mode="librarian"
          mascotState="sorting_books"
          mascotVisible={true}
          mascotSize="medium"
          aiSettings={BASE_AI_SETTINGS}
          isConfigured={true}
          messages={[
            {
              id: 'msg-cleanup-1',
              role: 'assistant',
              content:
                'Revisé **Canción de hielo y fuego**. ¿Quieres mover los duplicados y ordenar la saga en su orden correspondiente?',
              mode: 'librarian',
              timestamp: '2026-01-01T00:00:00.000Z',
              pendingConfirmation: {
                id: 'conf-cleanup-1',
                toolName: 'analyze_series_cleanup',
                title: 'Confirmar orden y limpieza de «Canción de hielo y fuego»',
                summary: samplePlan.confirmationQuestion,
                details: [],
                payload: {
                  cleanupPlan: samplePlan,
                },
                status: 'pending',
              },
            },
          ]}
          isThinking={false}
          lastError={null}
          proactiveSuggestions={[]}
          duplicateQuarantineConfig={{
            mode: 'folder',
            baseDir: '/tmp/duplicados-base',
            updatedAt: '',
          }}
          onSendMessage={() => {}}
          onRunAutoOptimize={() => {}}
          onConfirmAction={() => {}}
          onConfirmSeriesCleanup={(_msgId, _conf, options) => {
            capturedConfirmOptions = {
              destinationMode: options.destinationMode,
              baseDir: options.baseDir,
              finalKeepIds: options.finalKeepItems.map((k) => k.bookId),
              finalDiscardIds: options.finalDiscardItems.map((d) => d.bookId),
            };
          }}
          onCancelAction={() => {}}
          onOpenLocalFolder={(folderPath) => {
            openedFolderPath = folderPath;
          }}
          onDismissError={() => {}}
          onResetChat={() => {}}
          onOpenAiSettings={() => {}}
          onClose={() => {}}
        />
      );
    });

    const card = dom.document.querySelector('[data-testid="series-cleanup-confirmation-card"]');
    assert.ok(card, 'SeriesCleanupConfirmationCard must render');
    assert.ok(card.className.includes('text-[15px]'), 'Card must use 15px base typography');
    assert.ok(card.textContent?.includes('#1'));
    assert.ok(card.textContent?.includes('#2'));
    assert.ok(card.textContent?.includes('Juego de tronos (Bolsillo).epub'));
    assert.ok(card.textContent?.includes('Tormenta de espadas I y II'));

    // Click "Conservar esta copia" to swap got-ed-2 into keepItems and got-ed-1 into discardItems
    const swapBtn = Array.from(card.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Conservar esta copia')
    );
    assert.ok(swapBtn, 'Swap edition button should exist');
    await act(async () => {
      swapBtn.click();
    });

    // Click confirm button
    const confirmBtn = dom.document.querySelector(
      '[data-testid="confirm-series-cleanup-btn"]'
    ) as HTMLButtonElement | null;
    assert.ok(confirmBtn);
    await act(async () => {
      confirmBtn.click();
    });

    assert.ok(capturedConfirmOptions);
    const confirmedOpts = capturedConfirmOptions as {
      destinationMode: string;
      baseDir?: string;
      finalKeepIds: string[];
      finalDiscardIds: string[];
    };
    assert.deepEqual(confirmedOpts.finalKeepIds, ['got-ed-2', 'cok-ed-1']);
    assert.deepEqual(confirmedOpts.finalDiscardIds, ['got-ed-1']);
    assert.equal(confirmedOpts.destinationMode, 'folder');

    // Re-render in confirmed state and verify "Abrir carpeta de duplicados" button triggers onOpenLocalFolder
    await act(async () => {
      dom.root.render(
        <AssistantCloud
          isOpen={true}
          mode="librarian"
          mascotState="sorting_books"
          mascotVisible={true}
          mascotSize="medium"
          aiSettings={BASE_AI_SETTINGS}
          isConfigured={true}
          messages={[
            {
              id: 'msg-cleanup-1',
              role: 'assistant',
              content: 'Listo.',
              mode: 'librarian',
              timestamp: '2026-01-01T00:00:00.000Z',
              pendingConfirmation: {
                id: 'conf-cleanup-1',
                toolName: 'analyze_series_cleanup',
                title: 'Confirmar orden y limpieza de «Canción de hielo y fuego»',
                summary: samplePlan.confirmationQuestion,
                details: [],
                payload: {
                  cleanupPlan: samplePlan,
                },
                status: 'confirmed',
                executionResult: {
                  ok: true,
                  planId: samplePlan.planId,
                  seriesName: samplePlan.seriesName,
                  destinationMode: 'folder',
                  targetFolderPath: '/tmp/duplicados-base/Canción de hielo y fuego duplicados',
                  orderedCount: 2,
                  discardedCount: 1,
                  discardedBookIds: ['got-ed-1'],
                  discardedFilePaths: ['/tmp/Juego de tronos (Ilustrada).epub'],
                  movedFiles: [],
                  failedFiles: [],
                  summary: 'Listo: 2 libros ordenados y 1 duplicado apartado.',
                },
              },
            },
          ]}
          isThinking={false}
          lastError={null}
          proactiveSuggestions={[]}
          onSendMessage={() => {}}
          onRunAutoOptimize={() => {}}
          onConfirmAction={() => {}}
          onCancelAction={() => {}}
          onOpenLocalFolder={(folderPath) => {
            openedFolderPath = folderPath;
          }}
          onDismissError={() => {}}
          onResetChat={() => {}}
          onOpenAiSettings={() => {}}
          onClose={() => {}}
        />
      );
    });

    const openFolderBtn = Array.from(dom.document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Abrir carpeta de duplicados')
    );
    assert.ok(openFolderBtn, 'Abrir carpeta de duplicados button must appear when confirmed');
    await act(async () => {
      openFolderBtn.click();
    });
    assert.equal(openedFolderPath, '/tmp/duplicados-base/Canción de hielo y fuego duplicados');
  } finally {
    await dom.cleanup();
  }
});

test('Prompt 8B: WorkbenchCleanupConfirmationCard renders books leaving vs staying on workbench and handles "Sí, limpiar y dejar pendientes" and "Mantener todo en la mesa" buttons', async () => {
  const dom = await setupDom();
  let confirmedMessageId = '';
  let cancelledMessageId = '';

  const sampleWorkbenchPlan = {
    planId: 'wb-plan-1',
    completedToClear: [
      {
        bookId: 'storm-1',
        fileName: 'camino-reyes.epub',
        title: 'El camino de los reyes',
        author: 'Brandon Sanderson',
        series: 'El Archivo de las Tormentas',
        seriesIndex: '1',
        isEdited: true,
        exportedToNas: true,
        exportedAt: '2026-11-30T15:00:00.000Z',
        statusReason: 'Editado y exportado al NAS (guardado en tu colección)',
      },
    ],
    remainingOnWorkbench: [
      {
        bookId: 'mist-1',
        fileName: 'imperio-final.epub',
        title: 'El Imperio Final',
        author: 'Brandon Sanderson',
        series: 'Nacidos de la Bruma',
        seriesIndex: '1',
        isEdited: true,
        exportedToNas: false,
        statusReason: 'Editado en la mesa pero pendiente de exportar al NAS',
      },
    ],
    confirmationQuestion:
      'Terminamos con El Archivo de las Tormentas y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?',
    createdAt: '2026-11-30T15:01:00.000Z',
  };

  try {
    await act(async () => {
      dom.root.render(
        <AssistantCloud
          isOpen={true}
          mode="librarian"
          mascotState="sorting_books"
          mascotVisible={true}
          mascotSize="medium"
          aiSettings={BASE_AI_SETTINGS}
          isConfigured={true}
          messages={[
            {
              id: 'msg-wb-1',
              role: 'assistant',
              content: sampleWorkbenchPlan.confirmationQuestion,
              mode: 'librarian',
              timestamp: '2026-11-30T15:01:00.000Z',
              pendingConfirmation: {
                id: 'conf-wb-1',
                toolName: 'preview_workbench_cleanup',
                title: 'Despejar mesa de trabajo (1 completado)',
                summary: sampleWorkbenchPlan.confirmationQuestion,
                details: [],
                payload: {
                  workbenchCleanupPlan: sampleWorkbenchPlan,
                },
                status: 'pending',
              },
            },
          ]}
          isThinking={false}
          lastError={null}
          proactiveSuggestions={[]}
          onSendMessage={() => {}}
          onRunAutoOptimize={() => {}}
          onConfirmAction={(msgId) => {
            confirmedMessageId = msgId;
          }}
          onCancelAction={(msgId) => {
            cancelledMessageId = msgId;
          }}
          onDismissError={() => {}}
          onResetChat={() => {}}
          onOpenAiSettings={() => {}}
          onClose={() => {}}
        />
      );
    });

    const novaBubble = dom.document.querySelector('[data-testid="assistant-msg-nova"]');
    assert.ok(novaBubble, 'Proactive Nova bubble must render');
    assert.ok(
      novaBubble.className.includes('text-[15px]') && novaBubble.className.includes('font-semibold'),
      'Proactive Nova bubble must use 15px font-semibold typography'
    );
    assert.ok(
      novaBubble.textContent?.includes(
        'Terminamos con El Archivo de las Tormentas y ya está en tu NAS. ¿Quieres limpiar la mesa de trabajo y dejar solamente las sagas y libros pendientes?'
      )
    );

    const card = dom.document.querySelector('[data-testid="workbench-cleanup-confirmation-card"]');
    assert.ok(card, 'WorkbenchCleanupConfirmationCard must render');
    assert.ok(card.textContent?.includes('El camino de los reyes'));
    assert.ok(card.textContent?.includes('El Imperio Final'));

    const confirmBtn = dom.document.querySelector(
      '[data-testid="confirm-workbench-cleanup-btn"]'
    ) as HTMLButtonElement | null;
    const cancelBtn = dom.document.querySelector(
      '[data-testid="cancel-workbench-cleanup-btn"]'
    ) as HTMLButtonElement | null;
    assert.ok(confirmBtn, 'Confirm button must exist');
    assert.ok(cancelBtn, 'Cancel button must exist');
    assert.ok(confirmBtn.textContent?.includes('Sí, limpiar y dejar pendientes'));
    assert.ok(cancelBtn.textContent?.includes('Mantener todo en la mesa'));

    await act(async () => {
      confirmBtn.click();
    });
    assert.equal(confirmedMessageId, 'msg-wb-1');

    await act(async () => {
      cancelBtn.click();
    });
    assert.equal(cancelledMessageId, 'msg-wb-1');
  } finally {
    await dom.cleanup();
  }
});

test('oculta comandos internos, bloques tool_calls y pills duplicadas de acción en el chat de Nova', async () => {
  // 1. Direct sanitizer checks
  const rawWithCommands = [
    '<think>Debo actualizar los 6 libros usando update_books_metadata</think>',
    'Ejecutando `update_books_metadata` para los 6 libros...',
    '```json',
    '{"tool_calls":[{"name":"update_books_metadata","arguments":{"updates":[]}}]}',
    '```',
    '<tool_call>{"name":"auto_optimize_books","arguments":{"scope":"all"}}</tool_call>',
    'Listo, ya actualicé los títulos y la serie de los 6 libros.',
  ].join('\n');

  const cleaned = sanitizeAssistantReply(rawWithCommands);
  assert.equal(cleaned, 'Listo, ya actualicé los títulos y la serie de los 6 libros.');
  assert.ok(!cleaned.includes('update_books_metadata'));
  assert.ok(!cleaned.includes('tool_calls'));
  assert.ok(!cleaned.includes('<think>'));

  // 2. Fallback parser extracts embedded <tool_call> without leaking JSON into text
  const parsed = parseChatToolFallback(
    'Voy a revisar tus libros.\n<tool_call>{"name":"update_books_metadata","arguments":{"updates":[]}}</tool_call>'
  );
  assert.ok(parsed);
  assert.equal(parsed.toolCalls.length, 1);
  assert.equal(parsed.toolCalls[0].name, 'update_books_metadata');
  assert.equal(parsed.text, 'Voy a revisar tus libros.');

  // 3. UI check: AssistantCloud does not render duplicate action pills below bubble & strips leaked commands
  const dom = await setupDom();
  try {
    await act(async () => {
      dom.root.render(
        <AssistantCloud
          isOpen
          mode="librarian"
          mascotState="sorting_books"
          mascotVisible
          mascotSize="medium"
          aiSettings={BASE_AI_SETTINGS}
          isConfigured
          messages={[
            {
              id: 'msg-clean-1',
              role: 'assistant',
              mode: 'librarian',
              content:
                'Listo, actualicé los metadatos.\n`update_books_metadata({"updates":[]})`\n(reversibles con «Revertir»).',
              timestamp: new Date().toISOString(),
              actions: [
                {
                  toolName: 'update_books_metadata',
                  summary: 'Metadatos actualizados en 6 libros (reversibles con «Revertir»).',
                },
              ],
            },
          ]}
          isThinking={false}
          lastError={null}
          proactiveSuggestions={[]}
          onSendMessage={() => {}}
          onRunAutoOptimize={() => {}}
          onConfirmAction={() => {}}
          onCancelAction={() => {}}
          onDismissError={() => {}}
          onResetChat={() => {}}
          onOpenAiSettings={() => {}}
          onClose={() => {}}
        />
      );
    });

    const novaBubble = dom.document.querySelector('[data-testid="assistant-msg-nova"]');
    assert.ok(novaBubble);
    assert.ok(novaBubble.textContent?.includes('Listo, actualicé los metadatos.'));
    assert.ok(
      !novaBubble.textContent?.includes('update_books_metadata'),
      'No deben aparecer nombres de comandos internos dentro del chat'
    );
    assert.ok(
      !dom.container.textContent?.includes('Metadatos actualizados en 6 libros'),
      'No debe mostrarse la barra/pill duplicada de comandos ejecutados debajo de la burbuja'
    );
  } finally {
    await dom.cleanup();
  }
});



