// Classroom formatter for Java, C, C++, and C#.
// Strings, comments, and text blocks stay byte-for-byte. Spacing follows a small
// token walk; indentation follows braces, with switch cases one level deeper.
const MARK = '\u0000';
const CONTROL_PAREN = new Set(['if', 'for', 'foreach', 'while', 'switch', 'catch', 'synchronized', 'lock', 'fixed', 'using']);
const UNARY_WORD = new Set(['return', 'throw', 'case', 'new', 'else', 'yield', 'assert', 'sizeof']);
const SPACED_OPS = ['>>>=', '>>=', '<<=', '>>>', '<<', '>>', '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '->', '=>', '??=', '??'];
const TIGHT_OPS = ['++', '--', '::', '?.'];

function mask(source) {
  const saved = [];
  let out = '';
  const keep = text => { out += MARK + saved.length + MARK; saved.push(text); };
  for (let i = 0; i < source.length;) {
    const pair = source.slice(i, i + 2), triple = source.slice(i, i + 3);
    if (pair === '//') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      keep(source.slice(i, stop)); i = stop; continue;
    }
    if (pair === '/*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      keep(source.slice(i, stop)); i = stop; continue;
    }
    if (triple === '"""') {
      let j = i + 3, escaped = false;
      for (; j < source.length; j++) {
        if (escaped) { escaped = false; continue; }
        if (source[j] === '\\') { escaped = true; continue; }
        if (source.slice(j, j + 3) === '"""') { j += 3; break; }
      }
      keep(source.slice(i, j)); i = j; continue;
    }
    const quote = source[i];
    if (quote === '"' || quote === "'") {
      let j = i + 1, escaped = false;
      for (; j < source.length; j++) {
        if (escaped) { escaped = false; continue; }
        if (source[j] === '\\') { escaped = true; continue; }
        if (source[j] === '\n') break;
        if (source[j] === quote) { j++; break; }
      }
      keep(source.slice(i, j)); i = j; continue;
    }
    out += source[i++];
  }
  return { masked: out, saved };
}

function unmask(text, saved) {
  return text.replace(/\u0000(\d+)\u0000/g, (_, index) => saved[Number(index)]);
}

function lastChar(text) {
  for (let i = text.length - 1; i >= 0; i--) if (text[i] !== ' ' && text[i] !== '\t') return text[i];
  return '';
}
function wordBefore(text) {
  const match = text.match(/[A-Za-z_][A-Za-z0-9_]*\s*$/);
  return match ? match[0].trim() : '';
}
function skipMark(source, index) {
  let cursor = index + 1;
  while (cursor < source.length && source[cursor] !== MARK) cursor++;
  return cursor;
}
function prevSignificant(source, index) {
  let cursor = index - 1;
  while (cursor >= 0 && (source[cursor] === ' ' || source[cursor] === '\t')) cursor--;
  return cursor;
}
function canStartGeneric(source, index) {
  const cursor = prevSignificant(source, index);
  if (cursor < 0) return false;
  if (source[cursor] === '.') return true;
  if (!/[A-Za-z0-9_]/.test(source[cursor])) return false;
  let start = cursor;
  while (start >= 0 && /[A-Za-z0-9_]/.test(source[start])) start--;
  return !/^[0-9]/.test(source.slice(start + 1, cursor + 1));
}
function genericEnd(source, start) {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === MARK) { i = skipMark(source, i); continue; }
    const two = source.slice(i, i + 2);
    if (['&&', '||', '==', '!=', '<=', '>=', '++', '--', '->', '=>', '::', '?.', '??'].includes(two)) return -1;
    if (source[i] === '<') depth++;
    else if (source[i] === '>') { if (--depth === 0) return i; }
    else if ('+*/%=!;{}()'.includes(source[i]) || source[i] === '-') return -1;
  }
  return -1;
}
function readNumber(source, index) {
  let cursor = index;
  const hex = source[cursor] === '0' && (source[cursor + 1] === 'x' || source[cursor + 1] === 'X');
  const binary = source[cursor] === '0' && (source[cursor + 1] === 'b' || source[cursor + 1] === 'B');
  if (hex || binary) {
    cursor += 2;
    const digits = hex ? /[0-9A-Fa-f_]/ : /[01_]/;
    while (digits.test(source[cursor] || '')) cursor++;
  } else {
    while (/[0-9_]/.test(source[cursor] || '')) cursor++;
    if (source[cursor] === '.' && /[0-9]/.test(source[cursor + 1] || '')) {
      cursor++;
      while (/[0-9_]/.test(source[cursor] || '')) cursor++;
    }
    if (source[cursor] === 'e' || source[cursor] === 'E') {
      let exponent = cursor + 1;
      if (source[exponent] === '+' || source[exponent] === '-') exponent++;
      if (/[0-9]/.test(source[exponent] || '')) {
        cursor = exponent;
        while (/[0-9_]/.test(source[cursor] || '')) cursor++;
      }
    }
  }
  if (/[fFdDlL]/.test(source[cursor] || '')) cursor++;
  return cursor;
}

