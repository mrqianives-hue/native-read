import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { collectUnits, chooseScopeRoot } from '../src/content/collect.js';
import { applyUnitTranslation, restoreRecord } from '../src/content/apply.js';
import { renderTranslatedFragment, RenderError } from '../src/content/render.js';
import { makeBatches } from '../src/content/batching.js';

function makeDocument(html, url = 'https://example.com/docs') {
  const dom = new JSDOM(`<!doctype html><html><head><title>Test page</title></head><body>${html}</body></html>`, { url });
  return dom.window.document;
}

function translateUnits(doc, units, translations) {
  const records = [];
  for (const unit of units) {
    const translated = translations[unit.id];
    assert.equal(typeof translated, 'string', `missing fixture translation for ${unit.id}`);
    records.push(applyUnitTranslation(doc, unit, translated, 'zh-CN'));
  }
  return records;
}

test('paragraph units preserve inline code, links and emphasis through apply and restore', () => {
  const doc = makeDocument(`
    <main>
      <h1>Getting Started</h1>
      <p id="p">Run <code>npm install</code> and read <a href="/guide"><strong>the guide</strong></a> before you start.</p>
    </main>`);

  const { units } = collectUnits(doc, { scope: 'main', targetLanguage: 'zh-CN' });
  assert.deepEqual(
    units.map((unit) => unit.source),
    ['Getting Started', 'Run <x0/> and read <t1><t2>the guide</t2></t1> before you start.'],
  );

  const p = doc.getElementById('p');
  const originalHtml = p.innerHTML;
  const record = applyUnitTranslation(
    doc,
    units[1],
    '开始前，先运行 <x0/>，再读一读<t1><t2>这份指南</t2></t1>。',
    'zh-CN',
  );

  assert.equal(p.textContent, '开始前，先运行 npm install，再读一读这份指南。');
  assert.equal(p.querySelector('code').textContent, 'npm install');
  assert.equal(p.querySelector('a').getAttribute('href'), '/guide');
  assert.equal(p.querySelector('a strong').textContent, '这份指南');
  assert.equal(p.getAttribute('lang'), 'zh-CN');
  assert.equal(p.getAttribute('data-native-read'), 'translated');

  restoreRecord(record);
  assert.equal(p.innerHTML, originalHtml);
  assert.equal(p.hasAttribute('lang'), false);
  assert.equal(p.hasAttribute('data-native-read'), false);
});

test('collection skips code, controls, hidden nodes, aria-hidden blocks and existing Chinese', () => {
  const doc = makeDocument(`
    <div id="root">
      <h2>Setup</h2>
      <p>Read <code>config.js</code> before running <kbd>Ctrl</kbd> + <strong>Enter</strong>.</p>
      <pre><code>const x = "do not translate";</code></pre>
      <p><button type="button">Copy code</button></p>
      <p style="display: none">Hidden paragraph text.</p>
      <div hidden><p>Hidden child paragraph.</p></div>
      <p aria-hidden="true">Decorative aria text.</p>
      <p translate="no">Do not translate this line.</p>
      <p>这是一段已经写好的中文说明，不需要再次翻译。</p>
      <p>12345 !!!</p>
      <details><summary>A short summary</summary><p>Closed details paragraph stays hidden.</p></details>
      <details open><summary>Open details title</summary><p>Visible details paragraph text.</p></details>
      <h2><a class="anchor" href="#tips" aria-hidden="true">#</a>Tips and tricks</h2>
    </div>`);

  const root = doc.getElementById('root');
  const { units } = collectUnits(doc, { root, targetLanguage: 'zh-CN' });
  assert.deepEqual(
    units.map((unit) => unit.source),
    [
      'Setup',
      'Read <x0/> before running <x1/> + <t2>Enter</t2>.',
      'A short summary',
      'Open details title',
      'Visible details paragraph text.',
      '<x0/>Tips and tricks',
    ],
  );

  const heading = doc.querySelectorAll('h2')[1];
  const record = applyUnitTranslation(doc, units[5], '<x0/>实用技巧', 'zh-CN');
  const anchor = heading.querySelector('a.anchor');
  assert.equal(anchor.getAttribute('href'), '#tips');
  assert.equal(anchor.getAttribute('aria-hidden'), 'true');
  assert.equal(anchor.textContent, '#');
  assert.equal(heading.textContent, '#实用技巧');
  restoreRecord(record);
  assert.equal(heading.textContent, '#Tips and tricks');
});

