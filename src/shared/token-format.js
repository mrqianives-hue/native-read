/**
 * Inline placeholders used between the page and the model.
 *
 *   <t0>linked text</t0>  translatable inline element (link, emphasis, span)
 *   <x0/>                 opaque element that must be preserved verbatim
 *                         (inline code, command, icon, line break)
 *
 * Only markers are ever accepted back from the model; arbitrary HTML is
 * treated as plain text by the renderer, so a malicious or confused model
 * cannot inject markup into the page.
 */
export const TOKEN_RE = /<(\/)?([tx])(\d+)(\/)?>/g;

function tokenMap(tokens) {
  const map = new Map();
  for (const token of tokens) {
    const key = `${token.type}:${token.kind}:${token.id}`;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}

function sameMap(a, b) {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (b.get(key) !== value) return false;
  }
  return true;
}

export function scanTokens(text) {
  const source = String(text ?? '');
  const tokens = [];
  const stack = [];
  const seen = new Set();
  let match;

  TOKEN_RE.lastIndex = 0;
  while ((match = TOKEN_RE.exec(source)) !== null) {
    const [raw, closing, kind, idText, selfClosing] = match;
    const id = Number(idText);
    const hasClosing = Boolean(closing);
    const hasSelf = Boolean(selfClosing);

    if (kind === 'x') {
      if (hasClosing) return { ok: false, error: `占位标记 ${raw} 不能作为结束标记` };
      if (seen.has(`t${id}`) || seen.has(`x${id}`)) return { ok: false, error: `占位标记编号 ${id} 重复使用` };
      seen.add(`x${id}`);
      tokens.push({ type: 'opaque', kind: 'x', id, raw, index: match.index });
      continue;
    }

    if (hasSelf) return { ok: false, error: `行内标记 ${raw} 必须成对出现` };

    if (hasClosing) {
      if (stack.length === 0) return { ok: false, error: `结束标记 ${raw} 没有对应的开始标记` };
      const open = stack.pop();
      if (open !== id) return { ok: false, error: `结束标记 ${raw} 与开始标记 <t${open}> 不匹配` };
      tokens.push({ type: 'close', kind: 't', id, raw, index: match.index });
    } else {
      if (seen.has(`t${id}`) || seen.has(`x${id}`)) return { ok: false, error: `占位标记编号 ${id} 重复使用` };
      seen.add(`t${id}`);
      stack.push(id);
      tokens.push({ type: 'open', kind: 't', id, raw, index: match.index });
    }
  }

  if (stack.length > 0) {
    return { ok: false, error: `行内标记 <t${stack[stack.length - 1]}> 没有闭合` };
  }

  return { ok: true, tokens };
}

export function tokenSignature(text) {
  const scan = scanTokens(text);
  if (!scan.ok) return null;
  return tokenMap(scan.tokens);
}

function tokenParentEdges(tokens) {
  const stack = [];
  const edges = [];
  for (const token of tokens) {
    const parent = stack.length > 0 ? `t${stack[stack.length - 1]}` : 'root';
    if (token.type === 'open') {
      edges.push(`${parent}>t${token.id}`);
      stack.push(token.id);
    } else if (token.type === 'close') {
      stack.pop();
    } else {
      edges.push(`${parent}>x${token.id}`);
    }
  }
  return edges.sort();
}

function sameEdges(a, b) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * Validate a model translation against the source segment.
 * Tokens may move with the translated word order, but every token must
 * appear exactly once and inline tags must remain properly nested.
 */
export function validateTranslationTokens(translated, source) {
  const targetScan = scanTokens(translated);
  if (!targetScan.ok) return targetScan;

  const sourceScan = scanTokens(source);
  if (!sourceScan.ok) {
    return { ok: false, error: `原文占位标记格式异常：${sourceScan.error}` };
  }

  if (!sameMap(tokenMap(sourceScan.tokens), tokenMap(targetScan.tokens))) {
    return { ok: false, error: '译文没有完整保留原文的占位标记（可能遗漏、新增或改动了标记）' };
  }

  if (!sameEdges(tokenParentEdges(sourceScan.tokens), tokenParentEdges(targetScan.tokens))) {
    return { ok: false, error: '译文的占位标记改变了嵌套或归属关系（例如把链接文字、代码拆到了错误的位置）' };
  }

  return { ok: true, tokens: targetScan.tokens };
}

export function stripTokenMarkers(text) {
  return String(text ?? '').replace(TOKEN_RE, '');
}

export function countTokenMarkers(text) {
  TOKEN_RE.lastIndex = 0;
  let count = 0;
  while (TOKEN_RE.exec(String(text ?? '')) !== null) count += 1;
  return count;
}