function spaceCode(source) {
  let out = '', glue = false, paren = 0;
  const tern = [0], fors = [];
  const endsSpace = () => /[ \t]$/.test(out);
  function gap(wanted) {
    out = out.replace(/[ \t]+$/, '');
    if (wanted && out && !out.endsWith('\n')) out += ' ';
    glue = false;
  }
  function emit(text, nextGlue) { out += text; glue = nextGlue; }
  function skipSpaces(index) {
    while (source[index] === ' ' || source[index] === '\t') index++;
    return index;
  }
  function spaceAfter(index) {
    if (source[index] && source[index] !== '\n') out += ' ';
  }

  for (let i = 0; i < source.length;) {
    if (source[i] === MARK) {
      const end = skipMark(source, i);
      const prev = lastChar(out);
      if (!glue && !endsSpace() && (/[A-Za-z0-9_\]){}]/.test(prev) || prev === MARK)) out += ' ';
      emit(source.slice(i, end + 1), false);
      i = end + 1; continue;
    }
    if (source[i] === ' ' || source[i] === '\t') { i++; continue; }
    if (source[i] === '\n') { out = out.replace(/[ \t]+$/, ''); out += '\n'; glue = false; i++; continue; }

    const spaced = SPACED_OPS.find(op => source.startsWith(op, i));
    if (spaced) {
      gap(out !== '' && !out.endsWith('\n'));
      emit(spaced, false);
      i = skipSpaces(i + spaced.length);
      spaceAfter(i); continue;
    }
    const tight = TIGHT_OPS.find(op => source.startsWith(op, i));
    if (tight) {
      const prev = lastChar(out);
      const value = /[A-Za-z0-9_\])]/.test(prev) || prev === MARK;
      const prefix = (tight === '++' || tight === '--') && !value && prev && !out.endsWith('\n');
      gap(prefix);
      emit(tight, true);
      i = skipSpaces(i + tight.length); continue;
    }
    if (source[i] === '<') {
      const end = canStartGeneric(source, i) ? genericEnd(source, i) : -1;
      if (end > 0) {
        const include = /#[ \t]*(include|import)$/.test(out.replace(/[ \t]+$/, ''));
        if (include) gap(true); else gap(false);
        const methodType = source[prevSignificant(source, i)] === '.';
        const inner = spaceCode(source.slice(i + 1, end)).replace(/^[ \t]+|[ \t]+$/g, '');
        emit('<' + inner + '>', methodType);
        i = skipSpaces(end + 1); continue;
      }
      gap(out !== '' && !out.endsWith('\n'));
      emit('<', false);
      i = skipSpaces(i + 1);
      spaceAfter(i); continue;
    }
    if (source[i] === '>') {
      gap(out !== '' && !out.endsWith('\n'));
      emit('>', false);
      i = skipSpaces(i + 1);
      spaceAfter(i); continue;
    }
    if ('+-*/%&|^='.includes(source[i]) || source[i] === '~' || source[i] === '!') {
      const op = source[i];
      const prev = lastChar(out);
      const value = /[A-Za-z0-9_\])]/.test(prev) || prev === MARK;
      const unaryWord = UNARY_WORD.has(wordBefore(out));
      const unary = op === '!' || op === '~' || ((op === '+' || op === '-' || op === '*' || op === '&') && (!value || unaryWord));
      if (unary) {
        const stick = '([{!~'.includes(prev);
        gap(!stick && prev !== '' && !out.endsWith('\n'));
        emit(op, true);
        i = skipSpaces(i + 1); continue;
      }
      gap(out !== '' && !out.endsWith('\n'));
      emit(op, false);
      i = skipSpaces(i + 1);
      spaceAfter(i); continue;
    }
    if (source[i] === '(') {
      const word = wordBefore(out);
      gap(CONTROL_PAREN.has(word) || UNARY_WORD.has(word) || endsSpace());
      emit('(', true);
      tern[++paren] = 0;
      if (word === 'for' || word === 'foreach') fors.push(paren);
      i = skipSpaces(i + 1); continue;
    }
    if (source[i] === ')') {
      if (fors.at(-1) === paren) fors.pop();
      paren = Math.max(0, paren - 1);
      gap(false); emit(')', false); i++; continue;
    }
    if (source[i] === '{') {
      const prev = lastChar(out);
      gap(prev !== '' && prev !== '{' && !out.endsWith('\n'));
      emit('{', false); i++; continue;
    }
    if (source[i] === '}') { gap(false); emit('}', false); i++; continue; }
    if (source[i] === '[') { gap(false); emit('[', true); i = skipSpaces(i + 1); continue; }
    if (source[i] === ']') { gap(false); emit(']', false); i++; continue; }
    if (source[i] === ',') {
      gap(false); emit(',', false);
      i = skipSpaces(i + 1);
      if (source[i] && source[i] !== '\n' && source[i] !== ')') out += ' ';
      continue;
    }
    if (source[i] === ';') {
      gap(false); emit(';', false);
      i = skipSpaces(i + 1);
      if (source[i] && source[i] !== '\n' && source[i] !== ';' && source[i] !== ')') out += ' ';
      continue;
    }
    if (source[i] === '?') {
      const prev = prevSignificant(source, i);
      const prevCh = prev >= 0 ? source[prev] : '';
      const rest = source.slice(i + 1).replace(/^[ \t]+/, '');
      const wildcard = prevCh === '<' || rest.startsWith('>') || /^extends\b/.test(rest) || /^super\b/.test(rest);
      if (wildcard) {
        gap(false);
        emit('?', false);
        i = skipSpaces(i + 1);
        continue;
      }
      gap(out !== '' && !out.endsWith('\n'));
      emit('?', false);
      tern[paren] = (tern[paren] || 0) + 1;
      i = skipSpaces(i + 1);
      spaceAfter(i); continue;
    }
    if (source[i] === ':') {
      const ternary = (tern[paren] || 0) > 0;
      const foreach = fors.at(-1) === paren && paren > 0;
      if (ternary) tern[paren]--;
      if (ternary || foreach) {
        gap(out !== '' && !out.endsWith('\n'));
        emit(':', false);
        i = skipSpaces(i + 1);
        spaceAfter(i); continue;
      }
      gap(false); emit(':', false);
      i = skipSpaces(i + 1); continue;
    }
    if (source[i] === '.') {
      let count = 0;
      while (source[i] === '.') { count++; i++; }
      i = skipSpaces(i);
      gap(false);
      emit('.'.repeat(count), count < 3);
      if (count >= 3 && /[A-Za-z_@]/.test(source[i] || '')) out += ' ';
      continue;
    }
    if (/[0-9]/.test(source[i])) {
      const prev = lastChar(out);
      if (!glue && !endsSpace() && /[A-Za-z_]/.test(prev)) out += ' ';
      const end = readNumber(source, i);
      emit(source.slice(i, end), false);
      i = end; continue;
    }
    if (/[A-Za-z_@#]/.test(source[i])) {
      let cursor = i + 1, body = i + 1;
      if (source[i] === '#') {
        while (source[cursor] === ' ' || source[cursor] === '\t') cursor++;
        body = cursor;
      }
      while (/[A-Za-z0-9_]/.test(source[cursor] || '')) cursor++;
      const token = source[i] === '#' ? '#' + source.slice(body, cursor) : source.slice(i, cursor);
      const prev = lastChar(out);
      const afterColon = prev === ':' && !out.endsWith('::');
      if (!glue && !endsSpace() && out && !out.endsWith('\n') && (/[A-Za-z0-9_\])>}?{]/.test(prev) || prev === MARK || afterColon)) out += ' ';
      emit(token, false);
      i = cursor; continue;
    }
    emit(source[i++], false);
  }
  return out.replace(/[ \t]+$/gm, '').replace(/[ \t]{2,}/g, ' ');
}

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
        if (pair === '*/') {
          block = false; current += '/';
          const rest = line.slice(index + 2).trim();
          index++;
          if (rest && !parentheses) push();
        }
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
      const nextSign = line.slice(index + 1).trimStart()[0];
      if (char === '=' && !/[=!<>+\-*/%&|^]/.test(line[index - 1] || '') && nextSign !== '=' && nextSign !== '>') {
        current = current.trimEnd() + ' = ';
        while (line[index + 1] === ' ' || line[index + 1] === '\t') index++;
      } else current += char;
      if (!parentheses && char === ':' && line.slice(index - 1, index + 1) !== '::') {
        const head = current.trim(), rest = line.slice(index + 1).trimStart();
        if (/^(?:case\b|default\s*:)/.test(head) && rest && !/^[{/]/.test(rest)) push();
      }
      if (!parentheses && line.slice(index - 1, index + 1) === '->') {
        const head = current.trim(), rest = line.slice(index + 1).trimStart();
        if (/^case\b/.test(head) && rest && !/^[{/;]/.test(rest)) push();
      }
      if (parentheses || !['{', ';', '}'].includes(char)) continue;
      const rest = line.slice(index + 1).trimStart();
      if (!rest || rest.startsWith('//') || rest.startsWith('/*')) continue;
      if (char === '{' || char === ';' || (char === '}' && !/^(?:[;,.()[\]:]|else\b|catch\b|finally\b|while\b)/.test(rest))) push();
    }
    if (current.trim() || !split) lines.push(current);
    return lines;
  });
}

