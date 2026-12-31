import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHIVE_SCHEMA_VERSION,
  buildArchiveRecord,
  getArchiveEntryMap,
  isValidArchive,
  makeArchiveId,
  matchArchiveUnits,
  normalizeArchiveEntries,
  pageKeyFromUrl,
  summarizeArchive,
} from '../src/shared/archive.js';

test('pageKeyFromUrl keeps origin, pathname and search but drops hash', () => {
  assert.equal(pageKeyFromUrl('https://example.com/docs/a?q=1#top'), 'https://example.com/docs/a?q=1');
  assert.equal(pageKeyFromUrl('http://example.com'), 'http://example.com/');
  assert.equal(pageKeyFromUrl('javascript:alert(1)'), '');
  assert.equal(pageKeyFromUrl('file:///tmp/page.html'), '');
  assert.equal(pageKeyFromUrl('not a url'), '');
  assert.equal(pageKeyFromUrl(''), '');
  assert.equal(pageKeyFromUrl(null), '');
});

test('makeArchiveId separates pages and target languages', () => {
  assert.equal(makeArchiveId('https://example.com/a', 'zh-CN'), 'https://example.com/a\u0000zh-CN');
  assert.notEqual(makeArchiveId('https://example.com/a', 'zh-CN'), makeArchiveId('https://example.com/a', 'ja'));
  assert.notEqual(makeArchiveId('https://example.com/a', 'zh-CN'), makeArchiveId('https://example.com/b', 'zh-CN'));
});

test('normalizeArchiveEntries drops empty values and lets later duplicates win', () => {
  assert.equal(ARCHIVE_SCHEMA_VERSION, 1);
  assert.deepEqual(
    normalizeArchiveEntries([
      { source: 'Hello <x0/>', translated: ' 你好 <x0/> ' },
      { source: '', translated: 'bad' },
      { source: 'Other', translated: '' },
      { source: 'NoTranslated' },
      { source: 123, translated: 'bad' },
      null,
      { source: 'Hello <x0/>', translated: ' 你好2 <x0/>' },
    ]),
    [
      { source: 'Hello <x0/>', translated: '你好2 <x0/>' },
    ],
  );
  assert.deepEqual(normalizeArchiveEntries('bad'), []);
});

test('buildArchiveRecord normalizes fields and rejects invalid input', () => {
  const record = buildArchiveRecord({
    pageKey: 'https://example.com/docs',
    title: '  <img src=x onerror=alert(1)>  ',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [
      { source: 'Hello <x0/>', translated: ' 你好 <x0/> ' },
      { source: '', translated: 'bad' },
      { source: 'Hello <x0/>', translated: '你好 <x0/>' },
    ],
    savedAt: 1000,
  });
  assert.equal(record.schemaVersion, 1);
  assert.equal(record.id, 'https://example.com/docs\u0000zh-CN');
  assert.equal(record.pageKey, 'https://example.com/docs');
  assert.equal(record.url, 'https://example.com/docs');
  assert.equal(record.title, '<img src=x onerror=alert(1)>');
  assert.equal(record.targetLanguage, 'zh-CN');
  assert.equal(record.style, 'accessible');
  assert.equal(record.savedAt, 1000);
  assert.deepEqual(record.entries, [{ source: 'Hello <x0/>', translated: '你好 <x0/>' }]);

  assert.equal(
    buildArchiveRecord({
      pageKey: 'bad',
      targetLanguage: 'zh-CN',
      entries: [{ source: 'a', translated: 'b' }],
    }),
    null,
  );
  assert.equal(
    buildArchiveRecord({
      pageKey: 'https://example.com/docs',
      targetLanguage: 'zh-CN',
      entries: [{ source: '', translated: 'b' }],
    }),
    null,
  );
  assert.equal(
    buildArchiveRecord({
      pageKey: 'https://example.com/docs',
      targetLanguage: '',
      entries: [{ source: 'a', translated: 'b' }],
    }),
    null,
  );
  assert.equal(buildArchiveRecord(null), null);
  assert.equal(buildArchiveRecord(undefined), null);
  assert.equal(buildArchiveRecord('bad'), null);
});

