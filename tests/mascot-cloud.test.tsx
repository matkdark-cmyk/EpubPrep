import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { act, useState } from 'react';
import { Window } from 'happy-dom';
import { MascotAssetStore } from '../electron/ai/mascotStore.ts';
import { AssistantCloud, LIBRARIAN_QUICK_QUESTIONS } from '../src/components/AssistantCloud.tsx';
import { AssistantMascot } from '../src/components/AssistantMascot.tsx';
import { useAssistant } from '../src/hooks/useAssistant.ts';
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