// Braces alone cannot describe the indentation of embedded statements. Track
// their actual token spans, including a nested if/else, rather than adding a
// permanent brace depth or blindly indenting the next physical line.
function embeddedStatementPadding(lines) {
  const source = lines.join('\n'), tokens = [], pairs = new Map(), stack = [];
  let line = 0;
  function advance(start, end) {
    for (let i = start; i < end; i++) if (source[i] === '\n') line++;
  }
  for (let i = 0; i < source.length;) {
    const start = i, startLine = line, char = source[i];
    if (/\s/.test(char)) { advance(i, ++i); continue; }
    if (char === '#') {
      const end = source.indexOf('\n', i);
      i = end < 0 ? source.length : end; continue;
    }
    const end = skipLiteral(source, i);
    if (end > i) {
      advance(i, end); i = end;
      if (!source.startsWith('//', start) && !source.startsWith('/*', start))
        tokens.push({ text: 'literal', line: startLine, endLine: line });
      continue;
    }
    const word = /^[@A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
    const text = word ? word[0] : char;
    i += text.length;
    const index = tokens.length;
    tokens.push({ text, line, endLine: line });
    if ('([{'.includes(text) && text.length === 1) stack.push(index);
    else if (')]}'.includes(text) && text.length === 1) {
      const opening = stack.at(-1);
      if (opening !== undefined && '([{'.indexOf(tokens[opening].text) === ')]}'.indexOf(text)) {
        pairs.set(stack.pop(), index);
      }
    }
  }
  const value = i => tokens[i]?.text;
  const controls = new Set(['if', 'for', 'foreach', 'while', 'using', 'lock', 'fixed', 'synchronized']);
  function headerEnd(i) {
    if (!controls.has(value(i))) return null;
    const open = i + (value(i) === 'if' && value(i + 1) === 'constexpr' ? 2 : 1);
    return value(open) === '(' && pairs.has(open) ? pairs.get(open) : null;
  }
  // Return the exclusive end of exactly one embedded statement, not the next
  // semicolon in an unrelated sibling. Bounded recursion tolerates incomplete code.
  function statementEnd(i, depth = 0) {
    if (depth > 128 || i >= tokens.length || value(i) === '}') return null;
    if (value(i) === '{') return pairs.has(i) ? pairs.get(i) + 1 : null;
    const header = headerEnd(i);
    if (header !== null) {
      let end = statementEnd(header + 1, depth + 1);
      if (end !== null && value(i) === 'if' && value(end) === 'else')
        end = statementEnd(end + 1, depth + 1);
      return end;
    }
    if (value(i) === 'do') {
      const end = statementEnd(i + 1, depth + 1);
      const tail = end === null ? null : headerEnd(end);
      return tail !== null && value(end) === 'while' && value(tail + 1) === ';' ? tail + 2 : null;
    }
    if (value(i) === 'try') {
      // Java try-with-resources and ordinary try/catch/finally.
      let start = i + 1;
      if (value(start) === '(' && pairs.has(start)) start = pairs.get(start) + 1;
      if (value(start) !== '{') return null;
      let end = statementEnd(start, depth + 1);
      while (end !== null && ['catch', 'finally'].includes(value(end))) {
        start = end + 1;
        if (value(start) === '(' && pairs.has(start)) start = pairs.get(start) + 1;
        if (value(start) === 'when' && value(start + 1) === '(' && pairs.has(start + 1)) start = pairs.get(start + 1) + 1;
        if (value(start) !== '{') return null;
        end = statementEnd(start, depth + 1);
      }
      return end;
    }
    for (let j = i; j < tokens.length; j++) {
      if (value(j) === ';') return j + 1;
      if (value(j) === '}' || value(j) === 'else') return null;
      if (['(', '[', '{'].includes(value(j))) {
        if (!pairs.has(j)) return null;
        j = pairs.get(j);
      }
    }
    return null;
  }
  const changes = Array(lines.length + 1).fill(0);
  for (let i = 0; i < tokens.length; i++) {
    const text = value(i), header = headerEnd(i);
    if (header === null && text !== 'else' && text !== 'do') continue;
    const lastHeader = header ?? i, body = lastHeader + 1;
    if (value(body) === '{' || value(body) === ';' || body >= tokens.length) continue;
    // An else-if on the same line is a single aligned header, not an extra level.
    if (text === 'else' && value(body) === 'if' && tokens[body].line === tokens[i].line) continue;
    const end = statementEnd(body);
    if (end === null) continue;
    const firstLine = tokens[lastHeader].endLine + 1;
    const lastLine = tokens[end - 1].endLine;
    if (firstLine <= lastLine) { changes[firstLine]++; changes[lastLine + 1]--; }
  }
  let level = 0;
  return lines.map((_, i) => level += changes[i]);
}

function indentJava(lines, tabSize) {
  const embeddedPadding = embeddedStatementPadding(lines);
  let depth = 0, comment = false, textBlock = false;
  const casePad = [];
  return lines.map((raw, lineIndex) => {
    const line = raw.replace(/\r$/, '');
    const inComment = comment, preserve = textBlock;
    let quote = '', escaped = false, delta = 0;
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
    const codeLine = !inComment && !preserve;
    const directive = codeLine && trimmed.startsWith('#');
    const isCase = codeLine && /^(?:case\b|default\s*:)/.test(trimmed);
    if (isCase) casePad[depth] = 0;
    const closing = codeLine && trimmed.startsWith('}') ? 1 : 0;
    const at = Math.max(0, depth - closing);
    const level = Math.max(0, depth - closing + (isCase ? 0 : (casePad[at] || 0)) + embeddedPadding[lineIndex]);
    let text = trimmed;
    if (inComment && (trimmed.startsWith('*') || trimmed.startsWith('/'))) text = ` ${trimmed}`;
    const result = preserve ? line : !text ? '' : directive ? trimmed : ' '.repeat(level * tabSize) + text;
    if (isCase && delta === 0) casePad[depth] = 1;
    depth = Math.max(0, depth + delta);
    if (codeLine && trimmed.startsWith('}')) casePad.length = depth + 1;
    return result;
  }).join('\n');
}

function skipLiteral(source, index) {
  const pair = source.slice(index, index + 2), triple = source.slice(index, index + 3);
  if (pair === '//') {
    const end = source.indexOf('\n', index);
    return end === -1 ? source.length : end;
  }
  if (pair === '/*') {
    const end = source.indexOf('*/', index + 2);
    return end === -1 ? source.length : end + 2;
  }
  if (triple === '"""') {
    let cursor = index + 3, escaped = false;
    for (; cursor < source.length; cursor++) {
      if (escaped) { escaped = false; continue; }
      if (source[cursor] === '\\') { escaped = true; continue; }
      if (source.slice(cursor, cursor + 3) === '"""') return cursor + 3;
    }
    return source.length;
  }
  const quote = source[index];
  if (quote === '"' || quote === "'") {
    let cursor = index + 1, escaped = false;
    for (; cursor < source.length; cursor++) {
      if (escaped) { escaped = false; continue; }
      if (source[cursor] === '\\') { escaped = true; continue; }
      if (source[cursor] === '\n') return cursor;
      if (source[cursor] === quote) return cursor + 1;
    }
    return source.length;
  }
  return index;
}

function classifyBrace(source, open) {
  let depth = 0, parentheses = 0, brackets = 0, comma = false, semi = false;
  for (let i = open; i < source.length;) {
    const skip = skipLiteral(source, i);
    if (skip > i) { i = skip; continue; }
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      if (--depth === 0) return { end: i, initializer: comma && !semi };
    } else if (depth === 1) {
      // Commas in member signatures, attributes and generic type arguments are not
      // elements of a brace initializer. In particular a class with only methods
      // must never be re-laid out as an array merely because a method has two args.
      if (ch === '(') parentheses++;
      else if (ch === ')') parentheses = Math.max(0, parentheses - 1);
      else if (ch === '[') brackets++;
      else if (ch === ']') brackets = Math.max(0, brackets - 1);
      else if (ch === '<' && canStartGeneric(source, i)) {
        const end = genericEnd(source, i);
        if (end > i) { i = end + 1; continue; }
      } else if (!parentheses && !brackets) {
        if (ch === ',') comma = true;
        else if (ch === ';') semi = true;
      }
    }
    i++;
  }
  return null;
}

