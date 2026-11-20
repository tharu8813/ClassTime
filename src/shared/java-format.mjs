// Indent without changing Java tokens or text-block whitespace.
export function formatJava(source, tabSize = 4) {
  let depth = 0, comment = false, textBlock = false;
  return source.split('\n').map(raw => {
    const line = raw.replace(/\r$/, '');
    const preserve = textBlock; let quote = '', escaped = false, delta = 0;
    for (let i = 0; i < line.length; i++) {
      const c = line[i], next = line[i + 1];
      if (textBlock) { if (line.slice(i, i + 3) === '"""' && line[i - 1] !== '\\') { textBlock = false; i += 2; } continue; }
      if (comment) { if (c === '*' && next === '/') { comment = false; i++; } continue; }
      if (quote) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === quote) quote = ''; continue; }
      if (c === '/' && next === '/') break;
      if (c === '/' && next === '*') { comment = true; i++; continue; }
      if (line.slice(i, i + 3) === '"""') { textBlock = true; i += 2; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === '{') delta++; else if (c === '}') delta--;
    }
    const trimmed = line.trimStart();
    const closing = trimmed.startsWith('}') ? 1 : 0;
    const result = preserve || textBlock ? line : trimmed ? ' '.repeat(Math.max(0, depth - closing) * tabSize) + trimmed : '';
    depth = Math.max(0, depth + delta);
    return result;
  }).join('\n');
}
