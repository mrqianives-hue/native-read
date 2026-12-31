import { TARGET_LANGUAGES, getTargetLanguage } from './languages.js';

export const PROVIDER_PRESETS = Object.freeze({
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    mark: 'DS',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    keyLabel: '获取 DeepSeek API Key',
    hint: '中文表达自然、价格友好，推荐作为默认服务。',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    mark: 'OA',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyLabel: '获取 OpenAI API Key',
    hint: '需要能够访问 OpenAI 的网络环境。',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    mark: 'OR',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
    keyUrl: 'https://openrouter.ai/keys',
    keyLabel: '获取 OpenRouter API Key',
    hint: '一个密钥可以调用多家模型，按量计费。',
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama 本地',
    mark: 'OL',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen3:8b',
    keyUrl: 'https://ollama.com/download',
    keyLabel: '安装 Ollama',
    hint: '模型跑在自己的电脑上，正文不会发到云端；需要先安装 Ollama 并拉取模型。',
  },
  custom: {
    id: 'custom',
    name: '自定义',
    mark: '…',
    baseUrl: '',
    model: '',
    keyUrl: '',
    keyLabel: '',
    hint: '兼容 OpenAI 的 /chat/completions 接口都可以接入，例如中转服务或 vLLM。',
  },
});

export const STYLE_OPTIONS = Object.freeze([
  {
    id: 'accessible',
    name: '白话讲解',
    tag: '推荐',
    description: '像给初中生讲题：长句拆开、逻辑说清，专业词第一次出现时顺手解释。',
    instruction:
      '用“白话讲解”的风格：像一位很会讲课的老师给初中生讲明白。把长句拆成短句，把英文里的被动、倒装和名词化结构改成中文里顺口的主动说法；遇到抽象概念时，可以补半句原文已经隐含的解释，或用准确、克制的日常类比，但不能添加原文没有的事实、步骤或承诺。通俗不等于幼稚，不要用网络烂梗和营销腔。',
  },
  {
    id: 'natural',
    name: '自然流畅',
    tag: '',
    description: '准确、顺口，像中文原创技术文章；适合已经有基础的读者。',
    instruction:
      '用“自然流畅”的风格：像中文技术作者直接写出来的文章，准确、精炼、有节奏。消除翻译腔，但不刻意口语化；保留原文的信息密度与专业语气。',
  },
  {
    id: 'concise',
    name: '精炼直读',
    tag: '',
    description: '信息一点不少，但能一句说清就不写两句，适合快速扫读。',
    instruction:
      '用“精炼直读”的风格：服务于快速扫读。能一句说清就不写两句，删去无意义的口头禅和重复修饰，但必须保留全部关键信息、条件、限定和警示，不能写成提纲或摘要。',
  },
]);

export const SCOPE_OPTIONS = Object.freeze([
  {
    id: 'main',
    name: '仅正文',
    tag: '推荐',
    description: '自动识别 main、article、README 等正文区域，不碰站点导航和页脚。',
  },
  {
    id: 'page',
    name: '整页',
    tag: '',
    description: '翻译页面里所有可见的文字块，包括导航、侧栏和页脚。',
  },
]);

export const DEFAULT_SETTINGS = Object.freeze({
  provider: 'deepseek',
  baseUrl: PROVIDER_PRESETS.deepseek.baseUrl,
  apiKey: '',
  model: PROVIDER_PRESETS.deepseek.model,
  targetLanguage: 'zh-CN',
  style: 'accessible',
  scope: 'main',
});

export function getStyleOption(id) {
  return STYLE_OPTIONS.find((style) => style.id === id) || STYLE_OPTIONS[0];
}

export function getScopeOption(id) {
  return SCOPE_OPTIONS.find((scope) => scope.id === id) || SCOPE_OPTIONS[0];
}

function cleanString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

export function normalizeSettings(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const provider = Object.hasOwn(PROVIDER_PRESETS, source.provider) ? source.provider : DEFAULT_SETTINGS.provider;
  const targetLanguage = TARGET_LANGUAGES.some((language) => language.id === source.targetLanguage)
    ? source.targetLanguage
    : DEFAULT_SETTINGS.targetLanguage;
  const style = STYLE_OPTIONS.some((item) => item.id === source.style) ? source.style : DEFAULT_SETTINGS.style;
  const scope = SCOPE_OPTIONS.some((item) => item.id === source.scope) ? source.scope : DEFAULT_SETTINGS.scope;

  return {
    provider,
    baseUrl: cleanString(source.baseUrl),
    apiKey: cleanString(source.apiKey),
    model: cleanString(source.model),
    targetLanguage,
    style,
    scope,
  };
}

export function isLoopbackHost(hostname) {
  const host = String(hostname ?? '').toLowerCase();
  return host === 'localhost' || host === '::1' || host === '[::1]' || host.startsWith('127.');
}

export function isLocalBaseUrl(baseUrl) {
  try {
    return isLoopbackHost(new URL(cleanString(baseUrl)).hostname);
  } catch {
    return false;
  }
}

export function requiresApiKey(settings) {
  const normalized = normalizeSettings(settings);
  if (normalized.provider === 'ollama') return false;
  if (normalized.provider === 'custom' && isLocalBaseUrl(normalized.baseUrl)) return false;
  return true;
}

export function validateBaseUrl(baseUrl) {
  const value = cleanString(baseUrl);
  if (!value) return '请填写 API 地址（Base URL）';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return 'API 地址需要以 http:// 或 https:// 开头';
    if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
      return '远程 API 地址必须使用 https://；只有本机 localhost / 127.0.0.1 可以使用 http://';
    }
  } catch {
    return 'API 地址格式不正确，例如 https://api.deepseek.com/v1';
  }
  return '';
}

export function validateSettings(raw = {}) {
  const settings = normalizeSettings(raw);
  const errors = {};

  if (!Object.hasOwn(PROVIDER_PRESETS, raw?.provider)) {
    errors.provider = '请选择翻译服务商';
  }

  const baseUrlError = validateBaseUrl(settings.baseUrl);
  if (baseUrlError) errors.baseUrl = baseUrlError;

  if (!settings.model) errors.model = '请填写模型名称，例如 deepseek-chat';

  if (requiresApiKey(settings) && !settings.apiKey) {
    errors.apiKey = '请填写 API Key（只保存在本机浏览器）';
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    settings,
  };
}

export function isConfigured(raw = {}) {
  return validateSettings(raw).ok;
}

export function publicPrefs(raw = {}) {
  const settings = normalizeSettings(raw);
  return {
    targetLanguage: settings.targetLanguage,
    style: settings.style,
    scope: settings.scope,
  };
}

export function describeSettings(raw = {}) {
  const settings = normalizeSettings(raw);
  const preset = PROVIDER_PRESETS[settings.provider];
  const language = getTargetLanguage(settings.targetLanguage);
  return {
    providerName: preset?.name || settings.provider,
    model: settings.model,
    languageLabel: language.label,
  };
}