test('buildArchiveRecord truncates title to 180 characters', () => {
  const record = buildArchiveRecord({
    pageKey: 'https://example.com/docs',
    title: 'x'.repeat(200),
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [{ source: 'a', translated: 'b' }],
    savedAt: 1,
  });
  assert.equal(record.title.length, 180);
});

test('isValidArchive validates schema version, fields and composite id', () => {
  const record = buildArchiveRecord({
    pageKey: 'https://example.com/docs',
    title: 'Docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [{ source: 'a', translated: 'b' }],
    savedAt: 1000,
  });
  assert.equal(isValidArchive(record), true);
  assert.equal(isValidArchive({ schemaVersion: 2, entries: [] }), false);
  assert.equal(isValidArchive({ ...record, id: 'https://example.com/docs\u0000ja' }), false);
  assert.equal(isValidArchive({ ...record, url: 'https://other.example/docs' }), false);
  assert.equal(isValidArchive({ ...record, pageKey: 'bad' }), false);
  assert.equal(isValidArchive({ ...record, savedAt: 'later' }), false);
  assert.equal(isValidArchive({ ...record, entries: 'bad' }), false);
  assert.equal(isValidArchive({ ...record, entries: [] }), false);
  assert.equal(isValidArchive({ ...record, entries: [{ source: 'a' }] }), false);
  assert.equal(isValidArchive(null), false);
  assert.equal(isValidArchive('record'), false);
});

test('getArchiveEntryMap returns a Map that is safe for prototype-like keys', () => {
  const record = buildArchiveRecord({
    pageKey: 'https://example.com/docs',
    title: 'Docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [{ source: 'Hello <x0/>', translated: '你好 <x0/>' }],
    savedAt: 1000,
  });
  const map = getArchiveEntryMap(record);
  assert.equal(map.get('__proto__'), undefined);
  assert.equal(map.get('Hello <x0/>'), '你好 <x0/>');

  const protoRecord = buildArchiveRecord({
    pageKey: 'https://example.com/docs',
    title: 'Docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [{ source: '__proto__', translated: '原型' }],
    savedAt: 1000,
  });
  assert.equal(getArchiveEntryMap(protoRecord).get('__proto__'), '原型');
  assert.equal(getArchiveEntryMap({ schemaVersion: 1, entries: 'bad' }).size, 0);
  assert.equal(getArchiveEntryMap(null).size, 0);
});

test('matchArchiveUnits matches only exact source strings', () => {
  const record = buildArchiveRecord({
    pageKey: 'https://example.com/docs',
    title: 'Docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [{ source: 'Hello <x0/>', translated: '你好 <x0/>' }],
    savedAt: 1000,
  });
  const units = [
    { id: 's0', source: 'Hello <x0/>' },
    { id: 's1', source: 'Changed' },
    { id: 's2', source: 'Hello <x0/> ' },
  ];
  const matches = matchArchiveUnits(units, record);
  assert.deepEqual(matches.map((item) => item.unit.id), ['s0']);
  assert.equal(matches[0].translated, '你好 <x0/>');
  assert.deepEqual(matchArchiveUnits(units, { schemaVersion: 1, entries: 'bad' }), []);
  assert.deepEqual(matchArchiveUnits('bad', record), []);
});

test('summarizeArchive returns public summary fields or null', () => {
  const record = buildArchiveRecord({
    pageKey: 'https://example.com/docs',
    title: '  <img src=x onerror=alert(1)>  ',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries: [
      { source: 'Hello <x0/>', translated: ' 你好 <x0/> ' },
      { source: '', translated: 'bad' },
      { source: 'Hello <x0/>', translated: '你好 <x0/>' },
    ],
    savedAt: 1000,
  });
  assert.deepEqual(summarizeArchive(record), {
    id: record.id,
    title: '<img src=x onerror=alert(1)>',
    url: record.url,
    targetLanguage: 'zh-CN',
    style: 'accessible',
    savedAt: 1000,
    entryCount: 1,
  });
  assert.equal(summarizeArchive({ schemaVersion: 2, entries: [] }), null);
});
