/**
 * Strict URL validator for external reference/store links opened via Electron's shell.openExternal.
 * Allows ONLY https:// URLs without embedded credentials, blocking http:, file:, javascript:, data:, etc.
 */
export function validateSafeHttpsUrl(
  rawUrl: unknown
): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'URL inválida.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'URL vacía.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Formato de URL inválido.' };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Por seguridad, solo se permiten enlaces externos con protocolo https://.',
    };
  }

  if (!parsed.hostname || parsed.username || parsed.password) {
    return { ok: false, error: 'URL externa no permitida.' };
  }

  return { ok: true, url: parsed.toString() };
}