// A tidy one-line list stays one line. A cramped list, or one already broken
// across lines, is normalized to one element per line.
function shouldBreak(source, open, end) {
  let prev = '', spaced = false, newline = false;
  for (let i = open; i <= end;) {
    const skip = skipLiteral(source, i);
    if (skip > i) {
      if (source.slice(i, skip).includes('\n')) newline = true;
      if ((prev === '{' || prev === ',') && !spaced) return true;
      prev = '"'; spaced = false; i = skip; continue;
    }
    const ch = source[i++];
    if (ch === ' ' || ch === '\t') { spaced = true; continue; }
    if (ch === '\n' || ch === '\r') { newline = true; spaced = true; continue; }
    if ((prev === '{' || prev === ',') && !spaced && ch !== '}') return true;
    if (ch === ',' && spaced) return true;
    if (ch === '}' && prev !== '' && prev !== '{' && !spaced) return true;
    prev = ch; spaced = false;
  }
  return newline;
}

function initializerBreaks(source) {
  const breaks = [];
  function walk(start, end) {
    for (let i = start; i < end;) {
      const skip = skipLiteral(source, i);
      if (skip > i) { i = skip; continue; }
      if (source[i] === '{') {
        const info = classifyBrace(source, i);
        if (info?.initializer) {
          breaks.push(shouldBreak(source, i, info.end));
          walk(i + 1, info.end);
          i = info.end + 1;
          continue;
        }
      }
      i++;
    }
  }
  walk(0, source.length);
  return breaks;
}

