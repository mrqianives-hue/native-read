import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TranslationError,
  normalizeEndpoint,
  parseTranslationResponse,
  testTranslationConnection,
  translateSegments,
} from '../src/background/provider.js';

const SETTINGS = {
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test-secret',
  model: 'deepseek-chat',
  targetLanguage: 'zh-CN',
  style: 'accessible',
  scope: 'main',
};

const SEGMENTS = [
  { id: 's0', text: 'Getting Started' },
  { id: 's1', text: 'Run <x0/> to install <t1>the dependencies</t1>.' },
];

const GOOD = {
  translations: [
    { id: 's0', text: '开始使用' },
    { id: 's1', text: '运行 <x0/> 来<t1>安装依赖</t1>。' },
  ],
};

function chatResponse(payload, status = 200) {
  const content = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorResponse(status, message) {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function scriptedFetch(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (typeof next === 'function') return next(url, init, calls.length);
    if (next instanceof Error) throw next;
    return next.clone();
  };
  return { fetchImpl, calls };
}

const FAST = { retryBaseDelayMs: 0, sleepImpl: async () => {} };

test('normalizeEndpoint appends /chat/completions exactly once and drops query/hash', () => {
  assert.equal(normalizeEndpoint('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(normalizeEndpoint('https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions');
  assert.equal(
    normalizeEndpoint('https://gateway.example.com/openai/v1/chat/completions/'),
    'https://gateway.example.com/openai/v1/chat/completions',
  );
  assert.equal(
    normalizeEndpoint('https://gateway.example.com/v1?api-version=1#frag'),
    'https://gateway.example.com/v1/chat/completions',
  );
  assert.throws(
    () => normalizeEndpoint('nope'),
    (error) => error instanceof TranslationError && error.code === 'INVALID_CONFIG',
  );
  assert.throws(
    () => normalizeEndpoint('http://192.168.1.20:8000/v1'),
    (error) => error instanceof TranslationError && error.code === 'INVALID_CONFIG' && /https/.test(error.message),
  );
  assert.equal(normalizeEndpoint('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1/chat/completions');
});

test('parseTranslationResponse tolerates fenced JSON and validates ids and markers', () => {
  const fenced = `\`\`\`json\n${JSON.stringify(GOOD)}\n\`\`\``;
  assert.deepEqual(parseTranslationResponse(fenced, SEGMENTS), {
    s0: '开始使用',
    s1: '运行 <x0/> 来<t1>安装依赖</t1>。',
  });

  const reordered = {
    translations: [
      { id: 's0', text: '开始使用' },
      { id: 's1', text: '先运行 <x0/>，再<t1>安装依赖</t1>。' },
    ],
  };
  assert.equal(parseTranslationResponse(JSON.stringify(reordered), SEGMENTS).s1, '先运行 <x0/>，再<t1>安装依赖</t1>。');
});

test('parseTranslationResponse rejects missing ids, broken markers, duplicates and non-JSON', () => {
  const cases = [
    [{ translations: [{ id: 's0', text: '开始使用' }] }, /缺少 s1/],
    [
      {
        translations: [
          { id: 's0', text: '开始使用' },
          { id: 's1', text: '运行 <x0/> 来安装依赖。' },
        ],
      },
      /占位标记/,
    ],
    [
      {
        translations: [
          { id: 's0', text: 'a' },
          { id: 's0', text: 'b' },
          { id: 's1', text: 'c' },
        ],
      },
      /重复/,
    ],
    ['I cannot translate this.', /合法的 JSON/],
    [{ nope: [] }, /translations/],
  ];

  for (const [payload, pattern] of cases) {
    const content = typeof payload === 'string' ? payload : JSON.stringify(payload);
    assert.throws(
      () => parseTranslationResponse(content, SEGMENTS),
      (error) => error instanceof TranslationError && error.code === 'OUTPUT_INVALID' && pattern.test(error.message),
    );
  }
});

test('translateSegments sends an OpenAI-compatible request and returns translations', async () => {
  const { fetchImpl, calls } = scriptedFetch([chatResponse(GOOD)]);
  const result = await translateSegments({
    segments: SEGMENTS,
    context: { title: 'My Repo README' },
    settings: SETTINGS,
    fetchImpl,
    ...FAST,
  });

  assert.deepEqual(result, { s0: '开始使用', s1: '运行 <x0/> 来<t1>安装依赖</t1>。' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test-secret');
  assert.equal(calls[0].body.model, 'deepseek-chat');
  assert.equal(calls[0].body.temperature, 0.2);
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
  assert.equal(calls[0].body.stream, false);
  assert.equal(calls[0].body.messages[0].role, 'system');
  assert.match(calls[0].body.messages[1].content, /My Repo README/);
});

test('translateSegments drops response_format when a compatible provider rejects it', async () => {
  const { fetchImpl, calls } = scriptedFetch([
    errorResponse(400, 'response_format is not supported by this model'),
    chatResponse(GOOD),
  ]);
  const result = await translateSegments({
    segments: SEGMENTS,
    context: {},
    settings: SETTINGS,
    fetchImpl,
    ...FAST,
  });
  assert.equal(result.s1, '运行 <x0/> 来<t1>安装依赖</t1>。');
  assert.equal(calls.length, 2);
  assert.ok(calls[0].body.response_format);
  assert.equal('response_format' in calls[1].body, false);
  assert.equal(calls[1].body.temperature, 0.2);
});

test('translateSegments drops temperature when the model rejects it', async () => {
  const { fetchImpl, calls } = scriptedFetch([
    errorResponse(400, 'Unsupported value: temperature does not support 0.2 for this model'),
    chatResponse(GOOD),
  ]);
  const result = await translateSegments({ segments: SEGMENTS, settings: SETTINGS, fetchImpl, ...FAST });
  assert.equal(result.s0, '开始使用');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.temperature, 0.2);
  assert.equal('temperature' in calls[1].body, false);
  assert.ok(calls[1].body.response_format);
});

test('translateSegments asks the model to repair invalid JSON or broken markers once', async () => {
  const broken = {
    translations: [
      { id: 's0', text: '开始使用' },
      { id: 's1', text: '运行 <x0/> 来安装依赖。' },
    ],
  };
  const { fetchImpl, calls } = scriptedFetch([chatResponse(broken), chatResponse(GOOD)]);
  const result = await translateSegments({ segments: SEGMENTS, settings: SETTINGS, fetchImpl, ...FAST });
  assert.equal(result.s1, '运行 <x0/> 来<t1>安装依赖</t1>。');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.messages.length, 4);
  assert.equal(calls[1].body.messages[2].role, 'assistant');
  assert.match(calls[1].body.messages[3].content, /占位标记/);

  const twiceInvalid = scriptedFetch([chatResponse(broken), chatResponse(broken)]);
  const salvaged = await translateSegments({ segments: SEGMENTS, settings: SETTINGS, fetchImpl: twiceInvalid.fetchImpl, ...FAST });
  assert.deepEqual(salvaged, { s0: '开始使用' });
  assert.equal(twiceInvalid.calls.length, 2);

  const unreadable = scriptedFetch([chatResponse('not json at all'), chatResponse('still not json')]);
  await assert.rejects(
    translateSegments({ segments: SEGMENTS, settings: SETTINGS, fetchImpl: unreadable.fetchImpl, ...FAST }),
    (error) => error.code === 'OUTPUT_INVALID' && /合法的 JSON/.test(error.message),
  );
  assert.equal(unreadable.calls.length, 2);
});

test('auth errors do not retry and produce actionable messages', async () => {
  const { fetchImpl, calls } = scriptedFetch([errorResponse(401, 'Incorrect API key provided')]);
  await assert.rejects(
    translateSegments({ segments: SEGMENTS, settings: SETTINGS, fetchImpl, ...FAST }),
    (error) => error.code === 'AUTH_FAILED' && error.status === 401 && /API Key/.test(error.message),
  );
  assert.equal(calls.length, 1);
});

test('rate limits and transient network errors retry with backoff before failing', async () => {
  const limited = scriptedFetch([errorResponse(429, 'rate limit'), errorResponse(429, 'rate limit'), errorResponse(429, 'rate limit')]);
  await assert.rejects(
    translateSegments({ segments: SEGMENTS, settings: SETTINGS, fetchImpl: limited.fetchImpl, ...FAST }),
    (error) => error.code === 'RATE_LIMITED',
  );
  assert.equal(limited.calls.length, 3);

  const flaky = scriptedFetch([new TypeError('fetch failed'), chatResponse(GOOD)]);
  const result = await translateSegments({ segments: SEGMENTS, settings: SETTINGS, fetchImpl: flaky.fetchImpl, ...FAST });
  assert.equal(result.s0, '开始使用');
  assert.equal(flaky.calls.length, 2);
});

test('missing credentials fail before making any network request', async () => {
  const { fetchImpl, calls } = scriptedFetch([chatResponse(GOOD)]);
  await assert.rejects(
    translateSegments({
      segments: SEGMENTS,
      settings: { ...SETTINGS, apiKey: '' },
      fetchImpl,
      ...FAST,
    }),
    (error) => error.code === 'NOT_CONFIGURED',
  );
  assert.equal(calls.length, 0);
});

test('local Ollama endpoint works without an API key and sends no Authorization header', async () => {
  const ollama = scriptedFetch([chatResponse(GOOD)]);
  const result = await translateSegments({
    segments: SEGMENTS,
    settings: { provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen3:8b', apiKey: '', targetLanguage: 'zh-CN', style: 'accessible', scope: 'main' },
    fetchImpl: ollama.fetchImpl,
    ...FAST,
  });
  assert.equal(result.s0, '开始使用');
  assert.equal('Authorization' in ollama.calls[0].init.headers, false);
});

test('aborted signals surface as CANCELLED rather than a network error', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetchImpl = async (_url, init) => {
    if (init.signal?.aborted) {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    }
    return chatResponse(GOOD);
  };
  await assert.rejects(
    translateSegments({ segments: SEGMENTS, settings: SETTINGS, fetchImpl, signal: controller.signal, ...FAST }),
    (error) => error.code === 'CANCELLED',
  );
});

test('testTranslationConnection translates a tiny sample through the real pipeline', async () => {
  const { fetchImpl, calls } = scriptedFetch([chatResponse({ translations: [{ id: 's0', text: '你好！这是一次快速的连接测试。' }] })]);
  const result = await testTranslationConnection(SETTINGS, { fetchImpl });
  assert.match(result.sample, /连接测试/);
  assert.equal(typeof result.latencyMs, 'number');
  assert.match(calls[0].body.messages[1].content, /Hello! This is a quick connection test\./);
});
