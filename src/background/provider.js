import { normalizeSettings, requiresApiKey, validateBaseUrl } from '../shared/settings.js';
import { buildTranslationMessages } from '../shared/prompt.js';
import { validateTranslationTokens } from '../shared/token-format.js';
import { LIMITS } from '../shared/protocol.js';

export class TranslationError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = 'TranslationError';
    this.code = code;
    this.status = options.status || 0;
    this.retryable = Boolean(options.retryable);
    this.details = options.details || '';
  }
}

export function normalizeEndpoint(baseUrl) {
  const raw = String(baseUrl ?? '').trim();
  const baseUrlError = validateBaseUrl(raw);
  if (baseUrlError) {
    throw new TranslationError('INVALID_CONFIG', baseUrlError.replace('API 地址', 'API 地址（Base URL）'));
  }

  const url = new URL(raw);
  url.hash = '';
  url.search = '';
  const path = url.pathname.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(path)) {
    url.pathname = path;
  } else {
    url.pathname = `${path}/chat/completions`;
  }
  return url.toString();
}

export function assertConfigured(settings) {
  if (!settings.model) {
    throw new TranslationError('NOT_CONFIGURED', '还没有填写模型名称，请先到设置页完成配置。');
  }
  normalizeEndpoint(settings.baseUrl);
  if (requiresApiKey(settings) && !settings.apiKey) {
    throw new TranslationError('NOT_CONFIGURED', '还没有填写 API Key，请先到设置页完成配置。');
  }
}

function extractMessageContent(data) {
  const message = data?.choices?.[0]?.message;
  let content = message?.content;

  if (Array.isArray(content)) {
    content = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        if (part && typeof part.content === 'string') return part.content;
        return '';
      })
      .join('');
  }

  if (typeof content !== 'string' || !content.trim()) {
    throw new TranslationError('EMPTY_RESPONSE', '模型没有返回译文，请稍后重试或更换模型。', { retryable: true });
  }
  return content.trim();
}

function extractJsonObject(text) {
  let cleaned = String(text ?? '').replace(/^\uFEFF/, '').trim();
  const fenced = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) cleaned = fenced[1].trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        // fall through to the friendly error below
      }
    }
    throw new TranslationError('OUTPUT_INVALID', '模型返回的内容不是合法的 JSON。');
  }
}

export function parseTranslationResponse(content, sourceSegments, { allowPartial = false } = {}) {
  const parsed = extractJsonObject(content);
  const list = parsed?.translations;

  if (!Array.isArray(list)) {
    throw new TranslationError('OUTPUT_INVALID', '模型返回的 JSON 里缺少 translations 数组。');
  }

  const byId = new Map();
  for (const item of list) {
    if (!item || typeof item.id !== 'string') continue;
    if (byId.has(item.id)) {
      throw new TranslationError('OUTPUT_INVALID', `模型重复返回了 id 为 ${item.id} 的内容。`);
    }
    byId.set(item.id, item);
  }

  const translations = {};
  const problems = [];

  for (const source of sourceSegments) {
    const item = byId.get(source.id);
    if (!item) {
      problems.push(`缺少 ${source.id}`);
      continue;
    }
    if (typeof item.text !== 'string' || !item.text.trim()) {
      problems.push(`${source.id} 的译文为空`);
      continue;
    }
    const text = item.text.trim();
    const tokenCheck = validateTranslationTokens(text, source.text);
    if (!tokenCheck.ok) {
      problems.push(`${source.id}：${tokenCheck.error}`);
      continue;
    }
    translations[source.id] = text;
  }

  if (problems.length > 0 && !allowPartial) {
    throw new TranslationError('OUTPUT_INVALID', `模型返回的译文不符合要求：${problems.slice(0, 4).join('；')}`);
  }

  return translations;
}

async function readErrorBody(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return '';
  }
  if (!text) return '';
  try {
    const parsed = JSON.parse(text);
    const message = parsed?.error?.message ?? parsed?.message ?? parsed?.error ?? text;
    return (typeof message === 'string' ? message : JSON.stringify(message)).replace(/\s+/g, ' ').slice(0, 400);
  } catch {
    return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);
  }
}

