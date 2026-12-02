// Break compact statements without splitting literals, comments or a for header.
function expandJavaLines(source) {
  let block = false, textBlock = false, parentheses = 0;
  return source.split('\n').flatMap(raw => {
    const line = raw.replace(/\r$/, '');
    let quote = '', escaped = false, current = '', split = false;
    const lines = [];
    function push() { if (current.trim()) lines.push(current.trimEnd()); current = ''; split = true; }
    for (let index = 0; index < line.length; index++) {
      const char = line[index], pair = line.slice(index, index + 2), triple = line.slice(index, index + 3);
      if (textBlock) {
        current += char;
        if (triple === '"""' && !escaped) { textBlock = false; current += '""'; index += 2; }
        escaped = char === '\\' && !escaped;
        continue;
      }
      if (block) {
        current += char;
        if (pair === '*/') { block = false; current += '/'; index++; }
        continue;
      }
      if (quote) {
        current += char;
        if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === quote) quote = '';
        continue;
      }
      if (pair === '//') { current += line.slice(index); break; }
      if (pair === '/*') { block = true; current += pair; index++; continue; }
      if (triple === '"""') { textBlock = true; current += triple; index += 2; continue; }
      if (char === '"' || char === "'") { quote = char; current += char; continue; }
      if (char === '(') parentheses++;
      if (char === ')') parentheses = Math.max(0, parentheses - 1);
      if (char === '}' && current.trim() && !parentheses) push();
      if (char === '=' && !/[=!<>+\-*/%&|^]/.test(line[index - 1] || '') && line[index + 1] !== '=') {
        current = current.trimEnd() + ' = ';
        while (line[index + 1] === ' ' || line[index + 1] === '\t') index++;
      } else current += char;
      if (parentheses || !['{', ';', '}'].includes(char)) continue;
      const rest = line.slice(index + 1).trimStart();
      if (!rest || rest.startsWith('//') || rest.startsWith('/*')) continue;
      if (char === '{' || char === ';' || (char === '}' && !/^(?:[;,.()[\]:]|else\b|catch\b|finally\b|while\b)/.test(rest))) push();
    }
    if (current.trim() || !split) lines.push(current);
    return lines;
  });
}

// Indent without changing Java tokens or text-block whitespace.
export function formatJava(source, tabSize = 4) {
  if (/\\u+[0-9a-f]{4}/i.test(source)) return source;
  let depth = 0, comment = false, textBlock = false;
  return expandJavaLines(source).map(raw => {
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
