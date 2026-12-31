import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scanTokens,
  stripTokenMarkers,
  validateTranslationTokens,
} from '../src/shared/token-format.js';

test('scanTokens accepts balanced inline tags and opaque tokens', () => {
  const scan = scanTokens('Run <x0/> then read <t1><t2>the guide</t2></t1>.');
  assert.equal(scan.ok, true);
  assert.deepEqual(
    scan.tokens.map((token) => `${token.type}:${token.kind}${token.id}`),
    ['opaque:x0', 'open:t1', 'open:t2', 'close:t2', 'close:t1'],
  );
});

test('scanTokens rejects unbalanced, mismatched and duplicated markers', () => {
  assert.equal(scanTokens('read <t0>the guide').ok, false);
  assert.equal(scanTokens('read <t0>the guide</t1>').ok, false);
  assert.equal(scanTokens('read <t0><t1>nested</t0></t1>').ok, false);
  assert.equal(scanTokens('use <x0/> and <x0/>').ok, false);
  assert.equal(scanTokens('broken </t0>').ok, false);
  assert.equal(scanTokens('self closing <t0/>').ok, false);
  assert.equal(scanTokens('closing opaque </x0>').ok, false);
});

test('markers may move with word order but must all be preserved', () => {
  const source = 'Run <x0/> to install <t1>the dependencies</t1> before <t2>starting</t2>.';
  const reordered = '开始<t2>之前</t2>，先运行 <x0/> 来<t1>安装依赖</t1>。';
  assert.equal(validateTranslationTokens(reordered, source).ok, true);

  const dropped = '开始之前，先运行 <x0/> 来安装依赖。';
  assert.equal(validateTranslationTokens(dropped, source).ok, false);

  const added = `${reordered}<x9/>`;
  assert.equal(validateTranslationTokens(added, source).ok, false);

  const wrongPair = '开始之前，先运行 <x0/> 来<t1>安装依赖</t2>。';
  assert.equal(validateTranslationTokens(wrongPair, source).ok, false);
});

test('nested marker ownership cannot be restructured', () => {
  const source = 'See <t0>the <t1>quick guide</t1></t0> and run <x2/>.';
  assert.equal(validateTranslationTokens('先运行 <x2/>，再看<t0><t1>快速指南</t1></t0>。', source).ok, true);

  const splitLink = '看<t1>快速指南</t1><t0></t0>，再运行 <x2/>。';
  assert.equal(validateTranslationTokens(splitLink, source).ok, false);

  const escapedCode = '现在运行<t0>使用</t0><x1/>。';
  assert.equal(validateTranslationTokens(escapedCode, 'Run <t0>using <x1/></t0> now.').ok, false);
});

test('source without markers rejects translations that invent markers', () => {
  assert.equal(validateTranslationTokens('你好 <t0>世界</t0>', 'Hello world').ok, false);
  assert.equal(validateTranslationTokens('你好，世界。', 'Hello world').ok, true);
});

test('stripTokenMarkers removes markers but keeps link text', () => {
  assert.equal(stripTokenMarkers('Read <t0>the guide</t0> now <x0/>'), 'Read the guide now ');
});