function splitTopCommas(source) {
  const parts = [];
  let start = 0, depth = 0;
  for (let i = 0; i < source.length;) {
    const skip = skipLiteral(source, i);
    if (skip > i) { i = skip; continue; }
    const ch = source[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '<' && depth === 0 && canStartGeneric(source, i)) {
      const end = genericEnd(source, i);
      if (end > 0) { i = end + 1; continue; }
    }
    if (ch === ',' && depth === 0) {
      parts.push(source.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  parts.push(source.slice(start));
  return parts;
}

function reindent(text, pad) {
  if (text.includes('"""')) {
    const trimmed = text.replace(/^[ \t]+/, '');
    const nl = trimmed.indexOf('\n');
    return pad + (nl < 0 ? trimmed.trim() : trimmed);
  }
  const lines = text.split('\n');
  if (lines.length === 1) return pad + lines[0].trim();
  const bases = lines.filter(line => line.trim()).map(line => line.match(/^[ ]*/)[0].length);
  const min = Math.min(...bases);
  return lines.map(line => line.trim() ? pad + line.slice(min) : '').join('\n');
}

function formatElements(inner, base, tabSize, broken) {
  const parts = splitTopCommas(inner).map(part => broken ? part.trim() : part.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!parts.length) return '{}';
  if (!broken) return '{ ' + parts.join(', ') + ' }';
  const pad = ' '.repeat(base + tabSize);
  const body = parts.map(part => reindent(part, pad)).join(',\n');
  return '{\n' + body + '\n' + ' '.repeat(base) + '}';
}

function layoutInitializers(source, breaks, tabSize) {
  const state = { n: 0 };
  function render(start, end, inside) {
    let out = '';
    for (let i = start; i < end;) {
      const skip = skipLiteral(source, i);
      if (skip > i) { out += source.slice(i, skip); i = skip; continue; }
      if (source[i] === '{') {
        const info = classifyBrace(source, i);
        if (info?.initializer) {
          const broken = breaks[state.n++] === true;
          const inner = render(i + 1, info.end, true);
          const line = out.slice(out.lastIndexOf('\n') + 1);
          const indent = inside ? 0 : (line.match(/^[ ]*/)[0].length);
          out += formatElements(inner, indent, tabSize, broken);
          i = info.end + 1;
          continue;
        }
      }
      out += source[i++];
    }
    return out;
  }
  const laid = render(0, source.length, false);
  return state.n === breaks.length ? laid : source;
}

// This brace formatter is not a full C# lexer. Refuse rather than change literal values.
export function formatSafetyReason(source, language) {
  if (language === 'csharp' && /(?:@\$?"|\$@?"|"{3,})/.test(source))
    return 'C# 보간·축자·raw 문자열이 포함되어 있어 안전을 위해 코드 정리를 건너뜁니다.';
  // C/C++ raw strings and continued preprocessing lines need a language-aware formatter.
  if (language === 'cpp' && /(?:u8|u|U|L)?R"[^\s()\\]{0,16}\(/.test(source))
    return 'C++ raw 문자열이 포함되어 있어 안전을 위해 코드 정리를 건너뜁니다.';
  if (['c', 'cpp'].includes(language) && /\\\r?\n/.test(source))
    return '줄 연결(\\)이 포함되어 있어 안전을 위해 코드 정리를 건너뜁니다.';
  if (/\\u+[0-9a-f]{4}/i.test(source)) return '유니코드 이스케이프가 포함되어 있어 안전을 위해 코드 정리를 건너뜁니다.';
  return '';
}

export function formatJava(source, tabSize = 4, language = 'java') {
  if (formatSafetyReason(source, language)) return source;
  const normalized = source.replace(/\r\n?/g, '\n');
  const size = tabSize === 2 || tabSize === 8 ? tabSize : 4;
  const breaks = initializerBreaks(normalized);
  const { masked, saved } = mask(normalized);
  const formatted = indentJava(expandJavaLines(unmask(spaceCode(masked), saved)), size);
  const result = layoutInitializers(formatted, breaks, size);
  return source.includes('\r\n') && !/\r(?!\n)|(?<!\r)\n/.test(source) ? result.replace(/\n/g, '\r\n') : result;
}
