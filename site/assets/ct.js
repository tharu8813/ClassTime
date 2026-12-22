// ClassTime site — shared behaviour (header menu, reveal, annotated shots, tours, media)
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const doc = document.documentElement;

  /* Header: mobile toggle + dropdown groups */
  const header = document.querySelector('.site-header');
  const toggle = header?.querySelector('.nav-toggle');
  toggle?.addEventListener('click', () => {
    const open = !doc.classList.contains('nav-open');
    doc.classList.toggle('nav-open', open);
    toggle.setAttribute('aria-expanded', String(open));
  });
  document.querySelectorAll('.nav-group > button').forEach(button => {
    button.addEventListener('click', () => {
      const group = button.parentElement;
      const open = !group.classList.contains('open');
      group.classList.toggle('open', open);
      button.setAttribute('aria-expanded', String(open));
    });
  });
  document.addEventListener('click', event => {
    document.querySelectorAll('.nav-group.open').forEach(group => {
      if (!group.contains(event.target)) {
        group.classList.remove('open');
        group.querySelector('button')?.setAttribute('aria-expanded', 'false');
      }
    });
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    document.querySelectorAll('.nav-group.open').forEach(group => group.classList.remove('open'));
    if (doc.classList.contains('nav-open')) { doc.classList.remove('nav-open'); toggle?.setAttribute('aria-expanded', 'false'); toggle?.focus(); }
  });
  header?.querySelectorAll('.main-nav a').forEach(a => a.addEventListener('click', () => doc.classList.remove('nav-open')));

  /* Reveal on scroll with sibling stagger */
  const revealables = [...document.querySelectorAll('.rv, .rv-scale, .rv-left, .shot, [data-on-view], [data-typer]')];
  const groups = new Map();
  revealables.forEach(el => {
    if (!el.matches('.rv, .rv-scale, .rv-left')) return;
    const list = groups.get(el.parentElement) || [];
    if (!el.style.getPropertyValue('--d')) el.style.setProperty('--d', `${Math.min(list.length, 6) * 90}ms`);
    list.push(el);
    groups.set(el.parentElement, list);
  });
  const fire = el => {
    el.classList.add('in');
    el.dispatchEvent(new CustomEvent('ct:view'));
  };
  if ('IntersectionObserver' in window && !reduce) {
    const io = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        fire(entry.target);
        io.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -10% 0px', threshold: .12 });
    revealables.forEach(el => io.observe(el));
  } else {
    revealables.forEach(fire);
  }

  /* Count-up numbers */
  document.querySelectorAll('[data-count]').forEach(el => {
    const target = Number(el.dataset.count);
    const suffix = el.dataset.suffix || '';
    if (reduce || !('IntersectionObserver' in window)) { el.textContent = target + suffix; return; }
    el.textContent = '0' + suffix;
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      io.disconnect();
      const start = performance.now();
      const step = now => {
        const t = Math.min(1, (now - start) / 1300);
        el.textContent = Math.round(target * (1 - Math.pow(1 - t, 3))) + suffix;
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    io.observe(el);
  });

  /* Annotated screenshots: number every box, colour the legend, link hover */
  document.querySelectorAll('.shot').forEach(shot => {
    const frame = shot.querySelector('.shot-frame');
    const boxes = [...shot.querySelectorAll('.hl')];
    boxes.forEach((box, i) => {
      box.style.setProperty('--i', i);
      if (!box.dataset.n) box.dataset.n = String(i + 1);
    });
    const img = frame?.querySelector('img');
    if (img && !frame.querySelector('.shot-zoom')) {
      const zoom = document.createElement('a');
      zoom.className = 'shot-zoom';
      zoom.href = img.currentSrc || img.src;
      zoom.target = '_blank';
      zoom.rel = 'noopener';
      zoom.setAttribute('aria-label', '원본 크기로 보기');
      zoom.textContent = '⤢';
      frame.append(zoom);
    }
    shot.querySelectorAll('.shot-legend li').forEach((li, i) => {
      const n = li.dataset.n || String(i + 1);
      const box = boxes.find(b => b.dataset.n === n);
      if (!li.querySelector('b:first-child') || li.firstElementChild.tagName !== 'B') {
        const badge = document.createElement('b');
        badge.textContent = n;
        li.prepend(badge);
      }
      if (box) li.style.setProperty('--c', getComputedStyle(box).getPropertyValue('--c') || '#ffd23f');
      li.tabIndex = 0;
      const on = () => { frame.classList.add('focusing'); box?.classList.add('on'); li.classList.add('on'); };
      const off = () => { frame.classList.remove('focusing'); box?.classList.remove('on'); li.classList.remove('on'); };
      li.addEventListener('mouseenter', on);
      li.addEventListener('mouseleave', off);
      li.addEventListener('focus', on);
      li.addEventListener('blur', off);
    });
  });

  /* Tours: auto-advancing walkthroughs built from real screenshots */
  const cursorSvg = '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 2.5 20 11l-7 1.8L9.6 20z" fill="#fff" stroke="#10131f" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  document.querySelectorAll('.tour').forEach(tour => {
    const slides = [...tour.querySelectorAll('.tour-slide')];
    if (!slides.length) return;
    const stage = tour.querySelector('.tour-stage');
    const title = tour.querySelector('.tour-text b');
    const desc = tour.querySelector('.tour-text span');
    const no = tour.querySelector('.tour-step-no');
    const dots = tour.querySelector('.tour-dots');
    const playBtn = tour.querySelector('[data-tour="play"]');
    const cursor = document.createElement('div');
    cursor.className = 'tour-cursor';
    cursor.innerHTML = cursorSvg;
    stage.append(cursor);
    const duration = Number(tour.dataset.duration || 4800);
    tour.style.setProperty('--dur', `${duration}ms`);
    let index = 0, timer = 0, playing = false, visible = false;
    slides.forEach((_, i) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.setAttribute('aria-label', `${i + 1}단계 보기`);
      dot.addEventListener('click', () => { show(i); restart(); });
      dots.append(dot);
    });
    const dotEls = [...dots.children];
    function show(i) {
      index = (i + slides.length) % slides.length;
      slides.forEach((s, k) => s.classList.toggle('on', k === index));
      dotEls.forEach((d, k) => { d.classList.toggle('on', k === index); d.classList.toggle('done', k < index); });
      const s = slides[index];
      if (title) title.textContent = s.dataset.title || '';
      if (desc) desc.innerHTML = s.dataset.desc || '';
      if (no) no.textContent = `${String(index + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}`;
      const at = (s.dataset.cursor || '').split(',').map(Number);
      if (at.length === 2 && !Number.isNaN(at[0])) {
        cursor.style.display = '';
        cursor.style.left = at[0] + '%';
        cursor.style.top = at[1] + '%';
        cursor.classList.remove('click');
        setTimeout(() => cursor.classList.add('click'), 950);
      } else {
        cursor.style.display = 'none';
      }
      // restart dot animation
      const active = dotEls[index];
      active.classList.remove('on'); void active.offsetWidth; active.classList.add('on');
    }
    function restart() {
      clearInterval(timer);
      if (playing && visible) timer = setInterval(() => show(index + 1), duration);
    }
    function setPlaying(value) {
      playing = value;
      tour.classList.toggle('paused', !value);
      if (playBtn) { playBtn.textContent = value ? '❚❚' : '▶'; playBtn.setAttribute('aria-label', value ? '일시 정지' : '재생'); }
      restart();
    }
    tour.querySelector('[data-tour="prev"]')?.addEventListener('click', () => { show(index - 1); restart(); });
    tour.querySelector('[data-tour="next"]')?.addEventListener('click', () => { show(index + 1); restart(); });
    playBtn?.addEventListener('click', () => setPlaying(!playing));
    show(0);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; restart(); }, { threshold: .35 }).observe(tour);
    }
    setPlaying(!reduce);
  });

  /* Lazy autoplay videos with fallback */
  document.querySelectorAll('[data-video]').forEach(frame => {
    const video = frame.querySelector('video');
    const fallback = frame.querySelector('.media-fallback');
    const btn = frame.querySelector('.play-toggle');
    if (!video) return;
    const fail = msg => { video.hidden = true; if (fallback) { fallback.hidden = false; fallback.removeAttribute('data-loading'); fallback.querySelector('b').textContent = msg; } };
    const load = () => {
      if (video.src) return;
      if (!video.canPlayType('video/mp4')) return fail('이 브라우저에서는 MP4 영상을 재생할 수 없어요');
      video.addEventListener('loadeddata', () => {
        video.hidden = false;
        if (fallback) fallback.hidden = true;
        if (!reduce) video.play().catch(() => btn && (btn.textContent = '▶'));
        else if (btn) btn.textContent = '▶';
      }, { once: true });
      video.addEventListener('error', () => fail('영상을 불러오지 못했어요'), { once: true });
      video.src = frame.dataset.video;
      video.load();
    };
    btn?.addEventListener('click', () => {
      if (video.paused) { video.play(); btn.textContent = '❚❚'; btn.setAttribute('aria-label', '일시 정지'); }
      else { video.pause(); btn.textContent = '▶'; btn.setAttribute('aria-label', '재생'); }
    });
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([entry], io) => { if (entry.isIntersecting) { load(); io.disconnect(); } }, { rootMargin: '300px' }).observe(frame);
    } else load();
  });

  /* Typing chat demo: elements with [data-type] type out when visible */
  document.querySelectorAll('[data-typer]').forEach(box => {
    const parts = [...box.querySelectorAll('[data-type]')];
    const texts = parts.map(p => p.textContent);
    if (reduce) return;
    parts.forEach(p => { p.textContent = ''; p.closest('[data-step]')?.classList.add('pending'); });
    box.addEventListener('ct:view', async () => {
      for (let i = 0; i < parts.length; i++) {
        const host = parts[i].closest('[data-step]');
        host?.classList.remove('pending');
        host?.classList.add('typing');
        await wait(Number(host?.dataset.wait || 350));
        const text = texts[i];
        for (let k = 1; k <= text.length; k++) {
          parts[i].textContent = text.slice(0, k);
          await wait(text.charCodeAt(k - 1) > 127 ? 34 : 18);
        }
        host?.classList.remove('typing');
      }
    }, { once: true });
  });

  function wait(ms) { return new Promise(r => setTimeout(r, ms)); }
  window.ctWait = wait;
  window.ctReduce = reduce;
})();
