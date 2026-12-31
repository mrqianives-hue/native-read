import test from 'node:test';
import assert from 'node:assert/strict';
import { handleArchiveMessage } from '../src/background/archive-service.js';
import { MSG } from '../src/shared/protocol.js';

function createMemoryStore() {
  const map = new Map();
  return {
    async get(id) {
      const value = map.get(id);
      return value === undefined ? null : structuredClone(value);
    },
    async put(record) {
      map.set(record.id, structuredClone(record));
      return record;
    },
    async remove(id) {
      map.delete(id);
    },
    async list() {
      return [...map.values()].map((value) => structuredClone(value));
    },
  };
}

function createHarness({ targetLanguage = 'zh-CN', now = 1000 } = {}) {
  const store = createMemoryStore();
  const settings = { targetLanguage, style: 'accessible' };
  const env = {
    store,
    loadSettings: async () => ({ ...settings }),
    now: () => now,
  };
  return {
    store,
    settings,
    env,
    handle: (message) => handleArchiveMessage(message, env),
  };
}

test('ARCHIVE_GET returns the archive for the current target language only', async () => {
  const harness = createHarness();
  const putResponse = await harness.handle({
    type: MSG.ARCHIVE_PUT,
    pageKey: 'https://example.com/docs',
    title: 'Docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [{ source: 'Hello', translated: '你好' }],
  });
  assert.equal(putResponse.ok, true);

  const found = await harness.handle({
    type: MSG.ARCHIVE_GET,
    pageKey: 'https://example.com/docs',
  });
  assert.equal(found.ok, true);
  assert.equal(found.archive.id, 'https://example.com/docs\u0000zh-CN');
  assert.equal(found.archive.entries[0].translated, '你好');
  assert.equal(found.prefs.targetLanguage, 'zh-CN');

  harness.settings.targetLanguage = 'zh-TW';
  const missing = await harness.handle({
    type: MSG.ARCHIVE_GET,
    pageKey: 'https://example.com/docs',
  });
  assert.equal(missing.ok, true);
  assert.equal(missing.archive, null);
  assert.equal(missing.prefs.targetLanguage, 'zh-TW');
});

test('ARCHIVE_GET validates pageKey and ignores corrupt records', async () => {
  const harness = createHarness();
  const missingKey = await harness.handle({ type: MSG.ARCHIVE_GET });
  assert.equal(missingKey.ok, false);
  assert.equal(missingKey.error.code, 'INVALID_REQUEST');

  const emptyKey = await harness.handle({ type: MSG.ARCHIVE_GET, pageKey: '' });
  assert.equal(emptyKey.ok, false);
  assert.equal(emptyKey.error.code, 'INVALID_REQUEST');

  await harness.store.put({
    id: 'https://example.com/docs\u0000zh-CN',
    schemaVersion: 999,
  });
  const corrupt = await harness.handle({
    type: MSG.ARCHIVE_GET,
    pageKey: 'https://example.com/docs',
  });
  assert.equal(corrupt.ok, true);
  assert.equal(corrupt.archive, null);
});

test('ARCHIVE_GET rejects non-canonical page keys', async () => {
  const harness = createHarness();
  for (const pageKey of [
    'https://example.com/docs#section',
    'https://example.com/docs?q=1#section',
    'https://example.com',
    ' https://example.com/docs',
    'javascript:alert(1)',
  ]) {
    const response = await harness.handle({ type: MSG.ARCHIVE_GET, pageKey });
    assert.equal(response.ok, false, pageKey);
    assert.deepEqual(response.error, { code: 'INVALID_REQUEST', message: '页面地址无效。' });
  }
});

