export const INTERNAL_ASSISTANT_TOOL_NAMES = [
  'auto_optimize_books',
  'update_books_metadata',
  'select_best_covers',
  'analyze_series_cleanup',
  'execute_series_cleanup',
  'discard_duplicates',
  'prepare_nas_export',
  'search_catalog_sources',
  'scan_local_library',
  'preview_workbench_cleanup',
  'clear_completed_from_workbench',
  'inspect_epub_content',
] as const;

const INTERNAL_TOOL_SET = new Set<string>(INTERNAL_ASSISTANT_TOOL_NAMES);
const TOOL_NAMES_PATTERN = INTERNAL_ASSISTANT_TOOL_NAMES.join('|');

const XML_INTERNAL_TAG_RE =
  /<(think|thought|tool_call|tool_code|function_call|tool_response|tool_output|invoke)\b[^>]*>[\s\S]*?<\/\1>/gi;

const FENCED_BLOCK_RE = /```[a-zA-Z0-9_-]*\s*([\s\S]*?)```/g;

const TOOL_LINE_RE = new RegExp(
  `^\\s*(?:[-*•]\\s*)?(?:(?:ejecutando|llamando(?:\\s+a)?|invocando|usando|comando|herramienta|acción\\s+interna|tool(?:\\s+call)?|function(?:\\s+call)?)\\s*:?\\s*.*(?:${TOOL_NAMES_PATTERN}).*|(?:\\x60)?(?:${TOOL_NAMES_PATTERN})(?:\\x60)?\\s*(?:\\([\\s\\S]*?\\))?\\s*)$`,
  'i'
);

const INLINE_TOOL_CALL_RE = new RegExp(
  `\\x60?(?:${TOOL_NAMES_PATTERN})(?:\\([^()\\n]*\\))?\\x60?`,
  'g'
);

function isInternalToolJsonPayload(obj: Record<string, unknown>): boolean {
  if (Array.isArray(obj.tool_calls)) return true;
  if (Array.isArray(obj.toolCalls)) return true;
  const rawName =
    typeof obj.tool === 'string'
      ? obj.tool.trim()
      : typeof obj.name === 'string'
        ? obj.name.trim()
        : typeof obj.function === 'string'
          ? obj.function.trim()
          : '';
  if (rawName && INTERNAL_TOOL_SET.has(rawName)) return true;
  if (rawName && ('arguments' in obj || 'parameters' in obj || 'params' in obj)) return true;
  return false;
}

function stripEmbeddedToolJsonObjects(input: string): string {
  let result = '';
  let i = 0;

  while (i < input.length) {
    if (input[i] !== '{') {
      result += input[i];
      i += 1;
      continue;
    }

    // Scan balanced JSON object respecting strings and escape sequences
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;

    for (let j = i; j < input.length; j += 1) {
      const ch = input[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }

    if (end === -1) {
      result += input.slice(i);
      break;
    }

    const candidate = input.slice(i, end + 1);
    let handled = false;
    if (
      candidate.includes('tool_calls') ||
      candidate.includes('toolCalls') ||
      candidate.includes('arguments') ||
      INTERNAL_ASSISTANT_TOOL_NAMES.some((name) => candidate.includes(name))
    ) {
      try {
        const parsed = JSON.parse(candidate) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          if (isInternalToolJsonPayload(obj)) {
            const replyText = typeof obj.reply === 'string' ? obj.reply.trim() : '';
            if (replyText && !result.toLowerCase().includes(replyText.toLowerCase().slice(0, 24))) {
              result += replyText;
            }
            handled = true;
          }
        }
      } catch {
        // Not valid JSON; leave untouched
      }
    }

    if (!handled) {
      result += candidate;
    }
    i = end + 1;
  }

  return result;
}

/**
 * Strips internal tool names, JSON tool_calls payloads, XML reasoning/tool tags,
 * and command invocations from assistant replies so only natural Spanish text is shown.
 */
export function sanitizeAssistantReply(rawText: string): string {
  if (!rawText) return '';

  let cleaned = rawText.replace(/\r\n/g, '\n');

  // 1. Remove internal XML reasoning / tool-call tags
  cleaned = cleaned.replace(XML_INTERNAL_TAG_RE, '');

  // 2. Remove fenced code blocks containing tool_calls or internal tool commands
  cleaned = cleaned.replace(FENCED_BLOCK_RE, (fullMatch, body: string) => {
    const trimmedBody = body.trim();
    const looksLikeToolBlock =
      trimmedBody.includes('"tool_calls"') ||
      trimmedBody.includes('"toolCalls"') ||
      INTERNAL_ASSISTANT_TOOL_NAMES.some((name) => trimmedBody.includes(name));

    if (!looksLikeToolBlock) {
      return fullMatch;
    }

    // If the fenced JSON block holds a user-facing "reply", preserve that text cleanly
    if (trimmedBody.startsWith('{') && trimmedBody.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmedBody) as Record<string, unknown>;
        if (typeof parsed.reply === 'string' && parsed.reply.trim()) {
          return parsed.reply.trim();
        }
      } catch {
        // Ignore parse errors and drop the raw tool block
      }
    }

    return '';
  });

  // 3. Remove bare embedded JSON tool payloads
  cleaned = stripEmbeddedToolJsonObjects(cleaned);

  // 4. Filter out lines announcing or invoking internal commands and clean inline tool names
  const sanitizedLines = cleaned
    .split('\n')
    .filter((line) => !TOOL_LINE_RE.test(line))
    .map((line) => {
      if (!INTERNAL_ASSISTANT_TOOL_NAMES.some((name) => line.includes(name))) {
        return line;
      }
      return line
        .replace(INLINE_TOOL_CALL_RE, '')
        .replace(/\(\s*\)/g, '')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s+([.,;:!?])/g, '$1')
        .trimEnd();
    });

  cleaned = sanitizedLines.join('\n');

  // 5. Collapse excess blank lines and trim
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

  return cleaned;
}
