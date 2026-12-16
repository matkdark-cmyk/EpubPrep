import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { Window } from 'happy-dom';
import { BookTable } from '../src/components/BookTable.tsx';
import { SettingsModal } from '../src/components/SettingsModal.tsx';
import type {
  AiSettingsView,
  AppSettings,
  BookDraft,
  BookNormalizationProposal,
  CanonicalAlias,
  EpubBook,
  MascotPreferences,
} from '../src/types/epub.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function setupDom() {
  const happyWindow = new Window({ url: 'http://localhost:3000/' });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    HTMLInputElement: globalThis.HTMLInputElement,
    Node: globalThis.Node,
    KeyboardEvent: globalThis.KeyboardEvent,
    MouseEvent: globalThis.MouseEvent,
    Event: globalThis.Event,
  };

  Object.assign(globalThis, {
    window: happyWindow,
    document: happyWindow.document,
    HTMLElement: happyWindow.HTMLElement,
    HTMLInputElement: happyWindow.HTMLInputElement,
    Node: happyWindow.Node,
    KeyboardEvent: happyWindow.KeyboardEvent,
    MouseEvent: happyWindow.MouseEvent,
    Event: happyWindow.Event,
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
    cleanup: () => {
      act(() => {
        root.unmount();
      });
      happyWindow.close();
      Object.assign(globalThis, prev);
    },
  };
}

function setReactInputValue(
  happyWindow: Window,
  input: HTMLInputElement,
  nextValue: string
) {
  const proto = happyWindow.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  descriptor?.set?.call(input, nextValue);
  input.dispatchEvent(new happyWindow.Event('input', { bubbles: true }) as unknown as Event);
  input.dispatchEvent(new happyWindow.Event('change', { bubbles: true }) as unknown as Event);
}

