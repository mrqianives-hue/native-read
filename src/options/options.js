import { MSG } from '../shared/protocol.js';
import { TARGET_LANGUAGES, getTargetLanguage } from '../shared/languages.js';
import {
  DEFAULT_SETTINGS,
  PROVIDER_PRESETS,
  SCOPE_OPTIONS,
  STYLE_OPTIONS,
  isConfigured,
  normalizeSettings,
  validateSettings,
} from '../shared/settings.js';

function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          reject(new Error(lastError.message || '扩展后台没有响应'));
          return;
        }
        resolve(response);
      });
    } catch (error) {
      reject(error);
    }
  });
}

function create(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const els = {
  form: document.getElementById('settings-form'),
  providerGrid: document.getElementById('provider-grid'),
  providerHint: document.getElementById('provider-hint'),
  baseUrl: document.getElementById('baseUrl'),
  model: document.getElementById('model'),
  apiKey: document.getElementById('apiKey'),
  keyLink: document.getElementById('key-link'),
  toggleKey: document.getElementById('toggle-key'),
  testButton: document.getElementById('test-button'),
  testStatus: document.getElementById('test-status'),
  targetLanguage: document.getElementById('targetLanguage'),
  styleGrid: document.getElementById('style-grid'),
  scopeGrid: document.getElementById('scope-grid'),
  saveState: document.getElementById('save-state'),
  toast: document.getElementById('toast'),
  version: document.getElementById('version'),
  formError: document.getElementById('form-error'),
  archiveList: document.getElementById('archive-list'),
  archiveEmpty: document.getElementById('archive-empty'),
};

let currentProvider = DEFAULT_SETTINGS.provider;
const keyDrafts = {};
let dirty = false;
let toastTimer = null;
let testSeq = 0;

function selectedValue(name) {
  return els.form.querySelector(`input[name="${name}"]:checked`)?.value || '';
}

function renderProviders() {
  els.providerGrid.replaceChildren();
  for (const preset of Object.values(PROVIDER_PRESETS)) {
    const label = create('label', 'provider-option');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'provider';
    input.value = preset.id;
    input.addEventListener('change', () => {
      if (input.checked) selectProvider(preset.id);
    });

    const card = create('span', 'provider-card');
    card.append(create('span', 'provider-mark', preset.mark), create('span', 'provider-name', preset.name));
    label.append(input, card);
    els.providerGrid.append(label);
  }
}

function renderChoiceCards(container, name, options) {
  container.replaceChildren();
  for (const option of options) {
    const label = create('label', 'option-card');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = option.id;

    const body = create('span', 'option-body');
    const head = create('span', 'option-head');
    head.append(create('span', 'option-name', option.name));
    if (option.tag) head.append(create('span', 'option-tag', option.tag));
    body.append(head, create('span', 'option-desc', option.description));
    label.append(input, body);
    container.append(label);
  }
}

function renderLanguages() {
  els.targetLanguage.replaceChildren();
  for (const language of TARGET_LANGUAGES) {
    const option = document.createElement('option');
    option.value = language.id;
    option.textContent = language.label;
    els.targetLanguage.append(option);
  }
}

function updateProviderMeta() {
  const preset = PROVIDER_PRESETS[currentProvider] || PROVIDER_PRESETS.custom;
  els.providerHint.textContent = preset.hint;

  if (preset.keyUrl) {
    els.keyLink.hidden = false;
    els.keyLink.href = preset.keyUrl;
    els.keyLink.textContent = `${preset.keyLabel} ↗`;
  } else {
    els.keyLink.hidden = true;
  }

  if (currentProvider === 'ollama') {
    els.apiKey.placeholder = '本地 Ollama 通常不需要填写';
  } else if (currentProvider === 'custom') {
    els.apiKey.placeholder = '本地服务可留空，云端服务请填写';
  } else {
    els.apiKey.placeholder = 'sk-...';
  }

  els.model.placeholder = preset.model || '例如 deepseek-chat';
}

function selectProvider(providerId) {
  if (providerId === currentProvider) return;
  keyDrafts[currentProvider] = els.apiKey.value;
  currentProvider = providerId;
  const preset = PROVIDER_PRESETS[providerId];
  els.baseUrl.value = preset.baseUrl;
  els.model.value = preset.model;
  els.apiKey.value = keyDrafts[providerId] || '';
  updateProviderMeta();
  clearErrors(['provider', 'baseUrl', 'model', 'apiKey']);
  setTestStatus('idle', '用当前填写的配置发一条很短的真实翻译请求。');
  setDirty(true);
}

function updateSaveState() {
  els.saveState.dataset.dirty = dirty ? 'true' : 'false';
  els.saveState.textContent = dirty ? '有未保存的修改' : '设置已保存';
}

function setDirty(value) {
  dirty = Boolean(value);
  updateSaveState();
}

function setTestStatus(kind, text) {
  els.testStatus.dataset.kind = kind;
  els.testStatus.textContent = text;
}

function showToast(text) {
  if (!els.toast) return;
  els.toast.textContent = text;
  els.toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('is-visible'), 2600);
}