function httpError(status, details) {
  const suffix = details ? `：${details}` : '';
  if (status === 401 || status === 403) {
    return new TranslationError(
      'AUTH_FAILED',
      `翻译服务返回了 HTTP ${status}。请到设置页检查 API Key 是否正确，或账户是否有访问权限。`,
      { status, details },
    );
  }
  if (status === 404) {
    return new TranslationError('NOT_FOUND', '接口地址或模型名不存在（HTTP 404）。请检查 Base URL 和模型名称。', {
      status,
      details,
    });
  }
  if (status === 408) {
    return new TranslationError('TIMEOUT', '翻译服务响应超时（HTTP 408），请稍后重试。', {
      status,
      retryable: true,
      details,
    });
  }
  if (status === 429) {
    return new TranslationError('RATE_LIMITED', '请求太频繁或账户额度不足（HTTP 429）。稍等片刻再试，或检查账户余额。', {
      status,
      retryable: true,
      details,
    });
  }
  if (status >= 500) {
    return new TranslationError('SERVER_ERROR', `翻译服务暂时不可用（HTTP ${status}），请稍后重试。`, {
      status,
      retryable: true,
      details,
    });
  }
  if (status === 400 || status === 422) {
    return new TranslationError('BAD_REQUEST', `翻译服务拒绝了这次请求（HTTP ${status}）${suffix}`, {
      status,
      details,
    });
  }
  return new TranslationError('HTTP_ERROR', `翻译服务返回错误（HTTP ${status}）${suffix}`, { status, details });
}

function isAbortLike(error, signal) {
  return Boolean(signal?.aborted) || error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
}

async function requestCompletion({ endpoint, apiKey, body, fetchImpl, signal }) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (isAbortLike(error, signal)) {
      throw new TranslationError('CANCELLED', '已取消翻译。');
    }
    throw new TranslationError('NETWORK_ERROR', '无法连接翻译服务。请检查网络、代理或 Base URL 是否正确。', {
      retryable: true,
    });
  }

  if (!response.ok) {
    const details = await readErrorBody(response);
    throw httpError(response.status, details);
  }

  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (isAbortLike(error, signal)) throw new TranslationError('CANCELLED', '已取消翻译。');
    throw new TranslationError('BAD_RESPONSE', '翻译服务返回了无法解析的数据，请稍后重试。', { retryable: true });
  }

  return extractMessageContent(data);
}

async function callModel({ settings, messages, fetchImpl = fetch, signal, jsonMode = true }) {
  const endpoint = normalizeEndpoint(settings.baseUrl);
  let useJsonMode = jsonMode;
  let useTemperature = true;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const body = {
      model: settings.model,
      messages,
      stream: false,
    };
    if (useTemperature) body.temperature = 0.2;
    if (useJsonMode) body.response_format = { type: 'json_object' };

    try {
      return await requestCompletion({ endpoint, apiKey: settings.apiKey, body, fetchImpl, signal });
    } catch (error) {
      // Some compatible providers reject JSON mode or temperature. Retry once
      // without the unsupported feature instead of failing the whole batch.
      if (error instanceof TranslationError && error.status === 400 && !signal?.aborted) {
        if (useJsonMode && /response_format|json_object|json mode|response format|format/i.test(error.details)) {
          useJsonMode = false;
          continue;
        }
        if (useTemperature && /temperature/i.test(error.details)) {
          useTemperature = false;
          continue;
        }
      }
      throw error;
    }
  }

  throw new TranslationError('BAD_REQUEST', '翻译服务拒绝了这次请求，请检查模型和接口配置。');
}

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new TranslationError('CANCELLED', '已取消翻译。'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new TranslationError('CANCELLED', '已取消翻译。'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function normalizeError(error, signal) {
  if (isAbortLike(error, signal)) return new TranslationError('CANCELLED', '已取消翻译。');
  if (error instanceof TranslationError) return error;
  return new TranslationError('UNKNOWN', error?.message || '翻译时发生了未知错误。');
}

async function callModelWithRetry({ settings, messages, fetchImpl, signal, retryBaseDelayMs = 700, sleepImpl }) {
  const sleep = sleepImpl || defaultSleep;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await callModel({ settings, messages, fetchImpl, signal });
    } catch (error) {
      const normalized = normalizeError(error, signal);
      if (!normalized.retryable || attempt >= 2 || signal?.aborted) throw normalized;
      await sleep(retryBaseDelayMs * 2 ** attempt, signal);
    }
  }
}

