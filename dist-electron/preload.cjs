"use strict";

// electron/preload.ts
var import_electron = require("electron");
var epubPrepApi = {
  isElectron: true,
  selectFiles: () => import_electron.ipcRenderer.invoke("epub:select-files"),
  selectFolder: () => import_electron.ipcRenderer.invoke("epub:select-folder"),
  scanPaths: (paths) => {
    const safePaths = Array.isArray(paths) ? paths.filter((p) => typeof p === "string" && p.trim().length > 0) : [];
    return import_electron.ipcRenderer.invoke("epub:scan-paths", safePaths);
  },
  getPathForFile: (file) => {
    try {
      return import_electron.webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  getSettings: () => import_electron.ipcRenderer.invoke("db:get-settings"),
  saveSettings: (partial) => import_electron.ipcRenderer.invoke("db:save-settings", partial),
  listCanonicalAuthors: () => import_electron.ipcRenderer.invoke("db:list-canonical-authors"),
  upsertCanonicalAuthor: (variant, canonical) => import_electron.ipcRenderer.invoke("db:upsert-canonical-author", { variant, canonical }),
  deleteCanonicalAuthor: (id) => import_electron.ipcRenderer.invoke("db:delete-canonical-author", id),
  listCanonicalSeries: () => import_electron.ipcRenderer.invoke("db:list-canonical-series"),
  upsertCanonicalSeries: (variant, canonical) => import_electron.ipcRenderer.invoke("db:upsert-canonical-series", { variant, canonical }),
  deleteCanonicalSeries: (id) => import_electron.ipcRenderer.invoke("db:delete-canonical-series", id),
  normalizeBooks: (books) => import_electron.ipcRenderer.invoke("normalizer:run", books),
  testDirectoryAccess: (dirPath) => import_electron.ipcRenderer.invoke("fs:test-directory", dirPath),
  selectDirectoryDialog: (title) => import_electron.ipcRenderer.invoke("fs:select-directory", title),
  pickLocalCoverImage: () => import_electron.ipcRenderer.invoke("cover:pick-local"),
  readLocalCoverImage: (filePath) => import_electron.ipcRenderer.invoke("cover:read-local", filePath),
  exportBooks: (items) => import_electron.ipcRenderer.invoke("epub:export-batch", items),
  onExportProgress: (listener) => {
    const handler = (_ipcEvent, payload) => {
      listener(payload);
    };
    import_electron.ipcRenderer.on("epub:export-progress", handler);
    return () => {
      import_electron.ipcRenderer.removeListener("epub:export-progress", handler);
    };
  }
};
import_electron.contextBridge.exposeInMainWorld("epubPrep", epubPrepApi);
//# sourceMappingURL=preload.cjs.map
