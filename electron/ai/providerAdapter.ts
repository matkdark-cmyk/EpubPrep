import { randomUUID } from 'node:crypto';
import { GoogleGenAI, Type, type FunctionDeclaration } from '@google/genai';
import type { AiConnectionTestResult, AiProviderType } from '../../src/types/epub.ts';
import type { FetchLike } from '../providers/appleBooks.ts';
import type { DecryptedAiConfig } from './secretStore.ts';

export interface UnifiedToolProperty {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  enum?: string[];
  items?: UnifiedToolProperty;
  properties?: Record<string, UnifiedToolProperty>;
  required?: string[];
}

export interface UnifiedToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, UnifiedToolProperty>;
    required?: string[];
  };
}

export interface UnifiedChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface UnifiedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface UnifiedCompletionRequest {
  systemPrompt: string;
  messages: UnifiedChatMessage[];
  tools?: UnifiedToolDefinition[];
  jsonMode?: boolean;
  maxTokens?: number;
  sessionId?: string;
}

export interface UnifiedCompletionResponse {
  text: string;
  toolCalls: UnifiedToolCall[];
  usedStructuredFallback?: boolean;
}

export interface ProviderAdapterOptions {
  fetchFn?: FetchLike;
  timeoutMs?: number;
  geminiRunner?: (
    config: DecryptedAiConfig,
    request: UnifiedCompletionRequest
  ) => Promise<UnifiedCompletionResponse>;
}

const DEFAULT_TIMEOUT_MS = 25000;

export const OPENCODE_USER_AGENT = 'epubprep/1.0';
export const OPENCODE_DIAGNOSTIC_SESSION_ID = '00000000-0000-4000-8000-000000000001';

export function isOpenCodeEndpoint(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl.trim());
    const host = parsed.hostname.toLowerCase();
    return host === 'opencode.ai' || host.endsWith('.opencode.ai');
  } catch {
    return false;
  }
}

export function isLocalOpenAiEndpoint(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      /^192\.168\.\d+\.\d+$/.test(host) ||
      /^10\.\d+\.\d+\.\d+$/.test(host)
    );
  } catch {
    return false;
  }
}

export function isAiProviderConfigured(config: DecryptedAiConfig): boolean {
  if (!config.model.trim()) return false;
  if (config.provider === 'openai_compatible') {
    if (!config.baseUrl.trim()) return false;
    // Local endpoints (Ollama / LM Studio) do not require an API key
    if (isLocalOpenAiEndpoint(config.baseUrl)) return true;
    return config.apiKey.trim().length > 0;
  }
  return config.apiKey.trim().length > 0;
}

export function getUnconfiguredMessage(config: DecryptedAiConfig): string {
  if (config.provider === 'openai_compatible' && !isLocalOpenAiEndpoint(config.baseUrl)) {
    return 'No hay ninguna API key configurada todavía. Abre Ajustes → «Asistente IA y Modos» para configurar tu proveedor (o apunta a Ollama local sin API key).';
  }
  return 'El asistente de IA aún no tiene credenciales configuradas. Abre Ajustes → «Asistente IA y Modos» para ingresar tu API key local cifrada.';
}

function buildJsonToolFallbackInstruction(tools: UnifiedToolDefinition[]): string {
  const toolCatalog = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
  return [
    'Si necesitas ejecutar herramientas de biblioteca, responde EXCLUSIVAMENTE con un objeto JSON válido con esta estructura:',
    '{"reply":"texto breve en español para el usuario","tool_calls":[{"name":"nombre_herramienta","arguments":{}}]}',
    'Si no necesitas herramientas, responde normalmente en español.',
    `Herramientas disponibles: ${JSON.stringify(toolCatalog)}`,
  ].join('\n');
}