test('interactive roots are skipped, while task-list checkboxes stay translatable', () => {
  const doc = makeDocument(`
    <div id="root">
      <div id="editable" contenteditable="true">Editable area text.</div>
      <div id="textbox" role="textbox">Role textbox content.</div>
      <ul>
        <li id="task"><input id="cb" type="checkbox" checked disabled /> Build something useful</li>
        <li id="text-row"><input type="text" value="x" /> Text input row</li>
        <li>Normal list item text</li>
      </ul>
    </div>`);
  const root = doc.getElementById('root');
  const { units } = collectUnits(doc, { root, targetLanguage: 'zh-CN' });
  assert.deepEqual(
    units.map((unit) => unit.source),
    ['<x0/> Build something useful', 'Normal list item text'],
  );

  const checkbox = doc.getElementById('cb');
  checkbox.checked = false; // live property differs from the initial checked attribute
  const record = applyUnitTranslation(doc, units[0], '<x0/> 做点有用的东西', 'zh-CN');
  const li = doc.getElementById('task');
  const renderedCheckbox = li.querySelector('input[type="checkbox"]');
  assert.equal(renderedCheckbox.checked, false);
  assert.equal(renderedCheckbox.disabled, true);
  assert.equal(li.textContent.trim(), '做点有用的东西');
  assert.match(doc.getElementById('editable').textContent, /Editable area text/);

  // A user toggling the rendered copy while translated is carried back to the
  // original checkbox when the original nodes are restored.
  renderedCheckbox.checked = true;
  restoreRecord(record);
  assert.equal(li.querySelector('input[type="checkbox"]'), checkbox);
  assert.equal(checkbox.checked, true);
  assert.match(li.textContent, /Build something useful/);
});

test('hidden inline nodes and named anchors are preserved as opaque markers', () => {
  const doc = makeDocument(`
    <div id="root">
      <p id="p">Read the <span id="tip" class="tooltip" style="display: none">extra hint</span>guide and <a name="legacy"></a>continue.</p>
    </div>`);
  const { units } = collectUnits(doc, { root: doc.getElementById('root'), targetLanguage: 'zh-CN' });
  assert.equal(units[0].source, 'Read the <x0/>guide and <x1/>continue.');

  const p = doc.getElementById('p');
  const original = p.innerHTML;
  const record = applyUnitTranslation(doc, units[0], '读一读<x0/>指南，然后<x1/>继续。', 'zh-CN');
  assert.equal(p.textContent, '读一读extra hint指南，然后继续。');
  const tip = p.querySelector('#tip');
  assert.equal(tip.style.display, 'none');
  assert.equal(tip.textContent, 'extra hint');
  assert.ok(p.querySelector('a[name="legacy"]'));
  restoreRecord(record);
  assert.equal(p.innerHTML, original);
});

test('blocks that literally contain marker-like text are left untouched', () => {
  const doc = makeDocument(`
    <div id="root">
      <p>Use literal &lt;t0&gt; tags carefully.</p>
      <p>Another &lt;x0/&gt; example.</p>
      <p>Normal sentence.</p>
    </div>`);
  const { units } = collectUnits(doc, { root: doc.getElementById('root'), targetLanguage: 'zh-CN' });
  assert.deepEqual(
    units.map((unit) => unit.source),
    ['Normal sentence.'],
  );
});

