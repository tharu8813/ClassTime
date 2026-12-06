// ClassTime wiki: one article at a time, hash routing, generated nav/TOC/pager, client-side search.
(() => {
  const pages = [...document.querySelectorAll('.wiki-page')];
  if (!pages.length) return;
  const nav = document.querySelector('.wiki-nav');
  const toc = document.querySelector('.wiki-toc');
  const crumbs = document.querySelector('.wiki-crumbs [data-crumb]');
  const pager = document.querySelector('.wiki-pager');
  const baseTitle = document.title;
  const doc = document.documentElement;

  /* Sidebar navigation from article metadata */
  let group = null, list = null;
  pages.forEach((page, i) => {
    if (page.dataset.group !== group) {
      group = page.dataset.group;
      const h = document.createElement('h4');
      h.textContent = group;
      list = document.createElement('ol');
      nav.append(h, list);
    }
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `#${page.id}`;
    a.innerHTML = `<span>${String(i + 1).padStart(2, '0')}</span>${page.dataset.title}`;
    li.append(a);
    list.append(li);
    page.querySelectorAll('h2, h3').forEach((h, k) => { if (!h.id) h.id = `${page.id}-${k + 1}`; });
  });
  const navLinks = [...nav.querySelectorAll('a')];

  /* Router */
  let current = null;
  function route() {
    const hash = decodeURIComponent(location.hash.slice(1));
    const target = hash ? document.getElementById(hash) : null;
    const page = target?.closest('.wiki-page') || pages[0];
    if (page !== current) {
      pages.forEach(p => p.classList.toggle('on', p === page));
      current = page;
      navLinks.forEach(a => {
        if (a.hash === `#${page.id}`) { a.setAttribute('aria-current', 'page'); a.scrollIntoView({ block: 'nearest' }); }
        else a.removeAttribute('aria-current');
      });
      document.title = `${page.dataset.title} · ${baseTitle}`;
      if (crumbs) crumbs.textContent = `${page.dataset.group} · ${page.dataset.title}`;
      buildToc(page);
      buildPager(page);
    }
    doc.classList.remove('wiki-open');
    if (target && target !== page) requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
    else scrollTo({ top: 0 });
  }

  function buildToc(page) {
    if (!toc) return;
    const heads = [...page.querySelectorAll('h2, h3')];
    toc.innerHTML = heads.length ? '<p>이 페이지에서</p>' : '';
    heads.forEach(h => {
      const a = document.createElement('a');
      a.href = `#${h.id}`;
      a.textContent = h.textContent;
      if (h.tagName === 'H3') a.className = 'h3';
      toc.append(a);
    });
    syncToc();
  }
  function syncToc() {
    if (!toc || !current) return;
    const links = [...toc.querySelectorAll('a')];
    let active = null;
    links.forEach(a => { const h = document.getElementById(a.hash.slice(1)); if (h && h.getBoundingClientRect().top < innerHeight * .3) active = a; });
    links.forEach(a => a.classList.toggle('active', a === (active || links[0])));
  }
  let raf = 0;
  addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; syncToc(); }); }, { passive: true });

  function buildPager(page) {
    if (!pager) return;
    const i = pages.indexOf(page);
    const prev = pages[i - 1], next = pages[i + 1];
    pager.innerHTML = (prev ? `<a class="prev" href="#${prev.id}"><small>← 이전</small><b>${prev.dataset.title}</b></a>` : '') +
      (next ? `<a class="next" href="#${next.id}"><small>다음 →</small><b>${next.dataset.title}</b></a>` : '');
  }

  addEventListener('hashchange', route);
  route();

  /* Mobile drawer */
  document.querySelector('.wiki-menu-btn')?.addEventListener('click', () => doc.classList.toggle('wiki-open'));

  /* Search */
  const input = document.querySelector('.wiki-search input');
  const results = document.querySelector('.wiki-results');
  const index = pages.map(p => ({ id: p.id, title: p.dataset.title, group: p.dataset.group, text: p.textContent.replace(/\s+/g, ' ').trim(),
    heads: [...p.querySelectorAll('h2, h3')].map(h => ({ id: h.id, text: h.textContent })) }));
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const mark = (s, q) => esc(s).replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), m => `<mark>${m}</mark>`);
  let sel = -1;
  function search() {
    const q = input.value.trim();
    sel = -1;
    if (!q) { results.classList.remove('show'); results.innerHTML = ''; return; }
    const lq = q.toLowerCase();
    const hits = [];
    index.forEach(item => {
      const inTitle = item.title.toLowerCase().includes(lq);
      const head = item.heads.find(h => h.text.toLowerCase().includes(lq));
      const pos = item.text.toLowerCase().indexOf(lq);
      if (!inTitle && !head && pos < 0) return;
      const score = (inTitle ? 10 : 0) + (head ? 5 : 0) + (item.text.toLowerCase().split(lq).length - 1);
      const snip = pos >= 0 ? (pos > 30 ? '…' : '') + item.text.slice(Math.max(0, pos - 30), pos + 70) + '…' : '';
      hits.push({ href: `#${head && !inTitle ? head.id : item.id}`, title: head && !inTitle ? `${item.title} › ${head.text}` : item.title, snip, score });
    });
    hits.sort((a, b) => b.score - a.score);
    results.innerHTML = hits.length
      ? hits.slice(0, 8).map(h => `<a href="${h.href}"><b>${mark(h.title, q)}</b><small>${mark(h.snip, q)}</small></a>`).join('')
      : `<p class="empty">“${esc(q)}”에 대한 결과가 없어요.</p>`;
    results.classList.add('show');
  }
  input?.addEventListener('input', search);
  input?.addEventListener('keydown', e => {
    const items = [...results.querySelectorAll('a')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((a, i) => a.classList.toggle('sel', i === sel));
    } else if (e.key === 'Enter' && items.length) {
      e.preventDefault();
      location.hash = items[Math.max(sel, 0)].hash;
      input.value = ''; search(); input.blur();
    } else if (e.key === 'Escape') { input.value = ''; search(); input.blur(); }
  });
  results?.addEventListener('click', e => { if (e.target.closest('a')) { input.value = ''; setTimeout(search); } });
  addEventListener('keydown', e => {
    if (e.key === '/' && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); doc.classList.add('wiki-open'); input?.focus(); }
  });
})();