export function parseStructuredToolFallback(rawText: string): {
  text: string;
  toolCalls: UnifiedToolCall[];
} | null {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  if (!candidate.startsWith('{') || !candidate.endsWith('}')) return null;

  try {
    const parsed = JSON.parse(candidate) as {
      reply?: unknown;
      tool_calls?: Array<{ name?: unknown; arguments?: unknown }>;
    };
    if (!Array.isArray(parsed.tool_calls)) return null;

    const toolCalls: UnifiedToolCall[] = parsed.tool_calls
      .filter((tc) => typeof tc?.name === 'string' && tc.name.trim().length > 0)
      .map((tc, index) => ({
        id: `fallback_call_${index + 1}`,
        name: String(tc.name).trim(),
        arguments:
          tc.arguments && typeof tc.arguments === 'object' && !Array.isArray(tc.arguments)
            ? (tc.arguments as Record<string, unknown>)
            : {},
      }));

    if (toolCalls.length === 0 && typeof parsed.reply !== 'string') return null;

    return {
      text: typeof parsed.reply === 'string' ? parsed.reply.trim() : '',
      toolCalls,
    };
  } catch {
    return null;
  }
}

function mapSchemaTypeToGemini(type: UnifiedToolProperty['type']): Type {
  switch (type) {
    case 'number':
      return Type.NUMBER;
    case 'boolean':
      return Type.BOOLEAN;
    case 'array':
      return Type.ARRAY;
    case 'object':
      return Type.OBJECT;
    case 'string':
    default:
      return Type.STRING;
  }
}

function convertPropertyToGeminiSchema(prop: UnifiedToolProperty): Record<string, unknown> {
  const schema: Record<string, unknown> = {
    type: mapSchemaTypeToGemini(prop.type),
    description: prop.description,
  };
  if (prop.enum && prop.enum.length > 0) {
    schema.enum = prop.enum;
  }
  if (prop.type === 'array' && prop.items) {
    schema.items = convertPropertyToGeminiSchema(prop.items);
  }
  if (prop.type === 'object' && prop.properties) {
    const nested: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(prop.properties)) {
      nested[k] = convertPropertyToGeminiSchema(v);
    }
    schema.properties = nested;
    if (prop.required && prop.required.length > 0) {
      schema.required = prop.required;
    }
  }
  return schema;
}

function toGeminiFunctionDeclarations(tools: UnifiedToolDefinition[]): FunctionDeclaration[] {
  return tools.map((tool) => {
    const properties: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(tool.parameters.properties)) {
      properties[key] = convertPropertyToGeminiSchema(prop);
    }
    return {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: Type.OBJECT,
        properties,
        required: tool.parameters.required,
      } as unknown as FunctionDeclaration['parameters'],
    };
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function buildOpenAiEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) return clean;
  return `${clean}/chat/completions`;
}

function safeParseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

