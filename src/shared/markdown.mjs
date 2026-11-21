import { lexer } from 'marked';
import { el, clear, toast } from './dom.mjs';

const decode = text => String(text || '').replace(/&(amp|lt|gt|quot|#39);/g, (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[entity]);

// Render tokens as DOM nodes: course HTML and remote media never become executable markup.
export function renderMarkdown(host, text) {
  clear(host);
  function render(parent, tokens) {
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
          node = el('pre', 'code-preview'); node.append(el('code', '', token.text)); break;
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
        case 'html': node = el('span', '', token.text); break;
        default:
          node = el('span');
          if (!token.tokens) node.textContent = decode(token.text || token.raw);
      }
      if (token.tokens) render(node, token.tokens);
      parent.append(node);
    }
  }
  try { render(host, lexer(String(text || ''), { gfm: true })); }
  catch { clear(host); host.append(el('pre', 'code-preview', text)); }
}
