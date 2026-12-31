export const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BODY',
  'CAPTION',
  'CENTER',
  'DD',
  'DETAILS',
  'DIALOG',
  'DIR',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HGROUP',
  'HR',
  'LI',
  'MAIN',
  'MENU',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SEARCH',
  'SECTION',
  'SUMMARY',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
]);

export const INLINE_FORMAT_TAGS = new Set([
  'A',
  'ABBR',
  'B',
  'BDI',
  'BDO',
  'CITE',
  'DATA',
  'DEL',
  'DFN',
  'EM',
  'FONT',
  'I',
  'INS',
  'MARK',
  'Q',
  'RP',
  'RT',
  'RUBY',
  'S',
  'SMALL',
  'SPAN',
  'STRONG',
  'SUB',
  'SUP',
  'TIME',
  'U',
]);

export const OPAQUE_INLINE_TAGS = new Set([
  'AUDIO',
  'BR',
  'BUTTON',
  'CANVAS',
  'CODE',
  'EMBED',
  'HR',
  'IFRAME',
  'IMG',
  'INPUT',
  'KBD',
  'MATH',
  'METER',
  'OBJECT',
  'PICTURE',
  'PROGRESS',
  'SAMP',
  'SELECT',
  'SVG',
  'TEXTAREA',
  'VAR',
  'VIDEO',
  'WBR',
]);

// Block-level subtrees that should never be translated or entered.
export const SKIP_BLOCK_TAGS = new Set([
  'AUDIO',
  'BASE',
  'BUTTON',
  'CANVAS',
  'CODE',
  'EMBED',
  'HEAD',
  'HR',
  'IFRAME',
  'IMG',
  'INPUT',
  'LINK',
  'MATH',
  'META',
  'METER',
  'NOSCRIPT',
  'OBJECT',
  'OPTGROUP',
  'OPTION',
  'PICTURE',
  'PRE',
  'PROGRESS',
  'SCRIPT',
  'SELECT',
  'STYLE',
  'SVG',
  'TEMPLATE',
  'TEXTAREA',
  'TITLE',
  'VIDEO',
]);

const BLOCK_DISPLAYS = new Set([
  'block',
  'flex',
  'flow-root',
  'grid',
  'list-item',
  'table',
  'table-caption',
  'table-cell',
  'table-footer-group',
  'table-header-group',
  'table-row',
  'table-row-group',
]);

const INLINE_DISPLAYS = new Set([
  'contents',
  'inline',
  'inline-block',
  'inline-flex',
  'inline-grid',
  'inline-table',
  'ruby',
  'ruby-base',
  'ruby-text',
]);

export const INTERACTIVE_SELECTOR = [
  'button',
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
  'select',
  'textarea',
  'option',
  'optgroup',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="textbox"]',
].join(', ');

export function getStyle(el) {
  try {
    return el.ownerDocument?.defaultView?.getComputedStyle(el) || null;
  } catch {
    return null;
  }
}

export function normalizeInlineText(text) {
  return String(text ?? '').replace(/[\u00a0\t\r\n\f ]+/g, ' ');
}

export function isLayoutHidden(el) {
  if (!el || el.nodeType !== 1) return false;

  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    if (node.hasAttribute('hidden')) return true;
    const style = getStyle(node);
    if (style) {
      // Do not treat opacity: 0 as hidden. Many docs sites hide heading
      // permalink anchors or controls with opacity until hover/focus.
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return true;
    }
    if (node.tagName === 'HTML') break;
  }

  const closedDetails = el.closest('details:not([open])');
  if (closedDetails && el !== closedDetails) {
    const summary = el.closest('summary');
    if (!summary || summary.parentElement !== closedDetails) return true;
  }

  return false;
}

export function isNoTranslateElement(el) {
  return el.getAttribute('translate') === 'no' || el.classList?.contains('notranslate');
}

export function hasDirectBlockChild(el) {
  for (const child of el.children) {
    if (isBlockElement(child)) return true;
  }
  return false;
}

export function isBlockElement(el) {
  if (!el || el.nodeType !== 1) return false;

  // Inline tags stay inline even when CSS blockifies them (float, flex/grid
  // children, display:block links, heading permalink anchors). They only act
  // as containers when they actually wrap block-level content.
  const tag = el.tagName;
  if (INLINE_FORMAT_TAGS.has(tag) || OPAQUE_INLINE_TAGS.has(tag)) {
    return hasDirectBlockChild(el);
  }

  const display = getStyle(el)?.display || '';
  if (BLOCK_DISPLAYS.has(display)) return true;
  if (INLINE_DISPLAYS.has(display)) return hasDirectBlockChild(el);
  return BLOCK_TAGS.has(tag) || hasDirectBlockChild(el);
}

export function containsInteractive(nodes) {
  for (const node of nodes) {
    if (!node || node.nodeType !== 1) continue;
    if (node.matches(INTERACTIVE_SELECTOR)) return true;
    if (node.querySelector(INTERACTIVE_SELECTOR)) return true;
  }
  return false;
}

export function isBlockSkipped(el) {
  if (SKIP_BLOCK_TAGS.has(el.tagName)) return true;
  if (el.matches(INTERACTIVE_SELECTOR)) return true;
  if (isLayoutHidden(el)) return true;
  if (el.closest('[aria-hidden="true"]')) return true;
  if (el.closest('.notranslate, [translate="no"]')) return true;
  return false;
}

export function cleanTitle(title) {
  return String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);
}
