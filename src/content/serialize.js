import { shouldTranslateText } from '../shared/languages.js';
import { stripTokenMarkers } from '../shared/token-format.js';
import {
  INLINE_FORMAT_TAGS,
  OPAQUE_INLINE_TAGS,
  containsInteractive,
  isLayoutHidden,
  isNoTranslateElement,
  normalizeInlineText,
} from './dom-utils.js';

const VISUAL_SELECTOR = 'img, svg, canvas, video, audio, picture, iframe, object, embed, input, select, textarea, button, br, hr';
const MEDIA_TAGS = new Set([
  'IMG',
  'SVG',
  'CANVAS',
  'VIDEO',
  'AUDIO',
  'PICTURE',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'BUTTON',
  'BR',
  'HR',
]);

function isMediaLike(el) {
  return MEDIA_TAGS.has(el.tagName);
}

function hasRenderableContent(el) {
  if (el.textContent && el.textContent.trim()) return true;
  if (el.id || el.hasAttribute('name') || el.hasAttribute('role')) return true;
  if (el.classList && el.classList.length > 0) return true;
  if (el.hasAttribute('style') || el.hasAttribute('title') || el.hasAttribute('aria-label')) return true;
  if (isMediaLike(el)) return true;
  return Boolean(el.querySelector && el.querySelector(VISUAL_SELECTOR));
}

function isOutputOpaque(el) {
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if (isNoTranslateElement(el)) return true;
  if (OPAQUE_INLINE_TAGS.has(el.tagName)) return true;
  if (!INLINE_FORMAT_TAGS.has(el.tagName)) return true;
  return false;
}

function containsTranslatableText(el) {
  for (const node of el.childNodes) {
    if (node.nodeType === 3) {
      if (/\p{L}/u.test(node.nodeValue || '')) return true;
      continue;
    }
    if (node.nodeType !== 1) continue;
    if (isLayoutHidden(node)) continue;
    if (isOutputOpaque(node)) continue;
    if (containsTranslatableText(node)) return true;
  }
  return false;
}

function addOpaqueToken(el, state) {
  const id = state.nextId;
  state.nextId += 1;
  state.tokens.push({ id, kind: 'opaque', node: el });
  return `<x${id}/>`;
}

function rememberInlineToken(el, state) {
  const id = state.nextId;
  state.nextId += 1;
  state.tokens.push({ id, kind: 'inline', node: el });
  return id;
}

const DROP_SUBTREE_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'LINK', 'META', 'TITLE', 'BASE', 'PRE']);
const LITERAL_MARKER_RE = /<\/?[tx]\d+\s*\/?>/;

function serializeElement(el, state) {
  if (DROP_SUBTREE_TAGS.has(el.tagName)) return '';

  // Hidden inline nodes (tooltips, popovers, labels referenced by page JS)
  // stay in the DOM as opaque markers instead of being dropped while the
  // block is translated. Their text is not sent to the model.
  if (isLayoutHidden(el)) return addOpaqueToken(el, state);

  if (el.tagName === 'BR') return addOpaqueToken(el, state);

  if (isOutputOpaque(el)) {
    return hasRenderableContent(el) ? addOpaqueToken(el, state) : '';
  }

  if (containsTranslatableText(el)) {
    const id = rememberInlineToken(el, state);
    const inner = serializeNodes(Array.from(el.childNodes), state).replace(/ {2,}/g, ' ').trim();
    return `<t${id}>${inner}</t${id}>`;
  }

  return hasRenderableContent(el) ? addOpaqueToken(el, state) : '';
}

function serializeNodes(nodes, state) {
  let output = '';
  for (const node of nodes) {
    if (node.nodeType === 3) {
      output += normalizeInlineText(node.nodeValue || '');
    } else if (node.nodeType === 1) {
      output += serializeElement(node, state);
    }
  }
  return output;
}

/**
 * Turn a block (or a loose run of inline nodes) into a translatable unit.
 * Returns null when there is nothing worth sending to the model.
 */
function hasLiteralMarkerText(node) {
  if (node.nodeType === 3) return LITERAL_MARKER_RE.test(node.nodeValue || '');
  if (node.nodeType !== 1 || DROP_SUBTREE_TAGS.has(node.tagName)) return false;
  for (const child of node.childNodes) {
    if (hasLiteralMarkerText(child)) return true;
  }
  return false;
}

export function buildUnit({ kind, root = null, parent = null, nodes, ctx }) {
  if (!nodes || nodes.length === 0) return null;
  if (containsInteractive(nodes)) return null;
  // Marker-like text in the page (for example a paragraph literally showing
  // "<t0>") would be indistinguishable from our placeholders. Leave such
  // rare blocks untouched rather than risk corrupting them.
  if (nodes.some((node) => hasLiteralMarkerText(node))) return null;

  const state = { nextId: 0, tokens: [] };
  const source = serializeNodes(nodes, state).replace(/ {2,}/g, ' ').trim();
  if (!source) return null;

  const plain = stripTokenMarkers(source);
  if (!shouldTranslateText(plain, ctx.targetLanguage)) return null;

  let originalText = '';
  for (const node of nodes) originalText += node.textContent || '';

  return {
    id: `s${ctx.units.length}`,
    kind,
    root,
    parent,
    nodes: kind === 'run' ? nodes.slice() : null,
    nodeCount: nodes.length,
    originalText,
    source,
    plain,
    tokens: state.tokens,
  };
}