test('restore never overwrites newer page content placed into the same element', () => {
  const doc = makeDocument(`
    <div id="root">
      <p id="p">Original paragraph text with <code>npm</code>.</p>
      <div id="box">Loose run text<p id="inner">Paragraph in box.</p></div>
    </div>`);
  const { units } = collectUnits(doc, { root: doc.getElementById('root'), targetLanguage: 'zh-CN' });
  assert.deepEqual(
    units.map((unit) => unit.source),
    ['Original paragraph text with <x0/>.', 'Loose run text', 'Paragraph in box.'],
  );

  const records = translateUnits(doc, units, {
    s0: '原来的段落文字，带 <x0/>。',
    s1: '零散的开头文字',
    s2: '盒子里的段落。',
  });
  const p = doc.getElementById('p');
  const wrapper = doc.querySelector('[data-native-read="translated-run"]');

  // Simulate a router reusing the same nodes for a new route before our
  // navigation watcher fires.
  p.textContent = 'Router injected new route content.';
  wrapper.textContent = 'Router injected wrapper content.';

  for (let index = records.length - 1; index >= 0; index -= 1) restoreRecord(records[index]);

  assert.equal(p.textContent, 'Router injected new route content.');
  assert.equal(p.hasAttribute('data-native-read'), false);
  assert.equal(p.hasAttribute('lang'), false);
  assert.equal(wrapper.textContent, 'Router injected wrapper content.');
  assert.equal(wrapper.hasAttribute('data-native-read'), false);
  assert.equal(wrapper.hasAttribute('lang'), false);
  assert.equal(doc.getElementById('inner').textContent, 'Paragraph in box.');
});

test('blockified inline elements stay inline unless they wrap real blocks', () => {
  const doc = makeDocument(`
    <div id="root">
      <h2><a class="anchor" href="#setup" aria-hidden="true" style="display: block; float: left; opacity: 0">#</a>Setup details</h2>
      <a class="card-link" href="/card" style="display: block"><h3>Card heading</h3><p>Card body text here.</p></a>
    </div>`);
  const { units } = collectUnits(doc, { root: doc.getElementById('root'), targetLanguage: 'zh-CN' });

  assert.deepEqual(
    units.map((unit) => [unit.kind, unit.source]),
    [
      ['block', '<x0/>Setup details'],
      ['block', 'Card heading'],
      ['block', 'Card body text here.'],
    ],
  );

  const heading = doc.querySelector('h2');
  const headingRecord = applyUnitTranslation(doc, units[0], '<x0/>安装细节', 'zh-CN');
  const anchor = heading.querySelector('a.anchor');
  assert.equal(anchor.getAttribute('href'), '#setup');
  assert.equal(heading.textContent, '#安装细节');
  restoreRecord(headingRecord);
  assert.equal(heading.innerHTML, '<a class="anchor" href="#setup" aria-hidden="true" style="display: block; float: left; opacity: 0">#</a>Setup details');

  const cardRecord = applyUnitTranslation(doc, units[2], '这里的卡片正文。', 'zh-CN');
  assert.equal(doc.querySelector('a.card-link').getAttribute('href'), '/card');
  assert.equal(doc.querySelector('a.card-link p').textContent, '这里的卡片正文。');
  restoreRecord(cardRecord);
  assert.equal(doc.querySelector('a.card-link p').textContent, 'Card body text here.');
});