function clearErrors(fields = null) {
  const nodes = els.form.querySelectorAll('[data-error-for]');
  for (const node of nodes) {
    if (fields && !fields.includes(node.dataset.errorFor)) continue;
    node.textContent = '';
  }
  const inputs = fields ? fields.map((field) => document.getElementById(field)).filter(Boolean) : Array.from(els.form.querySelectorAll('[aria-invalid="true"]'));
  for (const input of inputs) input.removeAttribute('aria-invalid');
  if (els.formError) {
    els.formError.textContent = '';
    els.formError.hidden = true;
  }
}

function showErrors(errors) {
  let firstField = null;
  for (const [field, message] of Object.entries(errors)) {
    const errorNode = els.form.querySelector(`[data-error-for="${field}"]`);
    if (errorNode) errorNode.textContent = message;
    const input = document.getElementById(field);
    if (input) input.setAttribute('aria-invalid', 'true');
    if (!firstField) firstField = field;
  }

  if (!firstField) return;
  const target = firstField === 'provider' ? els.providerGrid.querySelector('input') : document.getElementById(firstField);
  target?.focus?.();
  if (els.formError) {
    els.formError.textContent = '有些配置还不完整，请检查上面标出的项目。';
    els.formError.hidden = false;
  }
}

function readForm() {
  return normalizeSettings({
    provider: selectedValue('provider') || currentProvider,
    baseUrl: els.baseUrl.value,
    apiKey: els.apiKey.value,
    model: els.model.value,
    targetLanguage: els.targetLanguage.value,
    style: selectedValue('style'),
    scope: selectedValue('scope'),
  });
}

function populateForm(settings) {
  currentProvider = settings.provider;
  const providerInput = els.form.querySelector(`input[name="provider"][value="${settings.provider}"]`);
  if (providerInput) providerInput.checked = true;
  els.baseUrl.value = settings.baseUrl;
  els.model.value = settings.model;
  els.apiKey.value = settings.apiKey;
  els.targetLanguage.value = settings.targetLanguage;
  const styleInput = els.form.querySelector(`input[name="style"][value="${settings.style}"]`);
  if (styleInput) styleInput.checked = true;
  const scopeInput = els.form.querySelector(`input[name="scope"][value="${settings.scope}"]`);
  if (scopeInput) scopeInput.checked = true;
  keyDrafts[currentProvider] = settings.apiKey;
  updateProviderMeta();
  clearErrors();
  setTestStatus('idle', '用当前填写的配置发一条很短的真实翻译请求。');
  dirty = false;
  updateSaveState();
  if (!isConfigured(settings)) {
    els.saveState.dataset.dirty = 'idle';
    els.saveState.textContent = '填好 API Key 并保存后即可使用';
  }
}

function invalidateTestStatus() {
  if (els.testStatus.dataset.kind === 'idle') return;
  testSeq += 1;
  els.testButton.disabled = false;
  els.testButton.classList.remove('is-loading');
  setTestStatus('idle', '配置已修改，请重新测试连接。');
}

async function handleTest() {
  const check = validateSettings(readForm());
  if (!check.ok) {
    showErrors(check.errors);
    setTestStatus('error', '请先修正上面标出的配置问题。');
    return;
  }

  const seq = ++testSeq;
  els.testButton.disabled = true;
  els.testButton.classList.add('is-loading');
  setTestStatus('pending', '正在连接模型并试译一句话，通常需要几秒…');

  try {
    const response = await sendRuntimeMessage({ type: MSG.TEST_CONNECTION, config: check.settings });
    if (seq !== testSeq) return;
    if (response?.ok) {
      const seconds = (Math.max(0, response.latencyMs || 0) / 1000).toFixed(1);
      const fullSample = String(response.sample || '').replace(/\s+/g, ' ').trim();
      const sample = fullSample.length > 28 ? `${fullSample.slice(0, 28)}…` : fullSample;
      setTestStatus('success', `连接正常，用时 ${seconds} 秒。试译结果：「${sample}」`);
    } else {
      setTestStatus('error', response?.error?.message || '连接失败，请检查配置。');
    }
  } catch (error) {
    if (seq !== testSeq) return;
    setTestStatus('error', `测试请求没有发出去：${error?.message || '未知错误'}`);
  } finally {
    if (seq === testSeq) {
      els.testButton.disabled = false;
      els.testButton.classList.remove('is-loading');
    }
  }
}

async function handleSubmit(event) {
  event.preventDefault();
  const check = validateSettings(readForm());
  if (!check.ok) {
    setDirty(true);
    showErrors(check.errors);
    return;
  }

  try {
    await chrome.storage.local.set({ settings: check.settings });
    keyDrafts[currentProvider] = check.settings.apiKey;
    clearErrors();
    setDirty(false);
    showToast('设置已保存，可以开始翻译网页了');
  } catch (error) {
    setDirty(true);
    showToast(`保存失败：${error?.message || '请稍后重试'}`);
  }
}

