import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  RestoredSessionPayload,
  WorkspaceSessionSnapshot,
} from '../../src/types/epub.ts';

const SESSION_FILE_NAME = 'workspace-session.json';

function getSessionFilePath(userDataDir: string): string {
  return path.join(userDataDir, SESSION_FILE_NAME);
}

/**
 * Atomically saves the active workspace session snapshot to disk (write temp + rename)
 * so no loaded books, unsaved edits, selected covers, or approval states are lost on update/restart.
 */
export async function saveWorkspaceSession(
  userDataDir: string,
  snapshot: WorkspaceSessionSnapshot
): Promise<void> {
  await fs.mkdir(userDataDir, { recursive: true });
  const targetPath = getSessionFilePath(userDataDir);
  const tempPath = `${targetPath}.tmp`;
  const payload: WorkspaceSessionSnapshot = {
    version: snapshot.version,
    savedAt: snapshot.savedAt || new Date().toISOString(),
    updatedBeforeRestart: Boolean(snapshot.updatedBeforeRestart),
    bookPaths: Array.isArray(snapshot.bookPaths) ? snapshot.bookPaths : [],
    draftsByPath: snapshot.draftsByPath ?? {},
    proposalsByPath: snapshot.proposalsByPath ?? {},
    selectedPaths: Array.isArray(snapshot.selectedPaths) ? snapshot.selectedPaths : [],
    searchQuery: typeof snapshot.searchQuery === 'string' ? snapshot.searchQuery : '',
  };

  await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf8');
  await fs.rename(tempPath, targetPath);
}

/**
 * Marks the currently stored workspace snapshot as restarting for an app update.
 * Even if the user had 0 books open, creates a minimal marker with the previous version
 * so the post-update confirmation window appears cleanly on relaunch.
 */
export async function markPendingUpdateRestart(
  userDataDir: string,
  previousVersion: string
): Promise<void> {
  const existing = await readRawSession(userDataDir);
  const next: WorkspaceSessionSnapshot = existing
    ? {
        ...existing,
        version: previousVersion,
        updatedBeforeRestart: true,
        savedAt: new Date().toISOString(),
      }
    : {
        version: previousVersion,
        savedAt: new Date().toISOString(),
        updatedBeforeRestart: true,
        bookPaths: [],
        draftsByPath: {},
        proposalsByPath: {},
        selectedPaths: [],
        searchQuery: '',
      };

  await saveWorkspaceSession(userDataDir, next);
}

async function readRawSession(userDataDir: string): Promise<WorkspaceSessionSnapshot | null> {
  const targetPath = getSessionFilePath(userDataDir);
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<WorkspaceSessionSnapshot>;
    if (!parsed || typeof parsed !== 'object') return null;

    return {
      version: typeof parsed.version === 'string' ? parsed.version : '0.0.0',
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
      updatedBeforeRestart: Boolean(parsed.updatedBeforeRestart),
      bookPaths: Array.isArray(parsed.bookPaths)
        ? parsed.bookPaths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        : [],
      draftsByPath:
        parsed.draftsByPath && typeof parsed.draftsByPath === 'object' ? parsed.draftsByPath : {},
      proposalsByPath:
        parsed.proposalsByPath && typeof parsed.proposalsByPath === 'object'
          ? parsed.proposalsByPath
          : {},
      selectedPaths: Array.isArray(parsed.selectedPaths)
        ? parsed.selectedPaths.filter((p): p is string => typeof p === 'string')
        : [],
      searchQuery: typeof parsed.searchQuery === 'string' ? parsed.searchQuery : '',
    };
  } catch {
    return null;
  }
}

/**
 * Loads the persisted workspace session and detects whether the app just relaunched
 * after applying an automatic update.
 */
export async function loadWorkspaceSession(
  userDataDir: string,
  currentVersion: string
): Promise<RestoredSessionPayload> {
  const snapshot = await readRawSession(userDataDir);
  if (!snapshot) {
    return {
      snapshot: null,
      currentVersion,
      justUpdatedFromVersion: null,
    };
  }

  const versionChanged =
    Boolean(snapshot.version) &&
    snapshot.version !== '0.0.0' &&
    snapshot.version !== currentVersion;
  const justUpdatedFromVersion =
    snapshot.updatedBeforeRestart || versionChanged ? snapshot.version : null;

  return {
    snapshot,
    currentVersion,
    justUpdatedFromVersion,
  };
}

/**
 * Clears the post-update banner flag once the user acknowledges the update
 * and records the new currentVersion.
 */
export async function clearJustUpdatedFlag(
  userDataDir: string,
  currentVersion: string
): Promise<void> {
  const existing = await readRawSession(userDataDir);
  if (!existing) return;
  await saveWorkspaceSession(userDataDir, {
    ...existing,
    version: currentVersion,
    updatedBeforeRestart: false,
    savedAt: new Date().toISOString(),
  });
}
