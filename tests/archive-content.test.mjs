import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { buildArchiveRecord } from '../src/shared/archive.js';
import { collectUnits } from '../src/content/collect.js';
import { applyUnitTranslation, restoreRecord } from '../src/content/apply.js';
import { applyArchiveTranslations } from '../src/content/archive.js';

function makeDocument(html, url = 'https://example.com/docs') {
  const dom = new JSDOM(`<!doctype html><html><head><title>Test page</title></head><body>${html}</body></html>`, {
    url,
  });
  return dom.window.document;
}

function makeArchive(entries) {
  return buildArchiveRecord({
    pageKey: 'https://example.com/docs',
    title: 'Docs',
    targetLanguage: 'zh-CN',
    style: 'accessible',
    entries,
    savedAt: 1000,
  });
}

const PAGE_HTML = `
  <main>
    <p id="p1">Run <code>npm install</code> and read <a href="/guide">the guide</a> before you start.</p>
    <p id="p2">Visit <a href="/api">the API docs</a> for details.</p>
  </main>`;

test('archive translations restore matched blocks exactly like direct application', () => {
  const doc = makeDocument(PAGE_HTML);
  const { units } = collectUnits(doc, { scope: 'main', targetLanguage: 'zh-CN' });
  assert.equal(units.length, 2);

  const archive = makeArchive([
    { source: units[0].source, translated: '开始前，先运行 <x0/>，再读一读<t1>这份指南</t1>。' },
    { source: units[1].source, translated: '请查看<t0> API 文档</t0>了解详情。' },
  ]);

  const result = applyArchiveTranslations(doc, units, archive, 'zh-CN');

  assert.equal(result.applied, 2);
  assert.equal(result.missed, 0);
  assert.equal(result.records.length, 2);
  assert.deepEqual(result.appliedEntries, [
    { source: units[0].source, translated: archive.entries[0].translated },
    { source: units[1].source, translated: archive.entries[1].translated },
  ]);

  const directDoc = makeDocument(PAGE_HTML);
  const directUnits = collectUnits(directDoc, { scope: 'main', targetLanguage: 'zh-CN' }).units;
  for (let index = 0; index < directUnits.length; index += 1) {
    applyUnitTranslation(directDoc, directUnits[index], archive.entries[index].translated, 'zh-CN');
  }

  assert.equal(doc.querySelector('main').innerHTML, directDoc.querySelector('main').innerHTML);
  assert.equal(doc.getElementById('p1').textContent, '开始前，先运行 npm install，再读一读这份指南。');
  assert.equal(doc.querySelector('#p1 code').textContent, 'npm install');
  assert.equal(doc.querySelector('#p1 a').getAttribute('href'), '/guide');
  assert.equal(doc.querySelector('#p2 a').getAttribute('href'), '/api');
});

test('only exact source matches are translated and unmatched changed blocks stay original', () => {
  const doc = makeDocument(PAGE_HTML);
  const originalUnits = collectUnits(doc, { scope: 'main', targetLanguage: 'zh-CN' }).units;
  const archive = makeArchive([
    { source: originalUnits[0].source, translated: '开始前，先运行 <x0/>，再读一读<t1>这份指南</t1>。' },
    { source: originalUnits[1].source, translated: '请查看<t0> API 文档</t0>了解详情。' },
  ]);

  const p2 = doc.getElementById('p2');
  p2.textContent = 'The second paragraph changed after the archive was saved.';
  const { units } = collectUnits(doc, { scope: 'main', targetLanguage: 'zh-CN' });
  const beforeHtml = doc.querySelector('main').innerHTML;

  const result = applyArchiveTranslations(doc, units, archive, 'zh-CN');

  assert.equal(result.applied, 1);
  assert.equal(result.missed, 1);
  assert.equal(result.records.length, 1);
  assert.deepEqual(result.appliedEntries, [
    { source: originalUnits[0].source, translated: archive.entries[0].translated },
  ]);
  assert.doesNotMatch(doc.getElementById('p1').textContent, /Run npm install/);
  assert.equal(
    doc.getElementById('p2').textContent,
    'The second paragraph changed after the archive was saved.',
  );
  assert.equal(doc.getElementById('p2').hasAttribute('data-native-read'), false);

  restoreRecord(result.records[0]);
  assert.equal(doc.querySelector('main').innerHTML, beforeHtml);
});