test('ARCHIVE_PUT dedupes entries, drops empty ones and uses injected now', async () => {
  const harness = createHarness({ now: 123456 });
  const response = await harness.handle({
    type: MSG.ARCHIVE_PUT,
    pageKey: 'https://example.com/docs',
    title: 'Docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [
      { source: 'Hello', translated: '你好' },
      { source: '', translated: '无效' },
      { source: 'Hello', translated: '你好啊' },
    ],
  });
  assert.equal(response.ok, true);
  assert.deepEqual(response.archive, {
    id: 'https://example.com/docs\u0000zh-CN',
    title: 'Docs',
    url: 'https://example.com/docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    savedAt: 123456,
    entryCount: 1,
  });

  const stored = await harness.store.get('https://example.com/docs\u0000zh-CN');
  assert.equal(stored.savedAt, 123456);
  assert.deepEqual(stored.entries, [{ source: 'Hello', translated: '你好啊' }]);
});

test('ARCHIVE_PUT rejects invalid page keys and empty entries', async () => {
  const harness = createHarness();
  const badPage = await harness.handle({
    type: MSG.ARCHIVE_PUT,
    pageKey: 'javascript:alert(1)',
    title: 'Bad',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [{ source: 'a', translated: 'b' }],
  });
  assert.equal(badPage.ok, false);
  assert.equal(badPage.error.code, 'INVALID_REQUEST');

  const emptyEntries = await harness.handle({
    type: MSG.ARCHIVE_PUT,
    pageKey: 'https://example.com/docs',
    title: 'Docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [{ source: '', translated: '' }],
  });
  assert.equal(emptyEntries.ok, false);
  assert.equal(emptyEntries.error.code, 'INVALID_REQUEST');
  assert.equal(emptyEntries.error.message, '没有可归档的译文。');
});

test('ARCHIVE_DELETE removes a record and rejects empty ids', async () => {
  const harness = createHarness();
  await harness.handle({
    type: MSG.ARCHIVE_PUT,
    pageKey: 'https://example.com/docs',
    title: 'Docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [{ source: 'Hello', translated: '你好' }],
  });

  const invalid = await harness.handle({ type: MSG.ARCHIVE_DELETE });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, 'INVALID_REQUEST');

  const deleted = await harness.handle({
    type: MSG.ARCHIVE_DELETE,
    id: 'https://example.com/docs\u0000zh-CN',
  });
  assert.deepEqual(deleted, { ok: true });

  const after = await harness.handle({
    type: MSG.ARCHIVE_GET,
    pageKey: 'https://example.com/docs',
  });
  assert.equal(after.archive, null);
});

test('ARCHIVE_LIST returns summaries sorted newest first without entries', async () => {
  const harness = createHarness();
  const pages = [
    { pageKey: 'https://example.com/a', now: 100 },
    { pageKey: 'https://example.com/b', now: 300 },
    { pageKey: 'https://example.com/c', now: 200 },
  ];
  for (const page of pages) {
    await handleArchiveMessage(
      {
        type: MSG.ARCHIVE_PUT,
        pageKey: page.pageKey,
        title: page.pageKey,
        targetLanguage: 'zh-CN',
        style: 'accessible',
        entries: [{ source: 'Hello', translated: '你好' }],
      },
      {
        store: harness.store,
        loadSettings: async () => ({ ...harness.settings }),
        now: () => page.now,
      },
    );
  }

  // Corrupt records must be filtered out of the list.
  await harness.store.put({ id: 'broken', schemaVersion: 2 });

  const response = await harness.handle({ type: MSG.ARCHIVE_LIST });
  assert.equal(response.ok, true);
  assert.deepEqual(
    response.archives.map((item) => item.savedAt),
    [300, 200, 100],
  );
  for (const item of response.archives) {
    assert.equal('entries' in item, false);
    assert.equal(item.entryCount, 1);
  }
});

test('unknown archive message types return null', async () => {
  const harness = createHarness();
  assert.equal(await harness.handle({ type: MSG.GET_PREFS }), null);
  assert.equal(await harness.handle({ type: MSG.TOGGLE }), null);
  assert.equal(await harness.handle({ type: 'NR_ARCHIVE_NOPE' }), null);
});
