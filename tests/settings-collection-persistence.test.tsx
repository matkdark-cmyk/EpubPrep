import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { act } from 'react';
import { Window } from 'happy-dom';
import { AiSecretStore, type SafeStorageBridge } from '../electron/ai/secretStore.ts';
import { createUserDataDatabase } from '../electron/db/sqlite.ts';
import { CollectionView } from '../src/components/CollectionView.tsx';
import { SettingsModal } from '../src/components/SettingsModal.tsx';
import type {
  AiSettingsView,
  AppSettings,
  CollectionRecord,
  CollectionViewMode,
  MascotPreferences,
} from '../src/types/epub.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  };

  Object.assign(globalThis, {
    window: happyWindow,
    document: happyWindow.document,
    HTMLElement: happyWindow.HTMLElement,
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

test('1. AiSecretStore conserva credenciales IA tras una actualización aunque rote la clave safeStorage o se corrompa ai-config.json', () => {
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-update-secrets-'));
  try {
    const db = createUserDataDatabase(tempUserData);
    const backupStorage = {
      readConfig: () => db.getRawSetting('ai_config_encrypted_backup'),
      writeConfig: (raw: string) => db.setRawSetting('ai_config_encrypted_backup', raw),
      readKeystore: () => db.getRawSetting('ai_keystore_backup'),
      writeKeystore: (k: string) => db.setRawSetting('ai_keystore_backup', k),
    };

    // Version 1 safeStorage bridge (prefixed with "v1:")
    const safeStorageV1: SafeStorageBridge = {
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`v1:${text}`, 'utf8'),
      decryptString: (buf) => {
        const str = buf.toString('utf8');
        if (!str.startsWith('v1:')) throw new Error('DPAPI key mismatch');
        return str.slice(3);
      },
    };

    const storeV1 = new AiSecretStore({
      userDataDir: tempUserData,
      safeStorage: safeStorageV1,
      backupStorage,
    });

    const saved = storeV1.saveSettings({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      apiKey: 'AIza-secret-test-key-999',
      wakeAssistantPhrase: 'hola nova secreta',
      assistantName: 'Nova',
    });
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.hasWakeAssistantPhrase, true);

    // Simulate app update where Electron/Windows safeStorage rotates key (cannot decrypt v1 blobs!)
    const safeStorageV2: SafeStorageBridge = {
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`v2:${text}`, 'utf8'),
      decryptString: (buf) => {
        const str = buf.toString('utf8');
        if (!str.startsWith('v2:')) throw new Error('Old DPAPI key cannot decrypt');
        return str.slice(3);
      },
    };

    const storeV2 = new AiSecretStore({
      userDataDir: tempUserData,
      safeStorage: safeStorageV2,
      backupStorage,
    });

    const afterUpdate = storeV2.getDecryptedConfig();
    assert.equal(afterUpdate.provider, 'gemini');
    assert.equal(afterUpdate.model, 'gemini-2.5-flash');
    assert.equal(afterUpdate.apiKey, 'AIza-secret-test-key-999');
    assert.equal(afterUpdate.wakeAssistantPhrase, 'hola nova secreta');

    // Simulate primary ai-config.json AND backup file missing after update -> recovers from SQLite mirror
    fs.unlinkSync(path.join(tempUserData, 'ai-config.json'));
    fs.unlinkSync(path.join(tempUserData, 'ai-config.backup.json'));

    const storeV3 = new AiSecretStore({
      userDataDir: tempUserData,
      safeStorage: safeStorageV2,
      backupStorage,
    });
    const recoveredFromSqlite = storeV3.getDecryptedConfig();
    assert.equal(recoveredFromSqlite.apiKey, 'AIza-secret-test-key-999');
    assert.equal(recoveredFromSqlite.provider, 'gemini');
    assert.ok(fs.existsSync(path.join(tempUserData, 'ai-config.json')));

    db.close();
  } finally {
    fs.rmSync(tempUserData, { recursive: true, force: true });
  }
});