test('entries with broken markers are skipped safely while valid entries still apply', () => {
  const doc = makeDocument(`
    <main>
      <p id="bad">Run <code>npm install</code> first.</p>
      <p id="good">Simple sentence here.</p>
    </main>`);
  const { units } = collectUnits(doc, { scope: 'main', targetLanguage: 'zh-CN' });
  assert.equal(units.length, 2);

  const archive = makeArchive([
    { source: units[0].source, translated: '先运行 npm install。' },
    { source: units[1].source, translated: '这里是一个简单句子。' },
  ]);

  const bad = doc.getElementById('bad');
  const badHtml = bad.innerHTML;
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  let result;
  try {
    result = applyArchiveTranslations(doc, units, archive, 'zh-CN');
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(result.applied, 1);
  assert.equal(result.missed, 1);
  assert.equal(result.records.length, 1);
  assert.deepEqual(result.appliedEntries, [
    { source: units[1].source, translated: archive.entries[1].translated },
  ]);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0], '[NativeRead] 跳过无法应用的归档译文：');
  assert.equal(warnings[0][1]?.name, 'RenderError');
  assert.match(warnings[0][1]?.message || '', /占位标记/);
  assert.equal(bad.innerHTML, badHtml);
  assert.equal(bad.hasAttribute('data-native-read'), false);
  assert.equal(doc.getElementById('good').textContent, '这里是一个简单句子。');
});

test('duplicate archive entries keep the last translation during integration apply', () => {
  const doc = makeDocument(PAGE_HTML);
  const { units } = collectUnits(doc, { scope: 'main', targetLanguage: 'zh-CN' });
  assert.equal(units.length, 2);

  const archive = makeArchive([
    { source: units[0].source, translated: '旧译文：运行 <x0/>，再读<t1>旧指南</t1>。' },
    { source: units[0].source, translated: '新译文：运行 <x0/>，再读<t1>新指南</t1>。' },
  ]);
  assert.equal(archive.entries.length, 1);
  assert.equal(archive.entries[0].translated, '新译文：运行 <x0/>，再读<t1>新指南</t1>。');

  const result = applyArchiveTranslations(doc, units, archive, 'zh-CN');
  assert.equal(result.applied, 1);
  assert.equal(result.missed, 1);
  assert.deepEqual(result.appliedEntries, [
    { source: units[0].source, translated: '新译文：运行 <x0/>，再读<t1>新指南</t1>。' },
  ]);
  assert.equal(doc.getElementById('p1').textContent, '新译文：运行 npm install，再读新指南。');
  assert.match(doc.getElementById('p1').textContent, /新译文/);
  assert.doesNotMatch(doc.getElementById('p1').textContent, /旧译文|旧指南/);
});

test('null, unmatched and corrupted archives leave the page unchanged', () => {
  const doc = makeDocument('<main><p id="p">A sentence to translate.</p></main>');
  const { units } = collectUnits(doc, { scope: 'main', targetLanguage: 'zh-CN' });
  assert.equal(units.length, 1);
  const beforeHtml = doc.querySelector('main').innerHTML;

  const unmatched = makeArchive([{ source: 'Different source text', translated: '不同的原文。' }]);
  const corrupted = { schemaVersion: 1, entries: [{ source: units[0].source }] };

  for (const archive of [null, unmatched, corrupted]) {
    const result = applyArchiveTranslations(doc, units, archive, 'zh-CN');
    assert.deepEqual(result, { records: [], appliedEntries: [], applied: 0, missed: 1 });
    assert.equal(doc.querySelector('main').innerHTML, beforeHtml);
    assert.equal(doc.getElementById('p').hasAttribute('data-native-read'), false);
  }
});
