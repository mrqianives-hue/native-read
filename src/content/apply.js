import { renderTranslatedFragment } from './render.js';

function unitIsFresh(unit, container) {
  if (!container) return false;

  if (unit.kind === 'block') {
    if (container.childNodes.length !== unit.nodeCount) return false;
    if (container.textContent !== unit.originalText) return false;
  } else {
    const nodes = unit.nodes || [];
    if (nodes.length !== unit.nodeCount) return false;
    if (!nodes.every((node) => node.parentNode === container)) return false;
    let text = '';
    for (const node of nodes) text += node.textContent || '';
    if (text !== unit.originalText) return false;
  }

  return unit.tokens.every((token) => container.contains(token.node));
}

/**
 * Replace one unit's visible text with its translation while keeping the
 * original nodes detached (not destroyed), so restore is lossless.
 */
export function applyUnitTranslation(doc, unit, translated, htmlLang) {
  const formStatePairs = [];
  const fragment = renderTranslatedFragment(doc, translated, unit.tokens, (original, clone) => {
    if (original.tagName === 'INPUT' && (original.type === 'checkbox' || original.type === 'radio')) {
      formStatePairs.push({ original, clone });
    }
  });

  if (unit.kind === 'block') {
    const root = unit.root;
    if (!root || !root.isConnected) throw new Error('原文位置已经不存在');
    if (!unitIsFresh(unit, root)) throw new Error('页面内容已更新，原文位置发生了变化');

    const originalNodes = Array.from(root.childNodes);
    const hadLang = root.hasAttribute('lang');
    const previousLang = root.getAttribute('lang');

    root.replaceChildren(fragment);
    root.setAttribute('lang', htmlLang);
    root.setAttribute('data-native-read', 'translated');

    return {
      kind: 'block',
      root,
      originalNodes,
      hadLang,
      previousLang,
      translated,
      renderedText: root.textContent,
      formStatePairs,
    };
  }

  const nodes = unit.nodes || [];
  const parent = unit.parent;
  if (!parent || !parent.isConnected) throw new Error('原文位置已经不存在');
  if (!unitIsFresh(unit, parent)) throw new Error('页面内容已更新，原文位置发生了变化');

  const wrapper = doc.createElement('span');
  wrapper.setAttribute('data-native-read', 'translated-run');
  wrapper.setAttribute('lang', htmlLang);
  parent.insertBefore(wrapper, nodes[0]);
  for (const node of nodes) node.remove();
  wrapper.appendChild(fragment);

  return {
    kind: 'run',
    wrapper,
    originalNodes: nodes,
    translated,
    renderedText: wrapper.textContent,
    formStatePairs,
  };
}

function restoreLang(root, record) {
  if (record.hadLang) root.setAttribute('lang', record.previousLang ?? '');
  else root.removeAttribute('lang');
}

function syncFormStateBack(record) {
  for (const { original, clone } of record.formStatePairs || []) {
    original.checked = clone.checked;
    original.indeterminate = clone.indeterminate;
  }
}

/**
 * Restore the original nodes only when this element still contains the
 * translation we wrote. If a SPA router reused the same element and put new
 * content inside, overwriting it with our stale originalNodes would corrupt
 * the new page. In that case just drop our bookkeeping attributes.
 */
export function restoreRecord(record) {
  if (!record) return;

  if (record.kind === 'block') {
    const root = record.root;
    const stillOurs = root.getAttribute('data-native-read') === 'translated';
    if (stillOurs && root.textContent === record.renderedText) {
      syncFormStateBack(record);
      root.replaceChildren(...record.originalNodes);
      root.removeAttribute('data-native-read');
      restoreLang(root, record);
      return;
    }
    if (stillOurs) {
      root.removeAttribute('data-native-read');
      restoreLang(root, record);
    }
    return;
  }

  const wrapper = record.wrapper;
  if (!wrapper?.isConnected) return;
  const stillOurs = wrapper.getAttribute('data-native-read') === 'translated-run';
  if (stillOurs && wrapper.textContent === record.renderedText) {
    syncFormStateBack(record);
    wrapper.replaceWith(...record.originalNodes);
    return;
  }
  if (stillOurs) {
    wrapper.removeAttribute('data-native-read');
    wrapper.removeAttribute('lang');
  }
}
