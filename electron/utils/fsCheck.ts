import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import type { DirectoryAccessResult } from '../../src/types/epub.ts';

export async function testDirectoryAccessPath(rawPath: string): Promise<DirectoryAccessResult> {
  const target = rawPath.trim();
  if (!target) {
    return {
      ok: false,
      exists: false,
      writable: false,
      path: target,
      message: 'Introduce una ruta válida antes de probar el acceso.',
    };
  }

  try {
    const stat = await fs.stat(target);
    if (!stat.isDirectory()) {
      return {
        ok: false,
        exists: true,
        writable: false,
        path: target,
        message: 'La ruta existe pero corresponde a un archivo, no a una carpeta.',
      };
    }

    try {
      await fs.access(target, fsConstants.R_OK | fsConstants.W_OK);
      return {
        ok: true,
        exists: true,
        writable: true,
        path: target,
        message: 'Acceso correcto: la carpeta existe y tiene permisos de lectura y escritura.',
      };
    } catch {
      return {
        ok: false,
        exists: true,
        writable: false,
        path: target,
        message: 'La carpeta existe pero no tiene permisos de escritura para este usuario.',
      };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    const detail =
      code === 'ENOENT'
        ? 'No se encontró la carpeta o el recurso compartido de red.'
        : code === 'EACCES' || code === 'EPERM'
          ? 'Permiso denegado al intentar acceder a la ruta.'
          : error instanceof Error
            ? error.message
            : 'No se pudo acceder a la ruta.';
    return {
      ok: false,
      exists: false,
      writable: false,
      path: target,
      message: detail,
    };
  }
}