function bindEvents() {
  els.form.addEventListener('input', (event) => {
    const target = event.target;
    if (target?.name === 'provider') return;
    setDirty(true);
    if (target?.id) clearErrors([target.id]);
    invalidateTestStatus();
  });

  els.form.addEventListener('change', (event) => {
    const target = event.target;
    if (target?.name === 'provider') return;
    setDirty(true);
    invalidateTestStatus();
  });

  els.form.addEventListener('submit', (event) => void handleSubmit(event));
  els.testButton.addEventListener('click', () => void handleTest());

  els.toggleKey.addEventListener('click', () => {
    const showing = els.apiKey.type === 'text';
    els.apiKey.type = showing ? 'password' : 'text';
    els.toggleKey.textContent = showing ? '显示' : '隐藏';
    els.toggleKey.setAttribute('aria-label', showing ? '显示 API Key' : '隐藏 API Key');
    els.apiKey.focus();
  });
}

function archiveHref(url) {
  if (typeof url !== 'string') return '';
  return url.startsWith('http://') || url.startsWith('https://') ? url : '';
}

function renderArchiveItem(summary) {
  const item = create('li', 'archive-item');
  const main = create('div', 'archive-main');
  const title = create('span', 'archive-title', summary.title || summary.url || '未命名页面');
  const url = create('span', 'archive-url', summary.url || '');
  const language = getTargetLanguage(summary.targetLanguage);
  const savedAt = Number.isFinite(summary.savedAt) ? new Date(summary.savedAt).toLocaleString('zh-CN') : '';
  const count = Number.isFinite(summary.entryCount) ? summary.entryCount : 0;
  const meta = create('span', 'archive-meta', [language.label, savedAt, `${count} 处`].filter(Boolean).join(' · '));
  main.append(title, url, meta);

  const actions = create('div', 'archive-actions');
  const open = create('a', 'btn btn-quiet archive-open', '打开');
  open.target = '_blank';
  open.rel = 'noreferrer';
  const href = archiveHref(summary.url);
  if (href) open.href = href;
  else open.setAttribute('aria-disabled', 'true');

  const remove = create('button', 'btn btn-quiet archive-delete', '删除');
  remove.type = 'button';
  remove.addEventListener('click', () => void handleDeleteArchive(summary));
  actions.append(open, remove);
  item.append(main, actions);
  return item;
}

function renderArchives(archives) {
  if (!els.archiveList || !els.archiveEmpty) return;
  const list = Array.isArray(archives) ? archives : [];
  const items = list
    .filter((summary) => summary && typeof summary === 'object')
    .map((summary) => renderArchiveItem(summary));
  els.archiveList.replaceChildren(...items);
  els.archiveEmpty.hidden = items.length > 0;
}

function showArchiveLoadError(detail) {
  els.archiveList?.replaceChildren();
  if (els.archiveEmpty) els.archiveEmpty.hidden = true;
  showToast(detail ? `读取本地归档失败：${detail}` : '读取本地归档失败，请稍后重试');
}

async function loadArchives() {
  if (!els.archiveList || !els.archiveEmpty) return;
  try {
    const response = await sendRuntimeMessage({ type: MSG.ARCHIVE_LIST });
    if (!response?.ok) {
      showArchiveLoadError(response?.error?.message);
      return;
    }
    renderArchives(response.archives);
  } catch (error) {
    showArchiveLoadError(error?.message);
  }
}

async function handleDeleteArchive(summary) {
  const id = typeof summary?.id === 'string' ? summary.id : '';
  if (!id) return;
  if (!window.confirm('删除这条本地归档？')) return;
  try {
    const response = await sendRuntimeMessage({ type: MSG.ARCHIVE_DELETE, id });
    if (!response?.ok) {
      showToast(response?.error?.message || '删除归档失败，请稍后重试');
      return;
    }
    await loadArchives();
    showToast('归档已删除');
  } catch (error) {
    showToast(`删除归档失败：${error?.message || '请稍后重试'}`);
  }
}

async function init() {
  renderProviders();
  renderChoiceCards(els.styleGrid, 'style', STYLE_OPTIONS);
  renderChoiceCards(els.scopeGrid, 'scope', SCOPE_OPTIONS);
  renderLanguages();
  bindEvents();
  void loadArchives();

  try {
    els.version.textContent = `v${chrome.runtime.getManifest().version}`;
  } catch {
    // keep the static fallback version
  }

  let stored = null;
  try {
    stored = await chrome.storage.local.get('settings');
  } catch {
    stored = null;
  }
  populateForm(normalizeSettings(stored?.settings || DEFAULT_SETTINGS));
}

void init();
