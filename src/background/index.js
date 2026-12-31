import { MSG } from '../shared/protocol.js';
import {
  DEFAULT_SETTINGS,
  isConfigured,
  normalizeSettings,
  publicPrefs,
  validateSettings,
} from '../shared/settings.js';
import {
  TranslationError,
  testTranslationConnection,
  translateSegments,
} from './provider.js';
import { createRunRegistry } from './runs.js';
import { handleArchiveMessage } from './archive-service.js';
import { archiveStore } from './archive-store.js';

const runs = createRunRegistry();

async function loadSettings() {
  const stored = await chrome.storage.local.get('settings');
  return normalizeSettings(stored?.settings || DEFAULT_SETTINGS);
}

function errorPayload(error) {
  if (error instanceof TranslationError) {
    return { code: error.code, message: error.message };
  }
  return {
    code: error?.code || 'UNKNOWN',
    message: error?.message || '翻译时发生了未知错误，请稍后重试。',
  };
}

async function handleTranslateBatch(message) {
  const runId = String(message.runId || '');
  if (!runId) return { ok: false, error: { code: 'INVALID_REQUEST', message: '缺少任务编号。' } };

  const controller = runs.begin(runId);

  try {
    if (controller.signal.aborted) {
      return { ok: false, error: { code: 'CANCELLED', message: '已取消翻译。' } };
    }
    const settings = await loadSettings();
    const translations = await translateSegments({
      segments: message.segments,
      context: message.context || {},
      settings,
      signal: controller.signal,
    });
    return { ok: true, translations };
  } catch (error) {
    return { ok: false, error: errorPayload(error) };
  } finally {
    runs.end(runId, controller);
  }
}

async function handleTestConnection(message) {
  const check = validateSettings(message.config);
  if (!check.ok) {
    const firstError = Object.values(check.errors)[0];
    return { ok: false, error: { code: 'INVALID_CONFIG', message: firstError } };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const result = await testTranslationConnection(check.settings, { signal: controller.signal });
    return { ok: true, ...result };
  } catch (error) {
    if (controller.signal.aborted) {
      return {
        ok: false,
        error: { code: 'TIMEOUT', message: '连接超时（30 秒）。请检查网络、代理或 Base URL。' },
      };
    }
    return { ok: false, error: errorPayload(error) };
  } finally {
    clearTimeout(timer);
  }
}

async function handleMessage(message) {
  // sender is intentionally unused; batches are keyed by runId so options and
  // content-script callers share the same cancellation path.
  const archiveResponse = await handleArchiveMessage(message, {
    store: archiveStore,
    loadSettings,
  });
  if (archiveResponse) return archiveResponse;

  switch (message.type) {
    case MSG.GET_PREFS: {
      const settings = await loadSettings();
      return {
        ok: true,
        prefs: publicPrefs(settings),
        configured: isConfigured(settings),
      };
    }
    case MSG.TRANSLATE_BATCH:
      return handleTranslateBatch(message);
    case MSG.CANCEL_TRANSLATION: {
      runs.cancel(String(message.runId || ''));
      return { ok: true };
    }
    case MSG.TEST_CONNECTION:
      return handleTestConnection(message);
    case MSG.OPEN_OPTIONS: {
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    }
    default:
      return { ok: false, error: { code: 'UNKNOWN_MESSAGE', message: '未知的请求。' } };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string' || !message.type.startsWith('NR_')) {
    return false;
  }
  handleMessage(message)
    .then((response) => sendResponse(response))
    .catch((error) => sendResponse({ ok: false, error: errorPayload(error) }));
  return true;
});

async function toggleTab(tab) {
  if (!tab?.id) return;
  const message = { type: MSG.TOGGLE };

  try {
    await chrome.tabs.sendMessage(tab.id, message);
    return;
  } catch {
    // The tab may have been open before the extension was installed or
    // reloaded. Inject the content script on demand and try once more.
  }

  try {
    // Mark the isolated world first so the freshly injected content script
    // skips its initial archive auto-apply; the TOGGLE message below should
    // decide whether to translate or restore, not race the auto-apply.
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        globalThis.__nativeReadSkipAutoApply__ = true;
      },
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content.js'],
    });
    await chrome.tabs.sendMessage(tab.id, message);
  } catch (error) {
    // Restricted pages (chrome://, Chrome Web Store, PDF viewer, etc.) cannot
    // run content scripts. Stay quiet rather than throwing unhandled errors.
    console.warn('[NativeRead] 当前页面无法运行翻译脚本：', error?.message || error);
  }
}

async function toggleActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) await toggleTab(tab);
}

chrome.action.onClicked.addListener((tab) => {
  void toggleTab(tab);
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-translate') void toggleActiveTab();
});

chrome.runtime.onInstalled.addListener(async (details) => {
  const stored = await chrome.storage.local.get('settings');
  if (!stored?.settings) {
    await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS } });
  }
  if (details.reason === 'install') {
    chrome.runtime.openOptionsPage().catch(() => {});
  }
});