async function callOpenAiCompatible(
  config: DecryptedAiConfig,
  request: UnifiedCompletionRequest,
  fetchFn: FetchLike,
  timeoutMs: number,
  disableNativeTools = false
): Promise<UnifiedCompletionResponse> {
  const endpoint = buildOpenAiEndpoint(config.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }
  if (isOpenCodeEndpoint(config.baseUrl)) {
    headers['User-Agent'] = OPENCODE_USER_AGENT;
    headers['x-opencode-session'] = request.sessionId?.trim() || randomUUID();
  }

  const useTools = !disableNativeTools && Array.isArray(request.tools) && request.tools.length > 0;
  const systemPrompt =
    disableNativeTools && request.tools && request.tools.length > 0
      ? `${request.systemPrompt}\n\n${buildJsonToolFallbackInstruction(request.tools)}`
      : request.systemPrompt;

  const body: Record<string, unknown> = {
    model: config.model.trim(),
    messages: [
      { role: 'system', content: systemPrompt },
      ...request.messages.map((m) => ({ role: m.role, content: m.content })),
    ],
    temperature: request.jsonMode ? 0.1 : 0.35,
  };

  if (request.maxTokens) {
    body.max_tokens = request.maxTokens;
  }
  if (request.jsonMode) {
    body.response_format = { type: 'json_object' };
  }
  if (useTools && request.tools) {
    body.tools = request.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
    body.tool_choice = 'auto';
  }

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    },
    fetchFn,
    timeoutMs
  );

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    // Automatic structured JSON fallback if an OpenAI-compatible server/model does not support native tools
    if (
      useTools &&
      (response.status === 400 || response.status === 422 || response.status === 501) &&
      /tool|function|unsupported|not supported|invalid_request/i.test(errText)
    ) {
      return callOpenAiCompatible(config, request, fetchFn, timeoutMs, true);
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error('La API key fue rechazada por el proveedor (401/403). Revisa tus credenciales en Ajustes.');
    }
    throw new Error(
      `El proveedor OpenAI-compatible devolvió HTTP ${response.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }> | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
  };

  const message = data.choices?.[0]?.message;
  const rawContent = message?.content;
  const text =
    typeof rawContent === 'string'
      ? rawContent.trim()
      : Array.isArray(rawContent)
        ? rawContent
            .map((part) => (typeof part.text === 'string' ? part.text : ''))
            .join('')
            .trim()
        : '';

  const nativeToolCalls: UnifiedToolCall[] = (message?.tool_calls ?? [])
    .filter((tc) => Boolean(tc.function?.name))
    .map((tc, idx) => ({
      id: tc.id || `call_${idx + 1}`,
      name: tc.function!.name!,
      arguments: safeParseToolArgs(tc.function?.arguments),
    }));

  if (nativeToolCalls.length > 0) {
    return { text, toolCalls: nativeToolCalls };
  }

  // If we used the fallback prompt (or model emitted JSON tool call directly), parse it cleanly
  if (request.tools && request.tools.length > 0) {
    const parsedFallback = parseStructuredToolFallback(text);
    if (parsedFallback) {
      return {
        text: parsedFallback.text,
        toolCalls: parsedFallback.toolCalls,
        usedStructuredFallback: true,
      };
    }
  }

  return { text, toolCalls: [] };
}

async function callGeminiProvider(
  config: DecryptedAiConfig,
  request: UnifiedCompletionRequest,
  options: ProviderAdapterOptions
): Promise<UnifiedCompletionResponse> {
  if (options.geminiRunner) {
    return options.geminiRunner(config, request);
  }

  const ai = new GoogleGenAI({
    apiKey: config.apiKey.trim(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const contents = request.messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const genConfig: Record<string, unknown> = {
    systemInstruction: request.systemPrompt,
  };

  if (request.jsonMode) {
    genConfig.responseMimeType = 'application/json';
  }
  if (request.tools && request.tools.length > 0 && !request.jsonMode) {
    genConfig.tools = [{ functionDeclarations: toGeminiFunctionDeclarations(request.tools) }];
  }

  const response = await ai.models.generateContent({
    model: config.model.trim() || 'gemini-2.5-flash',
    contents,
    config: genConfig,
  });

  const text = (response.text ?? '').trim();
  const functionCalls = response.functionCalls ?? [];
  const toolCalls: UnifiedToolCall[] = functionCalls
    .filter((fc) => typeof fc.name === 'string' && fc.name.trim().length > 0)
    .map((fc, idx) => ({
      id: fc.id || `gemini_call_${idx + 1}`,
      name: fc.name!,
      arguments: safeParseToolArgs(fc.args),
    }));

  if (toolCalls.length === 0 && request.tools && request.tools.length > 0) {
    const parsedFallback = parseStructuredToolFallback(text);
    if (parsedFallback) {
      return {
        text: parsedFallback.text,
        toolCalls: parsedFallback.toolCalls,
        usedStructuredFallback: true,
      };
    }
  }

  return { text, toolCalls };
}

async function callAnthropicProvider(
  config: DecryptedAiConfig,
  request: UnifiedCompletionRequest,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<UnifiedCompletionResponse> {
  const base = (config.baseUrl.trim() || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
  const endpoint = base.endsWith('/messages') ? base : `${base}/messages`;

  const body: Record<string, unknown> = {
    model: config.model.trim() || 'claude-3-5-sonnet-latest',
    max_tokens: request.maxTokens ?? 1200,
    system: request.systemPrompt,
    messages: request.messages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
  };

  if (request.tools && request.tools.length > 0 && !request.jsonMode) {
    body.tools = request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
  }

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey.trim(),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    },
    fetchFn,
    timeoutMs
  );

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    if (response.status === 401 || response.status === 403) {
      throw new Error('La API key de Anthropic fue rechazada (401/403). Revisa tus credenciales en Ajustes.');
    }
    throw new Error(
      `Anthropic devolvió HTTP ${response.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`
    );
  }

  const data = (await response.json()) as {
    content?: Array<{
      type?: string;
      text?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }>;
  };

  const textParts: string[] = [];
  const toolCalls: UnifiedToolCall[] = [];

  for (const block of data.content ?? []) {
    if (block.type === 'text' && typeof block.text === 'string') {
      textParts.push(block.text);
    } else if (block.type === 'tool_use' && block.name) {
      toolCalls.push({
        id: block.id || `claude_call_${toolCalls.length + 1}`,
        name: block.name,
        arguments: safeParseToolArgs(block.input),
      });
    }
  }

  const text = textParts.join('\n').trim();
  if (toolCalls.length === 0 && request.tools && request.tools.length > 0) {
    const parsedFallback = parseStructuredToolFallback(text);
    if (parsedFallback) {
      return {
        text: parsedFallback.text,
        toolCalls: parsedFallback.toolCalls,
        usedStructuredFallback: true,
      };
    }
  }

  return { text, toolCalls };
}

/**
 * Decoupled multi-provider completion entrypoint (runs strictly in Electron main process).
 */
export async function completeWithAiProvider(
  config: DecryptedAiConfig,
  request: UnifiedCompletionRequest,
  options: ProviderAdapterOptions = {}
): Promise<UnifiedCompletionResponse> {
  if (!isAiProviderConfigured(config)) {
    throw new Error(getUnconfiguredMessage(config));
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  switch (config.provider) {
    case 'gemini':
      return callGeminiProvider(config, request, options);
    case 'anthropic':
      return callAnthropicProvider(config, request, fetchFn, timeoutMs);
    case 'openai_compatible':
    default:
      return callOpenAiCompatible(config, request, fetchFn, timeoutMs, false);
  }
}

/**
 * Verifies connectivity and credentials against the selected provider with a tiny ping prompt.
 */
export async function testAiProviderConnection(
  config: DecryptedAiConfig,
  options: ProviderAdapterOptions = {}
): Promise<AiConnectionTestResult> {
  const startedAt = Date.now();
  const provider: AiProviderType = config.provider;
  const model = config.model.trim() || '(sin modelo)';

  if (!isAiProviderConfigured(config)) {
    return {
      ok: false,
      provider,
      model,
      latencyMs: Date.now() - startedAt,
      message: getUnconfiguredMessage(config),
    };
  }

  try {
    const result = await completeWithAiProvider(
      config,
      {
        systemPrompt: 'Responde únicamente con la palabra OK.',
        messages: [{ role: 'user', content: 'Ping de conexión.' }],
        maxTokens: 16,
        sessionId: OPENCODE_DIAGNOSTIC_SESSION_ID,
      },
      { ...options, timeoutMs: options.timeoutMs ?? 12000 }
    );

    const latencyMs = Date.now() - startedAt;
    return {
      ok: true,
      provider,
      model,
      latencyMs,
      message: result.text
        ? `Conexión exitosa con ${model} (${latencyMs} ms).`
        : `Conexión establecida con ${model} (${latencyMs} ms).`,
    };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const msg =
      error instanceof Error
        ? error.message
        : 'No se pudo establecer conexión con el proveedor de IA.';
    return {
      ok: false,
      provider,
      model,
      latencyMs,
      message: msg,
    };
  }
}