test('2. SQLite persiste collectionViewMode (rows / grid / compact) tras cerrar y reabrir la app', () => {
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'epubprep-collection-view-'));
  try {
    const db1 = createUserDataDatabase(tempUserData);
    assert.equal(db1.getSettings().collectionViewMode, 'rows');

    const savedGrid = db1.saveSettings({ collectionViewMode: 'grid' });
    assert.equal(savedGrid.collectionViewMode, 'grid');
    db1.close();

    // Reopen after restart / update
    const db2 = createUserDataDatabase(tempUserData);
    assert.equal(db2.getSettings().collectionViewMode, 'grid');

    db2.saveSettings({ collectionViewMode: 'compact' });
    db2.close();

    const db3 = createUserDataDatabase(tempUserData);
    assert.equal(db3.getSettings().collectionViewMode, 'compact');
    db3.close();
  } finally {
    fs.rmSync(tempUserData, { recursive: true, force: true });
  }
});

test('3. SettingsModal no se cierra al hacer clic fuera ni con Escape; solo se cierra con el botón X superior derecho', async () => {
  const dom = await setupDom();
  try {
    let closeCount = 0;
    const baseSettings: AppSettings = {
      nasIngestPath: 'C:\\NAS',
      backupDir: 'C:\\Backups',
      transferMode: 'copy',
      renameTemplate: '{author} - {title}.epub',
      preferredLanguage: 'es',
      theme: 'light',
      watchDownloadsEnabled: false,
      watchDownloadsDir: '',
      autoNormalizeDetected: true,
      collectionViewMode: 'rows',
    };
    const aiSettings: AiSettingsView = {
      provider: 'openai_compatible',
      baseUrl: 'https://opencode.ai/zen/v1',
      model: 'gpt-4o-mini',
      hasApiKey: true,
      assistantName: 'Nova',
      hasWakeAssistantPhrase: false,
      returnLibraryPhrase: 'vuelve a la biblioteca',
      proactiveSuggestionsEnabled: true,
      encryptionBackend: 'safeStorage',
      updatedAt: '',
    };
    const mascotPrefs: MascotPreferences = {
      visible: true,
      backgroundMode: 'auto',
      size: 'medium',
      customOverrides: {},
    };

    await act(async () => {
      dom.root.render(
        <SettingsModal
          settings={baseSettings}
          canonicalAuthors={[]}
          canonicalSeries={[]}
          searchSources={[]}
          aiSettings={aiSettings}
          mascotPrefs={mascotPrefs}
          onSaveSettings={async (p) => ({ ...baseSettings, ...p })}
          onUpsertAuthorAlias={async () => {}}
          onDeleteAuthorAlias={async () => {}}
          onUpsertSeriesAlias={async () => {}}
          onDeleteSeriesAlias={async () => {}}
          onUpsertSearchSource={async () => {}}
          onDeleteSearchSource={async () => {}}
          onSaveAiSettings={async () => aiSettings}
          onTestAiConnection={async () => ({
            ok: true,
            provider: 'openai_compatible',
            model: 'gpt-4o-mini',
            latencyMs: 10,
            message: 'OK',
          })}
          onSaveMascotPrefs={async () => mascotPrefs}
          onPickMascotOverride={async () => null}
          onResetMascotOverrides={async () => mascotPrefs}
          onClose={() => {
            closeCount += 1;
          }}
        />
      );
    });

    const backdrop = dom.container.querySelector('[role="dialog"]') as unknown as HTMLElement;
    assert.ok(backdrop);

    // Click outside (on backdrop) -> MUST NOT close
    await act(async () => {
      backdrop.click();
    });
    assert.equal(closeCount, 0, 'Hacer clic fuera de la ventana de Ajustes no debe cerrarla');

    // Escape key -> MUST NOT close
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
    });
    assert.equal(closeCount, 0, 'Presionar Escape no debe cerrar Ajustes');

    // Click top-right X button -> MUST close
    const closeBtn = dom.container.querySelector(
      'button[aria-label="Cerrar configuración"]'
    ) as unknown as HTMLButtonElement;
    assert.ok(closeBtn, 'Debe existir el botón X superior derecho');
    await act(async () => {
      closeBtn.click();
    });
    assert.equal(closeCount, 1, 'El botón X superior derecho debe cerrar Ajustes');
  } finally {
    dom.cleanup();
  }
});