test('mixed containers translate loose inline runs with wrappers and restore node identity', () => {
  const doc = makeDocument(`
    <div id="root">
      <div id="box">Loose intro words<p id="para">Paragraph text here.</p>trailing <a id="link" href="/more">linked words</a></div>
    </div>`);
  const root = doc.getElementById('root');
  const box = doc.getElementById('box');
  const link = doc.getElementById('link');
  let clicks = 0;
  link.addEventListener('click', (event) => {
    event.preventDefault();
    clicks += 1;
  });
  const originalHtml = box.innerHTML;

  const { units } = collectUnits(doc, { root, targetLanguage: 'zh-CN' });
  assert.deepEqual(
    units.map((unit) => [unit.kind, unit.source]),
    [
      ['run', 'Loose intro words'],
      ['block', 'Paragraph text here.'],
      ['run', 'trailing <t0>linked words</t0>'],
    ],
  );

  const records = translateUnits(doc, units, {
    s0: '零散的开头文字',
    s1: '这里的段落正文。',
    s2: '末尾的<t0>链接文字</t0>',
  });

  assert.equal(box.textContent, '零散的开头文字这里的段落正文。末尾的链接文字');
  assert.equal(box.querySelector('a').getAttribute('href'), '/more');
  assert.equal(box.querySelector('a').textContent, '链接文字');
  assert.equal(box.querySelectorAll('[data-native-read="translated-run"]').length, 2);
  assert.equal(box.querySelector('#para').textContent, '这里的段落正文。');

  for (let index = records.length - 1; index >= 0; index -= 1) restoreRecord(records[index]);
  assert.equal(box.innerHTML, originalHtml);
  assert.equal(box.querySelectorAll('[data-native-read]').length, 0);
  assert.equal(box.querySelector('#link'), link);
  link.dispatchEvent(new (doc.defaultView.MouseEvent)('click', { bubbles: true, cancelable: true }));
  assert.equal(clicks, 1);
});

test('lists, tables and blockquotes are collected as separate blocks', () => {
  const doc = makeDocument(`
    <div id="root">
      <ul>
        <li>First item text</li>
        <li>Second item with <code>foo</code></li>
      </ul>
      <table><tbody><tr><td>Cell one text</td><td>Cell two text</td></tr></tbody></table>
      <blockquote><p>Quoted paragraph text.</p></blockquote>
    </div>`);
  const { units } = collectUnits(doc, { root: doc.getElementById('root'), targetLanguage: 'zh-CN' });
  assert.deepEqual(
    units.map((unit) => unit.source),
    ['First item text', 'Second item with <x0/>', 'Cell one text', 'Cell two text', 'Quoted paragraph text.'],
  );
});

test('chooseScopeRoot prefers main, falls back to a single article, then body', () => {
  const doc = makeDocument(`
    <nav><a href="/">Home page</a> <a href="/docs">Documentation index</a></nav>
    <main><p>${'Main article sentence with plenty of words. '.repeat(4)}</p></main>
    <footer><p>Footer text that is long enough to matter.</p></footer>`);
  assert.equal(chooseScopeRoot(doc, 'main').tagName, 'MAIN');

  const articleDoc = makeDocument(`<div class="card"><article><p>${'Only article body text. '.repeat(8)}</p></article></div>`);
  assert.equal(chooseScopeRoot(articleDoc, 'main').tagName, 'ARTICLE');

  const plainDoc = makeDocument(`<div><p>${'Plain body text without semantic tags. '.repeat(6)}</p></div>`);
  assert.equal(chooseScopeRoot(plainDoc, 'main').tagName, 'BODY');
  assert.equal(chooseScopeRoot(doc, 'page').tagName, 'BODY');

  const mainUnits = collectUnits(doc, { scope: 'main', targetLanguage: 'zh-CN' }).units;
  assert.equal(mainUnits.length, 1);
  assert.match(mainUnits[0].source, /^Main article sentence/);

  const pageUnits = collectUnits(doc, { scope: 'page', targetLanguage: 'zh-CN' }).units;
  assert.ok(pageUnits.some((unit) => unit.source.includes('Home page')));
  assert.ok(pageUnits.some((unit) => unit.source.includes('Footer text')));
});