test('1. BookTable permite editar manualmente el nombre sugerido de la serie en el bloque, en la sugerencia inline y sin perder foco en la celda', async () => {
  const dom = await setupDom();
  try {
    const books: EpubBook[] = [
      {
        id: 'b1',
        filePath: '/tmp/01.epub',
        fileName: '01.epub',
        fileSizeBytes: 500_000,
        epubVersion: '3.0',
        opfPath: 'OEBPS/content.opf',
        title: 'El imperio final',
        authors: ['Brandon Sanderson'],
        authorDisplay: 'Brandon Sanderson',
        series: 'Mistborn',
        seriesIndex: '1',
        seriesSource: 'both',
        description: '',
        publisher: '',
        date: '2006',
        isbn: '',
        language: 'es',
        cover: null,
        warnings: [],
      },
    ];

    const draftsById: Record<string, BookDraft> = {
      b1: {
        bookId: 'b1',
        title: 'El imperio final',
        author: 'Brandon Sanderson',
        series: 'Mistborn',
        seriesIndex: '1',
        description: '',
        publisher: '',
        date: '2006',
        isbn: '',
        language: 'es',
        approved: false,
        selectedCover: null,
      },
    };

    const proposalsById: Record<string, BookNormalizationProposal> = {
      b1: {
        bookId: 'b1',
        cleanedTitle: 'El imperio final',
        cleanedAuthor: 'Brandon Sanderson',
        currentTitleLanguage: 'es',
        currentDescriptionLanguage: 'unknown',
        suggestions: [
          {
            field: 'series',
            currentValue: 'Mistborn',
            proposedValue: 'Nacidos de la bruma',
            source: 'wikidata',
            reason: 'Nombre oficial en español',
          },
        ],
        coverCandidates: [],
        blockedNotes: [],
        providerStatuses: [],
        detectedSeries: 'Nacidos de la bruma',
        detectedSeriesIndex: '1',
        appliedCanonicalAuthor: false,
        appliedCanonicalSeries: false,
      },
    };

    const unifiedCalls: Array<{
      ids: string[];
      name: string;
      options?: { preserveExactCasing?: boolean };
    }> = [];
    const fieldUpdates: Array<{ bookId: string; field: string; value: string }> = [];

    await act(async () => {
      dom.root.render(
        <BookTable
          books={books}
          draftsById={draftsById}
          proposalsById={proposalsById}
          selectedIds={new Set()}
          canonicalAuthors={[]}
          canonicalSeries={[
            {
              id: 1,
              variant: 'Mistborn',
              variantKey: 'mistborn',
              canonical: 'Nacidos de la bruma',
              updatedAt: '',
            },
          ]}
          isLoading={false}
          isNormalizing={false}
          isOptimizing={false}
          viewMode="grouped"
          blockSortModes={{}}
          duplicatesById={{}}
          missingCountsByBlockId={{}}
          onToggleSelect={() => {}}
          onToggleSelectAllVisible={() => {}}
          onSelectBlock={() => {}}
          onApproveBlock={() => {}}
          onChangeBlockSortMode={() => {}}
          onRenumberBlock={() => {}}
          onUnifyBlockSeries={(ids, name, options) => {
            unifiedCalls.push({ ids, name, options });
          }}
          onOpenMissingBooks={() => {}}
          onAutoOptimizeBlock={() => {}}
          onClearSelection={() => {}}
          onUpdateField={(bookId, field, value) => {
            fieldUpdates.push({ bookId, field, value });
          }}
          onAcceptSuggestion={() => {}}
          onAcceptAllSuggestionsForBook={() => {}}
          onAcceptAllSuggestionsForSelected={() => {}}
          onRevertField={() => {}}
          onRevertBook={() => {}}
          onToggleApproved={() => {}}
          onApplyBulk={async () => {}}
          onAssignSequence={() => {}}
          onReorderBooks={() => {}}
          onOpenCoverPicker={() => {}}
          onRemoveBook={() => {}}
        />
      );
    });

    // A) Edit saga block series name manually from block header
    const editBlockBtn = dom.container.querySelector(
      'button[aria-label="Editar nombre de la serie Mistborn"]'
    ) as unknown as HTMLButtonElement;
    assert.ok(editBlockBtn, 'Debe existir el botón Editar nombre en la cabecera del bloque de serie');

    await act(async () => {
      editBlockBtn.click();
    });

    const blockInput = dom.container.querySelector(
      'input[aria-label="Editar nombre de la serie Mistborn"]'
    ) as unknown as HTMLInputElement;
    assert.ok(blockInput, 'Debe aparecer el campo de edición manual del bloque de serie');
    assert.equal(blockInput.value, 'Mistborn');

    await act(async () => {
      setReactInputValue(dom.window, blockInput, 'Nacidos de la Bruma (Era 1)');
    });

    const applyBlockBtn = Array.from(dom.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Aplicar'
    ) as unknown as HTMLButtonElement;
    assert.ok(applyBlockBtn);

    await act(async () => {
      applyBlockBtn.click();
    });

    assert.equal(unifiedCalls.length, 1);
    assert.equal(unifiedCalls[0].name, 'Nacidos de la Bruma (Era 1)');
    assert.equal(unifiedCalls[0].options?.preserveExactCasing, true);

    // B) Edit inline suggested series name before applying (apart from quick Accept)
    const editSuggestionBtn = dom.container.querySelector(
      'button[aria-label="Editar sugerencia de Serie"]'
    ) as unknown as HTMLButtonElement;
    assert.ok(editSuggestionBtn, 'Debe existir botón Editar junto a Aceptar en la sugerencia de Serie');

    await act(async () => {
      editSuggestionBtn.click();
    });

    const suggestionInput = dom.container.querySelector(
      'input[aria-label="Editar nombre sugerido de Serie"]'
    ) as unknown as HTMLInputElement;
    assert.ok(suggestionInput);
    assert.equal(suggestionInput.value, 'Nacidos de la bruma');

    await act(async () => {
      setReactInputValue(dom.window, suggestionInput, 'Nacidos de la Bruma — Trilogía Original');
    });

    const applySuggestionBtn = dom.container.querySelector(
      'button[aria-label="Aplicar Serie editado"]'
    ) as unknown as HTMLButtonElement;
    assert.ok(applySuggestionBtn);

    await act(async () => {
      applySuggestionBtn.click();
    });

    assert.deepEqual(fieldUpdates[0], {
      bookId: 'b1',
      field: 'series',
      value: 'Nacidos de la Bruma — Trilogía Original',
    });

    // C) Typing in the Series cell in grouped mode buffers until Enter/blur (no mid-typing block jump)
    const seriesCellInput = dom.container.querySelector(
      'input[aria-label="Serie"]'
    ) as unknown as HTMLInputElement;
    assert.ok(seriesCellInput);

    const beforeCount = fieldUpdates.length;
    await act(async () => {
      setReactInputValue(dom.window, seriesCellInput, 'Cosmere: Mistborn');
    });
    assert.equal(
      fieldUpdates.length,
      beforeCount,
      'No debe reagrupar en cada tecla mientras se edita la serie en vista Por sagas'
    );

    await act(async () => {
      seriesCellInput.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event
      );
    });
    assert.equal(fieldUpdates.length, beforeCount + 1);
    assert.deepEqual(fieldUpdates[fieldUpdates.length - 1], {
      bookId: 'b1',
      field: 'series',
      value: 'Cosmere: Mistborn',
    });
  } finally {
    dom.cleanup();
  }
});

