import { MSG, LIMITS } from '../shared/protocol.js';
import { getTargetLanguage } from '../shared/languages.js';
import { pageKeyFromUrl } from '../shared/archive.js';
import { collectUnits } from './collect.js';
import { makeBatches } from './batching.js';
import { applyUnitTranslation, restoreRecord } from './apply.js';
import { applyArchiveTranslations } from './archive.js';
import { createOverlay } from './overlay.js';
import { cleanTitle } from './dom-utils.js';

const LOADED_FLAG = '__nativeReadContentLoaded__';
const SKIP_AUTO_APPLY_FLAG = '__nativeReadSkipAutoApply__';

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

function createError(payload) {
  const error = new Error(payload?.message || '翻译服务没有返回结果。');
  error.code = payload?.code || 'UNKNOWN';
  return error;
}

function normalizeError(error) {
  if (error && typeof error.code === 'string') return error;
  const wrapped = new Error(`扩展后台没有响应：${error?.message || '请刷新页面后重试。'}`);
  wrapped.code = 'EXTENSION_ERROR';
  return wrapped;
}

function makeRunId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch {
    // fall through to the timestamp-based id
  }
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function pageKey() {
  return `${location.pathname}${location.search}`;
}

export function initContent() {
  let skipInitialAutoApply = false;
  try {
    if (globalThis[SKIP_AUTO_APPLY_FLAG]) {
      skipInitialAutoApply = true;
      delete globalThis[SKIP_AUTO_APPLY_FLAG];
    }
  } catch {
    // ignore marker access failures
  }

  const state = {
    phase: 'idle',
    run: null,
    records: [],
    overlay: null,
  };

  function getOverlay() {
    if (!state.overlay) state.overlay = createOverlay();
    return state.overlay;
  }

  function openSettings() {
    sendRuntimeMessage({ type: MSG.OPEN_OPTIONS }).catch(() => {});
  }

  function openSettingsAndDismiss(overlay) {
    overlay.hide();
    openSettings();
  }

  let navigationTimer = null;
  let lastPageKey = pageKey();
  let autoApplySeq = 0;

  function stopNavigationWatch() {
    if (navigationTimer !== null) {
      clearInterval(navigationTimer);
      navigationTimer = null;
    }
  }

  function ensureNavigationWatch() {
    if (navigationTimer !== null) return;
    navigationTimer = setInterval(() => {
      handleNavigationEvent();
      if (state.phase === 'idle' && state.records.length === 0) stopNavigationWatch();
    }, 400);
  }

  function cancelActiveRun() {
    const run = state.run;
    if (!run) return;
    run.cancelled = true;
    if (!run.finished) {
      sendRuntimeMessage({ type: MSG.CANCEL_TRANSLATION, runId: run.id }).catch(() => {});
    }
  }

  function restoreRecords() {
    for (let index = state.records.length - 1; index >= 0; index -= 1) {
      try {
        restoreRecord(state.records[index]);
      } catch (error) {
        console.warn('[NativeRead] 还原原文失败：', error);
      }
    }
    state.records = [];
  }

  function restoreAndReset() {
    cancelActiveRun();
    stopNavigationWatch();
    restoreRecords();
    state.phase = 'idle';
    state.run = null;
    state.overlay?.hide();
  }

  function showErrorOverlay(overlay, rawError) {
    const error = normalizeError(rawError);
    if (error.code === 'CANCELLED') {
      overlay.hide();
      return;
    }

    const titles = {
      NOT_CONFIGURED: '先配置翻译服务',
      INVALID_CONFIG: '翻译服务配置有问题',
      AUTH_FAILED: 'API Key 无效或没有权限',
      NOT_FOUND: '接口地址或模型名不对',
      RATE_LIMITED: '请求太频繁了',
      NETWORK_ERROR: '连不上翻译服务',
      TIMEOUT: '连接超时了',
      OUTPUT_INVALID: '模型没有按格式返回',
      EMPTY_RESPONSE: '模型没有返回内容',
      BAD_REQUEST: '翻译服务拒绝了请求',
      SERVER_ERROR: '翻译服务暂时不可用',
      EXTENSION_ERROR: '扩展后台没有响应',
    };
    const needsSettings = ['NOT_CONFIGURED', 'INVALID_CONFIG', 'AUTH_FAILED', 'NOT_FOUND'].includes(error.code);
    const title = titles[error.code] || '这次没有翻成';

    if (needsSettings) {
      overlay.showError({
        title,
        detail: error.message,
        primary: { label: '打开设置', onClick: () => openSettingsAndDismiss(overlay) },
        secondary: { label: '关闭', onClick: () => overlay.hide() },
      });
      return;
    }

    overlay.showError({
      title,
      detail: error.message,
      primary: { label: '重试', onClick: () => void retryTranslation() },
      secondary: { label: '关闭', onClick: () => overlay.hide() },
      onSettings: () => openSettingsAndDismiss(overlay),
    });
  }

  async function saveArchive(overlay) {
    const run = state.run;
    if (!run || state.phase !== 'translated' || run.saving) return;
    run.saving = true;

    try {
      const response = await sendRuntimeMessage({
        type: MSG.ARCHIVE_PUT,
        pageKey: pageKeyFromUrl(location.href),
        title: cleanTitle(document.title),
        targetLanguage: run.language.id,
        style: run.prefs?.style || '',
        entries: run.entries,
      });
      if (state.run !== run) return;
      if (response?.ok) {
        run.archived = true;
        run.archiveError = '';
      } else {
        run.archiveError = response?.error?.message || '扩展后台没有返回结果。';
      }
    } catch (error) {
      if (state.run !== run) return;
      run.archiveError = error?.message || '扩展后台没有响应。';
    } finally {
      run.saving = false;
    }
    renderTranslated(overlay, run);
  }

  function renderTranslated(overlay, run) {
    overlay.showTranslated({
      languageLabel: run.language.label,
      units: state.records.length,
      partial: run.failed > 0,
      failed: run.failed,
      fromArchive: run.fromArchive,
      archived: run.archived,
      missed: run.archiveMissed,
      archiveError: run.archiveError,
      onRestore: restoreAndReset,
      onRetry: () => void retryTranslation(),
      onSettings: openSettings,
      onArchive: run.fromArchive ? null : () => void saveArchive(overlay),
    });
  }

  function finishRun(run, overlay) {
    if (run.failed === 0) {
      state.phase = 'translated';
      renderTranslated(overlay, run);
      return;
    }

    if (state.records.length > 0) {
      state.phase = 'translated';
      renderTranslated(overlay, run);
      return;
    }

    state.phase = 'idle';
    state.run = null;
    stopNavigationWatch();
    showErrorOverlay(overlay, run.firstError || { code: 'UNKNOWN', message: '翻译没有成功，请稍后再试。' });
  }

  async function runBatches(run, batches, overlay) {
    let cursor = 0;
    const workerCount = Math.min(LIMITS.TRANSLATION_CONCURRENCY, batches.length);

    async function worker() {
      while (!run.cancelled && state.run === run) {
        const index = cursor;
        cursor += 1;
        if (index >= batches.length) break;

        const batch = batches[index];
        try {
          const response = await sendRuntimeMessage({
            type: MSG.TRANSLATE_BATCH,
            runId: run.id,
            segments: batch.map((unit) => ({ id: unit.id, text: unit.source })),
            context: { title: cleanTitle(document.title) },
          });

          if (run.cancelled || state.run !== run) return;
          if (!response?.ok) throw createError(response?.error);

          const translations = response.translations || {};
          let appliedHere = 0;
          let localProblem = '';

          for (const unit of batch) {
            if (run.cancelled || state.run !== run) return;
            const translated = translations[unit.id];
            if (typeof translated !== 'string' || !translated.trim()) {
              localProblem = '有内容没有拿到译文，已保留原文。';
              continue;
            }
            try {
              const record = applyUnitTranslation(document, unit, translated.trim(), run.language.htmlLang);
              state.records.push(record);
              run.entries.push({ source: unit.source, translated: translated.trim() });
              appliedHere += 1;
            } catch (error) {
              localProblem = error?.message || '这一处内容无法替换，已保留原文。';
              console.warn('[NativeRead] 替换译文失败：', error);
            }
          }

          if (appliedHere < batch.length) {
            run.failed += 1;
            if (!run.firstError) {
              run.firstError = createError({ code: 'PARTIAL', message: localProblem || '有内容未能改写，已保留原文。' });
            }
          }
        } catch (error) {
          if (run.cancelled || state.run !== run) return;
          run.failed += 1;
          if (!run.firstError) run.firstError = normalizeError(error);
        } finally {
          if (!run.cancelled && state.run === run) {
            run.completed += 1;
            overlay.updateProgress({ done: run.completed, total: run.total });
          }
        }
      }
    }

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  async function startTranslation() {
    autoApplySeq += 1;
    const overlay = getOverlay();
    const run = {
      id: makeRunId(),
      cancelled: false,
      finished: false,
      completed: 0,
      total: 0,
      failed: 0,
      firstError: null,
      prefs: null,
      language: null,
      unitsCount: 0,
      entries: [],
      archived: false,
      archiveError: '',
      saving: false,
      fromArchive: false,
      archiveMissed: 0,
    };

    state.run = run;
    state.phase = 'starting';
    state.records = [];
    ensureNavigationWatch();

    try {
      const response = await sendRuntimeMessage({ type: MSG.GET_PREFS });
      if (run.cancelled || state.run !== run) return 'idle';
      if (!response?.ok) throw createError(response?.error);

      const { prefs, configured } = response;
      if (!configured) {
        state.phase = 'idle';
        state.run = null;
        stopNavigationWatch();
        overlay.showError({
          title: '先配置翻译服务',
          detail: '填入你的模型 API Key 后，就能开始把网页改写成母语了。',
          primary: { label: '打开设置', onClick: () => openSettingsAndDismiss(overlay) },
          secondary: { label: '稍后再说', onClick: () => overlay.hide() },
        });
        return 'idle';
      }

      run.prefs = prefs;
      run.language = getTargetLanguage(prefs.targetLanguage);

      overlay.showLoadingWithCancel({
        languageLabel: run.language.label,
        onCancel: () => void handleToggle(),
      });

      const { units } = collectUnits(document, {
        scope: prefs.scope,
        targetLanguage: prefs.targetLanguage,
      });
      if (run.cancelled || state.run !== run) return 'idle';

      if (units.length === 0) {
        state.phase = 'idle';
        state.run = null;
        stopNavigationWatch();
        overlay.showNotice({
          title: '没有找到可翻译的正文',
          detail: '这一页可能已经是目标语言，或者主要内容是代码和图片。',
          onClose: () => overlay.hide(),
        });
        return 'idle';
      }

      const batches = makeBatches(units, {
        maxChars: LIMITS.MAX_BATCH_CHARS,
        maxSegments: LIMITS.MAX_BATCH_SEGMENTS,
      });

      run.unitsCount = units.length;
      run.total = batches.length;
      state.phase = 'translating';
      overlay.updateProgress({ done: 0, total: batches.length });

      await runBatches(run, batches, overlay);
      if (run.cancelled || state.run !== run) return 'idle';

      run.finished = true;
      finishRun(run, overlay);
      return state.phase;
    } catch (error) {
      if (run.cancelled || state.run !== run) return 'idle';
      run.finished = true;
      run.failed += 1;
      if (!run.firstError) run.firstError = normalizeError(error);
      finishRun(run, overlay);
      return state.phase;
    }
  }

  async function autoApplyArchive() {
    if (state.phase !== 'idle') return false;
    const key = pageKeyFromUrl(location.href);
    if (!key) return false;
    const seq = ++autoApplySeq;

    let response;
    try {
      response = await sendRuntimeMessage({ type: MSG.ARCHIVE_GET, pageKey: key });
    } catch (error) {
      console.warn('[NativeRead] 读取本地归档失败：', error);
      return false;
    }
    if (seq !== autoApplySeq || state.phase !== 'idle') return false;
    if (!response?.ok || !response.archive || !response.prefs) return false;

    try {
      const { prefs, archive } = response;
      const language = getTargetLanguage(prefs.targetLanguage);
      const { units } = collectUnits(document, {
        scope: prefs.scope,
        targetLanguage: prefs.targetLanguage,
      });
      if (units.length === 0) return false;

      const { records, appliedEntries, applied, missed } = applyArchiveTranslations(
        document,
        units,
        archive,
        language.htmlLang,
      );
      if (applied === 0) return false;

      const run = {
        id: makeRunId(),
        cancelled: false,
        finished: true,
        completed: 0,
        total: 0,
        failed: 0,
        firstError: null,
        prefs,
        language,
        unitsCount: units.length,
        entries: appliedEntries,
        fromArchive: true,
        archived: true,
        archiveMissed: missed,
        archiveError: '',
        saving: false,
      };
      state.records = records;
      state.run = run;
      state.phase = 'translated';
      ensureNavigationWatch();
      renderTranslated(getOverlay(), run);
      return true;
    } catch (error) {
      console.warn('[NativeRead] 应用本地归档失败：', error);
      return false;
    }
  }

  async function retryTranslation() {
    if (state.phase === 'starting' || state.phase === 'translating') return;
    cancelActiveRun();
    restoreRecords();
    state.phase = 'idle';
    state.run = null;
    getOverlay().hide();
    await startTranslation();
  }

  async function handleToggle() {
    const overlay = getOverlay();

    if (state.phase === 'starting' || state.phase === 'translating') {
      cancelActiveRun();
      stopNavigationWatch();
      restoreRecords();
      state.phase = 'idle';
      state.run = null;
      overlay.hide();
      return 'idle';
    }

    if (state.phase === 'translated') {
      stopNavigationWatch();
      restoreRecords();
      state.phase = 'idle';
      state.run = null;
      overlay.hide();
      return 'idle';
    }

    await startTranslation();
    return state.phase;
  }

  function handleNavigationEvent() {
    const nextKey = pageKey();
    if (nextKey === lastPageKey) return;
    lastPageKey = nextKey;
    autoApplySeq += 1;
    cancelActiveRun();
    stopNavigationWatch();
    state.phase = 'idle';
    state.run = null;
    restoreRecords();
    state.overlay?.hide();
    void autoApplyArchive();
  }

  window.addEventListener('popstate', handleNavigationEvent);
  document.addEventListener('turbo:load', handleNavigationEvent);
  document.addEventListener('pjax:end', handleNavigationEvent);
  document.addEventListener('astro:page-load', handleNavigationEvent);
  window.navigation?.addEventListener('currententrychange', handleNavigationEvent);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== MSG.TOGGLE) return false;
    handleToggle()
      .then((phase) => sendResponse({ ok: true, phase }))
      .catch((error) => sendResponse({ ok: false, error: normalizeError(error).message }));
    return true;
  });

  if (!skipInitialAutoApply) {
    if (document.readyState === 'complete') {
      void autoApplyArchive();
    } else {
      window.addEventListener('load', () => void autoApplyArchive(), { once: true });
    }
  }
}

if (typeof window !== 'undefined' && typeof chrome !== 'undefined' && !globalThis[LOADED_FLAG]) {
  globalThis[LOADED_FLAG] = true;
  initContent();
}
