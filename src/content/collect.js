import { isBlockElement, isBlockSkipped, hasDirectBlockChild } from './dom-utils.js';
import { buildUnit } from './serialize.js';

function textWeight(el) {
  return (el.textContent || '').replace(/\s+/g, ' ').trim().length;
}

function largest(candidates) {
  let best = null;
  let bestWeight = 0;
  for (const candidate of candidates) {
    const weight = textWeight(candidate);
    if (weight > bestWeight) {
      best = candidate;
      bestWeight = weight;
    }
  }
  return { best, weight: bestWeight };
}

function chooseScopeRoot(doc, scope) {
  const body = doc.body || doc.documentElement;
  if (scope === 'page') return body;

  const main = largest(Array.from(doc.querySelectorAll('main, [role="main"]')));
  if (main.best && main.weight >= 100) return main.best;

  const articles = Array.from(doc.querySelectorAll('article, [role="article"]'));
  if (articles.length === 1) {
    const article = largest(articles);
    if (article.best && article.weight >= 100) return article.best;
  }

  const readme = largest(Array.from(doc.querySelectorAll('#readme, .markdown-body, [data-testid="readme"]')));
  if (readme.best && readme.weight >= 100) return readme.best;

  return body;
}

function collectContainer(container, ctx) {
  let run = [];

  const flushRun = () => {
    if (run.length === 0) return;
    const unit = buildUnit({ kind: 'run', parent: container, nodes: run, ctx });
    if (unit) ctx.units.push(unit);
    run = [];
  };

  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType === 3) {
      run.push(child);
      continue;
    }
    if (child.nodeType !== 1) continue;

    if (child.tagName === 'BR') {
      run.push(child);
      continue;
    }

    if (isBlockElement(child)) {
      flushRun();
      visitBlock(child, ctx);
    } else {
      run.push(child);
    }
  }

  flushRun();
}

function visitBlock(el, ctx) {
  if (isBlockSkipped(el)) return;

  if (hasDirectBlockChild(el)) {
    collectContainer(el, ctx);
    return;
  }

  const unit = buildUnit({ kind: 'block', root: el, nodes: Array.from(el.childNodes), ctx });
  if (unit) ctx.units.push(unit);
}

/**
 * Walk the chosen scope and turn visible prose into translation units.
 */
export function collectUnits(doc, { scope = 'main', targetLanguage = 'zh-CN', root = null } = {}) {
  const scopeRoot = root || chooseScopeRoot(doc, scope);
  const ctx = { targetLanguage, units: [] };

  if (!scopeRoot) return { root: null, units: [] };

  if (scopeRoot.nodeType === 1 && isBlockElement(scopeRoot) && !isBlockSkipped(scopeRoot)) {
    collectContainer(scopeRoot, ctx);
  }

  return { root: scopeRoot, units: ctx.units };
}

export { chooseScopeRoot };