function validateSegmentsInput(segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new TranslationError('INVALID_REQUEST', '没有可翻译的内容。');
  }
  if (segments.length > LIMITS.MAX_BATCH_SEGMENTS_HARD) {
    throw new TranslationError('INVALID_REQUEST', '一次提交的内容块过多。');
  }

  let total = 0;
  return segments.map((segment) => {
    const id = String(segment?.id ?? '');
    const text = typeof segment?.text === 'string' ? segment.text : '';
    if (!/^[a-zA-Z0-9_-]{1,32}$/.test(id)) {
      throw new TranslationError('INVALID_REQUEST', '内容块编号不合法。');
    }
    if (!text.trim()) {
      throw new TranslationError('INVALID_REQUEST', '包含空的内容块。');
    }
    if (text.length > LIMITS.MAX_SEGMENT_CHARS) {
      throw new TranslationError('INVALID_REQUEST', '单个内容块过长，无法发送。');
    }
    total += text.length;
    return { id, text };
  });
}

/**
 * Translate a batch of DOM segments through an OpenAI-compatible chat
 * completions endpoint. Returns a map of segment id to translated text.
 */
export async function translateSegments({
  segments,
  context = {},
  settings: rawSettings,
  fetchImpl = fetch,
  signal,
  retryBaseDelayMs = 700,
  sleepImpl,
}) {
  const settings = normalizeSettings(rawSettings);
  if (signal?.aborted) throw new TranslationError('CANCELLED', '已取消翻译。');
  assertConfigured(settings);

  const safeSegments = validateSegmentsInput(segments);
  let messages = buildTranslationMessages({ segments: safeSegments, context, settings });
  let lastError = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let content;
    try {
      content = await callModelWithRetry({
        settings,
        messages,
        fetchImpl,
        signal,
        retryBaseDelayMs,
        sleepImpl,
      });
    } catch (error) {
      throw normalizeError(error, signal);
    }

    try {
      return parseTranslationResponse(content, safeSegments);
    } catch (error) {
      const normalized = normalizeError(error, signal);
      if (normalized.code !== 'OUTPUT_INVALID') throw normalized;

      if (attempt === 1) {
        // The repair round still had a malformed segment. Salvage every valid
        // segment instead of throwing away the whole batch; the content script
        // will keep the original text for whatever is missing.
        try {
          const partial = parseTranslationResponse(content, safeSegments, { allowPartial: true });
          if (Object.keys(partial).length > 0) return partial;
        } catch {
          // fall through and surface the original validation error
        }
        throw normalized;
      }

      lastError = normalized;
      const snippet = content.length > 1600 ? `${content.slice(0, 1600)}…` : content;
      messages = [
        ...messages,
        { role: 'assistant', content: snippet },
        {
          role: 'user',
          content: `上一次输出不符合要求：${normalized.message}。请重新输出完整、合法的 JSON 对象，严格遵守占位标记规则，不要输出代码块或解释。`,
        },
      ];
    }
  }

  throw lastError || new TranslationError('OUTPUT_INVALID', '模型返回的内容不符合要求。');
}

export async function testTranslationConnection(rawSettings, { fetchImpl = fetch, signal } = {}) {
  const settings = normalizeSettings(rawSettings);
  assertConfigured(settings);
  const startedAt = Date.now();
  const translations = await translateSegments({
    segments: [{ id: 's0', text: 'Hello! This is a quick connection test.' }],
    context: { title: 'NativeRead connection test' },
    settings,
    fetchImpl,
    signal,
    retryBaseDelayMs: 300,
  });
  return {
    sample: translations.s0,
    latencyMs: Math.max(0, Date.now() - startedAt),
  };
}
