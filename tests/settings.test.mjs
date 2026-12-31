import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  PROVIDER_PRESETS,
  STYLE_OPTIONS,
  isConfigured,
  normalizeSettings,
  publicPrefs,
  requiresApiKey,
  validateSettings,
} from '../src/shared/settings.js';
import { shouldTranslateText, getTargetLanguage, TARGET_LANGUAGES } from '../src/shared/languages.js';

test('default settings target Simplified Chinese with accessible style', () => {
  assert.equal(DEFAULT_SETTINGS.targetLanguage, 'zh-CN');
  assert.equal(DEFAULT_SETTINGS.style, 'accessible');
  assert.equal(DEFAULT_SETTINGS.scope, 'main');
  assert.equal(DEFAULT_SETTINGS.provider, 'deepseek');
  assert.ok(PROVIDER_PRESETS[DEFAULT_SETTINGS.provider]);
  assert.ok(STYLE_OPTIONS.some((style) => style.id === 'accessible' && style.instruction.includes('初中生')));
});

test('normalizeSettings repairs unknown values and trims text', () => {
  const settings = normalizeSettings({
    provider: 'unknown',
    baseUrl: '  https://api.example.com/v1  ',
    apiKey: '  sk-test  ',
    model: '  model-x ',
    targetLanguage: 'xx',
    style: 'weird',
    scope: 'everything',
  });
  assert.equal(settings.provider, 'deepseek');
  assert.equal(settings.baseUrl, 'https://api.example.com/v1');
  assert.equal(settings.apiKey, 'sk-test');
  assert.equal(settings.model, 'model-x');
  assert.equal(settings.targetLanguage, 'zh-CN');
  assert.equal(settings.style, 'accessible');
  assert.equal(settings.scope, 'main');
});

test('validateSettings requires a key for cloud providers but not for local Ollama', () => {
  const cloud = validateSettings({
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: '',
  });
  assert.equal(cloud.ok, false);
  assert.match(cloud.errors.apiKey, /API Key/);
  assert.equal(requiresApiKey(cloud.settings), true);

  const local = validateSettings({
    provider: 'ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen3:8b',
    apiKey: '',
  });
  assert.equal(local.ok, true);
  assert.equal(requiresApiKey(local.settings), false);
});

test('validateSettings rejects malformed URLs and reports model errors', () => {
  const badUrl = validateSettings({
    provider: 'openai',
    baseUrl: 'not a url',
    model: '',
    apiKey: 'sk-x',
  });
  assert.equal(badUrl.ok, false);
  assert.ok(badUrl.errors.baseUrl);
  assert.ok(badUrl.errors.model);

  const ftp = validateSettings({
    provider: 'custom',
    baseUrl: 'ftp://example.com/v1',
    model: 'x',
    apiKey: 'k',
  });
  assert.equal(ftp.ok, false);
  assert.match(ftp.errors.baseUrl, /http/);
});

test('remote endpoints must use HTTPS; only loopback hosts may use HTTP', () => {
  const base = { provider: 'custom', model: 'm', apiKey: 'sk-x' };

  for (const url of ['http://192.168.1.20:8000/v1', 'http://api.example.com/v1', 'http://0.0.0.0:8000/v1']) {
    const check = validateSettings({ ...base, baseUrl: url });
    assert.equal(check.ok, false, url);
    assert.match(check.errors.baseUrl, /https:\/\//, url);
  }

  for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:8787/v1', 'http://127.0.0.2:8080/v1', 'http://[::1]:11434/v1']) {
    const check = validateSettings({ ...base, baseUrl: url });
    assert.equal(check.ok, true, `${url}: ${JSON.stringify(check.errors)}`);
  }

  const remoteHttps = validateSettings({ ...base, baseUrl: 'https://gateway.example.com/v1' });
  assert.equal(remoteHttps.ok, true);

  const tokenless = validateSettings({ provider: 'custom', model: 'm', apiKey: '', baseUrl: 'http://127.0.0.1:8000/v1' });
  assert.equal(tokenless.ok, true);
  const remoteTokenless = validateSettings({ provider: 'custom', model: 'm', apiKey: '', baseUrl: 'https://gateway.example.com/v1' });
  assert.equal(remoteTokenless.ok, false);
  assert.ok(remoteTokenless.errors.apiKey);
});

test('publicPrefs never leaks credentials', () => {
  const prefs = publicPrefs({
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-secret',
    model: 'gpt-4o-mini',
    targetLanguage: 'ja',
    style: 'concise',
    scope: 'page',
  });
  assert.deepEqual(prefs, { targetLanguage: 'ja', style: 'concise', scope: 'page' });
  assert.equal('apiKey' in prefs, false);
});

test('isConfigured reflects validation result', () => {
  assert.equal(isConfigured(DEFAULT_SETTINGS), false);
  assert.equal(isConfigured({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }), true);
});

test('language helpers expose labels and detect content already in target language', () => {
  assert.equal(getTargetLanguage('zh-CN').label, '简体中文');
  assert.equal(getTargetLanguage('missing').id, 'zh-CN');
  assert.ok(TARGET_LANGUAGES.length >= 3);

  assert.equal(shouldTranslateText('Run npm install to install the dependencies.', 'zh-CN'), true);
  assert.equal(shouldTranslateText('这是一段已经写好的中文说明，不需要再次翻译。', 'zh-CN'), false);
  assert.equal(shouldTranslateText('12345 --- !!!', 'zh-CN'), false);
  assert.equal(shouldTranslateText('<x0/>', 'zh-CN'), false);
  assert.equal(shouldTranslateText('これは日本語の説明です。', 'zh-CN'), true);
  assert.equal(shouldTranslateText('Hello world, this is a guide for you.', 'en'), false);
  assert.equal(shouldTranslateText('这是中文内容', 'en'), true);
  assert.equal(shouldTranslateText('これは日本語の説明です。', 'ja'), false);
});