test('4. CollectionView inicia con las sagas retraídas, despliega al pulsar la flecha y cambia entre Filas, Cuadrícula y Compacta', async () => {
  const dom = await setupDom();
  try {
    const sampleRecords: CollectionRecord[] = [
      {
        id: 1,
        sourcePath: 'a.epub',
        outputFileName: '01 - El nombre del viento.epub',
        destinationPath: 'NAS/01.epub',
        title: 'El nombre del viento',
        author: 'Patrick Rothfuss',
        series: 'Crónica del Asesino de Reyes',
        seriesIndex: '1',
        isbn: '',
        publisher: 'Plaza & Janés',
        language: 'es',
        coverDataUrl: null,
        modifiedAt: '2026-12-01T10:00:00.000Z',
        sentToNasAt: '2026-12-01T10:05:00.000Z',
        transferMode: 'copy',
        backupPath: '',
        sizeBytes: 1200000,
        modifications: [],
      },
      {
        id: 2,
        sourcePath: 'b.epub',
        outputFileName: '02 - El temor de un hombre sabio.epub',
        destinationPath: 'NAS/02.epub',
        title: 'El temor de un hombre sabio',
        author: 'Patrick Rothfuss',
        series: 'Crónica del Asesino de Reyes',
        seriesIndex: '2',
        isbn: '',
        publisher: 'Plaza & Janés',
        language: 'es',
        coverDataUrl: null,
        modifiedAt: '2026-12-01T11:00:00.000Z',
        sentToNasAt: '2026-12-01T11:05:00.000Z',
        transferMode: 'copy',
        backupPath: '',
        sizeBytes: 1800000,
        modifications: [],
      },
    ];

    const changedModes: CollectionViewMode[] = [];

    await act(async () => {
      dom.root.render(
        <CollectionView
          records={sampleRecords}
          viewMode="rows"
          onChangeViewMode={(mode) => changedModes.push(mode)}
          onDeleteEntry={async () => {}}
          onGoToEditor={() => {}}
        />
      );
    });

    // Initially collapsed: saga title visible, individual book titles hidden
    assert.ok(dom.container.textContent?.includes('Crónica del Asesino de Reyes'));
    assert.ok(
      !dom.container.textContent?.includes('El nombre del viento'),
      'Las sagas deben iniciar retraídas por defecto'
    );

    // Click the chevron arrow button to expand the saga
    const expandArrow = dom.container.querySelector(
      'button[aria-label="Desplegar tomos de Crónica del Asesino de Reyes"]'
    ) as unknown as HTMLButtonElement;
    assert.ok(expandArrow, 'Debe existir la flechita para desplegar la saga');
    assert.equal(expandArrow.getAttribute('aria-expanded'), 'false');

    await act(async () => {
      expandArrow.click();
    });

    assert.ok(
      dom.container.textContent?.includes('El nombre del viento'),
      'Al presionar la flecha debe desplegarse la lista de la saga'
    );
    assert.ok(dom.container.textContent?.includes('El temor de un hombre sabio'));

    // Click view mode buttons (Cuadrícula and Compacta)
    const buttons = Array.from(dom.container.querySelectorAll('button'));
    const gridBtn = buttons.find((b) => b.textContent?.includes('Cuadrícula'));
    const compactBtn = buttons.find((b) => b.textContent?.includes('Compacta'));
    assert.ok(gridBtn && compactBtn);

    await act(async () => {
      gridBtn.click();
      compactBtn.click();
    });
    assert.deepEqual(changedModes, ['grid', 'compact']);
  } finally {
    dom.cleanup();
  }
});