test('model output is inserted as plain text, never interpreted as HTML', () => {
  const doc = makeDocument('<div id="root"><p id="p">Read <a href="/docs">the docs</a> carefully.</p></div>');
  const { units } = collectUnits(doc, { root: doc.getElementById('root'), targetLanguage: 'zh-CN' });
  const p = doc.getElementById('p');
  const record = applyUnitTranslation(
    doc,
    units[0],
    '仔细阅读<t0>文档</t0> <script>alert(1)</script> <img src=x onerror=alert(1)>',
    'zh-CN',
  );
  assert.equal(p.querySelector('script'), null);
  assert.equal(p.querySelector('img'), null);
  assert.match(p.textContent, /<script>alert\(1\)<\/script>/);
  assert.equal(p.querySelector('a').textContent, '文档');
  restoreRecord(record);
});

test('broken translations leave the original DOM untouched', () => {
  const doc = makeDocument('<div id="root"><p id="p">Run <code>npm install</code> first.</p></div>');
  const { units } = collectUnits(doc, { root: doc.getElementById('root'), targetLanguage: 'zh-CN' });
  const p = doc.getElementById('p');
  const before = p.innerHTML;

  assert.throws(
    () => applyUnitTranslation(doc, units[0], '先运行 npm install。', 'zh-CN'),
    (error) => error instanceof RenderError,
  );
  assert.equal(p.innerHTML, before);
  assert.equal(p.hasAttribute('data-native-read'), false);

  assert.throws(
    () => renderTranslatedFragment(doc, '运行 <t0>npm install</t0> <x9/>。', units[0].tokens),
    (error) => error instanceof RenderError,
  );
  assert.throws(
    () => renderTranslatedFragment(doc, '运行 <t0>npm install</t1>。', units[0].tokens),
    (error) => error instanceof RenderError,
  );
});

test('stale units are rejected instead of overwriting changed page content', () => {
  const doc = makeDocument('<div id="root"><p id="p">Original sentence with <code>code</code> inside.</p></div>');
  const { units } = collectUnits(doc, { root: doc.getElementById('root'), targetLanguage: 'zh-CN' });
  const p = doc.getElementById('p');
  p.querySelector('code').textContent = 'changed';
  assert.throws(() => applyUnitTranslation(doc, units[0], '这是译文。<x0/>', 'zh-CN'), /发生了变化/);
  assert.match(p.textContent, /Original sentence/);
});

test('restore preserves an existing lang attribute and removes only extension attributes', () => {
  const doc = makeDocument('<div id="root"><p id="p" lang="en" class="lead">A sentence to translate.</p></div>');
  const { units } = collectUnits(doc, { root: doc.getElementById('root'), targetLanguage: 'zh-CN' });
  const p = doc.getElementById('p');
  const record = applyUnitTranslation(doc, units[0], '一句等待翻译的话。', 'zh-CN');
  assert.equal(p.getAttribute('lang'), 'zh-CN');
  assert.ok(p.classList.contains('lead'));
  restoreRecord(record);
  assert.equal(p.getAttribute('lang'), 'en');
  assert.equal(p.hasAttribute('data-native-read'), false);
  assert.ok(p.classList.contains('lead'));
});

test('makeBatches respects character and segment limits and never drops oversized units', () => {
  const units = [
    { id: 's0', source: 'a'.repeat(100) },
    { id: 's1', source: 'b'.repeat(100) },
    { id: 's2', source: 'c'.repeat(100) },
    { id: 's3', source: 'd'.repeat(100) },
  ];
  assert.deepEqual(
    makeBatches(units, { maxChars: 250, maxSegments: 10 }).map((batch) => batch.map((u) => u.id)),
    [['s0', 's1'], ['s2', 's3']],
  );
  assert.deepEqual(
    makeBatches(units, { maxChars: 1000, maxSegments: 2 }).map((batch) => batch.map((u) => u.id)),
    [['s0', 's1'], ['s2', 's3']],
  );
  const big = [{ id: 's0', source: 'x'.repeat(900) }, { id: 's1', source: 'tiny' }];
  assert.deepEqual(
    makeBatches(big, { maxChars: 100, maxSegments: 10 }).map((batch) => batch.map((u) => u.id)),
    [['s0'], ['s1']],
  );
});