test('2. SettingsModal -> Diccionario canónico -> pestaña Series permite editar manualmente alias existentes', async () => {
  const dom = await setupDom();
  try {
    const baseSettings: AppSettings = {
      nasIngestPath: '',
      backupDir: '',
      transferMode: 'copy',
      renameTemplate: '{autor} - {serie} {indice} - {titulo}.epub',
      preferredLanguage: 'es',
      theme: 'light',
      watchDownloadsEnabled: false,
      watchDownloadsDir: '',
      autoNormalizeDetected: true,
      collectionViewMode: 'rows',
    };

    const aiSettings: AiSettingsView = {
      provider: 'openai_compatible',
      baseUrl: '',
      model: '',
      hasApiKey: false,
      assistantName: 'Nova',
      hasWakeAssistantPhrase: false,
      returnLibraryPhrase: 'vuelve a la biblioteca',
      proactiveSuggestionsEnabled: true,
      encryptionBackend: 'safeStorage',
      updatedAt: '',
    };

    const mascotPrefs: MascotPreferences = {
      visible: true,
      size: 'medium',
      backgroundMode: 'transparent',
      customOverrides: {},
    };

    const canonicalSeries: CanonicalAlias[] = [
      {
        id: 10,
        variant: 'Mistborn',
        variantKey: 'mistborn',
        canonical: 'Nacidos de la bruma',
        updatedAt: '',
      },
    ];

    const upserted: Array<{ variant: string; canonical: string }> = [];

    await act(async () => {
      dom.root.render(
        <SettingsModal
          settings={baseSettings}
          canonicalAuthors={[]}
          canonicalSeries={canonicalSeries}
          searchSources={[]}
          aiSettings={aiSettings}
          mascotPrefs={mascotPrefs}
          initialTab="dictionary"
          onSaveSettings={async () => baseSettings}
          onUpsertAuthorAlias={async () => {}}
          onDeleteAuthorAlias={async () => {}}
          onUpsertSeriesAlias={async (variant, canonical) => {
            upserted.push({ variant, canonical });
          }}
          onDeleteSeriesAlias={async () => {}}
          onUpsertSearchSource={async () => {}}
          onDeleteSearchSource={async () => {}}
          onSaveAiSettings={async () => aiSettings}
          onTestAiConnection={async () => ({
            ok: true,
            provider: 'openai_compatible',
            model: '',
            latencyMs: 0,
            message: 'OK',
          })}
          onSaveMascotPrefs={async () => mascotPrefs}
          onPickMascotOverride={async () => null}
          onResetMascotOverrides={async () => mascotPrefs}
          onClose={() => {}}
        />
      );
    });

    // Switch to Series sub-tab
    const seriesTabBtn = Array.from(dom.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Series (1)')
    ) as unknown as HTMLButtonElement;
    assert.ok(seriesTabBtn, 'Debe existir la pestaña Series dentro de Diccionario canónico');

    await act(async () => {
      seriesTabBtn.click();
    });

    // Click Edit button on the series alias row
    const editAliasBtn = dom.container.querySelector(
      'button[aria-label="Editar alias Mistborn"]'
    ) as unknown as HTMLButtonElement;
    assert.ok(editAliasBtn, 'Debe existir botón para editar manualmente el alias de serie');

    await act(async () => {
      editAliasBtn.click();
    });

    const canonicalInput = dom.container.querySelector(
      'input[aria-label="Editar nombre canónico Nacidos de la bruma"]'
    ) as unknown as HTMLInputElement;
    assert.ok(canonicalInput);

    await act(async () => {
      setReactInputValue(dom.window, canonicalInput, 'Nacidos de la Bruma (Edición Nova)');
    });

    const saveAliasBtn = dom.container.querySelector(
      'button[aria-label="Guardar alias Mistborn"]'
    ) as unknown as HTMLButtonElement;
    assert.ok(saveAliasBtn);

    await act(async () => {
      saveAliasBtn.click();
    });

    assert.deepEqual(upserted, [
      { variant: 'Mistborn', canonical: 'Nacidos de la Bruma (Edición Nova)' },
    ]);
  } finally {
    dom.cleanup();
  }
});
