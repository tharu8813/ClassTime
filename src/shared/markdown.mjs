import { lexer } from 'marked';
import { api, el, clear, action, toast } from './dom.mjs';

const decode = text => String(text || '').replace(/&(amp|lt|gt|quot|#39);/g, (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[entity]);
const LANGUAGES = {
  bash: ['alias bg break builtin caller case command compgen complete continue declare dirs disown echo elif else enable esac eval exec exit export false fc fg fi for function getopts hash help history if jobs kill let local logout mapfile popd printf pushd pwd read readarray readonly return select set shift shopt source suspend test then time times trap true type typeset ulimit umask unalias unset until wait while'],
  c: ['auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Bool _Complex _Imaginary'],
  cpp: ['alignas alignof and and_eq asm auto bitand bitor bool break case catch char class compl concept const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while xor xor_eq'],
  csharp: ['abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while'],
  java: ['abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits'],
  javascript: ['as async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield'],
  json: [],
  python: ['and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'],
  sql: ['add all alter analyze and any array as asc begin between both by case cast check column commit constraint create cross current_date current_time current_timestamp database default delete desc distinct drop else end except exists explain false fetch filter first following for foreign from full grant group having if in index inner insert intersect into is join key last lateral left like limit match natural no not null offset on only or order outer over partition preceding primary procedure range recursive references release rename replace returning revoke right rollback row rows savepoint schema select set table then ties to transaction trigger true truncate union unique update using values view when where window with'],
  typescript: ['as async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof interface let new of private protected public readonly return set static switch this throw type typeof var void while with yield']
};
const LANGUAGE_ALIASES = { cs: 'csharp', 'c#': 'csharp', cxx: 'cpp', h: 'c', hh: 'cpp', hpp: 'cpp', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', sh: 'bash', shell: 'bash', zsh: 'bash' };
const LITERALS = new Set(['false', 'null', 'none', 'true', 'undefined', 'nan']);
const KEYWORDS = Object.fromEntries(Object.entries(LANGUAGES).map(([language, words]) => [language, new Set(words.join(' ').split(' '))]));
const WORDS = /[A-Za-z_$][\w$]*/g;

function codeLanguage(value) {
  const name = String(value || '').trim().split(/\s+/, 1)[0].toLowerCase();
  const language = LANGUAGE_ALIASES[name] || name;
  return Object.hasOwn(LANGUAGES, language) ? language : '';
}

function appendHighlightedCode(code, source, language) {
  if (!language) { code.textContent = source; return; }
  const comments = [];
  if (!['python', 'bash', 'json'].includes(language)) comments.push('\\/\\*[\\s\\S]*?\\*\\/', '\\/\\/[^\\n]*');
  if (language === 'sql') comments.push('--[^\\n]*');
  if (language === 'python' || language === 'bash') comments.push('#[^\\n]*');
  const commentPattern = comments.length ? comments.join('|') : '(?!)';
  const pattern = new RegExp(`(${commentPattern})|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*')|(\\b(?:0[xX][\\da-fA-F]+|\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b)|(${WORDS.source})|([{}()[\\].,;:+\\-*/%<>=!&|^~?:])`, 'g');
  let offset = 0;
  for (const match of source.matchAll(pattern)) {
    if (match.index > offset) code.append(el('span', '', source.slice(offset, match.index)));
    const [value, comment, string, number, word, operator] = match;
    let style = '';
    if (comment) style = 'markdown-token-comment';
    else if (string) style = 'markdown-token-string';
    else if (number) style = 'markdown-token-number';
    else if (word && (KEYWORDS[language].has(word) || (language === 'javascript' || language === 'typescript') && KEYWORDS.javascript.has(word))) {
      style = LITERALS.has(word.toLowerCase()) ? 'markdown-token-literal' : 'markdown-token-keyword';
    } else if (operator) style = 'markdown-token-operator';
    code.append(el('span', style, value));
    offset = match.index + value.length;
  }
  if (offset < source.length) code.append(el('span', '', source.slice(offset)));
}

function renderCodeBlock(token) {
  const language = codeLanguage(token.lang);
  const block = el('div', 'markdown-code-block');
  const toolbar = el('div', 'markdown-code-toolbar');
  const label = el('span', 'markdown-code-language', language || (token.lang?.trim().split(/\s+/, 1)[0] || '코드'));
  const copy = action('전체 복사', async () => {
    if (typeof api.invoke === 'function') await api.invoke('clipboard:write-text', token.text);
    else if (globalThis.navigator?.clipboard?.writeText) await globalThis.navigator.clipboard.writeText(token.text);
    else throw new Error('이 창에서는 클립보드 복사를 사용할 수 없습니다.');
    copy.textContent = '복사됨';
    toast('코드 블록을 복사했습니다.', 'success');
    setTimeout(() => { copy.textContent = '전체 복사'; }, 1400);
  }, 'markdown-code-copy');
  copy.setAttribute('aria-label', '코드 블록 전체 복사');
  const pre = el('pre', 'markdown-code-source'), code = el('code');
  appendHighlightedCode(code, token.text, language);
  pre.append(code); toolbar.append(label, copy); block.append(toolbar, pre);
  return block;
}

// Render tokens as DOM nodes: course HTML and remote media never become executable markup.
export function renderMarkdown(host, text) {
  clear(host);
  function render(parent, tokens) {
    let currentParent = parent;
    const parents = [];
    for (const token of tokens || []) {
      let node;
      switch (token.type) {
        case 'space': case 'def': continue;
        case 'heading': node = el(`h${token.depth}`); break;
        case 'paragraph': node = el('p', 'markdown-line'); break;
        case 'strong': node = el('strong'); break;
        case 'em': node = el('em'); break;
        case 'del': node = el('del'); break;
        case 'blockquote': node = el('blockquote'); break;
        case 'hr': node = el('hr'); break;
        case 'br': node = el('br'); break;
        case 'code': {
          node = renderCodeBlock(token); break;
        }
        case 'codespan': node = el('code', '', decode(token.text)); break;
        case 'list': {
          node = el(token.ordered ? 'ol' : 'ul');
          if (token.ordered) node.setAttribute('start', token.start);
          for (const item of token.items) {
            const li = el('li');
            if (item.task) { const check = el('input'); check.type = 'checkbox'; check.checked = item.checked; check.disabled = true; check.setAttribute('aria-label', item.checked ? '완료' : '미완료'); li.append(check); }
            render(li, item.tokens); node.append(li);
          }
          break;
        }
        case 'table': {
          node = el('div', 'markdown-table'); const table = el('table'), head = el('thead'), body = el('tbody');
          for (const [index, cells] of [token.header, ...token.rows].entries()) {
            const row = el('tr');
            for (const cell of cells) {
              const column = el(index ? 'td' : 'th');
              if (!index) column.setAttribute('scope', 'col');
              if (cell.align) column.style.textAlign = cell.align;
              render(column, cell.tokens); row.append(column);
            }
            (index ? body : head).append(row);
          }
          table.append(head, body); node.append(table); break;
        }
        case 'link': {
          const href = decode(token.href);
          if (/^https?:\/\//i.test(href) && !/[\x00-\x20]/.test(href)) {
            node = el('a'); node.setAttribute('href', href); node.title = token.title || href;
            node.addEventListener('click', event => { event.preventDefault(); toast(`외부 링크: ${href}\n필요하면 주소를 복사해 브라우저에서 여세요.`); });
          } else node = el('span');
          break;
        }
        case 'image': node = el('span', 'small-muted', `[이미지: ${token.text || '설명 없음'}]`); break;
        case 'html': {
          const colorSpan = token.text?.match(/^<span\s+style=(["'])\s*color:\s*(#[\da-f]{3}(?:[\da-f]{3})?)\s*\1\s*>$/i);
          if (colorSpan) {
            node = el('span'); node.style.color = colorSpan[2];
            currentParent.append(node); parents.push(currentParent); currentParent = node;
            continue;
          }
          if (token.text?.trim() === '</span>' && parents.length) {
            currentParent = parents.pop();
            continue;
          }
          node = el('span', '', token.text); break;
        }
        default:
          node = el('span');
          if (!token.tokens) node.textContent = decode(token.text || token.raw);
      }
      if (token.tokens) render(node, token.tokens);
      currentParent.append(node);
    }
  }
  try { render(host, lexer(String(text || ''), { gfm: true })); }
  catch { clear(host); host.append(el('pre', 'code-preview', text)); }
}
