const RENDER_TOKEN_RE = /<(\/)?([tx])(\d+)(\/)?>/g;

export class RenderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RenderError';
  }
}

/**
 * Rebuild a translated block from marker text. Only clones of the original
 * inline elements, plain text nodes, and validated opaque elements can end
 * up in the result. No HTML from the model is ever interpreted.
 */
export function renderTranslatedFragment(doc, translated, tokens, onOpaqueClone) {
  const text = String(translated ?? '');
  const tokenById = new Map(tokens.map((token) => [token.id, token]));
  const used = new Set();
  const fragment = doc.createDocumentFragment();
  const stack = [{ id: null, container: fragment }];
  let lastIndex = 0;
  let match;

  RENDER_TOKEN_RE.lastIndex = 0;
  while ((match = RENDER_TOKEN_RE.exec(text)) !== null) {
    const chunk = text.slice(lastIndex, match.index);
    if (chunk) stack[stack.length - 1].container.appendChild(doc.createTextNode(chunk));

    const [raw, closing, kind, idText, selfClosing] = match;
    const id = Number(idText);
    lastIndex = match.index + raw.length;

    if (kind === 't') {
      if (closing) {
        if (selfClosing) throw new RenderError(`结束标记 ${raw} 格式不正确`);
        if (stack.length <= 1 || stack[stack.length - 1].id !== id) {
          throw new RenderError(`行内标记 ${raw} 没有正确配对`);
        }
        stack.pop();
        continue;
      }

      if (selfClosing) throw new RenderError(`行内标记 ${raw} 必须成对出现`);
      const token = tokenById.get(id);
      if (!token || token.kind !== 'inline') throw new RenderError(`找不到行内标记 ${raw} 对应的原节点`);
      if (used.has(id)) throw new RenderError(`行内标记 ${raw} 被重复使用`);
      used.add(id);

      const clone = token.node.cloneNode(false);
      stack[stack.length - 1].container.appendChild(clone);
      stack.push({ id, container: clone });
      continue;
    }

    if (closing) throw new RenderError(`保留标记 ${raw} 不能作为结束标记`);
    const token = tokenById.get(id);
    if (!token || token.kind !== 'opaque') throw new RenderError(`找不到保留标记 ${raw} 对应的原节点`);
    if (used.has(id)) throw new RenderError(`保留标记 ${raw} 被重复使用`);
    used.add(id);
    const clone = token.node.cloneNode(true);
    // cloneNode copies attributes, not live form state. Task-list checkboxes
    // (GitHub READMEs) may have been toggled by the user, so sync the property.
    if (token.node.tagName === 'INPUT' && (token.node.type === 'checkbox' || token.node.type === 'radio')) {
      clone.checked = token.node.checked;
      clone.indeterminate = token.node.indeterminate;
    }
    onOpaqueClone?.(token.node, clone);
    stack[stack.length - 1].container.appendChild(clone);
  }

  const tail = text.slice(lastIndex);
  if (tail) stack[stack.length - 1].container.appendChild(doc.createTextNode(tail));

  if (stack.length !== 1) throw new RenderError('仍有行内标记没有闭合');
  if (used.size !== tokens.length) throw new RenderError('有占位标记没有出现在译文中');

  return fragment;
}
