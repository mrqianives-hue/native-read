import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

async function waitFor(check, label, timeout = 1500) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function loadOptionsDom(chromeMock, { confirm = () => true } = {}) {
  const html = await readFile(new URL('../public/options.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, {
    url: 'chrome-extension://native-read-test/options.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  window.chrome = chromeMock;
  window.confirm = confirm;

  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    chrome: globalThis.chrome,
    Event: globalThis.Event,
    MouseEvent: globalThis.MouseEvent,
  };
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.chrome = window.chrome;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;

  const restore = () => {
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.chrome = previous.chrome;
    globalThis.Event = previous.Event;
    globalThis.MouseEvent = previous.MouseEvent;
    dom.window.close();
  };

  return { dom, window, doc: window.document, restore };
}

test('options page lists archives safely and deletes them after confirmation', async () => {
  const archive = {
    id: 'https://example.com/docs\u0000zh-CN',
    title: '<img src=x onerror="window.__xss=1">',
    url: 'https://example.com/docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    savedAt: 1700000000000,
    entryCount: 19,
  };
  let archives = [archive];
  const sent = [];
  const deletedIds = [];
  const chromeMock = {
    runtime: {
      getManifest: () => ({ version: '0.1.0' }),
      sendMessage: (message, callback) => {
        sent.push(message);
        queueMicrotask(() => {
          if (message.type === 'NR_TEST_CONNECTION') {
            callback({ ok: true, sample: '连接成功', latencyMs: 10 });
          } else if (message.type === 'NR_ARCHIVE_LIST') {
            callback({ ok: true, archives: archives.map((item) => ({ ...item })) });
          } else if (message.type === 'NR_ARCHIVE_DELETE') {
            deletedIds.push(message.id);
            archives = archives.filter((item) => item.id !== message.id);
            callback({ ok: true });
          } else {
            callback({ ok: true });
          }
        });
      },
    },
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  };

  const { doc, restore } = await loadOptionsDom(chromeMock);
  try {
    await import(`../src/options/options.js?archiveTest=${Date.now()}`);

    await waitFor(() => doc.querySelectorAll('#archive-list li').length === 1, 'archive item rendered');
    const item = doc.querySelector('#archive-list li');
    assert.ok(item);
    assert.equal(item.querySelectorAll('img').length, 0);
    assert.match(item.textContent, /<img src=x onerror="window\.__xss=1">/);
    assert.match(item.textContent, /简体中文/);
    assert.match(item.textContent, /19 处/);
    assert.equal(doc.getElementById('archive-empty').hidden, true);
    assert.equal(item.querySelector('a').getAttribute('href'), 'https://example.com/docs');
    assert.equal(item.querySelector('a').getAttribute('target'), '_blank');
    assert.equal(item.querySelector('a').getAttribute('rel'), 'noreferrer');

    item.querySelector('button').click();
    await waitFor(() => deletedIds.length === 1, 'archive delete sent');
    assert.deepEqual(
      sent.find((message) => message.type === 'NR_ARCHIVE_DELETE'),
      { type: 'NR_ARCHIVE_DELETE', id: archive.id },
    );
    await waitFor(() => doc.querySelectorAll('#archive-list li').length === 0, 'archive list emptied');
    assert.equal(doc.getElementById('archive-empty').hidden, false);
    assert.match(doc.getElementById('archive-empty').textContent, /还没有/);
    assert.match(doc.getElementById('toast').textContent, /归档已删除/);
  } finally {
    restore();
  }
});

test('options page surfaces archive list load failures instead of showing the empty state', async () => {
  const cases = [
    [
      'response',
      (message, callback) =>
        queueMicrotask(() =>
          callback({ ok: false, error: { code: 'UNKNOWN', message: '存储不可用' } }),
        ),
    ],
    [
      'transport',
      () => {
        throw new Error('后台连接断开');
      },
    ],
  ];

  for (const [label, sendMessage] of cases) {
    const chromeMock = {
      runtime: {
        getManifest: () => ({ version: '0.1.0' }),
        sendMessage,
      },
      storage: {
        local: {
          get: async () => ({}),
          set: async () => {},
        },
      },
    };
    const { doc, restore } = await loadOptionsDom(chromeMock);
    try {
      await import(`../src/options/options.js?archiveListFail=${label}-${Date.now()}`);
      await waitFor(
        () => /读取本地归档失败/.test(doc.getElementById('toast').textContent),
        `archive list failure toast (${label})`,
      );
      assert.equal(doc.getElementById('archive-empty').hidden, true);
      assert.equal(doc.querySelectorAll('#archive-list li').length, 0);
      await waitFor(
        () => doc.querySelectorAll('#provider-grid input').length === 5,
        `settings remain usable (${label})`,
      );
      assert.equal(doc.getElementById('baseUrl').value, 'https://api.deepseek.com/v1');
    } finally {
      restore();
    }
  }
});

test('options page archive delete respects confirm cancel and reports failures', async () => {
  const archive = {
    id: 'https://example.com/docs\u0000zh-CN',
    title: 'Docs',
    url: 'https://example.com/docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    savedAt: 1700000000000,
    entryCount: 19,
  };
  let confirmResult = false;
  let deleteImpl = (_message, callback) => queueMicrotask(() => callback({ ok: true }));
  const deleteRequests = [];
  const chromeMock = {
    runtime: {
      getManifest: () => ({ version: '0.1.0' }),
      sendMessage: (message, callback) => {
        if (message.type === 'NR_ARCHIVE_LIST') {
          queueMicrotask(() => callback({ ok: true, archives: [{ ...archive }] }));
          return;
        }
        if (message.type === 'NR_ARCHIVE_DELETE') {
          deleteRequests.push(message);
          deleteImpl(message, callback);
          return;
        }
        queueMicrotask(() => callback({ ok: true }));
      },
    },
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  };

  const { doc, restore } = await loadOptionsDom(chromeMock, { confirm: () => confirmResult });
  try {
    await import(`../src/options/options.js?archiveDeleteFail=${Date.now()}`);
    await waitFor(() => doc.querySelectorAll('#archive-list li').length === 1, 'archive item rendered');
    const deleteButton = () => doc.querySelector('#archive-list li .archive-delete');

    deleteButton().click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(deleteRequests.length, 0);
    assert.equal(doc.querySelectorAll('#archive-list li').length, 1);

    confirmResult = true;
    deleteImpl = (_message, callback) =>
      queueMicrotask(() =>
        callback({ ok: false, error: { code: 'UNKNOWN', message: '本地存储不可用。' } }),
      );
    deleteButton().click();
    await waitFor(
      () => doc.getElementById('toast').textContent === '本地存储不可用。',
      'delete response failure toast',
    );
    assert.equal(deleteRequests.length, 1);
    assert.equal(doc.querySelectorAll('#archive-list li').length, 1);

    deleteImpl = () => {
      throw new Error('后台连接断开');
    };
    deleteButton().click();
    await waitFor(
      () => /删除归档失败：后台连接断开/.test(doc.getElementById('toast').textContent),
      'delete transport failure toast',
    );
    assert.equal(deleteRequests.length, 2);
    assert.equal(doc.querySelectorAll('#archive-list li').length, 1);
    assert.equal(doc.getElementById('archive-empty').hidden, true);
  } finally {
    restore();
  }
});

test('options page does not render clickable links for non-http archive URLs', async () => {
  const archive = {
    id: 'javascript:alert(1)\u0000zh-CN',
    title: '',
    url: 'javascript:alert(1)',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    savedAt: 1700000000000,
    entryCount: 3,
  };
  const chromeMock = {
    runtime: {
      getManifest: () => ({ version: '0.1.0' }),
      sendMessage: (message, callback) => {
        queueMicrotask(() => {
          if (message.type === 'NR_ARCHIVE_LIST') callback({ ok: true, archives: [archive] });
          else if (message.type === 'NR_TEST_CONNECTION') callback({ ok: true, sample: '连接成功', latencyMs: 10 });
          else callback({ ok: true });
        });
      },
    },
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  };

  const { doc, restore } = await loadOptionsDom(chromeMock);
  try {
    await import(`../src/options/options.js?archiveUnsafeTest=${Date.now()}`);

    await waitFor(() => doc.querySelectorAll('#archive-list li').length === 1, 'unsafe archive item rendered');
    const item = doc.querySelector('#archive-list li');
    assert.ok(item);
    assert.equal(item.querySelector('a[href]'), null);
    assert.doesNotMatch(item.innerHTML, /href="javascript/i);
    assert.match(item.textContent, /javascript:alert\(1\)/);
  } finally {
    restore();
  }
});

test('options page renders settings, handles provider switching, validation, save and connection test', async () => {
  const html = await readFile(new URL('../public/options.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, {
    url: 'chrome-extension://native-read-test/options.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const doc = window.document;
  const store = {};
  const sent = [];
  let testResponse = {
    ok: true,
    sample: '你好！这是一次快速的连接测试。',
    latencyMs: 1234,
  };
  let deferNextTest = null;

  window.chrome = {
    runtime: {
      getManifest: () => ({ version: '0.1.0' }),
      sendMessage: (message, callback) => {
        sent.push(message);
        if (message.type === 'NR_TEST_CONNECTION' && deferNextTest) {
          const deferred = deferNextTest;
          deferNextTest = null;
          deferred(message, callback);
          return;
        }
        queueMicrotask(() => callback(testResponse));
      },
    },
    storage: {
      local: {
        get: async (key) => (key ? { [key]: store[key] } : { ...store }),
        set: async (value) => {
          Object.assign(store, value);
        },
      },
    },
  };

  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    chrome: globalThis.chrome,
    Event: globalThis.Event,
    MouseEvent: globalThis.MouseEvent,
  };
  globalThis.window = window;
  globalThis.document = doc;
  globalThis.chrome = window.chrome;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;

  try {
    await import(`../src/options/options.js?test=${Date.now()}`);

    const providerInputs = () => Array.from(doc.querySelectorAll('#provider-grid input[name="provider"]'));
    const selectProvider = (id) => {
      const input = doc.querySelector(`#provider-grid input[value="${id}"]`);
      input.checked = true;
      input.dispatchEvent(new window.Event('change', { bubbles: true }));
    };

    await waitFor(
      () => providerInputs().length === 5 && doc.getElementById('baseUrl').value === 'https://api.deepseek.com/v1',
      'options page initial render',
    );

    assert.equal(doc.querySelectorAll('#provider-grid input').length, 5);
    assert.equal(doc.querySelectorAll('#style-grid input').length, 3);
    assert.equal(doc.querySelectorAll('#scope-grid input').length, 2);
    assert.equal(doc.querySelectorAll('#targetLanguage option').length, 5);
    assert.equal(doc.querySelector('#provider-grid input[value="deepseek"]').checked, true);
    assert.equal(doc.querySelector('#style-grid input[value="accessible"]').checked, true);
    assert.equal(doc.querySelector('#scope-grid input[value="main"]').checked, true);
    assert.equal(doc.getElementById('model').value, 'deepseek-chat');
    assert.equal(doc.getElementById('save-state').textContent, '填好 API Key 并保存后即可使用');
    assert.match(doc.getElementById('provider-hint').textContent, /中文表达自然/);
    assert.equal(doc.getElementById('version').textContent, 'v0.1.0');

    // Switching providers updates presets, hides the link for custom, and keeps per-provider key drafts.
    doc.getElementById('apiKey').value = 'sk-deepseek-draft';
    doc.getElementById('apiKey').dispatchEvent(new window.Event('input', { bubbles: true }));
    selectProvider('openai');
    assert.equal(doc.getElementById('baseUrl').value, 'https://api.openai.com/v1');
    assert.equal(doc.getElementById('model').value, 'gpt-4o-mini');
    assert.equal(doc.getElementById('apiKey').value, '');
    assert.match(doc.getElementById('key-link').getAttribute('href'), /platform\.openai\.com/);
    doc.getElementById('apiKey').value = 'sk-openai-draft';
    doc.getElementById('apiKey').dispatchEvent(new window.Event('input', { bubbles: true }));

    selectProvider('custom');
    assert.equal(doc.getElementById('baseUrl').value, '');
    assert.equal(doc.getElementById('model').value, '');
    assert.equal(doc.getElementById('key-link').hidden, true);

    selectProvider('openai');
    assert.equal(doc.getElementById('baseUrl').value, 'https://api.openai.com/v1');
    assert.equal(doc.getElementById('apiKey').value, 'sk-openai-draft');

    selectProvider('deepseek');
    assert.equal(doc.getElementById('apiKey').value, 'sk-deepseek-draft');
    assert.equal(doc.getElementById('save-state').textContent, '有未保存的修改');

    // Invalid submit: empty base URL/model must not be saved.
    selectProvider('custom');
    doc.getElementById('settings-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => doc.querySelector('[data-error-for="baseUrl"]').textContent.length > 0, 'validation errors');
    assert.equal(store.settings, undefined);
    assert.match(doc.querySelector('[data-error-for="baseUrl"]').textContent, /Base URL|API 地址/);
    assert.match(doc.querySelector('[data-error-for="model"]').textContent, /模型/);
    assert.equal(doc.getElementById('baseUrl').getAttribute('aria-invalid'), 'true');

    // Valid save with non-default prefs.
    selectProvider('deepseek');
    doc.getElementById('apiKey').value = 'sk-saved-secret';
    doc.getElementById('apiKey').dispatchEvent(new window.Event('input', { bubbles: true }));
    doc.getElementById('targetLanguage').value = 'zh-TW';
    doc.getElementById('targetLanguage').dispatchEvent(new window.Event('change', { bubbles: true }));
    const natural = doc.querySelector('#style-grid input[value="natural"]');
    natural.checked = true;
    natural.dispatchEvent(new window.Event('change', { bubbles: true }));
    const pageScope = doc.querySelector('#scope-grid input[value="page"]');
    pageScope.checked = true;
    pageScope.dispatchEvent(new window.Event('change', { bubbles: true }));

    doc.getElementById('settings-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => Boolean(store.settings), 'settings saved');
    assert.deepEqual(store.settings, {
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-saved-secret',
      model: 'deepseek-chat',
      targetLanguage: 'zh-TW',
      style: 'natural',
      scope: 'page',
    });
    await waitFor(() => doc.getElementById('save-state').textContent === '设置已保存', 'saved state');
    assert.match(doc.getElementById('toast').textContent, /设置已保存/);

    // Show/hide API key.
    assert.equal(doc.getElementById('apiKey').type, 'password');
    doc.getElementById('toggle-key').click();
    assert.equal(doc.getElementById('apiKey').type, 'text');
    assert.equal(doc.getElementById('toggle-key').textContent, '隐藏');
    doc.getElementById('toggle-key').click();
    assert.equal(doc.getElementById('apiKey').type, 'password');

    // Successful connection test sends the current draft config.
    doc.getElementById('test-button').click();
    await waitFor(() => doc.getElementById('test-status').dataset.kind === 'success', 'connection test success');
    assert.match(doc.getElementById('test-status').textContent, /连接正常/);
    assert.match(doc.getElementById('test-status').textContent, /连接测试/);
    const testMessage = sent.find((message) => message.type === 'NR_TEST_CONNECTION');
    assert.ok(testMessage);
    assert.equal(testMessage.config.apiKey, 'sk-saved-secret');
    assert.equal(testMessage.config.targetLanguage, 'zh-TW');
    assert.equal(testMessage.config.style, 'natural');
    assert.equal(testMessage.config.scope, 'page');

    // Editing a field invalidates the previous result, including a pending request.
    let releaseDeferredTest = null;
    deferNextTest = (_message, callback) => {
      releaseDeferredTest = () => callback({ ok: true, sample: '过期的测试结果', latencyMs: 9999 });
    };
    doc.getElementById('test-button').click();
    await waitFor(() => doc.getElementById('test-status').dataset.kind === 'pending', 'pending test');
    assert.equal(doc.getElementById('test-button').disabled, true);
    doc.getElementById('model').value = 'mock-translator-edited';
    doc.getElementById('model').dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(doc.getElementById('test-status').dataset.kind, 'idle');
    assert.match(doc.getElementById('test-status').textContent, /配置已修改/);
    assert.equal(doc.getElementById('test-button').disabled, false);
    releaseDeferredTest();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(doc.getElementById('test-status').dataset.kind, 'idle');
    assert.doesNotMatch(doc.getElementById('test-status').textContent, /连接正常|过期的测试结果/);
    doc.getElementById('model').value = 'mock-translator';
    doc.getElementById('model').dispatchEvent(new window.Event('input', { bubbles: true }));

    // Failed connection test shows the provider error.
    testResponse = { ok: false, error: { code: 'AUTH_FAILED', message: 'API Key 无效或没有访问权限（HTTP 401）。' } };
    doc.getElementById('test-button').click();
    await waitFor(() => doc.getElementById('test-status').dataset.kind === 'error', 'connection test failure');
    assert.match(doc.getElementById('test-status').textContent, /API Key 无效/);

    // Invalid test input is blocked locally without sending a message.
    const before = sent.length;
    doc.getElementById('apiKey').value = '';
    doc.getElementById('apiKey').dispatchEvent(new window.Event('input', { bubbles: true }));
    doc.getElementById('test-button').click();
    await waitFor(() => doc.getElementById('test-status').dataset.kind === 'error' && doc.getElementById('test-status').textContent.includes('请先修正'), 'local validation');
    assert.equal(sent.length, before);
    assert.match(doc.querySelector('[data-error-for="apiKey"]').textContent, /API Key/);
  } finally {
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.chrome = previous.chrome;
    globalThis.Event = previous.Event;
    globalThis.MouseEvent = previous.MouseEvent;
    dom.window.close();
  }
});
